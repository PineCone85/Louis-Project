import { NextResponse, type NextRequest } from "next/server";
import { safeEqual } from "@/lib/crypto";
import { syncEmailAccounts } from "@/lib/email/sync";
import { env } from "@/lib/env";
import { processPendingProperty24Replies } from "@/lib/messaging/property24-replies";
import { alertMailboxDown, sendDueSummary } from "@/lib/push/summary";
import { syncSendPulse } from "@/lib/sendpulse/sync";
import { runScheduledWorkflows } from "@/lib/workflows/scheduled";

export const maxDuration = 60;

/** Scheduled synchronisation. Vercel Cron sends the CRON_SECRET as a bearer token automatically. */
export async function GET(request: NextRequest) {
  const secret = env.cronSecret;
  const header = request.headers.get("authorization") ?? "";
  const provided = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!secret || !safeEqual(secret, provided)) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }
  const [result, whatsapp] = await Promise.all([syncEmailAccounts({ reason: "cron", budgetMs: 50_000 }), syncSendPulse()]);
  const workflows = await runScheduledWorkflows().catch((error) => {
    console.error("[workflows] scheduled check failed:", error);
    return null;
  });
  const property24 = await processPendingProperty24Replies().catch((error) => {
    console.error("[property24] pending replies failed:", error);
    return null;
  });
  const summary = await sendDueSummary().catch((error) => {
    console.error("[push] summary failed:", error);
    return null;
  });
  await alertMailboxDown().catch((error) => console.error("[push] mailbox alert failed:", error));
  return NextResponse.json({ ...result, whatsapp, workflows, property24, summary });
}
