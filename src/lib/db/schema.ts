import { sql } from "drizzle-orm";
import type { Stage } from "@/lib/pipeline";
import type { WorkflowAction, WorkflowCondition, WorkflowStep } from "@/lib/workflows/types";
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

// ---------------------------------------------------------------------------
// Clients and pipeline
// ---------------------------------------------------------------------------

export const clients = pgTable(
  "clients",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    firstName: text("first_name").notNull(),
    lastName: text("last_name").notNull().default(""),
    email: text("email"),
    alternateEmail: text("alternate_email"),
    phone: text("phone"),
    alternatePhone: text("alternate_phone"),
    clientType: text("client_type").notNull().default("buyer"),
    stage: text("stage").notNull().default("prospect"),
    stageChangedAt: timestamp("stage_changed_at", { withTimezone: true }).notNull().defaultNow(),
    source: text("source"),
    budgetMin: bigint("budget_min", { mode: "number" }),
    budgetMax: bigint("budget_max", { mode: "number" }),
    preferredAreas: text("preferred_areas"),
    requirements: text("requirements"),
    notes: text("notes"),
    /** The person asked not to hear about other properties, so new rentals are not matched to them. */
    noSuggestions: boolean("no_suggestions").notNull().default(false),
    nextFollowUpAt: timestamp("next_follow_up_at", { withTimezone: true }),
    lastContactAt: timestamp("last_contact_at", { withTimezone: true }),
    lastInboundAt: timestamp("last_inbound_at", { withTimezone: true }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index("clients_email_idx").on(t.email),
    index("clients_alternate_email_idx").on(t.alternateEmail),
    index("clients_phone_idx").on(t.phone),
    index("clients_alternate_phone_idx").on(t.alternatePhone),
    index("clients_stage_idx").on(t.stage),
  ],
);

export const properties = pgTable(
  "properties",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    reference: text("reference"),
    status: text("status").notNull().default("available"),
    propertyType: text("property_type").notNull().default("house"),
    listingType: text("listing_type").notNull().default("sale"),
    price: bigint("price", { mode: "number" }),
    address: text("address"),
    suburb: text("suburb"),
    city: text("city"),
    province: text("province"),
    postalCode: text("postal_code"),
    bedrooms: integer("bedrooms"),
    bathrooms: real("bathrooms"),
    parking: integer("parking"),
    floorSize: integer("floor_size"),
    erfSize: integer("erf_size"),
    description: text("description"),
    features: text("features"),
    listingUrl: text("listing_url"),
    notes: text("notes"),
    ...timestamps,
  },
  (t) => [index("properties_status_idx").on(t.status)],
);

export const clientProperties = pgTable(
  "client_properties",
  {
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    propertyId: uuid("property_id")
      .notNull()
      .references(() => properties.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("suggested"),
    notes: text("notes"),
    viewingAt: timestamp("viewing_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.clientId, t.propertyId] })],
);

// ---------------------------------------------------------------------------
// Communication
// ---------------------------------------------------------------------------

export type EmailAddress = { name: string | null; address: string };
export type EmailAttachment = {
  attachmentId: string;
  filename: string;
  mimeType: string;
  size: number;
};
export type WhatsAppMedia = {
  id: string;
  mimeType: string | null;
  filename: string | null;
  caption: string | null;
  sha256: string | null;
};

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    channel: text("channel").notNull(),
    direction: text("direction").notNull(),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    /** The connected mailbox an email belongs to. Null for WhatsApp and for legacy rows. */
    accountId: uuid("account_id").references(() => emailAccounts.id, { onDelete: "set null" }),
    /**
     * WhatsApp: the business number (Meta phone number id) the conversation runs through, so replies
     * go out from the number the contact wrote to. Null for email and for rows from before numbers
     * could be connected in the app.
     */
    waPhoneNumberId: text("wa_phone_number_id"),
    contactName: text("contact_name"),
    contactAddress: text("contact_address").notNull(),
    externalId: text("external_id"),
    threadId: text("thread_id"),
    subject: text("subject"),
    snippet: text("snippet"),
    bodyText: text("body_text"),
    bodyHtml: text("body_html"),
    fromAddress: text("from_address"),
    toAddresses: jsonb("to_addresses").$type<EmailAddress[]>(),
    ccAddresses: jsonb("cc_addresses").$type<EmailAddress[]>(),
    messageIdHeader: text("message_id_header"),
    inReplyTo: text("in_reply_to"),
    referencesHeader: text("references_header"),
    attachments: jsonb("attachments").$type<EmailAttachment[]>(),
    mediaType: text("media_type"),
    media: jsonb("media").$type<WhatsAppMedia>(),
    status: text("status").notNull().default("received"),
    errorMessage: text("error_message"),
    isAutoReply: boolean("is_auto_reply").notNull().default(false),
    autoReplyRuleId: uuid("auto_reply_rule_id"),
    /** A Property24 enquiry waiting to see whether the enquirer also writes on WhatsApp, before an email reply goes out. */
    autoReplyPending: boolean("auto_reply_pending").notNull().default(false),
    readAt: timestamp("read_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("messages_channel_external_idx").on(t.channel, t.externalId),
    index("messages_client_idx").on(t.clientId, t.sentAt),
    index("messages_contact_idx").on(t.channel, t.contactAddress),
    index("messages_thread_idx").on(t.threadId),
    index("messages_sent_at_idx").on(t.sentAt),
    index("messages_message_id_header_idx").on(t.channel, t.messageIdHeader),
  ],
);

export const activities = pgTable(
  "activities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    title: text("title").notNull(),
    body: text("body"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("activities_client_idx").on(t.clientId, t.createdAt)],
);

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    type: text("type").notNull(),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "cascade" }),
    messageId: uuid("message_id").references(() => messages.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    body: text("body"),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("notifications_unread_idx").on(t.readAt, t.createdAt)],
);

// ---------------------------------------------------------------------------
// Templates and automatic replies
// ---------------------------------------------------------------------------

export const templates = pgTable("message_templates", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  channel: text("channel").notNull().default("any"),
  subject: text("subject"),
  body: text("body").notNull(),
  ...timestamps,
});

export const autoReplyRules = pgTable("auto_reply_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  channel: text("channel").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  triggerType: text("trigger_type").notNull().default("any"),
  keywords: jsonb("keywords").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  applyTo: text("apply_to").notNull().default("all"),
  stages: jsonb("stages").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  cooldownHours: integer("cooldown_hours").notNull().default(24),
  oncePerThread: boolean("once_per_thread").notNull().default(true),
  /** Only answers messages that contain a link to a property, and never a landlord or seller. */
  propertyLinkOnly: boolean("property_link_only").notNull().default(false),
  /** For the "away" trigger: the rule fires only between these two instants. */
  awayFrom: timestamp("away_from", { withTimezone: true }),
  awayUntil: timestamp("away_until", { withTimezone: true }),
  /** For the "weekly" trigger: the recurring window during which the rule fires. */
  weekly: jsonb("weekly").$type<WeeklyWindow>(),
  templateId: uuid("template_id")
    .notNull()
    .references(() => templates.id, { onDelete: "restrict" }),
  position: integer("position").notNull().default(0),
  timesTriggered: integer("times_triggered").notNull().default(0),
  lastTriggeredAt: timestamp("last_triggered_at", { withTimezone: true }),
  ...timestamps,
});

export const autoReplyLog = pgTable(
  "auto_reply_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ruleId: uuid("rule_id")
      .notNull()
      .references(() => autoReplyRules.id, { onDelete: "cascade" }),
    channel: text("channel").notNull(),
    contactAddress: text("contact_address").notNull(),
    threadId: text("thread_id"),
    inboundMessageId: uuid("inbound_message_id").references(() => messages.id, { onDelete: "set null" }),
    sentMessageId: uuid("sent_message_id").references(() => messages.id, { onDelete: "set null" }),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("auto_reply_log_contact_idx").on(t.channel, t.contactAddress, t.sentAt)],
);

// ---------------------------------------------------------------------------
// Settings and integrations (single-row tables)
// ---------------------------------------------------------------------------

/**
 * `days` lists the working weekdays (0 = Sunday). `start`/`end` are the default
 * hours; `overrides` holds different hours for specific days, keyed by weekday.
 */
export type BusinessHours = { days: number[]; start: string; end: string; overrides?: Record<string, { start: string; end: string }> };

/** A weekly recurring window, e.g. Friday 17:30 to Monday 08:00 (0 = Sunday). */
export type WeeklyWindow = { fromDay: number; fromTime: string; untilDay: number; untilTime: string };

export const settings = pgTable("settings", {
  id: integer("id").primaryKey().default(1),
  agentName: text("agent_name").notNull().default(""),
  agencyName: text("agency_name").notNull().default(""),
  agentPhone: text("agent_phone").notNull().default(""),
  emailSignature: text("email_signature").notNull().default(""),
  timezone: text("timezone").notNull().default("Africa/Johannesburg"),
  defaultCountry: text("default_country").notNull().default("ZA"),
  currency: text("currency").notNull().default("ZAR"),
  businessHours: jsonb("business_hours")
    .$type<BusinessHours>()
    .notNull()
    .default(sql`'{"days":[1,2,3,4,5],"start":"08:00","end":"17:00"}'::jsonb`),
  emailAutoRepliesEnabled: boolean("email_auto_replies_enabled").notNull().default(false),
  whatsappAutoRepliesEnabled: boolean("whatsapp_auto_replies_enabled").notNull().default(false),
  trackUnknownSenders: boolean("track_unknown_senders").notNull().default(true),
  /** Turn the sender of a new incoming email into a client automatically. */
  autoCreateClients: boolean("auto_create_clients").notNull().default(true),
  syncSentMail: boolean("sync_sent_mail").notNull().default(true),
  /** Custom pipeline stages. Null means the built-in default pipeline. */
  pipelineStages: jsonb("pipeline_stages").$type<Stage[]>(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Workflows: trigger + conditions + actions, with a run log and message drafts
// ---------------------------------------------------------------------------

export const workflows = pgTable("workflows", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  description: text("description"),
  enabled: boolean("enabled").notNull().default(true),
  trigger: text("trigger").notNull(),
  matchMode: text("match_mode").notNull().default("all"),
  conditions: jsonb("conditions").$type<WorkflowCondition[]>().notNull().default(sql`'[]'::jsonb`),
  actions: jsonb("actions").$type<WorkflowAction[]>().notNull().default(sql`'[]'::jsonb`),
  position: integer("position").notNull().default(0),
  timesTriggered: integer("times_triggered").notNull().default(0),
  lastTriggeredAt: timestamp("last_triggered_at", { withTimezone: true }),
  ...timestamps,
});

export const workflowRuns = pgTable(
  "workflow_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    trigger: text("trigger").notNull(),
    status: text("status").notNull().default("completed"),
    subject: text("subject").notNull().default(""),
    dedupeKey: text("dedupe_key"),
    steps: jsonb("steps").$type<WorkflowStep[]>().notNull().default(sql`'[]'::jsonb`),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("workflow_runs_workflow_idx").on(t.workflowId, t.createdAt), uniqueIndex("workflow_runs_dedupe_idx").on(t.workflowId, t.dedupeKey)],
);

export const messageDrafts = pgTable(
  "message_drafts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    propertyId: uuid("property_id").references(() => properties.id, { onDelete: "set null" }),
    workflowId: uuid("workflow_id").references(() => workflows.id, { onDelete: "set null" }),
    channel: text("channel").notNull(),
    contactAddress: text("contact_address").notNull(),
    contactName: text("contact_name"),
    threadId: text("thread_id"),
    subject: text("subject"),
    body: text("body").notNull(),
    notes: text("notes"),
    reason: text("reason"),
    status: text("status").notNull().default("pending"),
    sentMessageId: uuid("sent_message_id"),
    ...timestamps,
  },
  (t) => [index("message_drafts_status_idx").on(t.status, t.createdAt), index("message_drafts_client_idx").on(t.clientId)],
);

export type EmailProvider = "gmail" | "outlook" | "imap";

/** Connection details of a mailbox reached directly over IMAP (reading) and SMTP (sending). */
export type MailServerConfig = {
  username: string;
  imap: { host: string; port: number; secure: boolean };
  smtp: { host: string; port: number; secure: boolean };
};

/** Progress through one IMAP folder. UIDs only mean something while the folder's UIDVALIDITY is unchanged. */
export type ImapFolderState = {
  path: string;
  uidValidity: string;
  /** The folder's UIDNEXT when tracking began: mail from here on is new mail, older mail belongs to the import. */
  liveFromUid: number;
  /** Highest UID at or above liveFromUid that has been processed. */
  lastUid: number;
  /** The import of the 30 days before liveFromUid works downwards from here. */
  backfillBeforeUid: number;
  backfillDone: boolean;
};

/** Provider-specific synchronisation cursors. */
export type EmailSyncState = {
  gmail?: { historyId?: string | null; backfillPageToken?: string | null };
  outlook?: {
    /** Next live delta or page URL to call for the inbox; null starts a fresh enumeration from liveSince. */
    inboxLink?: string | null;
    sentLink?: string | null;
    /** True once a deltaLink has been obtained, meaning the live cursor only returns new changes. */
    inboxReady?: boolean;
    sentReady?: boolean;
    /** Set when the initial date filter is rejected; enumeration then relies on client-side date checks. */
    filterUnsupported?: boolean;
    subscriptionError?: string | null;
    /** Fingerprint of the secret and endpoint the current subscription was registered with. */
    subscriptionConfig?: string;
    /**
     * Mail received at or after this instant (ISO) is tracked by the live delta cursors (inboxLink and
     * sentLink); older mail is imported separately by the backfill cursors. Absent on accounts that
     * were synchronised by the earlier single-cursor scheme, which are migrated on their next sync.
     */
    liveSince?: string;
    /** Next page of the one-off import of mail received before liveSince; null starts it again. */
    inboxBackfillLink?: string | null;
    sentBackfillLink?: string | null;
    inboxBackfillDone?: boolean;
    sentBackfillDone?: boolean;
  };
  imap?: {
    inbox?: ImapFolderState | null;
    /** Null when the server has no folder for sent mail. */
    sent?: ImapFolderState | null;
  };
};

/** Connected mailboxes. Gmail and Outlook accounts share one table and sync pipeline. */
export const emailAccounts = pgTable(
  "email_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provider: text("provider").$type<EmailProvider>().notNull(),
    emailAddress: text("email_address").notNull(),
    displayName: text("display_name"),
    /** OAuth refresh token, or for IMAP mailboxes the mail-server password. Always encrypted. */
    refreshTokenEnc: text("refresh_token_enc").notNull(),
    accessTokenEnc: text("access_token_enc"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    scopes: text("scopes").notNull().default(""),
    syncState: jsonb("sync_state").$type<EmailSyncState>().notNull().default(sql`'{}'::jsonb`),
    /** IMAP mailboxes only: servers, ports and username. */
    serverConfig: jsonb("server_config").$type<MailServerConfig>(),
    /** Gmail: the Pub/Sub topic being watched. Outlook: the change-notification subscription id. */
    watchId: text("watch_id"),
    watchExpiresAt: timestamp("watch_expires_at", { withTimezone: true }),
    backfillCompletedAt: timestamp("backfill_completed_at", { withTimezone: true }),
    syncLockedAt: timestamp("sync_locked_at", { withTimezone: true }),
    lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
    lastSyncError: text("last_sync_error"),
    lastSyncErrorAt: timestamp("last_sync_error_at", { withTimezone: true }),
    connectedAt: timestamp("connected_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("email_accounts_provider_address_idx").on(t.provider, t.emailAddress)],
);

export type WhatsAppProvider = "meta" | "sendpulse";
export type WhatsAppMode = "off" | "test" | "live";
export type WhatsAppProspects = "property" | "all" | "never";

/**
 * WhatsApp business numbers connected in the app through Meta's Embedded Signup. Each holds the
 * business integration token Meta issues for the customer's WhatsApp Business Account.
 */
export const whatsappAccounts = pgTable(
  "whatsapp_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    phoneNumberId: text("phone_number_id").notNull(),
    wabaId: text("waba_id").notNull(),
    displayPhoneNumber: text("display_phone_number"),
    verifiedName: text("verified_name"),
    accessTokenEnc: text("access_token_enc").notNull(),
    /** Two-step verification PIN set when the number was registered for the Cloud API. */
    pinEnc: text("pin_enc"),
    /** True when the number stays in use in the WhatsApp Business app on the agent's phone (coexistence). */
    coexistence: boolean("coexistence").notNull().default(false),
    registeredAt: timestamp("registered_at", { withTimezone: true }),
    /**
     * Who carries the messages. "meta": the Cloud API directly. "sendpulse": a SendPulse bot, for which
     * phoneNumberId is "sendpulse:<bot id>", wabaId is empty and the token is a SendPulse API key.
     */
    provider: text("provider").$type<WhatsAppProvider>().notNull().default("meta"),
    /** SendPulse only. "off": nothing is read or sent automatically. "test": only testPhones. "live": everyone. */
    mode: text("mode").$type<WhatsAppMode>().notNull().default("off"),
    /** Messages from before the last mode change are never imported or answered. */
    modeChangedAt: timestamp("mode_changed_at", { withTimezone: true }).notNull().defaultNow(),
    testPhones: jsonb("test_phones").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** Which new WhatsApp contacts are added to the pipeline. */
    prospects: text("prospects").$type<WhatsAppProspects>().notNull().default("property"),
    /** Secret part of the webhook address, encrypted. */
    webhookTokenEnc: text("webhook_token_enc"),
    syncedAt: timestamp("synced_at", { withTimezone: true }),
    lastError: text("last_error"),
    lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
    connectedAt: timestamp("connected_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("whatsapp_accounts_phone_number_idx").on(t.phoneNumberId)],
);

/** The last automatic WhatsApp reply per person. Claimed before sending, so messages sent in a burst get one reply. */
export const whatsappReplyClaims = pgTable("whatsapp_reply_claims", {
  phone: text("phone").primaryKey(),
  claimedAt: timestamp("claimed_at", { withTimezone: true }).notNull(),
});

/** Phones and browsers that agreed to receive notifications (Web Push). */
export const pushDevices = pgTable(
  "push_devices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    label: text("label").notNull().default(""),
    /** Why the last message to this device failed; cleared when one gets through. */
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("push_devices_endpoint_idx").on(t.endpoint)],
);

/** Single row: when summaries go out, what the last one covered, and the key pair that signs them. */
export const pushConfig = pgTable("push_config", {
  id: integer("id").primaryKey().default(1),
  publicKey: text("public_key").notNull(),
  privateKeyEnc: text("private_key_enc").notNull(),
  /** Local times ("HH:MM") of the summaries on Monday to Friday, and on Saturday. There are never any on Sunday. */
  times: jsonb("times").$type<string[]>().notNull().default(sql`'["08:00","13:00","17:30"]'::jsonb`),
  saturdayTimes: jsonb("saturday_times").$type<string[]>().notNull().default(sql`'["09:00"]'::jsonb`),
  /** Send a message straight away when an automatic reply fails or a mailbox cannot be read. */
  alertFailures: boolean("alert_failures").notNull().default(true),
  /** The mailbox outage that was reported last, so each one is reported once. */
  lastOutage: text("last_outage"),
  /** The last summary time that was handled, such as "2026-12-31 13:00", and the items waiting then. */
  lastSlot: text("last_slot"),
  lastKeys: jsonb("last_keys").$type<string[]>().notNull().default(sql`'[]'::jsonb`),
});

export const loginAttempts = pgTable("login_attempts", {
  key: text("key").primaryKey(),
  failedCount: integer("failed_count").notNull().default(0),
  firstFailedAt: timestamp("first_failed_at", { withTimezone: true }),
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
});

export type Client = typeof clients.$inferSelect;
export type NewClient = typeof clients.$inferInsert;
export type Property = typeof properties.$inferSelect;
export type NewProperty = typeof properties.$inferInsert;
export type ClientProperty = typeof clientProperties.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type NewMessage = typeof messages.$inferInsert;
export type Activity = typeof activities.$inferSelect;
export type Notification = typeof notifications.$inferSelect;
export type Template = typeof templates.$inferSelect;
export type AutoReplyRule = typeof autoReplyRules.$inferSelect;
export type Settings = typeof settings.$inferSelect;
export type EmailAccount = typeof emailAccounts.$inferSelect;
export type Workflow = typeof workflows.$inferSelect;
export type NewWorkflow = typeof workflows.$inferInsert;
export type WorkflowRun = typeof workflowRuns.$inferSelect;
export type MessageDraft = typeof messageDrafts.$inferSelect;
export type PushDevice = typeof pushDevices.$inferSelect;
export type PushConfig = typeof pushConfig.$inferSelect;
export type WhatsAppAccount = typeof whatsappAccounts.$inferSelect;
