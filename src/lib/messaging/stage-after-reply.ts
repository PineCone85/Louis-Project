import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { clients } from "@/lib/db/schema";
import { contactedStageKey, NEW_ENQUIRY_STAGE, stageLabel } from "@/lib/pipeline";
import { getStages } from "@/lib/queries/settings";
import { logActivity } from "./activity";

/**
 * Moves a new enquirer from Prospect to Contacted once an automatic reply has gone out. Anyone in
 * another stage stays put, so a later enquiry never pulls a client back.
 */
export async function moveToContactedAfterReply(clientId: string): Promise<void> {
  const stages = await getStages();
  const stage = contactedStageKey(stages);
  if (!stage) return;
  const [updated] = await db
    .update(clients)
    .set({ stage, stageChangedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(clients.id, clientId), eq(clients.stage, NEW_ENQUIRY_STAGE)))
    .returning();
  if (!updated) return;
  await logActivity({
    clientId,
    type: "stage_changed",
    title: `Moved to ${stageLabel(stages, stage)}`,
    body: `From ${stageLabel(stages, NEW_ENQUIRY_STAGE)}, after the automatic reply was sent`,
    metadata: { from: NEW_ENQUIRY_STAGE, to: stage },
  });
  const { dispatchWorkflowEvent } = await import("@/lib/workflows/engine");
  await dispatchWorkflowEvent({ trigger: "client.stage_changed", client: updated, extra: { previous_stage: NEW_ENQUIRY_STAGE } });
}
