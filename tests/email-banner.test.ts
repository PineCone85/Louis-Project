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
