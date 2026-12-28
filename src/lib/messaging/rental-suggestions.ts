import { and, desc, eq, ilike, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { clientProperties, clients, messageDrafts, messages, type Client, type Message, type Property } from "@/lib/db/schema";
import { isEnquiredProperty, isEnquiryFrom, parseProperty24Enquiry } from "@/lib/email/property24";
import { fullName } from "@/lib/format";
import { isDidNotRentStage, stageKeys } from "@/lib/pipeline";
import { getUnfiledProperty24Messages } from "@/lib/queries/clients";
import { getSettings, stagesFrom } from "@/lib/queries/settings";
import { logActivity } from "./activity";
import { createNotification } from "./notifications";
import { bestRentalMatch, isAvailableRental, suggestionEmail, type PastEnquiry, type RentalMatch } from "./rental-match";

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

type Found = { client: Client; email: string; match: RentalMatch };

/** The people in "Did not rent" whom the property fits, one per email address. */
async function findPastEnquirers(property: Property): Promise<Found[]> {
  const settings = await getSettings();
  const stages = stagesFrom(settings);
  const keys = stageKeys(stages).filter((key) => isDidNotRentStage(stages, key));
  if (keys.length === 0 || !isAvailableRental(property)) return [];

  const people = await db.query.clients.findMany({
    where: and(inArray(clients.stage, keys), isNull(clients.archivedAt), eq(clients.noSuggestions, false)),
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
  const linked = await db.select({ clientId: clientProperties.clientId }).from(clientProperties).where(eq(clientProperties.propertyId, property.id));

  const found: Found[] = [];
  for (const client of people) {
    const email = client.email ?? client.alternateEmail;
    if (!email || linked.some((link) => link.clientId === client.id) || found.some((item) => item.email.toLowerCase() === email.toLowerCase())) continue;
    let enquiries = enquiriesIn(filed.filter((row) => row.clientId === client.id), client);
    if (enquiries.length === 0) enquiries = enquiriesIn(await getUnfiledProperty24Messages(client), client);
    // They already know this listing.
    if (enquiries.some(({ enquiry }) => isEnquiredProperty(enquiry, property))) continue;
    const match = bestRentalMatch(property, client, enquiries, settings.currency);
    if (match) found.push({ client, email, match });
  }
  return found;
}

/**
 * Finds the people who did not rent and whom this property fits, and writes each of them an email that waits on
 * the Drafts page. Nothing is sent from here. Runs whenever a property is saved: waiting drafts follow the
 * property's current details, or are withdrawn when it no longer fits, and nobody who was already
 * written to, or whose draft was dismissed, gets the same property again.
 */
export async function suggestToPastEnquirers(property: Property): Promise<void> {
  const settings = await getSettings();
  const found = await findPastEnquirers(property);

  const added = await db.transaction(async (tx) => {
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

  if (added.length > 0) {
    await createNotification({
      type: "property_match",
      title: added.length === 1 ? `${property.title} fits ${added[0]}` : `${property.title} fits ${added.length} people who did not rent`,
      body: `${added.length > 1 ? `${added.slice(0, 4).join(", ")}${added.length > 4 ? ` and ${added.length - 4} more` : ""}. ` : ""}Open Drafts to check and send the email.`,
    });
  }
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
