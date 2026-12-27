import { env } from "@/lib/env";
import { BANNER_JPEG_BASE64 } from "./banner-data";
import { escapeHtml } from "./html";

/** Legal disclaimer added below the banner on automatic replies. */
export const EMAIL_DISCLAIMER =
  "Confidentiality notice: This email and any attachments are confidential and intended only for the person or company it is addressed to. If you received it in error, please notify the sender and delete it immediately. The recipient must treat its contents with confidentiality, use them only for the purpose for which they were sent, and not share them with third parties. Any personal information in this email must be handled in accordance with the Protection of Personal Information Act 4 of 2013 (POPIA). Rize Property Professionals t/a van Wyk en Steyn CC accepts no accountability or legal liability arising from non-compliance with POPIA.";

/** The banner image lives in public/email and is served without a login (see proxy.ts). */
export const EMAIL_BANNER_PATH = "/email/rize-banner.jpg";

/** The banner as an inline image part, for mail sent through Gmail or a mail server, so it shows without "load images". */
export const BANNER_CID = "rize-banner@foyer";
export const BANNER_INLINE_IMAGE = { cid: BANNER_CID, filename: "rize-banner.jpg", contentType: "image/jpeg", base64: BANNER_JPEG_BASE64 };

/**
 * Adds the banner and disclaimer below the formatted version of an automatic reply. With `inline` the banner is
 * carried inside the email (cid:); otherwise it is linked from the Foyer site.
 */
export function withBannerHtml(html: string, inline = false): string {
  const src = inline ? `cid:${BANNER_CID}` : `${env.appUrl}${EMAIL_BANNER_PATH}`;
  const banner = `<div style="margin-top:20px;padding-top:16px;border-top:1px solid #e3e3e3;max-width:600px"><img src="${src}" width="600" alt="Louis Pfuhl, Rize Property Professionals" style="display:block;width:100%;max-width:600px;height:auto;border:0"></div>`;
  const disclaimer = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:10px;line-height:1.5;color:#8a8a8a;max-width:600px;margin-top:10px;text-align:justify">${escapeHtml(EMAIL_DISCLAIMER)}</div>`;
  return html + banner + disclaimer;
}

/** Adds the disclaimer below the plain-text version of an automatic reply. */
export function withDisclaimerText(text: string): string {
  return `${text}\n\n${EMAIL_DISCLAIMER}`;
}
