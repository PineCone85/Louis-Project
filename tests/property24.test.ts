import { describe, expect, it } from "vitest";
import { isProperty24Enquiry, parseProperty24Enquiry } from "@/lib/email/property24";

const from = { name: "Property24 on behalf of 'Test Tenant '", address: "no-reply@property24.com" };

// Fictional details, laid out as in a Property24 contact request.
const body = `This is a record of a listing enquiry you received via the WhatsApp contact form.
R 11 500
2 Bedroom Townhouse
Wapadrand
Rize Property Professionals
Address:
5 Example Road, Wapadrand
Web ref:
P24-100000000
Enquiry by:
Test Tenant
Contact
Number:
082 000 0000 ( WhatsApp Test Tenant )
Email
Address:
test.tenant@example.com
Message:
Hi Louis, I'm interested in this property, please contact me.
https://www.property24.com/to-rent/wapadrand/pretoria/gauteng/127/100000000`;

describe("Property24 enquiries", () => {
  it("recognises Property24 contact requests only", () => {
    expect(isProperty24Enquiry({ from, subject: "Property24 P24-100000000 Contact Request" })).toBe(true);
    expect(isProperty24Enquiry({ from: { name: null, address: "no-reply@example.com" }, subject: "Contact Request" })).toBe(false);
    expect(isProperty24Enquiry({ from, subject: "Your monthly newsletter" })).toBe(false);
  });

  it("reads the enquirer and the listing from the body", () => {
    const e = parseProperty24Enquiry({ from, subject: "Property24 P24-100000000 Contact Request", text: body });
    expect(e).toMatchObject({
      name: "Test Tenant",
      email: "test.tenant@example.com",
      phone: "+27820000000",
      propertyAddress: "5 Example Road, Wapadrand",
      webRef: "P24-100000000",
      price: "R 11 500",
      listingUrl: "https://www.property24.com/to-rent/wapadrand/pretoria/gauteng/127/100000000",
      message: "Hi Louis, I'm interested in this property, please contact me.",
    });
  });

  it("falls back to the 'on behalf of' name and any non-Property24 address", () => {
    const e = parseProperty24Enquiry({ from, subject: "Contact Request", text: "Reach me on someone@example.org please" });
    expect(e).toMatchObject({ name: "Test Tenant", email: "someone@example.org", phone: null });
  });

  it("returns null when there is nobody to reply to", () => {
    expect(parseProperty24Enquiry({ from, subject: "Contact Request", text: "Enquiry by: Nobody" })).toBeNull();
  });
});

describe("Property24 template placeholders", () => {
  it("fills the listing link and address from the stored enquiry email", async () => {
    const { renderTemplate } = await import("@/lib/auto-reply/render");
    const e = parseProperty24Enquiry({ from, subject: "Property24 P24-100000000 Contact Request", text: body });
    const out = renderTemplate("Hi {{first_name}}, see {{property_link}} ({{property_address}})", {
      client: null,
      contactName: "Test Tenant",
      settings: { agentName: "", agencyName: "", agentPhone: "" },
      property: { link: e!.listingUrl, address: e!.propertyAddress },
    });
    expect(out).toBe("Hi Test, see https://www.property24.com/to-rent/wapadrand/pretoria/gauteng/127/100000000 (5 Example Road, Wapadrand)");
  });
});

describe("formatPhoneLocal", () => {
  it("shows South African numbers without the +27 prefix", async () => {
    const { formatPhoneLocal } = await import("@/lib/phone");
    expect(formatPhoneLocal("+27764022877")).toBe("076 402 2877");
    expect(formatPhoneLocal("")).toBe("");
  });
});

describe("Property24 enquirer name", () => {
  it("ignores the Screen Tenant button and link after the name", () => {
    const text = `Address:
5 Example Road, Wapadrand
Web ref:
P24-100000000
Enquiry by:
Test Tenant
Screen Tenant [https://rentalzone.property24.com/landlord?utm_source=rental_lead_email&utm_medium=email]
Contact Number:
082 000 0000 ( WhatsApp Test Tenant )
Email Address:
test.tenant@example.com
Message:
Hi Louis, I'm interested.`;
    const e = parseProperty24Enquiry({ from, subject: "Property24 P24-100000000 Contact Request", text });
    expect(e?.name).toBe("Test Tenant");
    expect(e?.webRef).toBe("P24-100000000");
    expect(e?.email).toBe("test.tenant@example.com");
  });
  it("copes with the button on the same line as the name", () => {
    const text = `Enquiry by: Test Tenant Screen Tenant [https://x.test/a]\nContact Number: 082 000 0000\nEmail Address: test.tenant@example.com`;
    expect(parseProperty24Enquiry({ from, subject: "Property24 P24-1 Contact Request", text })?.name).toBe("Test Tenant");
  });
});

describe("adding a property from an enquiry", () => {
  const subject = "Property24 P24-100000000 Contact Request";
  const enquiry = parseProperty24Enquiry({ from, subject, text: body })!;

  it("reads the property's fields from the email", async () => {
    const { propertyValuesFromEnquiry } = await import("@/lib/email/property24");
    expect(propertyValuesFromEnquiry(enquiry)).toEqual({
      title: "2 Bedroom Townhouse in Wapadrand",
      reference: "P24-100000000",
      propertyType: "townhouse",
      listingType: "rental",
      price: 11500,
      address: "5 Example Road",
      suburb: "Wapadrand",
      city: "Pretoria",
      province: "Gauteng",
      bedrooms: 2,
      listingUrl: "https://www.property24.com/to-rent/wapadrand/pretoria/gauteng/127/100000000",
    });
  });

  it("still names the property when the summary line and link are missing", async () => {
    const { propertyValuesFromEnquiry } = await import("@/lib/email/property24");
    expect(propertyValuesFromEnquiry({ ...enquiry, headline: null, listingUrl: null, price: null })).toMatchObject({ title: "5 Example Road, Wapadrand", listingType: "rental", propertyType: "other", price: null, city: null });
  });

  it("recognises a property already in Foyer by reference or link, not by another number", async () => {
    const { isEnquiredProperty } = await import("@/lib/email/property24");
    expect(isEnquiredProperty(enquiry, { reference: "100000000", listingUrl: null })).toBe(true);
    expect(isEnquiredProperty(enquiry, { reference: null, listingUrl: `${enquiry.listingUrl}?utm=1` })).toBe(true);
    expect(isEnquiredProperty(enquiry, { reference: "P24-100000001", listingUrl: null })).toBe(false);
    expect(isEnquiredProperty(enquiry, { reference: null, listingUrl: null })).toBe(false);
  });

  it("matches an enquiry to a client by email address or phone number", async () => {
    const { isEnquiryFrom } = await import("@/lib/email/property24");
    const nobody = { email: null, alternateEmail: null, phone: null, alternatePhone: null };
    expect(isEnquiryFrom(enquiry, { ...nobody, alternateEmail: "Test.Tenant@example.com" })).toBe(true);
    expect(isEnquiryFrom(enquiry, { ...nobody, phone: "082 000 0000" })).toBe(true);
    expect(isEnquiryFrom(enquiry, { ...nobody, email: "someone@example.com" })).toBe(false);
    expect(isEnquiryFrom({ email: null, phone: null }, nobody)).toBe(false);
  });
});
