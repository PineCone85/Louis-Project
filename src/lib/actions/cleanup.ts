"use server";

import { inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { clients } from "@/lib/db/schema";
import { filterDeletable } from "@/lib/queries/cleanup";

export type CleanupResult = { ok: boolean; deleted: number; skipped: number };

/** Deletes the selected automatically-added clients. Their emails stay in the inbox as unlinked contacts. */
export async function deleteCleanupClientsAction(ids: string[]): Promise<CleanupResult> {
  await requireSession();
  const safe = await filterDeletable(ids.slice(0, 500));
  if (safe.length > 0) await db.delete(clients).where(inArray(clients.id, safe));
  revalidatePath("/clients");
  revalidatePath("/settings/cleanup");
  return { ok: true, deleted: safe.length, skipped: ids.length - safe.length };
}
