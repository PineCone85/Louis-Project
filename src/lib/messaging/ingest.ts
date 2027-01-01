import { and, asc, eq, inArray, isNull, lte, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { clients, messages, notifications, type Client, type Message, type Settings, type WhatsAppMedia, type WhatsAppProspects } from "@/lib/db/schema";
import { isAutomatedEmail } from "@/lib/gmail/mime";
import { parseProperty24Enquiry, type Property24Enquiry } from "@/lib/email/property24";
import type { ParsedEmail } from "@/lib/email/types";
import { sanitizeEmailHtml } from "@/lib/sanitize";
import { truncate } from "@/lib/format";
import { formatPhoneLocal, waIdToPhone } from "@/lib/phone";
import type { WhatsAppEcho } from "@/lib/whatsapp/webhook";
import { evaluateAutoReply } from "@/lib/auto-reply/engine";
import { whatsAppAnswersEnquiries } from "@/lib/whatsapp/accounts";
import { dispatchWorkflowEvent } from "@/lib/workflows/engine";
import { answeredRecently, listingKey } from "./auto-reply-guard";
import { reopenAfterNewEnquiry } from "./enquiry-stages";
import { isStopReply } from "./rental-match";
import { stopSuggestions } from "./rental-suggestions";
import { findClientByEmail, findClientByPhone } from "./matching";
import { createNotification } from "./notifications";
import { logActivity } from "./activity";
import { mentionsProperty, property24Link, wantsToBuy } from "./property-mention";
import { nameFromContact, splitName } from "@/lib/email-address";

const MAX_TEXT = 200_000;
const MAX_HTML = 400_000;

export type IngestResult = { message: Message | null; created: boolean; client: Client | null };

async function hasPriorMessages(channel: string, contactAddress: string): Promise<boolean> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(messages)
    .where(and(eq(messages.channel, channel), eq(messages.contactAddress, contactAddress)));
  return (row?.count ?? 0) > 0;
}

async function touchClient(client: Client, direction: "inbound" | "outbound", at: Date): Promise<void> {
  await db
    .update(clients)
    .set({
      lastContactAt: sql`greatest(coalesce(${clients.lastContactAt}, ${at}), ${at})`,
      ...(direction === "inbound" ? { lastInboundAt: sql`greatest(coalesce(${clients.lastInboundAt}, ${at}), ${at})` } : {}),
    })
    .where(eq(clients.id, client.id));
}

// ---------------------------------------------------------------------------
// Email
// ---------------------------------------------------------------------------

/** Creates a client from the sender of a new incoming email and links the sender's earlier messages. */
async function createClientFromEmail(contact: { name: string | null; address: string }, enquiry: Property24Enquiry | null = null): Promise<Client> {
  const { firstName, lastName } = nameFromContact(contact.name, contact.address);
  const [created] = await db
    .insert(clients)
    .values({
      firstName,
      lastName,
      email: contact.address.toLowerCase(),
      ...(enquiry
        ? {
            phone: enquiry.phone,
            clientType: "tenant",
            source: "Property24",
            notes: [
              "Property24 enquiry",
              enquiry.propertyAddress && `Property: ${enquiry.propertyAddress}`,
              enquiry.webRef && `Web ref: ${enquiry.webRef}`,
              enquiry.price && `Asking: ${enquiry.price}`,
              enquiry.message && `Message: ${enquiry.message}`,
            ]
              .filter(Boolean)
              .join("\n"),
          }
        : { source: "Email enquiry" }),
    })
    .returning();
  await logActivity({
    clientId: created.id,
    type: "client_created",
    title: "Client added automatically",
    body: enquiry ? `Created from a Property24 enquiry (${enquiry.webRef ?? "no web ref"})` : `Created from an email sent by ${contact.address}`,
  });
  await relinkMessagesForClient(created);
  await dispatchWorkflowEvent({ trigger: "client.created", client: created });
  return created;
}

/** Automatic replies are never sent for mail older than this, for example after a mailbox was reconnected. */
const AUTO_REPLY_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export type IngestEmailInput = {
  parsed: ParsedEmail;
  accountEmail: string;
  /** The connected mailbox the message came from. */
  accountId: string | null;
  /** Addresses of every connected mailbox, so mail between the agent's own mailboxes is not mistaken for a client. */
  selfAddresses?: string[];
  /** Messages that pre-date the connection are stored silently: no notification, no automatic reply. */
  historical: boolean;
  settings: Settings;
};

export async function ingestEmail(input: IngestEmailInput): Promise<IngestResult> {
  const { parsed, settings } = input;
  const self = input.accountEmail.toLowerCase();
  const selves = new Set([self, ...(input.selfAddresses ?? []).map((a) => a.toLowerCase())]);
  const fromSelf = (parsed.from && selves.has(parsed.from.address)) || parsed.labelIds.includes("SENT");
  const direction: "inbound" | "outbound" = fromSelf ? "outbound" : "inbound";

  let counterpart = direction === "inbound" ? parsed.from : (parsed.to.find((a) => !selves.has(a.address)) ?? parsed.to[0] ?? null);
  // Property24 sends enquiries from its own no-reply address "on behalf of" the enquirer, whose details
  // are in the body. Treat the enquirer as the sender, so they become the client and receive the reply.
  const property24 = direction === "inbound" ? parseProperty24Enquiry(parsed) : null;
  if (property24?.email) counterpart = { name: property24.name, address: property24.email };
  const automated = property24?.email ? false : isAutomatedEmail(parsed);
  if (!counterpart && direction === "outbound") counterpart = parsed.cc.find((a) => !selves.has(a.address)) ?? null;
  if (!counterpart) return { message: null, created: false, client: null };
  // Only hold a Property24 enquiry back (to see whether the enquirer also writes on WhatsApp) when WhatsApp
  // replies are on. Without them there is nothing to wait for, so the email reply goes out straight away.
  const holdForWhatsApp = Boolean(property24?.email) && (await whatsAppAnswersEnquiries(settings));

  if (direction === "outbound" && !settings.syncSentMail) return { message: null, created: false, client: null };

  let client = await findClientByEmail(counterpart.address);
  if (!client) {
    if (direction === "outbound") return { message: null, created: false, client: null };
    const willCreateClient = settings.autoCreateClients && !input.historical && Boolean(property24?.email);
    if (!settings.trackUnknownSenders && !willCreateClient) return { message: null, created: false, client: null };
  }

  // A message is stored once even when several mailboxes hold a copy (the agent's other address on
  // CC, or a client writing to both addresses). Mail sent from the CRM is also stored before the
  // provider's sent copy is synchronised, and Outlook assigns a new id when a draft moves to Sent
  // Items, so the RFC Message-ID is the stable identity.
  if (parsed.messageIdHeader) {
    const existing = await db.query.messages.findFirst({
      where: and(eq(messages.channel, "email"), eq(messages.messageIdHeader, parsed.messageIdHeader)),
      orderBy: [asc(messages.createdAt)],
      columns: { id: true, externalId: true, accountId: true, threadId: true, direction: true },
    });
    if (existing) {
      const ownRow = existing.accountId === null || existing.accountId === input.accountId;
      if (ownRow && existing.direction === "outbound" && direction === "outbound" && (existing.externalId !== parsed.id || !existing.accountId)) {
        // Point the CRM-sent row at the provider's copy, unless that id is already taken by another row.
        const taken = await db.query.messages.findFirst({
          where: and(eq(messages.channel, "email"), eq(messages.externalId, parsed.id)),
          columns: { id: true },
        });
        if (!taken) {
          await db
            .update(messages)
            .set({ externalId: parsed.id, accountId: existing.accountId ?? input.accountId, threadId: existing.threadId ?? parsed.threadId })
            .where(eq(messages.id, existing.id));
        } else if (!existing.accountId) {
          await db.update(messages).set({ accountId: input.accountId }).where(eq(messages.id, existing.id));
        }
      }
      return { message: null, created: false, client };
    }
  }

  const isNewContact = !(await hasPriorMessages("email", counterpart.address));
  const bodyHtml = parsed.html ? sanitizeEmailHtml(parsed.html).slice(0, MAX_HTML) : null;

  const [inserted] = await db
    .insert(messages)
    .values({
      channel: "email",
      direction,
      clientId: client?.id ?? null,
      accountId: input.accountId,
      contactName: counterpart.name,
      contactAddress: counterpart.address,
      externalId: parsed.id,
      threadId: parsed.threadId,
      subject: parsed.subject || null,
      snippet: truncate(parsed.snippet || parsed.text, 200) || null,
      bodyText: parsed.text.slice(0, MAX_TEXT),
      bodyHtml,
      fromAddress: parsed.from?.address ?? null,
      toAddresses: parsed.to,
      ccAddresses: parsed.cc,
      messageIdHeader: parsed.messageIdHeader,
      inReplyTo: parsed.inReplyTo,
      referencesHeader: parsed.references,
      attachments: parsed.attachments,
      autoReplyPending: holdForWhatsApp,
      status: direction === "inbound" ? "received" : "sent",
      readAt: direction === "outbound" || input.historical ? new Date() : null,
      sentAt: parsed.sentAt,
    })
    .onConflictDoNothing({ target: [messages.channel, messages.externalId] })
    .returning();

  if (!inserted) return { message: null, created: false, client };

  // Someone who wrote on WhatsApp first is already in the pipeline, without an email address.
  let joined = false;
  if (!client && direction === "inbound" && !input.historical && property24?.email && property24.phone) {
    const byPhone = await findClientByPhone(property24.phone);
    if (byPhone && !byPhone.email) {
      const [updated] = await db.update(clients).set({ email: counterpart.address.toLowerCase(), updatedAt: new Date() }).where(eq(clients.id, byPhone.id)).returning();
      client = updated;
      joined = true;
      inserted.clientId = client.id;
      await relinkMessagesForClient(client);
    }
  }

  // Only a Property24 enquiry becomes a client automatically. Other senders are never added.
  let autoCreated = false;
  if (!client && direction === "inbound" && !input.historical && settings.autoCreateClients && property24?.email) {
    try {
      client = await createClientFromEmail(counterpart, property24);
      autoCreated = true;
      inserted.clientId = client.id;
    } catch (error) {
      console.error("[ingest] could not create a client from an email:", error);
    }
  }

  if (client) await touchClient(client, direction, parsed.sentAt);

  if (direction === "inbound" && !input.historical) {
    await createNotification({
      type: "email_received",
      clientId: client?.id ?? null,
      messageId: inserted.id,
      title: autoCreated
        ? `New client from email: ${counterpart.name ?? counterpart.address}`
        : client
          ? `New email from ${client.firstName} ${client.lastName}`.trim()
          : `New email from ${counterpart.name ?? counterpart.address}`,
      body: parsed.subject || truncate(parsed.text, 120),
    });
    // With WhatsApp connected, a Property24 enquiry is answered later (see processPendingProperty24Replies): by WhatsApp if the
    // enquirer also writes there, otherwise by email.
    const alreadyAnswered = property24?.email ? await answeredRecently(inserted.contactAddress, listingKey(property24)) : false;
    // A second email about a listing answered in the last 24 hours is a duplicate, not a new enquiry.
    if (client && !autoCreated && property24?.email && !alreadyAnswered) {
      try {
        client = await reopenAfterNewEnquiry(client, inserted, property24, settings);
      } catch (error) {
        console.error("[ingest] could not reopen a client who enquired again:", error);
      }
    }
    // Every Property24 enquiry that is not answered leaves a note on the client, with the reason.
    const noteNotReplied = async (reason: string) => {
      if (!property24?.email || !client) return;
      try {
        await logActivity({
          clientId: client.id,
          type: "auto_reply_skipped",
          title: "Automatic reply not sent",
          body: `${property24.webRef ? `Enquiry ${property24.webRef}: ` : ""}${reason}`,
        });
      } catch (error) {
        console.error("[ingest] could not record why no reply was sent:", error);
      }
    };
    const askedToStop = client !== null && !property24 && isStopReply(parsed.text);
    if (client && askedToStop) {
      try {
        await stopSuggestions(client);
      } catch (error) {
        console.error("[ingest] could not record that a client asked to stop:", error);
      }
    }
    if (alreadyAnswered) {
      await noteNotReplied("This person was already sent a reply about the same property in the last 24 hours.");
    } else if (!inserted.autoReplyPending) {
      const outcome = await evaluateAutoReply({
        channel: "email",
        message: inserted,
        // A client created from this very email is still a new enquiry for "unknown contact" rules.
        client: autoCreated || joined ? null : client,
        isNewContact,
        settings,
        // Automatic replies go only to clients and Property24 enquirers, never to other unknown senders.
        skipCooldown: Boolean(property24?.email),
        safeToReply: !automated && !askedToStop && (client !== null || Boolean(property24?.email)) && Date.now() - parsed.sentAt.getTime() < AUTO_REPLY_MAX_AGE_MS,
      });
      if (!outcome.sent) await noteNotReplied(outcome.reason);
    }
    await dispatchWorkflowEvent({
      trigger: "message.received",
      client,
      message: inserted,
      contact: { name: counterpart.name, address: counterpart.address },
      extra: { is_new_contact: isNewContact, safe_to_reply: !automated && !askedToStop },
    });
  } else if (direction === "outbound" && !input.historical && client) {
    await dispatchWorkflowEvent({ trigger: "message.sent", client, message: inserted, contact: { name: counterpart.name, address: counterpart.address } });
  }

  return { message: inserted, created: true, client };
}

// ---------------------------------------------------------------------------
// WhatsApp
// ---------------------------------------------------------------------------

/** Adds the sender of a WhatsApp message to the pipeline and links their earlier messages. */
async function createClientFromWhatsApp(phone: string, profileName: string | null, text: string): Promise<Client> {
  const name = splitName(profileName);
  const link = property24Link(text);
  const [created] = await db
    .insert(clients)
    .values({
      firstName: name.firstName || formatPhoneLocal(phone),
      lastName: name.lastName,
      phone,
      clientType: wantsToBuy(text) ? "buyer" : "tenant",
      source: "WhatsApp",
      notes: ["WhatsApp enquiry", link && `Listing: ${link}`, text && `Message: ${truncate(text, 1000)}`].filter(Boolean).join("\n"),
    })
    .returning();
  await logActivity({ clientId: created.id, type: "client_created", title: "Client added automatically", body: "Created from a WhatsApp message about a property" });
  await relinkMessagesForClient(created);
  await dispatchWorkflowEvent({ trigger: "client.created", client: created });
  return created;
}

export type IngestWhatsAppInput = {
  waMessageId: string;
  /** The business number the message was sent to. */
  waPhoneNumberId: string | null;
  fromWaId: string;
  profileName: string | null;
  timestamp: Date;
  type: string;
  text: string | null;
  media: WhatsAppMedia | null;
  settings: Settings;
  /** False for messages that are too old to answer. */
  recent?: boolean;
  /** The agent wrote to this person in the weeks before this message. */
  agentWroteBefore?: boolean;
  /** The agent wrote to this person in the hours before this message. */
  inConversation?: boolean;
  /** Which new contacts become a client. Without it, none do. */
  prospects?: WhatsAppProspects;
};

export async function ingestWhatsApp(input: IngestWhatsAppInput): Promise<IngestResult> {
  const phone = waIdToPhone(input.fromWaId);
  let client = await findClientByPhone(phone);
  const isNewContact = !input.agentWroteBefore && !(await hasPriorMessages("whatsapp", phone));
  const safeToReply = input.type !== "reaction" && input.recent !== false;
  const body = input.text ?? "";

  const [inserted] = await db
    .insert(messages)
    .values({
      channel: "whatsapp",
      direction: "inbound",
      clientId: client?.id ?? null,
      contactName: input.profileName,
      contactAddress: phone,
      externalId: input.waMessageId,
      waPhoneNumberId: input.waPhoneNumberId,
      threadId: null,
      subject: null,
      snippet: truncate(body, 200) || null,
      bodyText: body,
      mediaType: input.type,
      media: input.media,
      status: "received",
      readAt: null,
      sentAt: input.timestamp,
    })
    .onConflictDoNothing({ target: [messages.channel, messages.externalId] })
    .returning();

  if (!inserted) return { message: null, created: false, client };

  let autoCreated = false;
  const wanted = input.prospects === "all" || (input.prospects === "property" && !input.agentWroteBefore && mentionsProperty(body));
  if (!client && wanted && input.type !== "reaction") {
    try {
      client = await createClientFromWhatsApp(phone, input.profileName, body);
      autoCreated = true;
      inserted.clientId = client.id;
    } catch (error) {
      console.error("[ingest] could not create a client from a WhatsApp message:", error);
    }
  }

  if (client) await touchClient(client, "inbound", input.timestamp);

  await createNotification({
    type: "whatsapp_received",
    clientId: client?.id ?? null,
    messageId: inserted.id,
    title: client
      ? `New WhatsApp message from ${client.firstName} ${client.lastName}`.trim()
      : `New WhatsApp message from ${input.profileName ?? phone}`,
    body: truncate(body, 120) || (input.type !== "text" ? `Sent a ${input.type}` : null),
  });

  await evaluateAutoReply({
    channel: "whatsapp",
    message: inserted,
    // Someone added from this very message is still a new enquiry for "unknown contact" rules.
    client: autoCreated ? null : client,
    isNewContact,
    settings: input.settings,
    safeToReply,
    agentWroteBefore: input.agentWroteBefore,
    inConversation: input.inConversation,
  });
  await dispatchWorkflowEvent({
    trigger: "message.received",
    client,
    message: inserted,
    contact: { name: input.profileName, address: phone },
    extra: { is_new_contact: isNewContact, safe_to_reply: safeToReply },
  });

  return { message: inserted, created: true, client };
}

/**
 * Records a message the agent sent from the WhatsApp Business app on their phone (coexistence), so the
 * timeline shows both sides of the conversation. No automations run for these.
 */
export async function ingestWhatsAppEcho(input: WhatsAppEcho & { isAutoReply?: boolean; status?: string }): Promise<IngestResult> {
  const phone = waIdToPhone(input.to);
  const client = await findClientByPhone(phone);
  const body = input.text ?? "";
  const [inserted] = await db
    .insert(messages)
    .values({
      channel: "whatsapp",
      direction: "outbound",
      clientId: client?.id ?? null,
      contactAddress: phone,
      externalId: input.id,
      waPhoneNumberId: input.phoneNumberId,
      snippet: truncate(body, 200) || null,
      bodyText: body,
      mediaType: input.type,
      media: input.media,
      status: input.status ?? "sent",
      isAutoReply: input.isAutoReply ?? false,
      readAt: new Date(),
      sentAt: input.timestamp,
    })
    .onConflictDoNothing({ target: [messages.channel, messages.externalId] })
    .returning();
  if (!inserted) return { message: null, created: false, client };
  if (client) await touchClient(client, "outbound", input.timestamp);
  // Answering on the phone means the messages before it were read there.
  if (!input.isAutoReply) {
    const read = await db
      .update(messages)
      .set({ readAt: new Date() })
      .where(and(eq(messages.channel, "whatsapp"), eq(messages.contactAddress, phone), eq(messages.direction, "inbound"), isNull(messages.readAt), lte(messages.sentAt, input.timestamp)))
      .returning({ id: messages.id });
    if (read.length > 0) {
      await db.update(notifications).set({ readAt: new Date() }).where(and(inArray(notifications.messageId, read.map((m) => m.id)), isNull(notifications.readAt)));
    }
  }
  return { message: inserted, created: true, client };
}

/** Links messages from a contact to a client, used when a client is created or their details change. */
export async function relinkMessagesForClient(client: Client): Promise<number> {
  const emailAddresses = [client.email, client.alternateEmail].filter((v): v is string => Boolean(v));
  const phones = [client.phone, client.alternatePhone].filter((v): v is string => Boolean(v));
  let linked = 0;
  for (const address of emailAddresses) {
    const rows = await db
      .update(messages)
      .set({ clientId: client.id })
      .where(and(eq(messages.channel, "email"), eq(messages.contactAddress, address), sql`${messages.clientId} is null`))
      .returning({ id: messages.id });
    linked += rows.length;
  }
  for (const phone of phones) {
    const rows = await db
      .update(messages)
      .set({ clientId: client.id })
      .where(and(eq(messages.channel, "whatsapp"), eq(messages.contactAddress, phone), sql`${messages.clientId} is null`))
      .returning({ id: messages.id });
    linked += rows.length;
  }
  if (linked > 0) {
    await db.execute(sql`
      update notifications set client_id = ${client.id}
      where client_id is null and message_id in (select id from messages where client_id = ${client.id})
    `);
    await db.execute(sql`
      update clients set
        last_contact_at = (select max(sent_at) from messages where client_id = ${client.id}),
        last_inbound_at = (select max(sent_at) from messages where client_id = ${client.id} and direction = 'inbound')
      where id = ${client.id}
    `);
  }
  return linked;
}
