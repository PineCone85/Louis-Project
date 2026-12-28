import { propertyValuesFromEnquiry, type Property24Enquiry } from "@/lib/email/property24";
import { formatCurrency } from "@/lib/format";
import { requiredBedrooms } from "@/lib/workflows/matching";
import type { Client, Property } from "@/lib/db/schema";

/** A new rental may cost this much more than the one the person enquired about. */
export const RENT_TOLERANCE = 0.1;

export type PastEnquiry = { enquiry: Property24Enquiry; sentAt: Date };

type MatchClient = Pick<Client, "budgetMax" | "preferredAreas" | "requirements">;
type MatchProperty = Pick<Property, "listingType" | "status" | "price" | "suburb" | "city" | "address" | "bedrooms" | "propertyType">;

export type RentalMatch = {
  /** The enquiry the match is based on, or null when it is based only on the client's own requirements. */
  past: PastEnquiry | null;
  reasons: string[];
  /** Things the agent should check before writing to the person. */
  cautions: string[];
};

/** Lower-case words without punctuation or a township extension: "Equestria Ext 31" and "equestria" are one area. */
function plainArea(value: string | null | undefined): string {
  return (value ?? "")
    .toLowerCase()
    .replace(/\b(ext|extension)\.?\s*\d+\b/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function inArea(property: MatchProperty, wanted: string, allowCity: boolean): boolean {
  const area = plainArea(wanted);
  if (!area) return false;
  if (allowCity && plainArea(property.city) === area) return true;
  // The suburb is compared whole, so Lynnwood is not Lynnwood Ridge. Without one, look for the area in the address.
  if (plainArea(property.suburb)) return plainArea(property.suburb) === area;
  return ` ${plainArea(property.address)} `.includes(` ${area} `);
}

/** What still has to be filled in on a rental before it can be matched. */
export function missingForMatching(property: Pick<Property, "price" | "suburb" | "address">): string[] {
  return [property.price ? null : "price", property.suburb || property.address ? null : "suburb"].filter((v): v is string => v !== null);
}

export function isAvailableRental(property: Pick<Property, "listingType" | "status">): boolean {
  return property.listingType === "rental" && property.status === "available";
}

/**
 * Whether a rental fits what someone was looking for: the same area, at most 10% more rent, and at least as many
 * bedrooms. The wishes come from one of their enquiries, but a budget, preferred areas or bedrooms the agent
 * filled in on the client count instead. Area and rent must be known; unknown bedrooms only raise a caution.
 */
export function matchRental(property: MatchProperty, client: MatchClient, past: PastEnquiry | null, currency = "ZAR"): Omit<RentalMatch, "past"> | null {
  if (!isAvailableRental(property) || !property.price) return null;
  const listing = past ? propertyValuesFromEnquiry(past.enquiry) : null;
  if (listing && listing.listingType !== "rental") return null;
  if (listing && (listing.propertyType === "commercial") !== (property.propertyType === "commercial")) return null;

  const reasons: string[] = [];
  const cautions: string[] = [];

  const preferred = (client.preferredAreas ?? "").split(/[,;/\n]+/).map((area) => area.trim()).filter(Boolean);
  // The area in the listing's link is the most reliable; the address line may end in the city.
  const fromLink = past ? propertyValuesFromEnquiry({ ...past.enquiry, propertyAddress: null }).suburb : null;
  const wantedAreas = preferred.length > 0 ? preferred : [fromLink ?? listing?.suburb].filter((area): area is string => Boolean(area));
  const area = wantedAreas.find((wanted) => inArea(property, wanted, preferred.length > 0));
  if (!area) return null;
  reasons.push(preferred.length > 0 ? `preferred area ${area}` : `same area (${area})`);

  if (client.budgetMax) {
    if (property.price > client.budgetMax) return null;
    reasons.push(`within their budget of ${formatCurrency(client.budgetMax, currency)}`);
  } else {
    if (!listing?.price || property.price > listing.price * (1 + RENT_TOLERANCE)) return null;
    reasons.push(`rent ${formatCurrency(property.price, currency)}, they asked about ${formatCurrency(listing.price, currency)}`);
  }

  const wantedBedrooms = requiredBedrooms(client.requirements) ?? listing?.bedrooms ?? null;
  if (wantedBedrooms !== null && property.bedrooms !== null) {
    if (property.bedrooms < wantedBedrooms) return null;
    reasons.push(property.bedrooms === wantedBedrooms ? `${wantedBedrooms} bedroom${wantedBedrooms === 1 ? "" : "s"}` : `${property.bedrooms} bedrooms, they asked about ${wantedBedrooms}`);
  } else {
    cautions.push(property.bedrooms === null ? "This property has no bedrooms filled in, so they were not compared." : "It is not known how many bedrooms they wanted.");
  }

  const address = plainArea(property.address);
  if (address && listing?.address && plainArea(listing.address) === address) {
    cautions.push("This has the same address as the property they enquired about. Make sure it is not the same unit.");
  }
  return { reasons, cautions };
}

/** The first match among someone's enquiries, latest first, or on their own requirements when they have no enquiry. */
export function bestRentalMatch(property: MatchProperty, client: MatchClient, enquiries: PastEnquiry[], currency?: string): RentalMatch | null {
  const sorted: Array<PastEnquiry | null> = [...enquiries].sort((a, b) => b.sentAt.getTime() - a.sentAt.getTime());
  for (const past of sorted.length > 0 ? sorted : [null]) {
    const match = matchRental(property, client, past, currency);
    if (match) return { past, ...match };
  }
  return null;
}

const TYPE_WORDS: Record<string, string> = { apartment: "apartment", house: "house", townhouse: "townhouse", duplex: "duplex" };

/** The email that offers the property. The signature is added on the Drafts page. */
export function suggestionEmail(
  property: Pick<Property, "bedrooms" | "bathrooms" | "propertyType" | "suburb" | "price" | "listingUrl">,
  client: Pick<Client, "firstName">,
  past: PastEnquiry | null,
  currency: string,
): { subject: string; body: string } {
  const what = [property.bedrooms ? `${property.bedrooms} bedroom` : null, TYPE_WORDS[property.propertyType] ?? "property"].filter(Boolean).join(" ");
  const place = property.suburb ? ` in ${property.suburb}` : "";
  const earlier = past?.enquiry.propertyAddress ?? null;
  const body = [
    `Hi ${client.firstName.trim() || "there"},`,
    `${earlier ? `You previously enquired about ${earlier}.` : "You were looking for a place to rent."} I now have another property available that may suit you:`,
    [
      `${what[0].toUpperCase()}${what.slice(1)}${place}`,
      property.price ? `Rent: ${formatCurrency(property.price, currency)} per month` : null,
      property.bathrooms ? `Bathrooms: ${property.bathrooms}` : null,
      property.listingUrl,
    ]
      .filter(Boolean)
      .join("\n"),
    "Would you like to view it? Reply to this email and we can arrange a time.",
    "If you don't want to hear about other properties, reply STOP.",
  ].join("\n\n");
  return { subject: `Another property to rent${place}`, body };
}

/** True when an email reply says nothing but STOP (or unsubscribe) on its first line. */
export function isStopReply(text: string | null | undefined): boolean {
  const first = (text ?? "").split("\n").map((line) => line.trim()).find(Boolean) ?? "";
  return /^["'“”*]*(please\s+)?(stop|unsubscribe|opt[\s-]?out)(\s+please)?["'“”*.!,]*$/i.test(first);
}
