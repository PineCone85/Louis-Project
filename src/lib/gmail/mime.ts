import type { EmailAttachment } from "@/lib/db/schema";
import { formatAddress, parseAddressList, type ParsedAddress } from "@/lib/email-address";
import { decodeEntities, escapeHtml, htmlToText, replySubject, textToHtml } from "@/lib/email/html";
import type { ParsedEmail } from "@/lib/email/types";
import type { GmailMessage, GmailPart } from "./client";

export { decodeEntities, escapeHtml, htmlToText, replySubject, textToHtml };

/** Gmail messages are parsed into the shared provider-neutral shape. */
export type ParsedGmailMessage = ParsedEmail;

// ---------------------------------------------------------------------------
// Decoding incoming messages
// ---------------------------------------------------------------------------

export function decodeBase64Url(data: string, charset?: string | null): string {
  const bytes = Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  const label = (charset ?? "").trim().toLowerCase();
  if (label && label !== "utf-8" && label !== "utf8" && label !== "us-ascii") {
    // Gmail returns each part's bytes in the charset its Content-Type declares (windows-1252, iso-8859-1, ...).
    try {
      return new TextDecoder(label).decode(bytes);
    } catch {
      // Unknown charset label: fall back to UTF-8.
    }
  }
  return bytes.toString("utf8");
}

/** The charset parameter of a part's Content-Type header, if any. */
function partCharset(part: GmailPart): string | null {
  const contentType = part.headers?.find((h) => h.name.toLowerCase() === "content-type")?.value ?? "";
  return /charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType)?.[1] ?? null;
}

export function encodeBase64Url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function headerMap(headers: { name: string; value: string }[] | undefined): Record<string, string> {
  const map: Record<string, string> = {};
  for (const header of headers ?? []) {
    map[header.name.toLowerCase()] = header.value;
  }
  return map;
}

type Collected = { text: string[]; html: string[]; attachments: EmailAttachment[] };

function walkParts(part: GmailPart | undefined, collected: Collected): void {
  if (!part) return;
  const mimeType = (part.mimeType ?? "").toLowerCase();
  const filename = part.filename ?? "";
  const body = part.body ?? {};

  if (filename && body.attachmentId) {
    collected.attachments.push({
      attachmentId: body.attachmentId,
      filename,
      mimeType: part.mimeType ?? "application/octet-stream",
      size: body.size ?? 0,
    });
    return;
  }

  if (mimeType.startsWith("multipart/")) {
    for (const child of part.parts ?? []) walkParts(child, collected);
    return;
  }

  if (mimeType === "text/plain" && body.data) {
    collected.text.push(decodeBase64Url(body.data, partCharset(part)));
    return;
  }
  if (mimeType === "text/html" && body.data) {
    collected.html.push(decodeBase64Url(body.data, partCharset(part)));
    return;
  }
  if (body.attachmentId) {
    collected.attachments.push({
      attachmentId: body.attachmentId,
      filename: filename || `attachment.${mimeType.split("/")[1] ?? "bin"}`,
      mimeType: part.mimeType ?? "application/octet-stream",
      size: body.size ?? 0,
    });
  }
  for (const child of part.parts ?? []) walkParts(child, collected);
}

export function parseGmailMessage(message: GmailMessage): ParsedGmailMessage {
  const headers = headerMap(message.payload?.headers);
  const collected: Collected = { text: [], html: [], attachments: [] };
  walkParts(message.payload, collected);

  const html = collected.html.length > 0 ? collected.html.join("\n") : null;
  const text = collected.text.length > 0 ? collected.text.join("\n") : html ? htmlToText(html) : "";
  const from = parseAddressList(headers.from)[0] ?? null;
  const internal = message.internalDate ? new Date(Number(message.internalDate)) : null;
  const headerDate = headers.date ? new Date(headers.date) : null;
  const sentAt = internal && !Number.isNaN(internal.getTime()) ? internal : headerDate && !Number.isNaN(headerDate.getTime()) ? headerDate : new Date();

  return {
    id: message.id,
    threadId: message.threadId,
    labelIds: message.labelIds ?? [],
    headers,
    from,
    to: parseAddressList(headers.to),
    cc: parseAddressList(headers.cc),
    subject: headers.subject ?? "",
    snippet: decodeEntities(message.snippet ?? ""),
    text: text.trim(),
    html,
    attachments: collected.attachments,
    messageIdHeader: headers["message-id"] ?? null,
    inReplyTo: headers["in-reply-to"] ?? null,
    references: headers.references ?? null,
    sentAt,
  };
}

/** Heuristics that identify automated mail we must never auto-reply to. */
export function isAutomatedEmail(parsed: ParsedGmailMessage): boolean {
  const h = parsed.headers;
  const autoSubmitted = (h["auto-submitted"] ?? "").toLowerCase();
  if (autoSubmitted && autoSubmitted !== "no") return true;
  const precedence = (h.precedence ?? "").toLowerCase();
  if (["bulk", "list", "junk", "auto_reply"].includes(precedence)) return true;
  if (h["x-autoreply"] || h["x-autorespond"] || h["x-auto-response-suppress"]) return true;
  if (h["list-id"] || h["list-unsubscribe"]) return true;
  const address = parsed.from?.address ?? "";
  if (/^(no-?reply|do-?not-?reply|donotreply|mailer-daemon|postmaster|bounce|notifications?)@/i.test(address)) return true;
  if (/(no-?reply|do-?not-?reply)/i.test(address.split("@")[0] ?? "")) return true;
  return false;
}

// ---------------------------------------------------------------------------
// Building outgoing messages
// ---------------------------------------------------------------------------

export type OutgoingEmail = {
  from: ParsedAddress;
  to: ParsedAddress[];
  cc?: ParsedAddress[];
  subject: string;
  text: string;
  html?: string;
  inReplyTo?: string | null;
  references?: string | null;
  messageId?: string;
  /** Set when no provider API adds the Date header, as when sending over SMTP. */
  date?: Date;
  /** Images shown inside the HTML body (referenced as cid:<cid>), so they appear without "load images". */
  inlineImages?: { cid: string; filename: string; contentType: string; base64: string }[];
};

function encodeHeaderValue(value: string): string {
  if (/^[\x20-\x7E]*$/.test(value)) return value.replace(/[\r\n]+/g, " ");
  return `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

/** An address for a raw MIME header: non-ASCII display names are RFC 2047 encoded and line breaks removed. */
function formatHeaderAddress(entry: ParsedAddress): string {
  const name = entry.name?.replace(/[\r\n]+/g, " ").trim() || null;
  if (name && !/^[\x20-\x7E]*$/.test(name)) return `${encodeHeaderValue(name)} <${entry.address}>`;
  return formatAddress({ name, address: entry.address });
}

function wrapBase64(input: string): string {
  const encoded = Buffer.from(input, "utf8").toString("base64");
  return encoded.replace(/(.{76})/g, "$1\r\n");
}

export function buildMimeMessage(email: OutgoingEmail): string {
  const boundary = `foyer_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
  const html = email.html ?? textToHtml(email.text);
  const lines: string[] = [
    `From: ${formatHeaderAddress(email.from)}`,
    `To: ${email.to.map(formatHeaderAddress).join(", ")}`,
  ];
  if (email.cc && email.cc.length > 0) lines.push(`Cc: ${email.cc.map(formatHeaderAddress).join(", ")}`);
  lines.push(`Subject: ${encodeHeaderValue(email.subject)}`);
  if (email.date) lines.push(`Date: ${email.date.toUTCString().replace(/GMT$/, "+0000")}`);
  if (email.messageId) lines.push(`Message-ID: ${email.messageId}`);
  if (email.inReplyTo) lines.push(`In-Reply-To: ${email.inReplyTo}`);
  if (email.references) lines.push(`References: ${email.references}`);
  const inline = email.inlineImages ?? [];
  const textPart = ['Content-Type: text/plain; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", wrapBase64(email.text)];
  const htmlPart = ['Content-Type: text/html; charset="UTF-8"', "Content-Transfer-Encoding: base64", "", wrapBase64(html)];
  lines.push("MIME-Version: 1.0", `Content-Type: multipart/alternative; boundary="${boundary}"`, "", `--${boundary}`, ...textPart, `--${boundary}`);
  if (inline.length === 0) {
    lines.push(...htmlPart);
  } else {
    const related = `${boundary}_rel`;
    lines.push(`Content-Type: multipart/related; boundary="${related}"`, "", `--${related}`, ...htmlPart);
    for (const image of inline) {
      lines.push(
        `--${related}`,
        `Content-Type: ${image.contentType}; name="${image.filename}"`,
        "Content-Transfer-Encoding: base64",
        `Content-ID: <${image.cid}>`,
        `Content-Disposition: inline; filename="${image.filename}"`,
        "",
        image.base64.replace(/(.{76})/g, "$1\r\n"),
      );
    }
    lines.push(`--${related}--`);
  }
  lines.push(`--${boundary}--`, "");
  return lines.join("\r\n");
}

export function buildReferences(existingReferences: string | null | undefined, messageId: string | null | undefined): string | null {
  const parts = [existingReferences, messageId].filter((v): v is string => Boolean(v && v.trim()));
  return parts.length > 0 ? parts.join(" ") : null;
}
