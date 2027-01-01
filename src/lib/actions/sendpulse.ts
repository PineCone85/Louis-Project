"use server";

import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/auth/session";
import { encryptSecret } from "@/lib/crypto";
import { db } from "@/lib/db";
import { settings as settingsTable, whatsappAccounts, type WhatsAppMode, type WhatsAppProspects } from "@/lib/db/schema";
import { normalizePhone } from "@/lib/phone";
import { getSettings } from "@/lib/queries/settings";
import { listBots } from "@/lib/sendpulse/client";
import { addStarterReplies } from "@/lib/sendpulse/starter";
import { getSendPulseAccount, syncSendPulse } from "@/lib/sendpulse/sync";
import { sendPulseNumberId } from "@/lib/whatsapp/client";
import { formString, type ActionResult } from "@/lib/validation";

function revalidate() {
  revalidatePath("/settings/whatsapp");
  revalidatePath("/", "layout");
}

const newWebhookToken = () => encryptSecret(randomBytes(24).toString("base64url"));

/** Checks the key with SendPulse and stores it encrypted. A new connection starts switched off. */
export async function connectSendPulseAction(_prev: ActionResult, formData: FormData): Promise<ActionResult> {
  await requireSession();
  const apiKey = formString(formData, "apiKey");
  if (!/^[\x21-\x7e]{10,500}$/.test(apiKey)) return { ok: false, error: "Paste the whole API key from SendPulse, without spaces." };
  try {
    const bots = await listBots(apiKey);
    const bot = bots.find((b) => b.active) ?? bots[0];
    if (!bot) return { ok: false, error: "The key works, but SendPulse shows no WhatsApp number on this account." };
    const existing = await getSendPulseAccount();
    const values = {
      phoneNumberId: sendPulseNumberId(bot.id),
      displayPhoneNumber: bot.phone,
      verifiedName: bot.name,
      accessTokenEnc: encryptSecret(apiKey),
      lastError: bot.active ? null : "SendPulse does not show this number as active. Check it in SendPulse.",
      lastErrorAt: null,
      updatedAt: new Date(),
    };
    if (existing) {
      // Another number must not inherit that replies were on.
      const changed = existing.phoneNumberId !== values.phoneNumberId;
      await db.update(whatsappAccounts).set({ ...values, ...(changed ? { mode: "off" as const, modeChangedAt: new Date(), syncedAt: null } : {}) }).where(eq(whatsappAccounts.id, existing.id));
    } else {
      await db.insert(whatsappAccounts).values({
        ...values,
        provider: "sendpulse",
        wabaId: "",
        coexistence: true,
        webhookTokenEnc: newWebhookToken(),
      });
    }
    await addStarterReplies();
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "SendPulse could not be connected." };
  }
  revalidate();
  return { ok: true };
}

/** Replaces the secret in the webhook address, for when the old address was seen by someone else. The old one stops working at once. */
export async function renewSendPulseWebhookAction(): Promise<ActionResult> {
  await requireSession();
  const account = await getSendPulseAccount();
  if (!account) return { ok: false, error: "SendPulse is no longer connected." };
  await db.update(whatsappAccounts).set({ webhookTokenEnc: newWebhookToken(), updatedAt: new Date() }).where(eq(whatsappAccounts.id, account.id));
  revalidate();
  return { ok: true };
}

const MODES: WhatsAppMode[] = ["off", "test", "live"];
const PROSPECTS: WhatsAppProspects[] = ["property", "all", "never"];

export async function saveSendPulseAction(_prev: ActionResult<{ saved: boolean }>, formData: FormData): Promise<ActionResult<{ saved: boolean }>> {
  await requireSession();
  const account = await getSendPulseAccount();
  if (!account) return { ok: false, error: "SendPulse is no longer connected." };
  const mode = MODES.find((m) => m === formString(formData, "mode"));
  const prospects = PROSPECTS.find((p) => p === formString(formData, "prospects"));
  if (!mode || !prospects) return { ok: false, error: "Choose one of the options." };

  const { defaultCountry } = await getSettings();
  const testPhones: string[] = [];
  for (const entry of formString(formData, "testPhones").split(/[,;\n]+/).map((value) => value.trim()).filter(Boolean)) {
    const phone = normalizePhone(entry, defaultCountry);
    if (!phone) return { ok: false, error: `"${entry}" is not a phone number.` };
    if (phone === account.displayPhoneNumber) return { ok: false, error: "The test phone must be another number than the business number itself." };
    if (!testPhones.includes(phone)) testPhones.push(phone);
  }
  if (mode === "test" && testPhones.length === 0) return { ok: false, error: "Enter the phone number you will test with." };

  const changed = mode !== account.mode;
  await db.transaction(async (tx) => {
    await tx
      .update(whatsappAccounts)
      .set({ mode, prospects, testPhones, updatedAt: new Date(), ...(changed ? { modeChangedAt: new Date(), syncedAt: null, lastError: null, lastErrorAt: null } : {}) })
      .where(eq(whatsappAccounts.id, account.id));
    // Keep the general switch under Automatic replies in step, so the two never contradict each other.
    if (changed) await tx.update(settingsTable).set({ whatsappAutoRepliesEnabled: mode === "live", updatedAt: new Date() }).where(eq(settingsTable.id, 1));
  });
  revalidate();
  return { ok: true, data: { saved: true } };
}

export async function checkSendPulseAction(): Promise<ActionResult> {
  await requireSession();
  const result = await syncSendPulse();
  revalidate();
  if (!result.ran) return { ok: false, error: result.reason === "off" ? "WhatsApp is switched off. Choose Test first." : "SendPulse is not connected." };
  return result.error ? { ok: false, error: result.error } : { ok: true };
}
