import { normalizeEmail } from "@/lib/email-address";
import { normalizePhone } from "@/lib/phone";
import { propertyLink } from "@/lib/messaging/property-mention";
import type { ParsedEmail } from "./types";

/** An enquiry about one of the agent's listings, as reported by a Property24 "Contact Request" email. */
export type Property24Enquiry = {
  name: string | null;
  email: string | null;
  /** E.164, so WhatsApp messages from the same person match the client. */
  phone: string | null;
  message: string | null;
  propertyAddress: string | null;
  webRef: string | null;
  price: string | null;
  /** The listing's summary line, such as "2 Bedroom Townhouse". */
  headline: string | null;
  /** The Property24 page of the listing, as linked at the end of the email. */
  listingUrl: string | null;
};

const LABELS = ["Address", "Web ref", "Enquiry by", "Contact Number", "Email Address", "Message"];

/** True for the notification emails Property24 sends on behalf of a person who enquired on a listing. */
export function isProperty24Enquiry(parsed: Pick<ParsedEmail, "from" | "subject">): boolean {
  const domain = parsed.from?.address.split("@")[1]?.toLowerCase() ?? "";
  if (domain !== "property24.com" && !domain.endsWith(".property24.com")) return false;
  return /contact request|enquiry/i.test(parsed.subject);
}

/** Value after a label such as "Enquiry by:", on the same line or the next, up to the next known label. */
function field(text: string, label: string): string | null {
  return rawField(text, label)?.replace(/\s+/g, " ").trim() || null;
}

/** As field(), but keeps the line breaks, so that only the first line can be taken. */
function rawField(text: string, label: string): string | null {
  const others = LABELS.filter((l) => l !== label).map((l) => l.replace(/\s+/g, "\\s+"));
  const pattern = new RegExp(
    `(?:^|\\n)\\s*${label.replace(/\s+/g, "\\s+")}\\s*:?[ \\t]*\\n?\\s*([\\s\\S]*?)(?=\\n\\s*(?:${others.join("|")})\\s*:?|$)`,
    "i",
  );
  const value = text.match(pattern)?.[1]?.trim();
  return value || null;
}

/** The first non-empty line of a field: Property24 follows the enquirer's name with a "Screen Tenant" button and link. */
function firstLine(value: string | null): string | null {
  const line = value?.split("\n").map((l) => l.trim()).find(Boolean);
  return line?.replace(/\s*\[https?:\/\/[^\]]*\]?.*$/i, "").replace(/\s+Screen Tenant\b.*$/i, "").trim() || null;
}

/**
 * Reads the enquirer's details from the body of a Property24 contact request.
 * Returns null when the email is not one, or when it holds neither an email address nor a phone number to reply to.
 */
export function parseProperty24Enquiry(parsed: Pick<ParsedEmail, "from" | "subject" | "text">): Property24Enquiry | null {
  if (!isProperty24Enquiry(parsed)) return null;
  const text = parsed.text.replace(/\r/g, "");

  const emailField = field(text, "Email Address");
  const email =
    normalizeEmail(emailField?.match(/[^\s<>()]+@[^\s<>()]+\.[^\s<>()]+/)?.[0]) ??
    normalizeEmail(text.match(/[^\s<>()]+@(?!(?:[\w-]+\.)*property24\.com)[^\s<>()]+\.[^\s<>()]+/i)?.[0]);

  const phoneField = field(text, "Contact Number");
  const phone = normalizePhone(phoneField?.match(/\+?\d[\d\s-]{7,}\d/)?.[0]);

  if (!email && !phone) return null;

  const price = text.match(/\bR[ \t]?\d{1,3}(?:[ \t,]\d{3})*\b/)?.[0] ?? null;
  const message = field(text, "Message")?.replace(/https?:\/\/\S+/g, "").trim() || null;
  const fromName = parsed.from?.name?.match(/on behalf of\s+'([^']+)'/i)?.[1]?.trim();

  return {
    name: firstLine(rawField(text, "Enquiry by")) ?? fromName ?? null,
    email,
    phone,
    message,
    propertyAddress: field(text, "Address"),
    webRef: firstLine(rawField(text, "Web ref")),
    price,
    headline: text.match(/^[ \t]*((?:\d+(?:\.\d)?[ \t]+Bed(?:room)?|Studio|Bachelor)[ \t]+[A-Za-z][A-Za-z \t/-]*?)[ \t]*$/im)?.[1]?.replace(/\s+/g, " ") ?? null,
    listingUrl: text.match(/https?:\/\/(?:www\.)?property24\.com\/(?:to-rent|for-sale)\/[^\s<>"')\]]+/i)?.[0]?.replace(/[.,;:]+$/, "") ?? null,
  };
}

/** The listing a stored Property24 enquiry email was about, for the {{property_link}} and {{property_address}} placeholders. */
export function propertyFromMessage(message: {
  channel: string;
  fromAddress: string | null;
  subject: string | null;
  bodyText: string | null;
}): { link: string | null; address: string | null } | null {
  if (message.channel === "whatsapp") {
    const found = propertyLink(message.bodyText);
    // A very long link is tracking codes, and could push a reply over the WhatsApp length limit.
    const link = found && found.length > 200 ? found.split(/[?#]/)[0].slice(0, 400) : found;
    return link ? { link, address: null } : null;
  }
  if (message.channel !== "email") return null;
  const enquiry = parseProperty24Enquiry({
    from: message.fromAddress ? { name: null, address: message.fromAddress } : null,
    subject: message.subject ?? "",
    text: message.bodyText ?? "",
  });
  return enquiry ? { link: enquiry.listingUrl, address: enquiry.propertyAddress } : null;
}

const PROPERTY_TYPE_WORDS: Array<[RegExp, string]> = [
  [/apartment|flat|studio|bachelor/i, "apartment"],
  [/townhouse|cluster/i, "townhouse"],
  [/duplex|simplex/i, "duplex"],
  [/house|cottage/i, "house"],
  [/farm|smallholding/i, "farm"],
  [/commercial|office|industrial/i, "commercial"],
];

function fromSlug(slug: string | undefined): string | null {
  if (!slug) return null;
  if (slug.toLowerCase() === "kwazulu-natal") return "KwaZulu-Natal";
  return decodeURIComponent(slug).split("-").filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join(" ");
}

/** True when the enquiry carries one of the client's own email addresses or phone numbers. */
export function isEnquiryFrom(
  enquiry: Pick<Property24Enquiry, "email" | "phone">,
  client: { email: string | null; alternateEmail: string | null; phone: string | null; alternatePhone: string | null },
): boolean {
  const emails = [client.email, client.alternateEmail].map((value) => normalizeEmail(value));
  const phones = [client.phone, client.alternatePhone].map((value) => normalizePhone(value));
  return (enquiry.email !== null && emails.includes(enquiry.email)) || (enquiry.phone !== null && phones.includes(enquiry.phone));
}

/** The listing's fields as a Foyer property, read from the enquiry and from the area names in its link. */
export function propertyValuesFromEnquiry(enquiry: Property24Enquiry) {
  const url = enquiry.listingUrl?.match(/property24\.com\/(to-rent|for-sale)\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)\/\d+\/\d+/i);
  const parts = enquiry.propertyAddress?.split(",").map((part) => part.trim()).filter(Boolean) ?? [];
  const suburb = parts.length > 1 ? parts[parts.length - 1] : fromSlug(url?.[2]);
  const address = (parts.length > 1 ? parts.slice(0, -1) : parts).join(", ") || null;
  const headline = enquiry.headline;
  const price = Number(enquiry.price?.replace(/\D/g, "")) || null;
  const title = headline ? (suburb ? `${headline} in ${suburb}` : headline) : (enquiry.propertyAddress ?? `Property24 listing ${enquiry.webRef ?? ""}`.trim());
  return {
    title: title.slice(0, 200),
    reference: enquiry.webRef,
    propertyType: PROPERTY_TYPE_WORDS.find(([pattern]) => headline && pattern.test(headline))?.[1] ?? "other",
    listingType: url?.[1].toLowerCase() === "for-sale" ? "sale" : "rental",
    price,
    address,
    suburb,
    city: fromSlug(url?.[3]),
    province: fromSlug(url?.[4]),
    bedrooms: headline ? (Number.parseInt(headline, 10) || null) : null,
    listingUrl: enquiry.listingUrl,
  };
}

const listingNumber = (value: string | null | undefined) => value?.match(/(\d{6,})(?=\D*$)/)?.[1] ?? null;

/**
 * True when a property in Foyer is the listing the enquiry was about, by web reference or listing link.
 * The address is not compared: units in one complex share it.
 */
export function isEnquiredProperty(enquiry: Pick<Property24Enquiry, "webRef" | "listingUrl">, property: { reference: string | null; listingUrl: string | null }): boolean {
  const listing = (url: string | null) => listingNumber(url?.split(/[?#]/)[0]);
  const wanted = [listingNumber(enquiry.webRef), listing(enquiry.listingUrl)].filter(Boolean);
  return [listingNumber(property.reference), listing(property.listingUrl)].some((number) => number !== null && wanted.includes(number));
}
