import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { syncEmailAccounts } from "@/lib/email/sync";
import { processPendingProperty24Replies } from "@/lib/messaging/property24-replies";
import { syncSendPulse } from "@/lib/sendpulse/sync";
import { runScheduledWorkflows } from "@/lib/workflows/scheduled";

export const maxDuration = 60;

export async function POST() {
  if (!(await getSession())) return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  const [result, whatsapp] = await Promise.all([syncEmailAccounts({ reason: "manual", budgetMs: 45_000 }), syncSendPulse()]);
  const workflows = await runScheduledWorkflows().catch((error) => {
    console.error("[workflows] scheduled check failed:", error);
    return null;
  });
  const property24 = await processPendingProperty24Replies().catch((error) => {
    console.error("[property24] pending replies failed:", error);
    return null;
  });
  return NextResponse.json({ ...result, whatsapp, workflows, property24 });
}
