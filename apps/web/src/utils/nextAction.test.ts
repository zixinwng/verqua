import { describe, expect, it } from "vitest";
import zhCN from "../locales/zh-CN";
import enUS from "../locales/en-US";
import { recommendNextAction } from "./nextAction";

function lookup(messages: Record<string, unknown>, key: string): string {
  const value = key.split(".").reduce<unknown>((acc, part) => {
    if (acc && typeof acc === "object" && part in (acc as Record<string, unknown>)) {
      return (acc as Record<string, unknown>)[part];
    }
    return undefined;
  }, messages);
  return typeof value === "string" ? value : "";
}

describe("recommendNextAction", () => {
  it("prioritizes alerts over everything else", () => {
    const res = recommendNextAction({
      alertsCount: 2,
      pendingApprovalsCount: 3,
      autopilotPendingCount: 4,
      attributionsCount: 5,
      evalArbitrationCount: 6,
      firstAlertExperimentId: "exp_99",
    });
    expect(res.kind).toBe("alerts");
    expect(res.priority).toBe(1);
    expect(res.to).toBe("/experiments/exp_99");
    expect(res.count).toBe(2);
    expect(res.titleKey).toBe("nextAction.alerts.title");
    expect(res.params.count).toBe(2);
  });

  it("prioritizes pending approvals before Autopilot decisions", () => {
    const res = recommendNextAction({
      alertsCount: 0,
      pendingApprovalsCount: 3,
      pendingRuleReleases: 2,
      pendingChangeRequests: 1,
      autopilotPendingCount: 4,
      attributionsCount: 5,
      evalArbitrationCount: 6,
    });
    expect(res.kind).toBe("pendingApprovals");
    expect(res.priority).toBe(2);
    expect(res.to).toBe("/rules/releases?status=pending_approval");

    const onlyChanges = recommendNextAction({
      alertsCount: 0,
      pendingApprovalsCount: 2,
      pendingRuleReleases: 0,
      pendingChangeRequests: 2,
    });
    expect(onlyChanges.to).toBe("/admin/approvals");
  });

  it("routes Autopilot pending decisions to the cockpit and supports cluster context", () => {
    const res = recommendNextAction({
      alertsCount: 0,
      autopilotPendingCount: 2,
      attributionsCount: 4,
      evalArbitrationCount: 1,
    });
    expect(res.kind).toBe("autopilot");
    expect(res.priority).toBe(3);
    expect(res.to).toBe("/overview/autopilot");

    const withCluster = recommendNextAction({
      alertsCount: 0,
      autopilotPendingCount: 2,
      firstAutopilotClusterId: "clu_7",
    });
    expect(withCluster.to).toBe("/overview/autopilot?cluster_id=clu_7");
  });

  it("prioritizes high-PV unattributed clusters before eval arbitration", () => {
    const res = recommendNextAction({
      alertsCount: 0,
      attributionsCount: 3,
      evalArbitrationCount: 2,
      firstClusterId: "clu_7",
    });
    expect(res.kind).toBe("attributions");
    expect(res.priority).toBe(4);
    expect(res.to).toBe("/cases/clusters/clu_7");

    const arbitration = recommendNextAction({
      alertsCount: 0,
      attributionsCount: 0,
      evalArbitrationCount: 2,
    });
    expect(arbitration.kind).toBe("evalArbitration");
    expect(arbitration.priority).toBe(5);
    expect(arbitration.to).toBe("/eval/arbitration");
  });

  it("returns routine evaluation state when all counts are 0", () => {
    const res = recommendNextAction({
      alertsCount: 0,
      suggestionsCount: 0,
      attributionsCount: 0,
      recentRunsCount: 2,
    });
    expect(res.kind).toBe("clear");
    expect(res.priority).toBe(6);
    expect(res.count).toBe(0);
    expect(res.to).toBe("/eval/rounds");
  });

  it("provides localized copy in both zh-CN and en-US for every action kind", () => {
    const kinds = [
      recommendNextAction({ alertsCount: 1 }),
      recommendNextAction({ alertsCount: 0, pendingApprovalsCount: 1 }),
      recommendNextAction({ alertsCount: 0, autopilotPendingCount: 1 }),
      recommendNextAction({ alertsCount: 0, attributionsCount: 1 }),
      recommendNextAction({ alertsCount: 0, evalArbitrationCount: 1 }),
      recommendNextAction({ alertsCount: 0 }),
    ];
    for (const action of kinds) {
      expect(lookup(zhCN as unknown as Record<string, unknown>, action.titleKey)).not.toBe("");
      expect(lookup(zhCN as unknown as Record<string, unknown>, action.descriptionKey)).not.toBe("");
      expect(lookup(zhCN as unknown as Record<string, unknown>, action.ctaKey)).not.toBe("");
      expect(lookup(enUS as unknown as Record<string, unknown>, action.titleKey)).not.toBe("");
      expect(lookup(enUS as unknown as Record<string, unknown>, action.descriptionKey)).not.toBe("");
      expect(lookup(enUS as unknown as Record<string, unknown>, action.ctaKey)).not.toBe("");
    }
    const serialized = JSON.stringify(kinds);
    expect(serialized).not.toMatch(/[\u4e00-\u9fff]/u);
  });
});
