import { eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { autoReplyRules, templates, type WeeklyWindow } from "@/lib/db/schema";

type Starter = { name: string; body: string; triggerType: string; cooldownHours: number; weekly?: WeeklyWindow };

/** First replies for WhatsApp, in the order they are checked. All answer only messages with a property link. The agent edits them under Templates and Automatic replies. */
export const STARTER_REPLIES: Starter[] = [
  {
    name: "WhatsApp: weekend",
    triggerType: "weekly",
    weekly: { fromDay: 5, fromTime: "13:00", untilDay: 1, untilTime: "09:00" },
    cooldownHours: 48,
    body: `Hi {{first_name}},

Thank you for getting in touch{{if property_link}} regarding this property: {{property_link}}{{end}}. I've received your message and will attend to it first thing Monday morning.

If it's about a viewing, please let me know which days and times would work for you (weekdays after work or on a Saturday morning perhaps).

Speak soon & best regards,

Louis`,
  },
  {
    name: "WhatsApp: after hours",
    triggerType: "outside_hours",
    cooldownHours: 12,
    body: `Hi {{first_name}},

Thank you for getting in touch{{if property_link}} regarding this property: {{property_link}}{{end}}. You've caught me after hours, but I'll get back to you as soon as I'm back at work.

My hours are Mon - Thu, 09:00 - 17:30 and Fri, 08:30 - 13:00.

If it's about a viewing, please let me know which days and times would work for you (weekdays after work or on a Saturday morning perhaps).

Speak soon & best regards,

Louis`,
  },
  {
    name: "WhatsApp: property enquiry",
    triggerType: "property_enquiry",
    cooldownHours: 24,
    body: `{{greeting}},

Thank you for getting in touch regarding this property{{if property_link}}: {{property_link}}{{end}}. It's a great unit and I'd love to arrange a viewing for you.

Please let me know what days and times would work for you (weekdays after work or on a Saturday morning perhaps).

Just reply here and I'll get back to you as soon as possible with some viewing time slots.

Regards,
Louis`,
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
      await tx.insert(autoReplyRules).values({ name, channel: "whatsapp", triggerType, cooldownHours, weekly: weekly ?? null, propertyLinkOnly: true, templateId: template.id, position });
      position += 1;
    }
  });
}
