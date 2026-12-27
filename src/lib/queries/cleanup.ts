import { and, desc, eq, inArray, isNull, notExists, notInArray, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { activities, clientProperties, clients, messages } from "@/lib/db/schema";

export type CleanupCandidate = {
  id: string;
  name: string;
  email: string | null;
  createdAt: Date;
  emailCount: number;
  lastSubject: string | null;
};

/**
 * Clients that were added automatically from an email ("Email enquiry", the old behaviour) and that nothing
 * has been done with since: no phone, notes, WhatsApp, linked property, reply from you, or activity other than
 * Foyer's own record of adding them and its automatic replies. Anything else is left for the agent to judge.
 */
function candidateFilter() {
  return and(
    eq(clients.source, "Email enquiry"),
    eq(clients.stage, "prospect"),
    isNull(clients.phone),
    or(isNull(clients.notes), eq(clients.notes, "")),
    notExists(db.select({ x: sql`1` }).from(clientProperties).where(eq(clientProperties.clientId, clients.id))),
    notExists(db.select({ x: sql`1` }).from(messages).where(and(eq(messages.clientId, clients.id), eq(messages.channel, "whatsapp")))),
    notExists(
      db
        .select({ x: sql`1` })
        .from(messages)
        .where(and(eq(messages.clientId, clients.id), eq(messages.direction, "outbound"), eq(messages.isAutoReply, false))),
    ),
    notExists(
      db
        .select({ x: sql`1` })
        .from(activities)
        .where(and(eq(activities.clientId, clients.id), notInArray(activities.type, ["client_created", "auto_reply_sent", "auto_reply_skipped", "messages_linked"]))),
    ),
  );
}

export async function listCleanupCandidates(): Promise<CleanupCandidate[]> {
  const rows = await db
    .select({
      id: clients.id,
      firstName: clients.firstName,
      lastName: clients.lastName,
      email: clients.email,
      createdAt: clients.createdAt,
      emailCount: sql<number>`(select count(*)::int from ${messages} m where m.client_id = "clients"."id")`,
      lastSubject: sql<string | null>`(select m.subject from ${messages} m where m.client_id = "clients"."id" order by m.sent_at desc limit 1)`,
    })
    .from(clients)
    .where(candidateFilter())
    .orderBy(desc(clients.createdAt))
    .limit(500);
  return rows.map((r) => ({ id: r.id, name: `${r.firstName} ${r.lastName}`.trim(), email: r.email, createdAt: r.createdAt, emailCount: r.emailCount, lastSubject: r.lastSubject }));
}

/** Of the given ids, those that are still safe to delete (re-checked at delete time). */
export async function filterDeletable(ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await db.select({ id: clients.id }).from(clients).where(and(inArray(clients.id, ids), candidateFilter()));
  return rows.map((r) => r.id);
}
