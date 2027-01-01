ALTER TABLE "auto_reply_rules" ADD COLUMN "property_link_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- The agent approved one wording per moment, sent only to people whose message has a property link.
UPDATE "auto_reply_rules" SET "property_link_only" = true, "updated_at" = now()
WHERE "channel" = 'whatsapp' AND "template_id" IN (SELECT "id" FROM "message_templates" WHERE "name" IN ('WhatsApp: weekend', 'WhatsApp: after hours', 'WhatsApp: property enquiry'));
--> statement-breakpoint
UPDATE "auto_reply_rules" SET "cooldown_hours" = 24
WHERE "channel" = 'whatsapp' AND "trigger_type" = 'property_enquiry' AND "cooldown_hours" = 168;
--> statement-breakpoint
-- Skipped when the starter text was already changed by hand.
UPDATE "message_templates" SET "body" = 'Hi {{first_name}},

Thank you for getting in touch. I''ve received your message and will attend to it first thing Monday morning.

If it''s about a viewing, please let me know which days and times would work for you (weekdays after work or on a Saturday morning perhaps).

Speak soon & best regards,

Louis', "updated_at" = now()
WHERE "name" = 'WhatsApp: weekend' AND "channel" = 'whatsapp' AND replace("body", chr(13), '') = 'Hi there, thanks for reaching out! 👋

I''ve received your message and will attend to it first thing Monday morning.

If it''s about a property, please send me the link or the address in the meantime.

Kind regards,
{{agent_name}}';
--> statement-breakpoint
-- Skipped when the starter text was already changed by hand.
UPDATE "message_templates" SET "body" = 'Hi {{first_name}},

Thank you for getting in touch. You''ve caught me after hours, but I''ll get back to you as soon as I''m back at work.

My hours are Mon - Thu, 09:00 - 17:30 and Fri, 08:30 - 13:00.

If it''s about a viewing, please let me know which days and times would work for you (weekdays after work or on a Saturday morning perhaps).

Speak soon & best regards,

Louis', "updated_at" = now()
WHERE "name" = 'WhatsApp: after hours' AND "channel" = 'whatsapp' AND replace("body", chr(13), '') = 'Hi there, thanks for reaching out! 👋

You''ve caught me after hours, but I''ll get back to you as soon as I''m back at work.

My hours are Mon - Thu, 09:00 - 17:30 and Fri, 08:30 - 13:00.

If it''s about a property, please send me the link or the address in the meantime.

Kind regards,
{{agent_name}}';
--> statement-breakpoint
-- Skipped when the starter text was already changed by hand.
UPDATE "message_templates" SET "body" = 'Hi {{first_name}},

Thank you for getting in touch regarding this property. It''s a great spot and I''d love to arrange a viewing for you.

What days and times would work for you (weekdays after work or on a Saturday morning perhaps)? Just reply here and I''ll get back to you as soon as possible with viewing time slots.

Speak soon & best regards,

Louis', "updated_at" = now()
WHERE "name" = 'WhatsApp: property enquiry' AND "channel" = 'whatsapp' AND replace("body", chr(13), '') = 'Hi there, thanks for your enquiry! 👋

I''ve received your message and will get back to you shortly. In the meantime, please let me know:

1. Which property is it about? (a link or the address helps)
2. When would you like to move in?
3. How many people will be living there?

Kind regards,
{{agent_name}}';
