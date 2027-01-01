-- The agent's new wording for the first reply to a property enquiry, by email and, in business hours, on WhatsApp.
-- The email text it replaces is kept as a template of its own, so the change can be undone in Settings.
INSERT INTO "message_templates" ("name", "channel", "subject", "body")
SELECT left("name", 100) || ' (old wording)', "channel", "subject", "body" FROM "message_templates"
WHERE "body" ~* 'getting\s+in\s+touch\s+regarding' AND "id" IN (SELECT "template_id" FROM "auto_reply_rules" WHERE "channel" = 'email' AND "enabled");
--> statement-breakpoint
UPDATE "message_templates" SET "body" = '{{greeting}},

Thank you for getting in touch regarding this property{{if property_link}}: {{property_link}}{{end}}. It''s a great unit and I''d love to arrange a viewing for you.

Please let me know what days and times would work for you (weekdays after work or on a Saturday morning perhaps).

Just drop me a WhatsApp on {{agent_phone}} and I''ll get back to you as soon as possible with some viewing time slots.

Regards,
Louis', "updated_at" = now()
WHERE "body" ~* 'getting\s+in\s+touch\s+regarding' AND "id" IN (SELECT "template_id" FROM "auto_reply_rules" WHERE "channel" = 'email' AND "enabled");
--> statement-breakpoint
UPDATE "message_templates" SET "body" = '{{greeting}},

Thank you for getting in touch regarding this property{{if property_link}}: {{property_link}}{{end}}. It''s a great unit and I''d love to arrange a viewing for you.

Please let me know what days and times would work for you (weekdays after work or on a Saturday morning perhaps).

Just reply here and I''ll get back to you as soon as possible with some viewing time slots.

Regards,
Louis', "updated_at" = now()
WHERE "name" = 'WhatsApp: property enquiry' AND "channel" = 'whatsapp';
