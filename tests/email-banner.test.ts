import { describe, expect, it } from "vitest";
import { EMAIL_BANNER_PATH, EMAIL_DISCLAIMER, withBannerHtml, withDisclaimerText } from "@/lib/email/banner";
import { existsSync } from "node:fs";

describe("automatic reply banner", () => {
  it("adds the banner and disclaimer below the message", () => {
    const html = withBannerHtml("<p>Hello</p>");
    expect(html.startsWith("<p>Hello</p>")).toBe(true);
    expect(html).toContain(EMAIL_BANNER_PATH);
    expect(html.indexOf("<img")).toBeLessThan(html.indexOf("Confidentiality notice:"));
  });
  it("adds the disclaimer to the plain-text version", () => {
    expect(withDisclaimerText("Hello")).toBe(`Hello\n\n${EMAIL_DISCLAIMER}`);
  });
  it("ships the banner image", () => {
    expect(existsSync(`public${EMAIL_BANNER_PATH}`)).toBe(true);
  });
});

describe("inline banner", () => {
  it("travels inside the email and matches the published image", async () => {
    const { readFileSync } = await import("node:fs");
    const { simpleParser } = await import("mailparser");
    const { buildMimeMessage } = await import("@/lib/gmail/mime");
    const { BANNER_INLINE_IMAGE, withBannerHtml, withDisclaimerText } = await import("@/lib/email/banner");
    const raw = buildMimeMessage({
      from: { name: "Louis", address: "louis@example.test" },
      to: [{ name: null, address: "tenant@example.test" }],
      subject: "Hello",
      text: withDisclaimerText("Hi"),
      html: withBannerHtml("<p>Hi</p>", true),
      inlineImages: [BANNER_INLINE_IMAGE],
      messageId: "<x@example.test>",
      date: new Date(),
    });
    const parsed = await simpleParser(raw);
    expect(raw).toContain("Content-ID: <rize-banner@foyer>");
    // The parser swaps a resolvable cid: reference for the image itself, which proves the link points at the attached part.
    expect(parsed.html).toContain("data:image/jpeg;base64");
    const image = parsed.attachments.find((a) => a.contentId === "<rize-banner@foyer>");
    expect(image?.contentDisposition).toBe("inline");
    expect(image?.related).toBe(true);
    expect(image?.content.equals(readFileSync("public/email/rize-banner.jpg"))).toBe(true);
    expect(parsed.text).toContain("Confidentiality notice");
  });
  it("keeps the old structure when there is no image", async () => {
    const { simpleParser } = await import("mailparser");
    const { buildMimeMessage } = await import("@/lib/gmail/mime");
    const parsed = await simpleParser(
      buildMimeMessage({ from: { name: null, address: "a@example.test" }, to: [{ name: null, address: "b@example.test" }], subject: "s", text: "t" }),
    );
    expect(parsed.attachments).toHaveLength(0);
    expect(parsed.text?.trim()).toBe("t");
  });
});
