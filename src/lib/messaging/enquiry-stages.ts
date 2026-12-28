import { and, desc, eq, ilike, ne } from "drizzle-orm";
import { db } from "@/lib/db";
import { clients, messages, type Client, type Message, type Settings } from "@/lib/db/schema";
import { isEnquiryFrom, parseProperty24Enquiry, type Property24Enquiry } from "@/lib/email/property24";
import { formatDate } from "@/lib/format";
import { contactedStageKey, isDidNotRentStage, isStageKey, NEW_ENQUIRY_STAGE, stageLabel } from "@/lib/pipeline";
import { getUnfiledProperty24Messages } from "@/lib/queries/clients";
import { getStages, stagesFrom } from "@/lib/queries/settings";
import { logActivity } from "./activity";

/**
 * Moves a new enquirer from Prospect to Contacted once an automatic reply has gone out. Anyone in
 * another stage stays put, so a later enquiry never pulls a client back.
 */
export async function moveToContactedAfterReply(clientId: string): Promise<void> {
  const stages = await getStages();
  const stage = contactedStageKey(stages);
  if (!stage) return;
  const [updated] = await db
    .update(clients)
    .set({ stage, stageChangedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(clients.id, clientId), eq(clients.stage, NEW_ENQUIRY_STAGE)))
    .returning();
  if (!updated) return;
  await logActivity({
    clientId,
    type: "stage_changed",
    title: `Moved to ${stageLabel(stages, stage)}`,
    body: `From ${stageLabel(stages, NEW_ENQUIRY_STAGE)}, after the automatic reply was sent`,
    metadata: { from: NEW_ENQUIRY_STAGE, to: stage },
  });
  const { dispatchWorkflowEvent } = await import("@/lib/workflows/engine");
  await dispatchWorkflowEvent({ trigger: "client.stage_changed", client: updated, extra: { previous_stage: NEW_ENQUIRY_STAGE } });
}

function describeListing(enquiry: Property24Enquiry): string {
  const ref = enquiry.webRef ?? enquiry.listingUrl;
  if (enquiry.propertyAddress) return ref ? `${enquiry.propertyAddress} (${ref})` : enquiry.propertyAddress;
  return ref ?? "an unnamed property";
}

/** The client's latest Property24 enquiry before this message, or null. */
async function previousEnquiry(client: Client, message: Message): Promise<{ enquiry: Property24Enquiry; sentAt: Date } | null> {
  const filed = await db.query.messages.findMany({
    where: and(
      eq(messages.clientId, client.id),
      eq(messages.channel, "email"),
      eq(messages.direction, "inbound"),
      ilike(messages.fromAddress, "%property24.com"),
      ne(messages.id, message.id),
    ),
    orderBy: [desc(messages.sentAt)],
    limit: 20,
  });
  const latest = latestEnquiry(filed, client, message);
  // Enquiries matched only by phone number or address can belong to someone else's record, so they come second.
  return latest ?? latestEnquiry(await getUnfiledProperty24Messages(client), client, message);
}

function latestEnquiry(rows: Message[], client: Client, message: Message): { enquiry: Property24Enquiry; sentAt: Date } | null {
  const candidates = rows.filter((row) => row.id !== message.id && row.sentAt <= message.sentAt).sort((x, y) => y.sentAt.getTime() - x.sentAt.getTime());
  for (const row of candidates) {
    const enquiry = parseProperty24Enquiry({
      from: row.fromAddress ? { name: null, address: row.fromAddress } : null,
      subject: row.subject ?? "",
      text: row.bodyText ?? "",
    });
    if (enquiry && (row.clientId === client.id || isEnquiryFrom(enquiry, client))) return { enquiry, sentAt: row.sentAt };
  }
  return null;
}

/**
 * Someone in "Did not rent" who enquires again goes back to Prospect, with a note of the earlier stage and
 * property. When the automatic reply then goes out, moveToContactedAfterReply() takes them to Contacted;
 * when it does not, they stay in Prospect for the agent to answer. Returns the client as it now is.
 */
export async function reopenAfterNewEnquiry(client: Client, message: Message, enquiry: Property24Enquiry, settings: Settings): Promise<Client> {
  const stages = stagesFrom(settings);
  if (!isDidNotRentStage(stages, client.stage) || !isStageKey(stages, NEW_ENQUIRY_STAGE)) return client;
  const previous = await previousEnquiry(client, message);
  const [updated] = await db
    .update(clients)
    .set({ stage: NEW_ENQUIRY_STAGE, stageChangedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(clients.id, client.id), eq(clients.stage, client.stage)))
    .returning();
  if (!updated) return client;
  const date = (value: Date) => formatDate(value, settings.timezone);
  await logActivity({
    clientId: client.id,
    type: "stage_changed",
    title: `Enquired again: ${describeListing(enquiry)}`,
    body: [
      `Was in ${stageLabel(stages, client.stage)} since ${date(client.stageChangedAt)}.`,
      previous ? `Previous enquiry: ${describeListing(previous.enquiry)} on ${date(previous.sentAt)}.` : "Foyer has no earlier Property24 enquiry on record.",
    ].join("\n"),
    metadata: { from: client.stage, to: NEW_ENQUIRY_STAGE },
  });
  const { dispatchWorkflowEvent } = await import("@/lib/workflows/engine");
  await dispatchWorkflowEvent({ trigger: "client.stage_changed", client: updated, extra: { previous_stage: client.stage } });
  return updated;
}
