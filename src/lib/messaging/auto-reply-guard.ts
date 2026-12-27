import { and, eq, gt } from "drizzle-orm";
import { db } from "@/lib/db";
import { autoReplyLog } from "@/lib/db/schema";

/**
 * Switched off for now at Louis's request: people often enquire about different units on the same day, and each
 * enquiry should get its reply. Set to true to answer a Property24 enquirer at most once every 24 hours again.
 */
export const ONCE_A_DAY_LIMIT_ENABLED = false;

/**
 * True when this address has already had an automatic email reply in the last 24 hours. A Property24
 * enquiry is answered once per person per day, even if Property24 sends more than one email for it or
 * the person enquires about several units.
 */
export async function answeredRecently(address: string, now = new Date()): Promise<boolean> {
  if (!ONCE_A_DAY_LIMIT_ENABLED) return false;
  const since = new Date(now.getTime() - 24 * 60 * 60_000);
  const recent = await db.query.autoReplyLog.findFirst({
    columns: { id: true },
    where: and(eq(autoReplyLog.channel, "email"), eq(autoReplyLog.contactAddress, address), gt(autoReplyLog.sentAt, since)),
  });
  return Boolean(recent);
}
