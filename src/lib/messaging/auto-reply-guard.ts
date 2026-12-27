import { and, desc, eq, gt } from "drizzle-orm";
import { db } from "@/lib/db";
import { autoReplyLog, messages } from "@/lib/db/schema";
import { parseProperty24Enquiry, type Property24Enquiry } from "@/lib/email/property24";

/** Identifies the listing a Property24 enquiry is about, so a second unit can be told apart from a duplicate email. */
export function listingKey(enquiry: Pick<Property24Enquiry, "webRef" | "listingUrl" | "propertyAddress">): string | null {
  const key = enquiry.webRef ?? enquiry.listingUrl ?? enquiry.propertyAddress;
  return key ? key.trim().toLowerCase() : null;
}

/**
 * True when this address has already had an automatic email reply about the same listing in the last 24
 * hours. A duplicate Property24 email for the same unit is answered once, while an enquiry about a
 * different unit still gets its own reply.
 */
export async function answeredRecently(address: string, key: string | null, now = new Date()): Promise<boolean> {
  if (!key) return false;
  const since = new Date(now.getTime() - 24 * 60 * 60_000);
  const recent = await db
    .select({ fromAddress: messages.fromAddress, subject: messages.subject, bodyText: messages.bodyText, channel: messages.channel })
    .from(autoReplyLog)
    .innerJoin(messages, eq(messages.id, autoReplyLog.inboundMessageId))
    .where(and(eq(autoReplyLog.channel, "email"), eq(autoReplyLog.contactAddress, address), gt(autoReplyLog.sentAt, since)))
    .orderBy(desc(autoReplyLog.sentAt))
    .limit(20);
  return recent.some((row) => {
    const earlier = parseProperty24Enquiry({
      from: row.fromAddress ? { name: null, address: row.fromAddress } : null,
      subject: row.subject ?? "",
      text: row.bodyText ?? "",
    });
    return earlier ? listingKey(earlier) === key : false;
  });
}
