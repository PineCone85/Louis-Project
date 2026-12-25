import { and, eq, gt } from "drizzle-orm";
import { db } from "@/lib/db";
import { autoReplyLog } from "@/lib/db/schema";

/**
 * True when this address has already had an automatic email reply in the last 24 hours. A Property24
 * enquiry is answered once per person per day, even if Property24 sends more than one email for it or
 * the person enquires about several units.
 */
export async function answeredRecently(address: string, now = new Date()): Promise<boolean> {
  const since = new Date(now.getTime() - 24 * 60 * 60_000);
  const recent = await db.query.autoReplyLog.findFirst({
    columns: { id: true },
    where: and(eq(autoReplyLog.channel, "email"), eq(autoReplyLog.contactAddress, address), gt(autoReplyLog.sentAt, since)),
  });
  return Boolean(recent);
}
