import { and, eq, ilike, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { autoReplyLog, clients, emailAccounts, messages, pushConfig, pushDevices, whatsappAccounts } from "@/lib/db/schema";
import { parseProperty24Enquiry } from "@/lib/email/property24";
import { openMatchKeys } from "@/lib/messaging/rental-suggestions";
import { NEW_ENQUIRY_STAGE } from "@/lib/pipeline";
import { getSettings } from "@/lib/queries/settings";
import { buildSummary, dueSlot, isQuietTime, type WaitingItem } from "./schedule";
import { getPushConfig, sendPush } from "./send";

/** A mailbox that fails for longer than this is worth a message; shorter hiccups fix themselves. */
const MAILBOX_DOWN_MS = 30 * 60_000;

/** One key per mailbox or WhatsApp number that has been unreadable for a while. It stays the same until the mailbox works again. */
async function listOutages(now: Date): Promise<string[]> {
  const [failing, whatsapp] = await Promise.all([
    db.select().from(emailAccounts).where(isNotNull(emailAccounts.lastSyncError)),
    db.select().from(whatsappAccounts).where(and(eq(whatsappAccounts.provider, "sendpulse"), eq(whatsappAccounts.mode, "live"), isNotNull(whatsappAccounts.lastErrorAt))),
  ]);
  const silent = whatsapp
    .map((row) => ({ id: row.id, since: row.syncedAt ?? row.modeChangedAt }))
    .filter(({ since }) => now.getTime() - since.getTime() > MAILBOX_DOWN_MS)
    .map(({ id, since }) => `whatsapp:${id}:${since.toISOString()}`);
  return failing
    .map((row) => ({ id: row.id, since: row.lastSyncAt ?? row.connectedAt }))
    .filter(({ since }) => now.getTime() - since.getTime() > MAILBOX_DOWN_MS)
    .map(({ id, since }) => `mailbox:${id}:${since.toISOString()}`)
    .concat(silent)
    .sort();
}

/** Reports a mailbox that stopped working, once per outage, unless a summary already did. Without the mailbox no enquiry is seen or answered. */
export async function alertMailboxDown(now = new Date()): Promise<boolean> {
  const outage = (await listOutages(now)).join(" ");
  if (!outage || (await db.$count(pushDevices)) === 0) return false;
  const [config, settings] = await Promise.all([getPushConfig(), getSettings()]);
  if (!config.alertFailures || isQuietTime(now, config, settings.timezone)) return false;
  const claimed = await db
    .update(pushConfig)
    .set({ lastOutage: outage })
    .where(and(eq(pushConfig.id, 1), sql`${pushConfig.lastOutage} is distinct from ${outage}`))
    .returning({ id: pushConfig.id });
  if (claimed.length === 0) return false;
  const mailbox = outage.includes("mailbox:");
  const sent = await sendPush({
    title: mailbox ? "Foyer cannot read your mailbox" : "Foyer cannot read WhatsApp",
    body: "New enquiries are not being answered. Tap to see what is wrong.",
    url: mailbox ? "/settings/email" : "/settings/whatsapp",
    tag: "mailbox",
  });
  if (sent === 0) await db.update(pushConfig).set({ lastOutage: config.lastOutage }).where(eq(pushConfig.id, 1));
  return sent > 0;
}

/** Everything that waits for the agent. "Unread" means the same as "Need attention" on the dashboard. */
export async function listWaiting(now = new Date()): Promise<WaitingItem[]> {
  const unread = and(eq(messages.direction, "inbound"), isNull(messages.readAt));
  const [filed, unfiled, followUps, matches, outages] = await Promise.all([
    db
      .select({
        clientId: clients.id,
        stage: clients.stage,
        latest: sql<string>`max(${messages.sentAt})::text`,
        // An enquiry Foyer answered needs no reply. Any other automatic reply, such as an away message, does not settle it.
        answered: sql<boolean>`bool_and(${messages.fromAddress} ilike '%property24.com' and exists (select 1 from ${autoReplyLog} l where l.inbound_message_id = ${messages.id}))`,
      })
      .from(messages)
      .innerJoin(clients, eq(messages.clientId, clients.id))
      .where(and(unread, isNull(clients.archivedAt)))
      .groupBy(clients.id, clients.stage),
    // Enquiries without an email address are not filed under anyone and get no automatic reply.
    db
      .select({ id: messages.id, fromAddress: messages.fromAddress, subject: messages.subject, bodyText: messages.bodyText })
      .from(messages)
      .where(and(unread, isNull(messages.clientId), ilike(messages.fromAddress, "%property24.com")))
      .limit(100),
    db.select({ id: clients.id, at: clients.nextFollowUpAt }).from(clients).where(and(isNull(clients.archivedAt), lte(clients.nextFollowUpAt, now))),
    openMatchKeys(),
    listOutages(now),
  ]);

  const items: WaitingItem[] = outages.map((key) => ({ kind: key.startsWith("whatsapp:") ? "whatsapp" : "mailbox", key }));
  for (const row of filed) {
    items.push({ kind: row.answered ? "answered" : row.stage === NEW_ENQUIRY_STAGE ? "prospect" : "client", key: `client:${row.clientId}:${row.latest}` });
  }
  for (const row of unfiled) {
    const enquiry = parseProperty24Enquiry({ from: row.fromAddress ? { name: null, address: row.fromAddress } : null, subject: row.subject ?? "", text: row.bodyText ?? "" });
    if (enquiry) items.push({ kind: "prospect", key: `message:${row.id}` });
  }
  for (const key of matches) items.push({ kind: "match", key: `match:${key}` });
  for (const row of followUps) items.push({ kind: "followUp", key: `follow_up:${row.id}:${row.at?.toISOString()}` });
  return items;
}

export type SummaryOutcome = "no_devices" | "not_due" | "quiet" | "sent" | "failed";

/** Sends the break-time summary when one is due. Called by the background timer every few minutes. */
export async function sendDueSummary(now = new Date()): Promise<SummaryOutcome> {
  if ((await db.$count(pushDevices)) === 0) return "no_devices";
  const [config, settings] = await Promise.all([getPushConfig(), getSettings()]);
  const slot = dueSlot(now, config, settings.timezone);
  if (!slot || slot === config.lastSlot) return "not_due";

  const items = await listWaiting(now);
  const outage = items.filter((item) => item.kind === "mailbox" || item.kind === "whatsapp").map((item) => item.key).join(" ");
  const unchanged = config.lastSlot === null ? isNull(pushConfig.lastSlot) : eq(pushConfig.lastSlot, config.lastSlot);
  // Claim the slot before sending, so overlapping timer runs never send it twice.
  const claimed = await db
    .update(pushConfig)
    .set({ lastSlot: slot, lastKeys: items.map((item) => item.key), lastOutage: outage || config.lastOutage })
    .where(and(eq(pushConfig.id, 1), unchanged))
    .returning({ id: pushConfig.id });
  if (claimed.length === 0) return "not_due";

  const summary = buildSummary(items, { slot: config.lastSlot, keys: config.lastKeys }, slot);
  if (!summary) return "quiet";
  const sent = await sendPush({ title: "Waiting for you in Foyer", ...summary, tag: "summary" });
  if (sent > 0) return "sent";
  // Nothing got through: give the slot back so that the next timer run tries again.
  await db.update(pushConfig).set({ lastSlot: config.lastSlot, lastKeys: config.lastKeys, lastOutage: config.lastOutage }).where(and(eq(pushConfig.id, 1), eq(pushConfig.lastSlot, slot)));
  return "failed";
}
