import { and, asc, eq, gt } from "drizzle-orm";
import { db } from "@/lib/db";
import { autoReplyLog, autoReplyRules, templates, type AutoReplyRule, type Client, type Message, type Settings } from "@/lib/db/schema";
import { isWithinBusinessHours, isWithinWeeklyWindow } from "@/lib/business-hours";
import { logActivity } from "@/lib/messaging/activity";
import { moveToContactedAfterReply } from "@/lib/messaging/enquiry-stages";
import { alertReplyFailed } from "@/lib/push/send";
import { propertyFromMessage } from "@/lib/email/property24";
import { greetingName } from "@/lib/messaging/greeting-name";
import { propertyLink } from "@/lib/messaging/property-mention";
import { agentWroteRecently, claimWhatsAppReply, releaseWhatsAppReply, REPLY_GAP_MS, TEST_REPLY_GAP_MS } from "@/lib/whatsapp/reply-guard";
import { replyGateFor } from "@/lib/whatsapp/accounts";
import { WhatsAppApiError } from "@/lib/whatsapp/client";
import { renderTemplate, withSignature } from "./render";

export type AutoReplyContext = {
  channel: "email" | "whatsapp";
  message: Message;
  client: Client | null;
  isNewContact: boolean;
  settings: Settings;
  /** False for automated senders, bounces and other mail that must never receive a reply. */
  safeToReply: boolean;
  /** Property24 enquiries are kept from repeating by a per-listing check, so the rule's cooldown does not apply to them. */
  skipCooldown?: boolean;
  /** WhatsApp: the agent wrote to this person in the last hours, so an automatic reply would interrupt. */
  inConversation?: boolean;
};

/** Owners send links to their own property, so they are left to the agent. */
function asksWithPropertyLink(ctx: Pick<AutoReplyContext, "client" | "message">): boolean {
  return ctx.client?.clientType !== "landlord" && ctx.client?.clientType !== "seller" && propertyLink(ctx.message.bodyText) !== null;
}

export function ruleMatches(rule: AutoReplyRule, ctx: Omit<AutoReplyContext, "settings"> & { settings: Settings; now?: Date }): boolean {
  if (!rule.enabled || rule.channel !== ctx.channel) return false;
  if (rule.applyTo === "clients" && !ctx.client) return false;
  if (rule.applyTo === "unknown" && ctx.client) return false;
  if (rule.stages.length > 0 && (!ctx.client || !rule.stages.includes(ctx.client.stage))) return false;

  if (rule.propertyLinkOnly && !asksWithPropertyLink(ctx)) return false;

  switch (rule.triggerType) {
    case "any":
      return true;
    case "new_contact":
      return ctx.isNewContact;
    case "keyword": {
      const haystack = `${ctx.message.subject ?? ""}\n${ctx.message.bodyText ?? ""}`.toLowerCase();
      return rule.keywords.some((keyword) => keyword.trim() && haystack.includes(keyword.trim().toLowerCase()));
    }
    case "property_enquiry":
      return asksWithPropertyLink(ctx) && isWithinBusinessHours(ctx.now ?? ctx.message.sentAt, ctx.settings.businessHours, ctx.settings.timezone);
    case "outside_hours":
      return !isWithinBusinessHours(ctx.now ?? ctx.message.sentAt, ctx.settings.businessHours, ctx.settings.timezone);
    case "weekly":
      return Boolean(rule.weekly) && isWithinWeeklyWindow(ctx.now ?? ctx.message.sentAt, rule.weekly!, ctx.settings.timezone);
    case "away": {
      if (!rule.awayFrom || !rule.awayUntil) return false;
      const at = (ctx.now ?? ctx.message.sentAt).getTime();
      return at >= rule.awayFrom.getTime() && at <= rule.awayUntil.getTime();
    }
    default:
      return false;
  }
}

async function inCooldown(rule: AutoReplyRule, message: Message): Promise<boolean> {
  const since = new Date(Date.now() - rule.cooldownHours * 3_600_000);
  const recent = await db.query.autoReplyLog.findFirst({
    where: and(
      eq(autoReplyLog.ruleId, rule.id),
      eq(autoReplyLog.contactAddress, message.contactAddress),
      gt(autoReplyLog.sentAt, since),
    ),
  });
  if (recent) return true;
  if (rule.oncePerThread && message.threadId) {
    const inThread = await db.query.autoReplyLog.findFirst({
      where: and(eq(autoReplyLog.ruleId, rule.id), eq(autoReplyLog.threadId, message.threadId)),
    });
    if (inThread) return true;
  }
  return false;
}

/**
 * Sends at most one predefined automatic reply for an inbound message.
 * Rules are evaluated in the agent's configured order; the first match wins.
 * Content comes exclusively from the agent's templates.
 */
export type AutoReplyOutcome = { sent: true } | { sent: false; reason: string };

export async function evaluateAutoReply(ctx: AutoReplyContext): Promise<AutoReplyOutcome> {
  const { settings } = ctx;
  const enabled = ctx.channel === "email" ? settings.emailAutoRepliesEnabled : settings.whatsappAutoRepliesEnabled;
  const gate = ctx.channel === "whatsapp" ? await replyGateFor(ctx.message.contactAddress, ctx.message.waPhoneNumberId) : "open";
  if (gate === "blocked") return { sent: false, reason: "Automatic WhatsApp replies are not switched on for this person in Settings > WhatsApp." };
  // While testing, the test phone is answered every time and the general switch can stay off.
  const testing = gate === "test";
  if (!enabled && !testing) return { sent: false, reason: `Automatic ${ctx.channel} replies are switched off in Settings.` };
  if (!ctx.safeToReply) return { sent: false, reason: "The message was not safe to answer automatically (an automated sender, or older than 24 hours)." };

  if (gate === "live" && (ctx.inConversation || (await agentWroteRecently(ctx.message.contactAddress)))) return { sent: false, reason: "You are already in conversation with this person." };

  const rules = await db.query.autoReplyRules.findMany({
    where: and(eq(autoReplyRules.channel, ctx.channel), eq(autoReplyRules.enabled, true)),
    orderBy: [asc(autoReplyRules.position), asc(autoReplyRules.createdAt)],
  });

  const notes: string[] = [];
  for (const rule of rules) {
    if (!ruleMatches(rule, ctx)) continue;
    if (!ctx.skipCooldown && !testing && (await inCooldown(rule, ctx.message))) {
      notes.push(`Rule "${rule.name}" matched but is in its cooldown.`);
      // On WhatsApp a later rule would say something else for the same moment, such as "after hours" in the weekend.
      if (ctx.channel === "whatsapp") break;
      continue;
    }

    const template = await db.query.templates.findFirst({ where: eq(templates.id, rule.templateId) });
    if (!template) {
      notes.push(`Rule "${rule.name}" matched but its template is missing.`);
      continue;
    }

    // For a Property24 enquiry, templates can use {{property_link}} and {{property_address}}.
    const property = propertyFromMessage(ctx.message);
    const renderContext = {
      client: ctx.client,
      contactName: ctx.message.contactName,
      settings,
      property,
      // WhatsApp profiles often hold a nickname, an emoji or a business name.
      firstName: ctx.channel === "whatsapp" ? (greetingName(ctx.client && `${ctx.client.firstName} ${ctx.client.lastName ?? ""}`) ?? greetingName(ctx.message.contactName) ?? "there") : undefined,
    };
    const body = renderTemplate(template.body, renderContext);

    const claims = gate === "live" || testing;
    if (claims && !(await claimWhatsAppReply(ctx.message.contactAddress, testing ? TEST_REPLY_GAP_MS : REPLY_GAP_MS))) {
      return { sent: false, reason: "This person was already sent an automatic reply a short while ago." };
    }

    try {
      let sentMessageId: string | null = null;
      if (ctx.channel === "email") {
        const { sendEmail } = await import("@/lib/email/send");
        const subject = template.subject
          ? renderTemplate(template.subject, renderContext)
          : ctx.message.subject
            ? `Re: ${ctx.message.subject.replace(/^re:\s*/i, "")}`
            : "Thank you for your message";
        const sent = await sendEmail({
          to: [{ name: ctx.message.contactName, address: ctx.message.contactAddress }],
          subject,
          text: withSignature(body, settings.emailSignature),
          clientId: ctx.client?.id ?? null,
          contactName: ctx.message.contactName,
          accountId: ctx.message.accountId,
          replyTo: {
            threadId: ctx.message.threadId,
            messageIdHeader: ctx.message.messageIdHeader,
            references: ctx.message.referencesHeader,
            externalId: ctx.message.externalId,
            accountId: ctx.message.accountId,
          },
          isAutoReply: true,
          autoReplyRuleId: rule.id,
        });
        sentMessageId = sent.id;
      } else {
        const { sendWhatsAppText } = await import("@/lib/whatsapp/send");
        const sent = await sendWhatsAppText({
          toPhone: ctx.message.contactAddress,
          text: body,
          // ctx.client is null for someone added from this very message, but the message knows them.
          clientId: ctx.message.clientId ?? ctx.client?.id ?? null,
          contactName: ctx.message.contactName,
          isAutoReply: true,
          autoReplyRuleId: rule.id,
          // Answer from the number the contact wrote to.
          phoneNumberId: ctx.message.waPhoneNumberId,
        });
        sentMessageId = sent.id;
      }

      await db.insert(autoReplyLog).values({
        ruleId: rule.id,
        channel: ctx.channel,
        contactAddress: ctx.message.contactAddress,
        threadId: ctx.message.threadId,
        inboundMessageId: ctx.message.id,
        sentMessageId,
      });
      await db
        .update(autoReplyRules)
        .set({ timesTriggered: rule.timesTriggered + 1, lastTriggeredAt: new Date() })
        .where(eq(autoReplyRules.id, rule.id));
      if (ctx.client) {
        await logActivity({
          clientId: ctx.client.id,
          type: "auto_reply_sent",
          title: `Automatic ${ctx.channel === "email" ? "email" : "WhatsApp"} reply sent`,
          body: `Rule "${rule.name}" replied using the "${template.name}" template.`,
          metadata: { ruleId: rule.id, templateId: template.id },
        });
      }
      // The message holds the client even when ctx.client is null for someone added from this very enquiry.
      const clientId = ctx.message.clientId ?? ctx.client?.id;
      if (clientId) {
        try {
          await moveToContactedAfterReply(clientId);
        } catch (error) {
          // The reply did go out, so this must not be reported as a failed send.
          console.error("[auto-reply] could not move the client to Contacted:", error);
        }
      }
      return { sent: true };
    } catch (error) {
      console.error(`[auto-reply] Rule "${rule.name}" failed:`, error);
      // Only a clear refusal frees the person for another try. After a timeout the message may have gone out.
      if (claims && error instanceof WhatsAppApiError && error.code) await releaseWhatsAppReply(ctx.message.contactAddress);
      await alertReplyFailed(ctx.message.clientId ?? ctx.client?.id ?? null);
      return { sent: false, reason: `Rule "${rule.name}" matched but sending failed: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  return { sent: false, reason: notes.length > 0 ? notes.join(" ") : "No enabled automatic reply rule matched this message." };
}
