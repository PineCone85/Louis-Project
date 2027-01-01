import { and, asc, desc, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { messages, whatsappAccounts, type Settings, type WhatsAppAccount } from "@/lib/db/schema";
import { decryptSecret } from "@/lib/crypto";
import { findClientByPhone } from "@/lib/messaging/matching";
import { ingestWhatsApp, ingestWhatsAppEcho } from "@/lib/messaging/ingest";
import { phoneToWaId } from "@/lib/phone";
import { getSettings } from "@/lib/queries/settings";
import { botIdOf } from "@/lib/whatsapp/client";
import { REPLY_GAP_MS } from "@/lib/whatsapp/reply-guard";
import { listChats, listMessages } from "./client";
import type { SendPulseChat, SendPulseMessage } from "./parse";

/** A chat is looked at again when it changed after the last check, less this margin for clocks and late arrivals. */
const OVERLAP_MS = 3 * 60_000;
/** Messages older than this are filed without an automatic reply, for example after an outage. */
const REPLY_MAX_AGE_MS = 12 * 60 * 60_000;
/** The greeting and away messages of the phone app follow an incoming message at once. Nobody types that fast. */
const PHONE_AUTOMATIC_MS = 10_000;
const AGENT_LOOKBACK_MS = 30 * 24 * 60 * 60_000;
const BUDGET_MS = 30_000;

/** Ids of the outgoing messages that the phone app sent by itself. Expects one chat, oldest first. */
export function phoneAutomaticIds(chat: SendPulseMessage[]): Set<string> {
  const ids = new Set<string>();
  let lastInbound: Date | null = null;
  for (const message of chat) {
    if (message.direction === "inbound") lastInbound = message.at;
    else if (message.source !== "api" && lastInbound && message.at.getTime() - lastInbound.getTime() <= PHONE_AUTOMATIC_MS) ids.add(message.id);
  }
  return ids;
}

/** True when the agent, not a machine, wrote in this chat in the month before the message, or in the given time. */
export function agentWroteBefore(chat: SendPulseMessage[], message: SendPulseMessage, automatic: Set<string>, foyerAutomatic: Set<string>, withinMs = AGENT_LOOKBACK_MS): boolean {
  return chat.some(
    (m) =>
      m.direction === "outbound" &&
      m.at < message.at &&
      message.at.getTime() - m.at.getTime() < withinMs &&
      !automatic.has(m.id) &&
      !foyerAutomatic.has(m.id),
  );
}

export type SendPulseSync = { ran: false; reason: "not_connected" | "off" } | { ran: true; chats: number; created: number; error: string | null };

export async function getSendPulseAccount(): Promise<WhatsAppAccount | null> {
  return (await db.query.whatsappAccounts.findFirst({ where: eq(whatsappAccounts.provider, "sendpulse"), orderBy: [asc(whatsappAccounts.connectedAt)] })) ?? null;
}

/** Points the row Foyer stored when it sent this message at SendPulse's copy. False when Foyer did not send it. */
async function adoptSent(phone: string, message: SendPulseMessage): Promise<boolean> {
  const [known] = await db
    .update(messages)
    .set({ status: message.status })
    .where(and(eq(messages.channel, "whatsapp"), eq(messages.externalId, message.id)))
    .returning({ id: messages.id });
  if (known) return true;
  const pending = await db.query.messages.findFirst({
    where: and(
      eq(messages.channel, "whatsapp"),
      eq(messages.direction, "outbound"),
      eq(messages.contactAddress, phone),
      eq(messages.bodyText, message.text),
      sql`${messages.externalId} like 'sendpulse-sent-%'`,
      gt(messages.sentAt, new Date(message.at.getTime() - 10 * 60_000)),
      lt(messages.sentAt, new Date(message.at.getTime() + 10 * 60_000)),
    ),
    orderBy: [asc(messages.sentAt)],
    columns: { id: true },
  });
  if (!pending) return false;
  await db.update(messages).set({ externalId: message.id, status: message.status }).where(eq(messages.id, pending.id));
  return true;
}

async function syncChat(account: WhatsAppAccount, apiKey: string, chat: SendPulseChat, settings: Settings): Promise<{ created: number; unreadable: string[] }> {
  const { messages: history, unreadable } = await listMessages(apiKey, chat.contactId);
  const automatic = phoneAutomaticIds(history);
  // Adopt first: whether the agent wrote before depends on knowing which messages were Foyer's.
  const adopted = new Set<string>();
  for (const message of history) {
    if (message.direction === "outbound" && message.at >= account.modeChangedAt && (await adoptSent(chat.phone, message))) adopted.add(message.id);
  }
  const foyerAutomatic = new Set(
    (
      await db
        .select({ externalId: messages.externalId })
        .from(messages)
        .where(and(eq(messages.channel, "whatsapp"), eq(messages.contactAddress, chat.phone), eq(messages.isAutoReply, true)))
        .orderBy(desc(messages.sentAt))
        .limit(200)
    ).flatMap((row) => (row.externalId ? [row.externalId] : [])),
  );
  let created = 0;
  for (const message of history) {
    if (message.at < account.modeChangedAt) continue;
    if (message.direction === "inbound") {
      const result = await ingestWhatsApp({
        waMessageId: message.id,
        waPhoneNumberId: account.phoneNumberId,
        fromWaId: phoneToWaId(chat.phone),
        profileName: chat.name,
        timestamp: message.at,
        type: message.type,
        text: message.text,
        media: null,
        settings,
        recent: Date.now() - message.at.getTime() < REPLY_MAX_AGE_MS,
        // A test phone has been written to already, and must still be answered.
        agentWroteBefore: account.mode === "live" && agentWroteBefore(history, message, automatic, foyerAutomatic),
        inConversation: agentWroteBefore(history, message, automatic, foyerAutomatic, REPLY_GAP_MS),
        prospects: account.prospects,
      });
      if (result.created) created += 1;
      continue;
    }
    // Foyer's own messages are stored when they are sent.
    if (adopted.has(message.id) || message.source === "api") continue;
    // Private chats that never involved Foyer stay out of it.
    if (!(await findClientByPhone(chat.phone)) && (await db.$count(messages, and(eq(messages.channel, "whatsapp"), eq(messages.contactAddress, chat.phone)))) === 0) continue;
    await ingestWhatsAppEcho({
      id: message.id,
      phoneNumberId: account.phoneNumberId,
      to: phoneToWaId(chat.phone),
      timestamp: message.at,
      type: message.type,
      text: message.text,
      media: null,
      isAutoReply: automatic.has(message.id),
      status: message.status,
    });
  }
  return { created, unreadable };
}

/** People whose message is still open in Foyer. Their chats are checked every time, to notice an answer from the phone. */
async function waitingPhones(now: Date): Promise<Set<string>> {
  const rows = await db
    .selectDistinct({ phone: messages.contactAddress })
    .from(messages)
    .where(and(eq(messages.channel, "whatsapp"), eq(messages.direction, "inbound"), isNull(messages.readAt), gt(messages.sentAt, new Date(now.getTime() - 24 * 60 * 60_000))))
    .limit(25);
  return new Set(rows.map((row) => row.phone));
}

/**
 * Brings new WhatsApp messages in from SendPulse and answers them by the automatic reply rules. Runs on the background
 * timer and when SendPulse's webhook says something happened. Everything is read through the API with Foyer's own key,
 * so nothing that arrives at the webhook address is ever trusted. Never throws.
 */
export async function syncSendPulse(now = new Date()): Promise<SendPulseSync> {
  let account: WhatsAppAccount | null = null;
  try {
    account = await getSendPulseAccount();
    if (!account) return { ran: false, reason: "not_connected" };
    if (account.mode === "off") return { ran: false, reason: "off" };
    const current = account;
    const apiKey = decryptSecret(current.accessTokenEnc);
    const [settings, { chats, unreadable }, waiting] = await Promise.all([getSettings(), listChats(apiKey, botIdOf(current.phoneNumberId)), waitingPhones(now)]);
    const since = Math.max(current.modeChangedAt.getTime(), current.syncedAt?.getTime() ?? 0) - OVERLAP_MS;
    const due = chats
      .filter((chat) => current.mode === "live" || current.testPhones.includes(chat.phone))
      .filter((chat) => chat.lastAt === null || chat.lastAt.getTime() >= since || waiting.has(chat.phone))
      .sort((a, b) => (a.lastAt?.getTime() ?? 0) - (b.lastAt?.getTime() ?? 0));

    let created = 0;
    let failure: string | null = null;
    const notes: string[] = unreadable > 0 ? [`${unreadable} chat${unreadable === 1 ? " hides its" : "s hide their"} phone number, so Foyer cannot file or answer ${unreadable === 1 ? "it" : "them"}. Answer on your phone.`] : [];
    for (const chat of due) {
      if (Date.now() - now.getTime() > BUDGET_MS) {
        failure = "There were too many chats to read in one go. Foyer carries on at the next check.";
        break;
      }
      try {
        const result = await syncChat(current, apiKey, chat, settings);
        created += result.created;
        if (result.unreadable.length > 0) notes.push(`Foyer could not read a message. Its fields: ${result.unreadable[0].slice(0, 400)}`);
      } catch (error) {
        console.error("[sendpulse] could not read a chat:", error);
        failure ??= error instanceof Error ? error.message : "A chat could not be read.";
      }
    }
    await db
      .update(whatsappAccounts)
      .set({ ...(failure ? { lastErrorAt: now } : { syncedAt: now, lastErrorAt: null }), lastError: failure ?? notes[0] ?? null })
      // A change of mode while this ran starts afresh.
      .where(and(eq(whatsappAccounts.id, current.id), eq(whatsappAccounts.mode, current.mode)));
    return { ran: true, chats: due.length, created, error: failure ?? notes[0] ?? null };
  } catch (error) {
    console.error("[sendpulse] sync failed:", error);
    const text = error instanceof Error ? error.message : "SendPulse could not be read.";
    if (account) await db.update(whatsappAccounts).set({ lastError: text, lastErrorAt: now }).where(eq(whatsappAccounts.id, account.id)).catch(() => undefined);
    return { ran: true, chats: 0, created: 0, error: text };
  }
}
