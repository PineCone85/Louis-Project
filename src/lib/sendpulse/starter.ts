import { eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { autoReplyRules, templates, type WeeklyWindow } from "@/lib/db/schema";

type Starter = { name: string; body: string; triggerType: string; cooldownHours: number; weekly?: WeeklyWindow };

/** First replies for WhatsApp, in the order they are checked. The agent edits them under Templates and Automatic replies. */
export const STARTER_REPLIES: Starter[] = [
  {
    name: "WhatsApp: weekend",
    triggerType: "weekly",
    weekly: { fromDay: 5, fromTime: "13:00", untilDay: 1, untilTime: "09:00" },
    cooldownHours: 48,
    body: `Hi there, thanks for reaching out! 👋

I've received your message and will attend to it first thing Monday morning.

If it's about a property, please send me the link or the address in the meantime.

Kind regards,
{{agent_name}}`,
  },
  {
    name: "WhatsApp: after hours",
    triggerType: "outside_hours",
    cooldownHours: 12,
    body: `Hi there, thanks for reaching out! 👋

You've caught me after hours, but I'll get back to you as soon as I'm back at work.

My hours are Mon - Thu, 09:00 - 17:30 and Fri, 08:30 - 13:00.

If it's about a property, please send me the link or the address in the meantime.

Kind regards,
{{agent_name}}`,
  },
  {
    name: "WhatsApp: property enquiry",
    triggerType: "property_enquiry",
    cooldownHours: 24 * 7,
    body: `Hi there, thanks for your enquiry! 👋

I've received your message and will get back to you shortly. In the meantime, please let me know:

1. Which property is it about? (a link or the address helps)
2. When would you like to move in?
3. How many people will be living there?

Kind regards,
{{agent_name}}`,
  },
];

/** Adds the replies above, unless there are WhatsApp rules already. They send nothing until the number is in test or on. */
export async function addStarterReplies(): Promise<void> {
  const [existing] = await db.select({ id: autoReplyRules.id }).from(autoReplyRules).where(eq(autoReplyRules.channel, "whatsapp")).limit(1);
  if (existing) return;
  await db.transaction(async (tx) => {
    const named = await tx.select().from(templates).where(inArray(templates.name, STARTER_REPLIES.map((reply) => reply.name)));
    const positions = await tx.select({ position: autoReplyRules.position }).from(autoReplyRules);
    let position = Math.max(-1, ...positions.map((row) => row.position)) + 1;
    for (const { name, body, triggerType, cooldownHours, weekly } of STARTER_REPLIES) {
      const template = named.find((row) => row.name === name) ?? (await tx.insert(templates).values({ name, channel: "whatsapp", body }).returning())[0];
      await tx.insert(autoReplyRules).values({ name, channel: "whatsapp", triggerType, cooldownHours, weekly: weekly ?? null, templateId: template.id, position });
      position += 1;
    }
  });
}
