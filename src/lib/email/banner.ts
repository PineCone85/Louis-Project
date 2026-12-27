import { env } from "@/lib/env";
import { escapeHtml } from "./html";

/** Legal disclaimer added below the banner on automatic replies. */
export const EMAIL_DISCLAIMER =
  "Disclaimer: The content of the email and/or attachments must be treated with confidentiality and only in accordance with the purpose of which it is intended for. The receiver of this email acknowledges the fact that this information may not be shared with third parties and Rize Property Professionals t/a van Wyk en Steyn CC will not accept accountability or legal liability based on this document and attachments due to non-compliance of the Protection of Personal Information Act (POPI), Act 4 of 2013. If you received this email in error, please destroy it immediately.";

/** The banner image lives in public/email and is served without a login (see proxy.ts). */
export const EMAIL_BANNER_PATH = "/email/rize-banner.jpg";

/** Adds the banner and disclaimer below the formatted version of an automatic reply. */
export function withBannerHtml(html: string): string {
  const banner = `<div style="margin-top:16px"><img src="${env.appUrl}${EMAIL_BANNER_PATH}" width="600" alt="Rize Property Professionals" style="display:block;width:100%;max-width:600px;height:auto;border:0"></div>`;
  const disclaimer = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:10px;line-height:1.4;color:#666;max-width:600px;margin-top:8px">${escapeHtml(EMAIL_DISCLAIMER)}</div>`;
  return html + banner + disclaimer;
}

/** Adds the disclaimer below the plain-text version of an automatic reply. */
export function withDisclaimerText(text: string): string {
  return `${text}\n\n${EMAIL_DISCLAIMER}`;
}
