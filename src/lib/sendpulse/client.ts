import { randomUUID } from "node:crypto";
import { WhatsAppApiError } from "@/lib/whatsapp/client";
import { listOf, parseBot, parseChat, parseMessage, type SendPulseBot, type SendPulseChat } from "./parse";

const BASE = "https://api.sendpulse.com/whatsapp";
const TIMEOUT_MS = 10_000;
/** SendPulse refuses longer texts. */
export const SENDPULSE_TEXT_LIMIT = 1024;

const PAGE = 100;
const MAX_PAGES = 20;

function explain(status: number, detail: string | null): string {
  if (status === 401) return "SendPulse did not accept the API key. Create a new key in SendPulse and connect again.";
  if (status === 402 || status === 403) return `SendPulse refused the request${detail ? `: ${detail}` : ""}. Check that the SendPulse plan is still active.`;
  if (status === 429) return "SendPulse is limiting requests for the moment.";
  return `SendPulse answered with an error (${status})${detail ? `: ${detail}` : ""}.`;
}

async function request(apiKey: string, path: string, body?: unknown): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${BASE}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new WhatsAppApiError("SendPulse could not be reached.");
  }
  const json = (await response.json().catch(() => null)) as { success?: boolean; message?: unknown; data?: unknown } | null;
  const detail = typeof json?.message === "string" ? json.message.slice(0, 200) : null;
  if (!response.ok) throw new WhatsAppApiError(explain(response.status, detail), response.status);
  // Some failures come back as a normal answer with success or data set to false.
  if (!json || json.success === false || json.data === false) throw new WhatsAppApiError(`SendPulse could not do this${detail ? `: ${detail}` : ""}.`, 500);
  return json;
}

export async function listBots(apiKey: string): Promise<SendPulseBot[]> {
  return listOf(await request(apiKey, "/bots")).map(parseBot).filter((bot): bot is SendPulseBot => bot !== null);
}

/** Every chat of the bot. `unreadable` counts the ones without a phone number Foyer recognises. */
export async function listChats(apiKey: string, botId: string): Promise<{ chats: SendPulseChat[]; unreadable: number }> {
  const byContact = new Map<string, SendPulseChat>();
  let unreadable = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const rows = listOf(await request(apiKey, `/chats?bot_id=${encodeURIComponent(botId)}&size=${PAGE}&skip=${page * PAGE}`));
    const before = byContact.size;
    for (const chat of rows.map(parseChat)) {
      if (chat) byContact.set(chat.contactId, chat);
      else unreadable += 1;
    }
    // The second test stops a server that ignores `skip` and keeps sending the first page.
    if (rows.length < PAGE || byContact.size === before) break;
  }
  return { chats: [...byContact.values()], unreadable };
}

/** The latest messages of a chat, oldest first. */
export async function listMessages(apiKey: string, contactId: string) {
  const rows = listOf(await request(apiKey, `/chats/messages?contact_id=${encodeURIComponent(contactId)}&size=50&order=desc`)).map(parseMessage);
  const unreadable = rows.flatMap((row) => (row && "unreadable" in row ? [row.unreadable] : []));
  const messages = rows.flatMap((row) => (row && !("unreadable" in row) ? [row] : [])).sort((a, b) => a.at.getTime() - b.at.getTime());
  return { messages, unreadable };
}

export async function sendSendPulseText(apiKey: string, botId: string, phone: string, text: string): Promise<{ messageId: string }> {
  if (text.length > SENDPULSE_TEXT_LIMIT) {
    throw new WhatsAppApiError(`This message has ${text.length} characters. WhatsApp through SendPulse allows ${SENDPULSE_TEXT_LIMIT}.`, 400);
  }
  const json = (await request(apiKey, "/contacts/sendByPhone", { bot_id: botId, phone, message: { type: "text", text: { body: text } } })) as { data?: unknown };
  const id = typeof json.data === "object" && json.data !== null ? (json.data as { id?: unknown }).id : null;
  // Without an id the message gets a temporary one, which the next sync replaces.
  return { messageId: typeof id === "string" && id ? id : `${PENDING_PREFIX}${randomUUID()}` };
}

export const PENDING_PREFIX = "sendpulse-sent-";
