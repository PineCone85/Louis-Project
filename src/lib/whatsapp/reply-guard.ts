import { and, eq, gt, lte } from "drizzle-orm";
import { db } from "@/lib/db";
import { messages, whatsappReplyClaims } from "@/lib/db/schema";

/** People send several short messages in a row, so they get at most one automatic reply in this time. */
export const REPLY_GAP_MS = 12 * 60 * 60_000;
/** A test phone can try again almost at once. */
export const TEST_REPLY_GAP_MS = 20_000;

/** Reserves the one automatic reply this person may get now. False when another message already took it. */
export async function claimWhatsAppReply(phone: string, gapMs: number, now = new Date()): Promise<boolean> {
  const [row] = await db
    .insert(whatsappReplyClaims)
    .values({ phone, claimedAt: now })
    .onConflictDoUpdate({ target: whatsappReplyClaims.phone, set: { claimedAt: now }, setWhere: lte(whatsappReplyClaims.claimedAt, new Date(now.getTime() - gapMs)) })
    .returning();
  return Boolean(row);
}

export async function releaseWhatsAppReply(phone: string): Promise<void> {
  await db.delete(whatsappReplyClaims).where(eq(whatsappReplyClaims.phone, phone));
}

/** True when the agent personally wrote to this person in the last 12 hours, from the phone or from Foyer. */
export async function agentWroteRecently(phone: string, now = new Date()): Promise<boolean> {
  const row = await db.query.messages.findFirst({
    where: and(
      eq(messages.channel, "whatsapp"),
      eq(messages.contactAddress, phone),
      eq(messages.direction, "outbound"),
      eq(messages.isAutoReply, false),
      gt(messages.sentAt, new Date(now.getTime() - REPLY_GAP_MS)),
    ),
    columns: { id: true },
  });
  return Boolean(row);
}
