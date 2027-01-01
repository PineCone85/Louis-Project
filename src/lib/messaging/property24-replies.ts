import { and, eq, gt, lt, ne, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { clients, messages } from "@/lib/db/schema";
import { evaluateAutoReply } from "@/lib/auto-reply/engine";
import { answeredRecently, listingKey } from "./auto-reply-guard";
import { parseProperty24Enquiry } from "@/lib/email/property24";
import { getSettings } from "@/lib/queries/settings";

/** How long a Property24 enquiry waits for a WhatsApp message from the same person before it is answered by email. */
export const PROPERTY24_WHATSAPP_WAIT_MS = 5 * 60_000;
/** WhatsApp messages sent this long before the enquiry email count too (the enquirer may message first). */
const WHATSAPP_LOOKBACK_MS = 60 * 60_000;
/** Enquiries older than this are never answered automatically. */
const MAX_AGE_MS = 24 * 60 * 60_000;

/**
 * Answers Property24 enquiries that were held back at intake. WhatsApp is preferred: if the enquirer has
 * also written on WhatsApp and was answered there, no email goes out. Otherwise,
 * once the wait has passed, the email automatic reply is sent. Called from the scheduled and manual syncs.
 */
export async function processPendingProperty24Replies(now = new Date()): Promise<{ viaEmail: number; viaWhatsApp: number }> {
  const pending = await db.query.messages.findMany({
    where: and(
      eq(messages.channel, "email"),
      eq(messages.direction, "inbound"),
      eq(messages.autoReplyPending, true),
      lt(messages.createdAt, new Date(now.getTime() - PROPERTY24_WHATSAPP_WAIT_MS)),
    ),
    limit: 50,
  });
  if (pending.length === 0) return { viaEmail: 0, viaWhatsApp: 0 };

  const settings = await getSettings();
  let viaEmail = 0;
  let viaWhatsApp = 0;

  for (const message of pending) {
    // Claim the message first, so overlapping syncs never reply twice.
    const [claimed] = await db
      .update(messages)
      .set({ autoReplyPending: false })
      .where(and(eq(messages.id, message.id), eq(messages.autoReplyPending, true)))
      .returning({ id: messages.id });
    if (!claimed) continue;

    const client = message.clientId ? ((await db.query.clients.findFirst({ where: eq(clients.id, message.clientId) })) ?? null) : null;
    const phones = [client?.phone, client?.alternatePhone].filter((p): p is string => Boolean(p));

    // Writing there is not enough: the email only stays away when they were also answered there.
    let answeredOnWhatsApp = false;
    for (const phone of phones) {
      const recent = await db
        .selectDistinct({ direction: messages.direction })
        .from(messages)
        .where(and(eq(messages.channel, "whatsapp"), eq(messages.contactAddress, phone), ne(messages.status, "failed"), gt(messages.sentAt, new Date(message.sentAt.getTime() - WHATSAPP_LOOKBACK_MS))));
      if (recent.length === 2) answeredOnWhatsApp = true;
    }
    if (answeredOnWhatsApp) {
      viaWhatsApp += 1;
      continue;
    }

    if (now.getTime() - message.sentAt.getTime() > MAX_AGE_MS) continue;
    const enquiry = parseProperty24Enquiry({
      from: message.fromAddress ? { name: null, address: message.fromAddress } : null,
      subject: message.subject ?? "",
      text: message.bodyText ?? "",
    });
    if (await answeredRecently(message.contactAddress, enquiry ? listingKey(enquiry) : null, now)) continue;

    const [prior] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(messages)
      .where(and(eq(messages.channel, "email"), eq(messages.contactAddress, message.contactAddress), ne(messages.id, message.id), lt(messages.sentAt, message.sentAt)));
    // A client created from this very enquiry is still a new enquiry for "unknown contact" rules.
    const createdFromThis = client !== null && client.createdAt.getTime() >= message.createdAt.getTime() - 60_000;
    await evaluateAutoReply({
      channel: "email",
      message,
      client: createdFromThis ? null : client,
      isNewContact: (prior?.count ?? 0) === 0,
      settings,
      safeToReply: true,
      skipCooldown: true,
    });
    viaEmail += 1;
  }
  return { viaEmail, viaWhatsApp };
}
