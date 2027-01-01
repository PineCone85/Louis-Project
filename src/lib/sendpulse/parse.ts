/**
 * Reads SendPulse's answers (reference: https://api.sendpulse.com/.well-known/openapi/whatsapp.yaml). The reference leaves
 * the contents of a message open, so the reader accepts variants and reports what it cannot read instead of guessing.
 */
type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const asObject = (value: unknown): Json => (isObject(value) ? value : {});
const asText = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : typeof value === "number" ? String(value) : null);

/** The list inside an answer: `data`, or `data.list` / `data.data` on paged endpoints. */
export function listOf(body: unknown): Json[] {
  const data = asObject(body).data ?? body;
  const list = Array.isArray(data) ? data : (asObject(data).list ?? asObject(data).data);
  return Array.isArray(list) ? list.filter(isObject) : [];
}

/** ISO text, or a Unix time in seconds or milliseconds. */
export function parseTime(value: unknown): Date | null {
  if (typeof value === "number" || (typeof value === "string" && /^\d{10,13}$/.test(value))) {
    const n = Number(value);
    return new Date(n < 1e11 ? n * 1000 : n);
  }
  if (typeof value !== "string") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** E.164 from "27821234567" or "+27 82 123 4567". */
function parsePhone(value: unknown): string | null {
  const digits = asText(value)?.replace(/\D/g, "") ?? "";
  return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
}

export type SendPulseBot = { id: string; name: string | null; phone: string | null; active: boolean };

export function parseBot(raw: Json): SendPulseBot | null {
  const id = asText(raw.id);
  if (!id) return null;
  const channel = asObject(raw.channel_data);
  // Status 3 is "active".
  return { id, name: asText(channel.name) ?? asText(raw.name), phone: parsePhone(channel.phone), active: Number(raw.status) === 3 };
}

export type SendPulseChat = { contactId: string; phone: string; name: string | null; lastAt: Date | null };

export function parseChat(raw: Json): SendPulseChat | null {
  const contact = isObject(raw.contact) ? raw.contact : raw;
  const channel = asObject(contact.channel_data);
  const contactId = asText(contact.id);
  const phone = parsePhone(channel.phone ?? channel.wa_id ?? contact.phone ?? channel.id);
  if (!contactId || !phone) return null;
  const joined = [asText(channel.first_name), asText(channel.last_name)].filter(Boolean).join(" ");
  const times = [contact.last_activity_at, asObject(raw.inbox_last_message).created_at].map(parseTime).filter((t): t is Date => t !== null);
  return {
    contactId,
    phone,
    name: asText(channel.name) ?? asText(channel.full_name) ?? asText(contact.name) ?? (joined || null),
    lastAt: times.length > 0 ? new Date(Math.max(...times.map((t) => t.getTime()))) : null,
  };
}

export type SendPulseMessage = {
  id: string;
  direction: "inbound" | "outbound";
  type: string;
  text: string;
  /** What sent an outgoing message: "echo" for the phone app, "api" for Foyer. */
  source: string | null;
  status: string;
  at: Date;
};

/** Events in the chat that nobody wrote. */
const NOT_MESSAGES = new Set(["typing", "system", "edit", "revoke", "request_welcome", "manual_start_flow", "a360_start_flow", "pixel_start_flow", "operator", "operator_note", "operator_group_assigned"]);
const STATUS: Record<number, string> = { 3: "delivered", 4: "read", 6: "failed", 9: "read" };
const KINDS: Record<string, string> = { image: "Photo", video: "Video", audio: "Voice message", voice: "Voice message", document: "Document", sticker: "Sticker", location: "Location", contacts: "Contact", order: "Order", call: "Call" };

/** The text someone would see in the chat, or null when the content is not understood. */
function contentText(type: string, content: Json): string | null {
  const direct = asText(content.text) ?? asText(asObject(content.text).body) ?? asText(content.body);
  if (direct) return direct;
  if (KINDS[type]) {
    const part = asObject(content[type]);
    const detail = asText(part.caption) ?? asText(content.caption) ?? asText(part.filename) ?? asText(part.address);
    return `[${KINDS[type]}]${detail ? ` ${detail}` : " Open WhatsApp on your phone to see it."}`;
  }
  const interactive = asObject(content.interactive);
  const reply =
    asText(asObject(content.button).text) ??
    asText(asObject(interactive.button_reply).title) ??
    asText(asObject(interactive.list_reply).title) ??
    asText(asObject(interactive.body).text);
  if (reply) return reply;
  if (type === "reaction") {
    const emoji = asText(asObject(content.reaction).emoji);
    return emoji ? `Reacted ${emoji}` : "Removed a reaction";
  }
  return type === "template" ? "[Template message]" : null;
}

/** Field names only, never their contents, so this can be shown and logged. */
function shape(value: unknown, depth = 0): string {
  if (Array.isArray(value)) return "[]";
  if (!isObject(value)) return typeof value;
  return depth > 2 ? "{}" : `{${Object.entries(value).slice(0, 20).map(([key, v]) => (v === null ? key : `${key}:${shape(v, depth + 1)}`)).join(",")}}`;
}

/** A message, null for an event that is not one, or a description of what could not be read. */
export function parseMessage(raw: Json): SendPulseMessage | null | { unreadable: string } {
  const data = asObject(raw.data);
  const content = [asObject(data.channel_data).message, data.message, raw.data].find(isObject) ?? {};
  const keyed = Object.keys(KINDS).find((kind) => isObject(content[kind]));
  const type = (asText(raw.type) ?? asText(content.type) ?? (content.text !== undefined ? "text" : keyed) ?? "unknown").toLowerCase();
  if (NOT_MESSAGES.has(type)) return null;

  const id = asText(raw.id);
  const at = parseTime(raw.created_at);
  const direction = Number(raw.direction) === 1 ? "inbound" : Number(raw.direction) === 2 ? "outbound" : null;
  const text = typeof raw.data === "string" ? raw.data : contentText(type, content);
  if (!id || !at || !direction) return { unreadable: shape(raw) };
  // An outgoing message is not worth stopping for; an incoming one of an unknown kind still counts as a message.
  if (text === null && type === "unknown") return { unreadable: shape(raw) };
  return { id, direction, type, text: text ?? "[Message of a kind Foyer cannot show] Open WhatsApp on your phone to see it.", source: asText(raw.channel) ?? asText(raw.source), status: STATUS[Number(raw.status)] ?? "sent", at };
}
