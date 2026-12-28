import { isEnquiredProperty, isEnquiryFrom, parseProperty24Enquiry, propertyValuesFromEnquiry } from "@/lib/email/property24";
import type { Client, Message } from "@/lib/db/schema";
import { listingKey } from "./auto-reply-guard";

type ListedProperty = { id: string; reference: string | null; listingUrl: string | null };

/** The distinct listings in a client's Property24 enquiries, latest first, leaving out the ones already linked to the client. */
export function enquiredListings(
  messages: Array<Pick<Message, "id" | "channel" | "direction" | "fromAddress" | "subject" | "bodyText" | "sentAt" | "clientId">>,
  client: Pick<Client, "id" | "email" | "alternateEmail" | "phone" | "alternatePhone">,
  properties: ListedProperty[],
  linkedIds: string[],
) {
  const seen = new Set<string>();
  const result = [];
  for (const message of [...messages].sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime())) {
    if (message.channel !== "email" || message.direction !== "inbound") continue;
    const enquiry = parseProperty24Enquiry({
      from: message.fromAddress ? { name: null, address: message.fromAddress } : null,
      subject: message.subject ?? "",
      text: message.bodyText ?? "",
    });
    if (enquiry && message.clientId !== client.id && !isEnquiryFrom(enquiry, client)) continue;
    const key = enquiry && listingKey(enquiry);
    if (!enquiry || !key || seen.has(key)) continue;
    seen.add(key);
    const property = properties.find((item) => isEnquiredProperty(enquiry, item));
    if (property && linkedIds.includes(property.id)) continue;
    result.push({ messageId: message.id, sentAt: message.sentAt, address: enquiry.propertyAddress, values: propertyValuesFromEnquiry(enquiry), known: Boolean(property) });
  }
  return result;
}
