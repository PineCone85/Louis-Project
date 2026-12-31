import { and, desc, eq, ilike, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { clientProperties, clients, messageDrafts, messages, properties, type Client, type Message, type Property, type Settings } from "@/lib/db/schema";
import { isEnquiredProperty, isEnquiryFrom, parseProperty24Enquiry } from "@/lib/email/property24";
import { fullName } from "@/lib/format";
import { isDidNotRentStage, stageKeys } from "@/lib/pipeline";
import { getUnfiledProperty24Messages } from "@/lib/queries/clients";
import { getSettings, stagesFrom } from "@/lib/queries/settings";
import { logActivity } from "./activity";
import { createNotification } from "./notifications";
import { bestRentalMatch, isAvailableRental, missingForMatching, suggestionEmail, type PastEnquiry, type RentalMatch } from "./rental-match";

/** Written by Foyer, but withdrawn before the agent handled it. Unlike "sent" and "dismissed", it does not stop a later suggestion. */
const WITHDRAWN = "withdrawn";

/** Drafts written here, as opposed to by a workflow. */
const isSuggestion = and(isNull(messageDrafts.workflowId), isNotNull(messageDrafts.propertyId));

function enquiriesIn(rows: Message[], client: Client): PastEnquiry[] {
  const result: PastEnquiry[] = [];
  for (const row of rows) {
    const enquiry = parseProperty24Enquiry({
      from: row.fromAddress ? { name: null, address: row.fromAddress } : null,
      subject: row.subject ?? "",
      text: row.bodyText ?? "",
    });
    if (enquiry && (row.clientId === client.id || isEnquiryFrom(enquiry, client))) result.push({ enquiry, sentAt: row.sentAt });
  }
  return result;
}

type Person = { client: Client; enquiries: PastEnquiry[] };

/** Everyone in "Did not rent" with their Property24 enquiries, latest first. Includes people who asked not to be written to. */
async function loadPeople(settings: Settings): Promise<Person[]> {
  const stages = stagesFrom(settings);
  const keys = stageKeys(stages).filter((key) => isDidNotRentStage(stages, key));
  if (keys.length === 0) return [];
  const people = await db.query.clients.findMany({
    where: and(inArray(clients.stage, keys), isNull(clients.archivedAt)),
    orderBy: [desc(clients.stageChangedAt)],
  });
  if (people.length === 0) return [];
  const filed = await db.query.messages.findMany({
    where: and(
      inArray(messages.clientId, people.map((person) => person.id)),
      eq(messages.channel, "email"),
      eq(messages.direction, "inbound"),
      ilike(messages.fromAddress, "%property24.com"),
    ),
  });
  const result: Person[] = [];
  for (const client of people) {
    let enquiries = enquiriesIn(filed.filter((row) => row.clientId === client.id), client);
    if (enquiries.length === 0) enquiries = enquiriesIn(await getUnfiledProperty24Messages(client), client);
    result.push({ client, enquiries: enquiries.sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime()) });
  }
  return result;
}

type Link = { clientId: string; propertyId: string };

async function loadLinks(propertyIds: string[]): Promise<Link[]> {
  if (propertyIds.length === 0) return [];
  return db
    .select({ clientId: clientProperties.clientId, propertyId: clientProperties.propertyId })
    .from(clientProperties)
    .where(inArray(clientProperties.propertyId, propertyIds));
}

/** How the property fits the person, or null when it does not or when they already know it. */
function matchFor(property: Property, { client, enquiries }: Person, links: Link[], settings: Settings): RentalMatch | null {
  if (links.some((link) => link.clientId === client.id && link.propertyId === property.id)) return null;
  if (enquiries.some(({ enquiry }) => isEnquiredProperty(enquiry, property))) return null;
  return bestRentalMatch(property, client, enquiries, settings.currency);
}

const emailOf = (client: Client) => client.email ?? client.alternateEmail;

/** Brings the waiting emails about one property in line with the people it fits. Returns the names of people newly added. */
async function saveSuggestions(property: Property, people: Person[], links: Link[], settings: Settings): Promise<string[]> {
  const found: Array<{ client: Client; email: string; match: RentalMatch }> = [];
  for (const person of people) {
    const email = emailOf(person.client);
    // One email per address, even when someone was added twice.
    if (!email || person.client.noSuggestions || found.some((item) => item.email.toLowerCase() === email.toLowerCase())) continue;
    const match = matchFor(property, person, links, settings);
    if (match) found.push({ client: person.client, email, match });
  }

  return db.transaction(async (tx) => {
    // Two saves of the same property at once must not both write a draft.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`suggest:${property.id}`}))`);
    const earlier = await tx.select().from(messageDrafts).where(eq(messageDrafts.propertyId, property.id));
    const kept: string[] = [];
    const names: string[] = [];
    for (const { client, email, match } of found) {
      const own = earlier.filter((draft) => draft.clientId === client.id || draft.contactAddress.toLowerCase() === email.toLowerCase());
      const content = {
        ...suggestionEmail(property, client, match.past, settings.currency),
        reason: `Did not rent. Fits: ${match.reasons.join(", ")}`,
        notes: match.cautions.join(" ") || null,
        updatedAt: new Date(),
      };
      const waiting = own.find((draft) => draft.status === "pending" && draft.workflowId === null);
      if (waiting) {
        kept.push(waiting.id);
        await tx.update(messageDrafts).set(content).where(and(eq(messageDrafts.id, waiting.id), eq(messageDrafts.status, "pending")));
        continue;
      }
      if (own.some((draft) => draft.status !== WITHDRAWN)) continue;
      const [draft] = await tx
        .insert(messageDrafts)
        .values({ ...content, clientId: client.id, propertyId: property.id, channel: "email", contactAddress: email, contactName: fullName(client) })
        .returning({ id: messageDrafts.id });
      kept.push(draft.id);
      names.push(fullName(client));
    }
    const stale = earlier.filter((draft) => draft.status === "pending" && draft.workflowId === null && !kept.includes(draft.id)).map((draft) => draft.id);
    if (stale.length > 0) {
      await tx.update(messageDrafts).set({ status: WITHDRAWN, updatedAt: new Date() }).where(and(inArray(messageDrafts.id, stale), eq(messageDrafts.status, "pending")));
    }
    return names;
  });
}

/**
 * Finds the people who did not rent and whom this property fits, and writes each of them an email that waits on
 * the Drafts page. Nothing is sent from here. Runs whenever a property is saved: waiting drafts follow the
 * property's current details, or are withdrawn when it no longer fits, and nobody who was already
 * written to, or whose draft was dismissed, gets the same property again.
 */
export async function suggestToPastEnquirers(property: Property): Promise<void> {
  const settings = await getSettings();
  const people = isAvailableRental(property) ? await loadPeople(settings) : [];
  const added = await saveSuggestions(property, people, await loadLinks([property.id]), settings);

  if (added.length > 0) {
    await createNotification({
      type: "property_match",
      title: added.length === 1 ? `${property.title} fits ${added[0]}` : `${property.title} fits ${added.length} people who did not rent`,
      body: `${added.length > 1 ? `${added.slice(0, 4).join(", ")}${added.length > 4 ? ` and ${added.length - 4} more` : ""}. ` : ""}Open Drafts to check and send the email.`,
    });
  }
}

export type MatchedRental = {
  property: Property;
  reasons: string[];
  /** The email about this property: waiting in Drafts, sent, dismissed, or null when there is none. */
  draft: { id: string; status: string } | null;
};
export type MatchedPerson = { client: Client; latest: PastEnquiry | null; rentals: MatchedRental[] };

async function loadAvailableRentals(): Promise<Property[]> {
  return db.query.properties.findMany({ where: and(eq(properties.listingType, "rental"), eq(properties.status, "available")), orderBy: [desc(properties.createdAt)] });
}

/** The rentals that fit each person, with the state of the email about each. Only reads. */
async function matchPeople(people: Person[], rentals: Property[], links: Link[], settings: Settings): Promise<MatchedPerson[]> {
  const ids = rentals.map((property) => property.id);
  const drafts =
    ids.length === 0
      ? []
      : await db
          .select({ id: messageDrafts.id, status: messageDrafts.status, clientId: messageDrafts.clientId, propertyId: messageDrafts.propertyId, contactAddress: messageDrafts.contactAddress })
          .from(messageDrafts)
          .where(and(inArray(messageDrafts.propertyId, ids), ne(messageDrafts.status, WITHDRAWN)))
          .orderBy(desc(messageDrafts.createdAt));
  return people.map((person) => ({
    client: person.client,
    latest: person.enquiries[0] ?? null,
    rentals: rentals.flatMap((property) => {
      const match = matchFor(property, person, links, settings);
      if (!match) return [];
      const email = emailOf(person.client)?.toLowerCase();
      const draft = drafts.find((d) => d.propertyId === property.id && (d.clientId === person.client.id || d.contactAddress.toLowerCase() === email));
      return [{ property, reasons: match.reasons, draft: draft ? { id: draft.id, status: draft.status } : null }];
    }),
  }));
}

/**
 * How many matches the agent can still write to, for the dashboard. Leaves out the ones already sent or dismissed, and
 * people without an email address or who do not want emails. Counts rentals whose email is not prepared yet too.
 */
export async function countOpenMatches(): Promise<number> {
  return (await openMatchKeys()).length;
}

/** One stable key for each open match, so the phone summary can tell new ones from ones it already mentioned. */
export async function openMatchKeys(): Promise<string[]> {
  const settings = await getSettings();
  const [people, rentals] = await Promise.all([loadPeople(settings), loadAvailableRentals()]);
  const links = await loadLinks(rentals.map((property) => property.id));
  const open = new Set<string>();
  for (const { client, rentals: fitting } of await matchPeople(people, rentals, links, settings)) {
    const email = emailOf(client);
    if (!email || client.noSuggestions) continue;
    for (const { property, draft } of fitting) if (!draft || draft.status === "pending") open.add(`${email.toLowerCase()} ${property.id}`);
  }
  return [...open];
}

/**
 * Everyone who did not rent with the available rentals that fit them, for the Matches page. Also writes the emails
 * that are still missing, so that rentals added earlier and people who moved to "Did not rent" later are covered
 * without saving anything again. No notification: the agent is looking at the result.
 */
export async function matchesOverview(): Promise<{ people: MatchedPerson[]; incomplete: Property[]; rentalCount: number; added: number }> {
  const settings = await getSettings();
  const [people, rentals] = await Promise.all([loadPeople(settings), loadAvailableRentals()]);
  const links = await loadLinks(rentals.map((property) => property.id));
  let added = 0;
  for (const property of rentals) added += (await saveSuggestions(property, people, links, settings)).length;

  const matched = await matchPeople(people, rentals, links, settings);
  return {
    // People with a match first; within each group, the latest to not rent first.
    people: [...matched.filter((person) => person.rentals.length > 0), ...matched.filter((person) => person.rentals.length === 0)],
    incomplete: rentals.filter((property) => missingForMatching(property).length > 0),
    rentalCount: rentals.length,
    added,
  };
}

/** Withdraws the emails still waiting about a property that is let or deleted. */
export async function withdrawSuggestionsForProperty(propertyId: string): Promise<void> {
  await db
    .update(messageDrafts)
    .set({ status: WITHDRAWN, updatedAt: new Date() })
    .where(and(isSuggestion, eq(messageDrafts.propertyId, propertyId), eq(messageDrafts.status, "pending")));
}

/** Withdraws the emails still waiting for someone who does not want to hear about other properties. */
export async function withdrawSuggestionsForClient(clientId: string): Promise<void> {
  await db
    .update(messageDrafts)
    .set({ status: WITHDRAWN, updatedAt: new Date() })
    .where(and(isSuggestion, eq(messageDrafts.clientId, clientId), eq(messageDrafts.status, "pending")));
}

/** Someone replied STOP: they are not matched to new properties any more. */
export async function stopSuggestions(client: Client): Promise<void> {
  if (!client.noSuggestions) {
    await db.update(clients).set({ noSuggestions: true, updatedAt: new Date() }).where(eq(clients.id, client.id));
    await logActivity({ clientId: client.id, type: "suggestions_stopped", title: "Asked not to hear about other properties", body: "They replied STOP, so Foyer no longer matches them to new properties." });
  }
  await withdrawSuggestionsForClient(client.id);
}

/** Emails about this property that wait for the agent. */
export async function pendingSuggestions(propertyId: string) {
  return db
    .select({ id: messageDrafts.id, clientId: messageDrafts.clientId, contactName: messageDrafts.contactName, reason: messageDrafts.reason })
    .from(messageDrafts)
    .where(and(isSuggestion, eq(messageDrafts.propertyId, propertyId), eq(messageDrafts.status, "pending")));
}
