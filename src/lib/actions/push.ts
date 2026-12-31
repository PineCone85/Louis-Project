"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSession } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { pushConfig, pushDevices, type PushDevice } from "@/lib/db/schema";
import { getPushConfig, sendPush } from "@/lib/push/send";
import { formBoolean, formList, type ActionResult } from "@/lib/validation";

const deviceSchema = z.object({
  endpoint: z.url({ protocol: /^https$/ }).max(2000),
  p256dh: z.string().min(1).max(200),
  auth: z.string().min(1).max(100),
  label: z.string().trim().max(60),
});

/** Remembers this phone or browser and sends it a first message, so the agent sees at once that it works. */
export async function addPushDeviceAction(input: z.infer<typeof deviceSchema>): Promise<ActionResult> {
  await requireSession();
  const parsed = deviceSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "This browser gave Foyer an address it cannot use." };
  const { endpoint, ...rest } = parsed.data;
  const [device] = await db.insert(pushDevices).values({ endpoint, ...rest }).onConflictDoUpdate({ target: pushDevices.endpoint, set: rest }).returning();
  return sendTest(device);
}

async function sendTest(device: PushDevice): Promise<ActionResult> {
  const sent = await sendPush({ title: "Foyer notifications are on", body: "This is a test. Summaries come at the times in Settings.", url: "/settings/notifications", tag: "test" }, [device]);
  revalidatePath("/settings/notifications");
  if (sent > 0) return { ok: true };
  const after = await db.query.pushDevices.findFirst({ where: eq(pushDevices.id, device.id) });
  return { ok: false, error: after ? `The test message could not be sent. ${after.lastError ?? ""}`.trim() : "This device no longer accepts messages from Foyer. Turn it on again." };
}

export async function testPushDeviceAction(id: string): Promise<ActionResult> {
  await requireSession();
  const device = await db.query.pushDevices.findFirst({ where: eq(pushDevices.id, id) });
  return device ? sendTest(device) : { ok: false, error: "This device is no longer on the list. Turn it on again." };
}

export async function removePushDeviceAction(id: string): Promise<void> {
  await requireSession();
  await db.delete(pushDevices).where(eq(pushDevices.id, id));
  revalidatePath("/settings/notifications");
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export async function savePushScheduleAction(_prev: ActionResult<{ saved: boolean }>, formData: FormData): Promise<ActionResult<{ saved: boolean }>> {
  await requireSession();
  const times = [...new Set(formList(formData, "time"))].sort();
  const saturdayTimes = [...new Set(formList(formData, "saturdayTime"))].sort();
  if ([...times, ...saturdayTimes].some((time) => !TIME.test(time))) return { ok: false, error: "Enter each time as HH:MM." };
  if (times.length === 0) return { ok: false, error: "Choose at least one time for Monday to Friday." };
  await getPushConfig();
  await db.update(pushConfig).set({ times, saturdayTimes, alertFailures: formBoolean(formData, "alertFailures") }).where(eq(pushConfig.id, 1));
  revalidatePath("/settings/notifications");
  return { ok: true, data: { saved: true } };
}
