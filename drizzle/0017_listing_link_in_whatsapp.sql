-- The after hours and weekend WhatsApp replies name the listing in their opening sentence, as the business hours reply does.
-- Only the end of that sentence changes, so the agent's own edits stay. A text without the sentence, or with the link already in it, is left alone.
UPDATE "message_templates"
SET "body" = regexp_replace("body", '(getting\s+in\s+touch)\s*([.!])', '\1{{if property_link}} regarding this property: {{property_link}}{{end}}\2', 'i'), "updated_at" = now()
WHERE "body" ~* 'getting\s+in\s+touch\s*[.!]' AND "body" !~* 'property_link'
  AND "id" IN (SELECT "template_id" FROM "auto_reply_rules" WHERE "channel" = 'whatsapp' AND "trigger_type" IN ('weekly', 'outside_hours'));
