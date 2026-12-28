import { and, asc, desc, eq, ilike, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { activities, clientProperties, clients, messages, properties, type Client } from "@/lib/db/schema";
import { stageKeys } from "@/lib/pipeline";
import { getStages } from "./settings";

export type ClientListItem = Client & { unreadCount: number; propertyCount: number };

export type ClientListFilters = {
  search?: string;
  stage?: string;
  /** Only clients in one of these stages. */
  stages?: string[];
  attention?: boolean;
  followUps?: boolean;
  includeArchived?: boolean;
  sort?: "recent" | "name" | "stage" | "created";
};

// "clients"."id" is spelled out: in a select list Drizzle writes ${clients.id} as a bare "id", which inside the
// subquery means messages.id, so nothing is ever counted.
const unreadCountSql = sql<number>`(select count(*)::int from messages m where m.client_id = "clients"."id" and m.direction = 'inbound' and m.read_at is null)`;
const propertyCountSql = sql<number>`(select count(*)::int from client_properties cp where cp.client_id = "clients"."id")`;

export async function listClients(filters: ClientListFilters = {}): Promise<ClientListItem[]> {
  const conditions = [];
  if (!filters.includeArchived) conditions.push(isNull(clients.archivedAt));
  if (filters.stage) conditions.push(eq(clients.stage, filters.stage));
  if (filters.stages) conditions.push(inArray(clients.stage, filters.stages));
  if (filters.search) {
    const term = `%${filters.search.trim()}%`;
    conditions.push(
      or(
        ilike(sql`${clients.firstName} || ' ' || ${clients.lastName}`, term),
        ilike(clients.email, term),
        ilike(clients.phone, term),
        ilike(clients.preferredAreas, term),
      )!,
    );
  }
  if (filters.attention) conditions.push(sql`${unreadCountSql} > 0`);
  if (filters.followUps) conditions.push(sql`${clients.nextFollowUpAt} <= now()`);

  const stageOrder = filters.sort === "stage" ? stageKeys(await getStages()) : [];
  const orderBy =
    filters.sort === "name"
      ? [asc(clients.firstName), asc(clients.lastName)]
      : filters.sort === "stage" && stageOrder.length > 0
        ? [sql`array_position(array[${sql.join(stageOrder.map((k) => sql`${k}`), sql`, `)}]::text[], ${clients.stage})`, desc(clients.updatedAt)]
        : filters.sort === "created"
          ? [desc(clients.createdAt)]
          : [desc(sql`coalesce(${clients.lastContactAt}, ${clients.updatedAt})`)];

  const rows = await db
    .select({ client: clients, unreadCount: unreadCountSql, propertyCount: propertyCountSql })
    .from(clients)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(...orderBy)
    .limit(500);

  return rows.map((row) => ({ ...row.client, unreadCount: row.unreadCount, propertyCount: row.propertyCount }));
}

export async function getClient(id: string): Promise<Client | null> {
  const row = await db.query.clients.findFirst({ where: eq(clients.id, id) });
  return row ?? null;
}

export type ClientPropertyItem = {
  property: typeof properties.$inferSelect;
  link: typeof clientProperties.$inferSelect;
};

export async function getClientProperties(clientId: string): Promise<ClientPropertyItem[]> {
  const rows = await db
    .select({ property: properties, link: clientProperties })
    .from(clientProperties)
    .innerJoin(properties, eq(clientProperties.propertyId, properties.id))
    .where(eq(clientProperties.clientId, clientId))
    .orderBy(desc(clientProperties.updatedAt));
  return rows;
}

export type LinkedProperty = Pick<typeof properties.$inferSelect, "id" | "title" | "address" | "suburb">;

/** The properties each client is linked to, latest first, leaving out the ones marked "not interested". */
export async function linkedPropertiesByClient(clientIds: string[]): Promise<Record<string, LinkedProperty[]>> {
  if (clientIds.length === 0) return {};
  const rows = await db
    .select({ clientId: clientProperties.clientId, id: properties.id, title: properties.title, address: properties.address, suburb: properties.suburb })
    .from(clientProperties)
    .innerJoin(properties, eq(clientProperties.propertyId, properties.id))
    .where(and(inArray(clientProperties.clientId, clientIds), ne(clientProperties.status, "not_interested")))
    .orderBy(desc(clientProperties.updatedAt));
  const result: Record<string, LinkedProperty[]> = {};
  for (const { clientId, ...property } of rows) (result[clientId] ??= []).push(property);
  return result;
}

export async function getClientActivities(clientId: string, limit = 100) {
  return db.query.activities.findMany({
    where: eq(activities.clientId, clientId),
    orderBy: [desc(activities.createdAt)],
    limit,
  });
}

export async function getClientMessages(clientId: string, limit = 300) {
  return db.query.messages.findMany({
    where: eq(messages.clientId, clientId),
    orderBy: [asc(messages.sentAt)],
    limit,
  });
}

/**
 * Property24 enquiries that carry the client's email address or phone number but are not filed under the client,
 * such as ones from before Foyer read these emails, or ones without an email address.
 */
export async function getUnfiledProperty24Messages(client: Client) {
  const emails = [client.email, client.alternateEmail].filter((v): v is string => Boolean(v));
  // The last nine digits are the same in the local and the international format.
  const phones = [client.phone, client.alternatePhone].map((v) => v?.replace(/\D/g, "").slice(-9) ?? "").filter((v) => v.length === 9);
  const matches = [
    ...emails.map((email) => sql`position(${email.toLowerCase()} in lower(${messages.bodyText})) > 0`),
    ...phones.map((digits) => sql`position(${digits} in regexp_replace(${messages.bodyText}, '[^0-9]', '', 'g')) > 0`),
  ];
  if (matches.length === 0) return [];
  return db.query.messages.findMany({
    where: and(
      eq(messages.channel, "email"),
      eq(messages.direction, "inbound"),
      ilike(messages.fromAddress, "%property24.com"),
      sql`${messages.clientId} is distinct from ${client.id}`,
      or(...matches),
    ),
    orderBy: [desc(messages.sentAt)],
    limit: 50,
  });
}

export async function getClientUnreadCount(clientId: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(messages)
    .where(and(eq(messages.clientId, clientId), eq(messages.direction, "inbound"), isNull(messages.readAt)));
  return row?.count ?? 0;
}

export type PipelineClient = Client & { unreadCount: number; propertyCount: number };

export async function getPipelineClients(): Promise<PipelineClient[]> {
  const rows = await db
    .select({ client: clients, unreadCount: unreadCountSql, propertyCount: propertyCountSql })
    .from(clients)
    .where(isNull(clients.archivedAt))
    .orderBy(desc(sql`coalesce(${clients.lastContactAt}, ${clients.updatedAt})`));
  return rows.map((row) => ({ ...row.client, unreadCount: row.unreadCount, propertyCount: row.propertyCount }));
}

export async function countClientsByStage(): Promise<Record<string, number>> {
  const rows = await db
    .select({ stage: clients.stage, count: sql<number>`count(*)::int` })
    .from(clients)
    .where(isNull(clients.archivedAt))
    .groupBy(clients.stage);
  const result: Record<string, number> = {};
  for (const row of rows) result[row.stage] = row.count;
  return result;
}

export async function searchClientsForPicker(term: string, excludeIds: string[] = []): Promise<Client[]> {
  const conditions = [isNull(clients.archivedAt)];
  if (term.trim()) {
    const like = `%${term.trim()}%`;
    conditions.push(or(ilike(sql`${clients.firstName} || ' ' || ${clients.lastName}`, like), ilike(clients.email, like))!);
  }
  if (excludeIds.length > 0) conditions.push(sql`${clients.id} not in ${excludeIds}`);
  return db.query.clients.findMany({ where: and(...conditions), orderBy: [asc(clients.firstName)], limit: 50 });
}

export async function listClientsBrief(): Promise<Pick<Client, "id" | "firstName" | "lastName" | "email" | "stage">[]> {
  return db
    .select({ id: clients.id, firstName: clients.firstName, lastName: clients.lastName, email: clients.email, stage: clients.stage })
    .from(clients)
    .where(isNull(clients.archivedAt))
    .orderBy(asc(clients.firstName), asc(clients.lastName));
}

export async function clientsByIds(ids: string[]): Promise<Client[]> {
  if (ids.length === 0) return [];
  return db.query.clients.findMany({ where: inArray(clients.id, ids) });
}
