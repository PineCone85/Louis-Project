import { describe, expect, it } from "vitest";
import { bestRentalMatch, isStopReply, suggestionEmail } from "@/lib/messaging/rental-match";
import { parseProperty24Enquiry } from "@/lib/email/property24";

const enquiry = (suburb = "Wapadrand", rent = "11 500", headline = "2 Bedroom Townhouse", kind = "to-rent") => ({
  sentAt: new Date("2026-12-04T10:00:00Z"),
  enquiry: parseProperty24Enquiry({
    from: { name: null, address: "no-reply@property24.com" },
    subject: "Property24 P24-100000000 Contact Request",
    text: `R ${rent}\n${headline}\n${suburb}\nAddress:\n5 Example Road, ${suburb}\nWeb ref:\nP24-100000000\nEnquiry by:\nTest Tenant\nEmail Address:\ntest.tenant@example.com\nMessage:\nHi\nhttps://www.property24.com/${kind}/${suburb.toLowerCase().replace(/ /g, "-")}/pretoria/gauteng/127/100000000`,
  })!,
});
const property = { listingType: "rental", status: "available", price: 12000, suburb: "Wapadrand", city: "Pretoria", address: "9 Other Street", bedrooms: 2, propertyType: "apartment" };
const client = { budgetMax: null, preferredAreas: null, requirements: null };
const fits = (p: Partial<typeof property> | { bedrooms: null }, c: Partial<Record<keyof typeof client, unknown>> = {}, e = [enquiry()]) =>
  bestRentalMatch({ ...property, ...p }, { ...client, ...c } as typeof client, e) !== null;

describe("matching a rental to someone who did not rent", () => {
  it("needs the same area, at most 10% more rent and enough bedrooms", () => {
    expect(fits({})).toBe(true);
    expect(fits({ price: 12650 })).toBe(true);
    expect(fits({ price: 12700 })).toBe(false);
    expect(fits({ price: 8000 })).toBe(true);
    expect(fits({ bedrooms: 1 })).toBe(false);
    expect(fits({ bedrooms: 3 })).toBe(true);
    expect(fits({ suburb: "Equestria" })).toBe(false);
    expect(fits({ suburb: "wapadrand ext 4" })).toBe(true);
    expect(fits({ suburb: "Lynnwood Ridge" }, {}, [enquiry("Lynnwood")])).toBe(false);
  });

  it("only offers available rentals with a price, to people who wanted to rent", () => {
    expect(fits({ status: "rented" })).toBe(false);
    expect(fits({ listingType: "sale" })).toBe(false);
    expect(fits({ price: null as unknown as number })).toBe(false);
    expect(fits({}, {}, [enquiry("Wapadrand", "11 500", "2 Bedroom Townhouse", "for-sale")])).toBe(false);
    expect(fits({}, {}, [])).toBe(false);
  });

  it("finds the area in the address when the suburb is empty", () => {
    expect(fits({ suburb: "", address: "9 Other Street, Wapadrand" })).toBe(true);
  });

  it("lets what the agent filled in on the client win over the enquiry", () => {
    expect(fits({}, { budgetMax: 11800 })).toBe(false);
    expect(fits({ price: 15000 }, { budgetMax: 15000 })).toBe(true);
    expect(fits({ suburb: "Equestria" }, { preferredAreas: "Equestria, Faerie Glen" })).toBe(true);
    expect(fits({}, { requirements: "3 bedrooms" })).toBe(false);
  });

  it("warns when bedrooms are unknown or the address is the one they asked about", () => {
    const match = bestRentalMatch({ ...property, bedrooms: null, address: "5 Example Road" }, client, [enquiry()]);
    expect(match?.cautions).toHaveLength(2);
  });

  it("writes an email that names both properties and offers a way out", () => {
    const { subject, body } = suggestionEmail({ ...property, bathrooms: null, listingUrl: "https://example.com/1" }, { firstName: "Test" }, enquiry(), "ZAR");
    expect(subject).toBe("Another property to rent in Wapadrand");
    expect(body).toContain("5 Example Road, Wapadrand");
    expect(body).toContain("2 bedroom apartment in Wapadrand");
    expect(body).toContain("https://example.com/1");
    expect(body).toContain("reply STOP");
  });

  it("recognises STOP only when it stands alone", () => {
    expect(isStopReply("STOP\n\nOn Mon, someone wrote:\n> Hi")).toBe(true);
    expect(isStopReply("\n Stop please.\n")).toBe(true);
    expect(isStopReply("Stop by tomorrow at 3?")).toBe(false);
    expect(isStopReply("Yes please\n> reply STOP")).toBe(false);
  });
});
