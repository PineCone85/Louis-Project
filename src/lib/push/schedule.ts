import { toMinutes } from "@/lib/business-hours";
import { zonedParts } from "@/lib/format";

/** A summary still goes out this long after its time, in case the timer was late. After that it is skipped. */
const GRACE_MINUTES = 30;

const SUNDAY = 0;
const SATURDAY = 6;
type Times = { times: string[]; saturdayTimes: string[] };

/** The summary that is due now, such as "2026-12-31 13:00", or null. Never on a Sunday. */
export function dueSlot(now: Date, config: Times, timezone: string): string | null {
  const p = zonedParts(now, timezone);
  if (p.weekday === SUNDAY) return null;
  const minutes = p.hour * 60 + p.minute;
  const times = p.weekday === SATURDAY ? config.saturdayTimes : config.times;
  const time = [...times].sort().filter((t) => minutes >= toMinutes(t) && minutes < toMinutes(t) + GRACE_MINUTES).at(-1);
  if (!time) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${time}`;
}

/**
 * When a failure is not reported straight away. Sunday is the agent's family day and on Saturday only the summary
 * comes, so weekend failures are held for the next summary. On Monday that is the first one, not just after midnight.
 */
export function isQuietTime(now: Date, config: Times, timezone: string): boolean {
  const p = zonedParts(now, timezone);
  if (p.weekday === SATURDAY || p.weekday === SUNDAY) return true;
  const first = [...config.times].sort()[0];
  return p.weekday === 1 && first !== undefined && p.hour * 60 + p.minute < toMinutes(first);
}

/** Seconds a phone that is switched off may still receive a message. Ends before Sunday, so a late one never arrives then. */
export function secondsToLive(now: Date, timezone: string): number {
  const p = zonedParts(now, timezone);
  const limit = 2 * 60 * 60;
  return p.weekday === SATURDAY ? Math.min(limit, 24 * 60 * 60 - (p.hour * 3600 + p.minute * 60 + p.second)) : limit;
}

/**
 * The contact address push services require. They refuse anything but https: or mailto:, so an app address that
 * is missing its https:// or still says localhost must not be used, or no message would ever be sent.
 */
export function pushSubject(appUrl: string, productionHost: string | undefined): string {
  for (const candidate of [appUrl, productionHost && `https://${productionHost}`]) {
    if (!candidate || !URL.canParse(candidate)) continue;
    const url = new URL(candidate);
    if (url.protocol === "https:" && url.hostname !== "localhost") return url.origin;
  }
  return "mailto:foyer@example.com";
}

export type WaitingKind = "mailbox" | "whatsapp" | "prospect" | "match" | "client" | "followUp" | "answered";
/** `key` changes when there is something new about the same person, such as another message. */
export type WaitingItem = { kind: WaitingKind; key: string };

const LINES: Array<[WaitingKind, (n: number) => string]> = [
  ["mailbox", () => "Foyer cannot read your mailbox. Check Settings, Email accounts"],
  ["whatsapp", () => "Foyer cannot read WhatsApp. Check Settings, WhatsApp"],
  ["prospect", (n) => `${n} prospect${n === 1 ? " needs" : "s need"} a reply`],
  ["match", (n) => `${n} possible match${n === 1 ? "" : "es"}`],
  ["client", (n) => `${n} ${n === 1 ? "person" : "people"} with unread messages`],
  ["followUp", (n) => `${n} follow-up${n === 1 ? "" : "s"} due`],
  ["answered", (n) => `${n} new ${n === 1 ? "enquiry" : "enquiries"} already answered`],
];

/**
 * The summary to send, or null to stay quiet. The first one of a day lists everything that waits; later ones
 * only go out when something was added since, so the same items do not come back at every break.
 */
export function buildSummary(items: WaitingItem[], last: { slot: string | null; keys: string[] }, slot: string): { body: string; url: string } | null {
  if (items.length === 0) return null;
  const firstToday = last.slot?.slice(0, 10) !== slot.slice(0, 10);
  if (!firstToday && items.every((item) => last.keys.includes(item.key))) return null;
  const count = (kind: WaitingKind) => items.filter((item) => item.kind === kind).length;
  const lines = LINES.filter(([kind]) => count(kind) > 0).map(([kind, line]) => line(count(kind)));
  const url = items.every((item) => item.kind === "match") ? "/matches" : items.every((item) => item.kind === "mailbox") ? "/settings/email" : items.every((item) => item.kind === "whatsapp") ? "/settings/whatsapp" : "/";
  return { body: lines.join("\n"), url };
}
