CREATE TABLE "push_config" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"public_key" text NOT NULL,
	"private_key_enc" text NOT NULL,
	"times" jsonb DEFAULT '["08:00","13:00","17:30"]'::jsonb NOT NULL,
	"saturday_times" jsonb DEFAULT '["08:00"]'::jsonb NOT NULL,
	"alert_failures" boolean DEFAULT true NOT NULL,
	"last_outage" text,
	"last_slot" text,
	"last_keys" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "push_devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"label" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "push_devices_endpoint_idx" ON "push_devices" USING btree ("endpoint");