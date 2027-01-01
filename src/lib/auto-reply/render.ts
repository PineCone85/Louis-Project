import { formatPhoneLocal } from "@/lib/phone";
import type { Client, Settings } from "@/lib/db/schema";
import { zonedParts } from "@/lib/format";
import { greetingName } from "@/lib/messaging/greeting-name";

export type RenderContext = {
  client: Pick<Client, "firstName" | "lastName"> | null;
  contactName?: string | null;
  /** Replaces the first name worked out here, for a contact whose saved name may not be a real one. */
  firstName?: string;
  settings: Pick<Settings, "agentName" | "agencyName" | "agentPhone"> & Partial<Pick<Settings, "timezone">>;
  /** The listing a Property24 enquiry was about, when the message is one. */
  property?: { link: string | null; address: string | null } | null;
  /** When the message goes out. */
  now?: Date;
};

/** "{{if property_link}}…{{else}}…{{end}}", where the else part is optional. Parts can't be nested. */
const CONDITION = /\{\{\s*if\s+([a-z_]+)\s*\}\}([\s\S]*?)(?:\{\{\s*else\s*\}\}([\s\S]*?))?\{\{\s*end\s*\}\}/gi;

/** What is wrong with the {{if}} parts of a template, or null. Left uncorrected, people would receive the raw codes. */
export function templateProblem(template: string): string | null {
  const rest = template.replace(CONDITION, (_, _key: string, yes: string, no: string = "") => yes + no);
  return /\{\{\s*(?:if\b[^}]*|else|end)\s*\}\}/i.test(rest) ? "Each {{if ...}} needs its own {{end}}, with at most one {{else}} in between." : null;
}

/** "Good morning Taryn", or only "Good morning" when the name is not usable. */
function greetingFor(context: RenderContext, now: Date): string {
  const { hour } = zonedParts(now, context.settings.timezone);
  const name = greetingName(context.client && `${context.client.firstName} ${context.client.lastName ?? ""}`) ?? greetingName(context.contactName);
  const words = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  return name ? `${words} ${name}` : words;
}

/**
 * Replaces {{placeholders}} in template text with deterministic values.
 * Unknown placeholders are left untouched so that the agent can see them and
 * correct the template.
 */
export function renderTemplate(template: string, context: RenderContext): string {
  const fallbackName = context.contactName?.trim() || "";
  const firstName = context.firstName || context.client?.firstName?.trim() || fallbackName.split(/\s+/)[0] || "there";
  const lastName = context.client?.lastName?.trim() || "";
  const fullName = context.client
    ? [context.client.firstName, context.client.lastName].filter(Boolean).join(" ").trim()
    : fallbackName || "there";

  const now = context.now ?? new Date();
  const values: Record<string, string> = {
    greeting: greetingFor(context, now),
    first_name: firstName,
    last_name: lastName,
    full_name: fullName,
    agent_name: context.settings.agentName || "",
    agency_name: context.settings.agencyName || "",
    agent_phone: formatPhoneLocal(context.settings.agentPhone),
    property_link: context.property?.link ?? "",
    property_address: context.property?.address ?? "",
  };
  const chosen = template.replace(CONDITION, (_, key: string, yes: string, no: string = "") => (values[key.toLowerCase()] ? yes : no));

  return chosen.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (match, key: string) => {
    const value = values[key.toLowerCase()];
    return value === undefined ? match : value;
  });
}

/** Appends the agent's signature to plain-text email content. */
export function withSignature(body: string, signature: string): string {
  const trimmed = body.replace(/\s+$/, "");
  const sig = signature.trim();
  if (!sig) return trimmed;
  return `${trimmed}\n\n${sig}`;
}
