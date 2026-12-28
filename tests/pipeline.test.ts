import { describe, expect, it } from "vitest";
import { DEFAULT_STAGES, activeStageKeys, contactedStageKey, defaultStageKey, deletableStageKeys, getStage, isDidNotRentStage, normalizeStages, stageIndex, stageKeyFromLabel, tenantOwnerStageKeys, transactionStageKeys } from "@/lib/pipeline";

describe("configurable pipeline", () => {
  it("derives active and transaction keys from the groups", () => {
    expect(activeStageKeys(DEFAULT_STAGES)).not.toContain("completed");
    expect(activeStageKeys(DEFAULT_STAGES)).toContain("viewing");
    expect(transactionStageKeys(DEFAULT_STAGES)).toEqual(["offer_submitted", "negotiation", "offer_accepted", "closing"]);
    expect(defaultStageKey(DEFAULT_STAGES)).toBe("prospect");
  });

  it("finds the tenant and owner stages by key or label", () => {
    expect(tenantOwnerStageKeys(DEFAULT_STAGES)).toEqual([]);
    const stage = (key: string, label: string) => ({ key, label, description: "", group: "active" as const });
    const custom = [stage("tenant", "Current renters"), stage("stage_2", "Owners"), stage("tenant_viewing", "Tenant viewing")];
    expect(tenantOwnerStageKeys(custom)).toEqual(["tenant", "stage_2"]);
  });

  it("finds the Contacted stage by key, then by label", () => {
    expect(contactedStageKey(DEFAULT_STAGES)).toBe("contacted");
    const stage = (key: string, label: string) => ({ key, label, description: "", group: "lead" as const });
    expect(contactedStageKey([stage("contacted", "Replied to")])).toBe("contacted");
    expect(contactedStageKey([stage("prospect", "Prospect"), stage("stage_9", " contacted ")])).toBe("stage_9");
    expect(contactedStageKey([stage("prospect", "Prospect")])).toBeNull();
  });

  it("allows deleting from the board only in Prospect and Contacted", () => {
    expect(deletableStageKeys(DEFAULT_STAGES)).toEqual(["prospect", "contacted"]);
    const stage = (key: string, label: string) => ({ key, label, description: "", group: "lead" as const });
    expect(deletableStageKeys([stage("prospect", "New"), stage("stage_9", "Contacted"), stage("tenant", "Tenant")])).toEqual(["prospect", "stage_9"]);
  });

  it("recognises a Did not rent stage by key or label", () => {
    const stage = (key: string, label: string) => ({ key, label, description: "", group: "closed" as const });
    const stages = [stage("did_not_rent", "Went elsewhere"), stage("stage_2", "Didn\u2019t Rent"), stage("stage_3", "DID NOT RENT "), stage("tenant", "Tenant"), stage("lost", "Lost")];
    expect(stages.filter((s) => isDidNotRentStage(stages, s.key)).map((s) => s.key)).toEqual(["did_not_rent", "stage_2", "stage_3"]);
    expect(isDidNotRentStage(stages, "gone")).toBe(false);
  });

  it("falls back gracefully for unknown keys", () => {
    expect(getStage(DEFAULT_STAGES, "mystery").label).toBe("mystery");
    expect(stageIndex(DEFAULT_STAGES, "mystery")).toBe(-1);
  });

  it("creates stable, unique keys from labels", () => {
    expect(stageKeyFromLabel("Bond Application", [])).toBe("bond_application");
    expect(stageKeyFromLabel("Bond Application", ["bond_application"])).toBe("bond_application_2");
    expect(stageKeyFromLabel("  ", [])).toBe("stage");
  });

  it("validates stored stage lists and rejects broken ones", () => {
    const custom = normalizeStages([
      { key: "lead", label: "Lead", description: "", group: "lead" },
      { key: "viewing", label: "Viewing", description: "x", group: "active" },
      { key: "won", label: "Won", description: "", group: "closed", outcome: "won" },
      { key: "gone", label: "Gone", description: "", group: "closed", outcome: "lost" },
    ]);
    expect(custom).toHaveLength(4);
    expect(custom![3].outcome).toBe("lost");
    expect(normalizeStages([])).toBeNull();
    expect(normalizeStages([{ key: "a", label: "A", group: "nope" }])).toBeNull();
    expect(normalizeStages([{ key: "a", label: "A", group: "lead" }, { key: "a", label: "B", group: "lead" }])).toBeNull();
    expect(normalizeStages([{ key: "Bad Key", label: "A", group: "lead" }])).toBeNull();
    expect(normalizeStages("nonsense")).toBeNull();
  });
});
