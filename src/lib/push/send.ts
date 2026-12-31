import { eq } from "drizzle-orm";
import { generateVAPIDKeys, sendNotification, WebPushError } from "web-push";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { db } from "@/lib/db";
import { pushConfig, pushDevices, type PushConfig, type PushDevice } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { getSettings } from "@/lib/queries/settings";
import { isQuietTime, pushSubject, secondsToLive } from "./schedule";

/** The single configuration row. The signing keys are made on first use, so no environment variable is needed. */
export async function getPushConfig(): Promise<PushConfig> {
  const existing = await db.query.pushConfig.findFirst({ where: eq(pushConfig.id, 1) });
  if (existing) return existing;
  const keys = generateVAPIDKeys();
  await db
    .insert(pushConfig)
    .values({ id: 1, publicKey: keys.publicKey, privateKeyEnc: encryptSecret(keys.privateKey) })
    .onConflictDoNothing();
  const created = await db.query.pushConfig.findFirst({ where: eq(pushConfig.id, 1) });
  if (!created) throw new Error("Unable to set up notifications");
  return created;
}

export type PushMessage = { title: string; body: string; url: string; /** A newer message with the same tag replaces the older one. */ tag: string };

/** The reason in words the agent can read out, such as "fcm.googleapis.com answered 403: ...". Leaves out the device's secret address. */
function describeFailure(error: unknown, device: PushDevice): string {
  if (error instanceof WebPushError) return `${new URL(device.endpoint).host} answered ${error.statusCode}: ${error.body.trim().slice(0, 200) || "no explanation"}`;
  return error instanceof Error ? error.message.slice(0, 200) : "Unknown error";
}

const RETRY_AFTER_MS = 2_000;

/** A first attempt can fail in passing, as it did on a phone that had only just signed up. A repeat replaces the same message (same tag). */
async function withRetry(send: () => Promise<unknown>): Promise<void> {
  try {
    await send();
  } catch {
    await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS));
    await send();
  }
}

/** Sends to the given devices, or to all. Forgets devices that withdrew permission. Returns how many accepted it. */
export async function sendPush(message: PushMessage, devices?: PushDevice[]): Promise<number> {
  const targets = devices ?? (await db.query.pushDevices.findMany());
  if (targets.length === 0) return 0;
  const [config, settings] = await Promise.all([getPushConfig(), getSettings()]);
  const TTL = secondsToLive(new Date(), settings.timezone);
  const vapidDetails = { subject: pushSubject(env.appUrl, process.env.VERCEL_PROJECT_PRODUCTION_URL), publicKey: config.publicKey, privateKey: decryptSecret(config.privateKeyEnc) };
  const results = await Promise.all(
    targets.map(async (device) => {
      try {
        await withRetry(() =>
          sendNotification({ endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } }, JSON.stringify(message), {
            vapidDetails,
            TTL,
            urgency: "high",
            timeout: 8_000,
          }),
        );
        if (device.lastError) await db.update(pushDevices).set({ lastError: null }).where(eq(pushDevices.id, device.id));
        return true;
      } catch (error) {
        if (error instanceof WebPushError && (error.statusCode === 404 || error.statusCode === 410)) {
          await db.delete(pushDevices).where(eq(pushDevices.id, device.id));
        } else {
          console.error(`[push] could not notify ${device.label || device.id}:`, error);
          await db.update(pushDevices).set({ lastError: describeFailure(error, device) }).where(eq(pushDevices.id, device.id));
        }
        return false;
      }
    }),
  );
  return results.filter(Boolean).length;
}

/** Tells the agent straight away that an automatic reply failed. Never throws: the caller is handling that failure. */
export async function alertReplyFailed(clientId: string | null): Promise<void> {
  try {
    const devices = await db.query.pushDevices.findMany();
    if (devices.length === 0) return;
    const [config, settings] = await Promise.all([getPushConfig(), getSettings()]);
    // Held messages are not lost: the person is still unread, so the next summary counts them.
    if (!config.alertFailures || isQuietTime(new Date(), config, settings.timezone)) return;
    // No names: this can show on a locked screen.
    await sendPush({ title: "Automatic reply not sent", body: "Someone wrote to you and Foyer could not answer. Tap to see who.", url: clientId ? `/clients/${clientId}` : "/inbox", tag: `reply-failed-${clientId ?? "inbox"}` }, devices);
  } catch (error) {
    console.error("[push] could not report a failed reply:", error);
  }
}
