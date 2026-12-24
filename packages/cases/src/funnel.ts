import type { CaseClusterRow, CasesRuntime } from "./model.js";

const RULE_TRACK_CATEGORIES = new Set(["synonym", "tokenization", "other"]);
const MODEL_TRACK_CATEGORIES = new Set(["ranking", "recall", "data", "frontend"]);

export interface CasesLoopFunnel {
  pending_governance: number;
  attributed_pending: number;
  attributed_rule_track: number;
  attributed_model_track: number;
  closed_recent: number;
  recovered_pv: number;
  window: { from: string; to: string; days: number };
}

export function casesFunnelWindow(
  days: number,
  now: Date,
): { from: string; to: string; days: number } {
  const todayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const dayMs = 24 * 60 * 60 * 1000;
  return {
    from: new Date(todayMs - (days - 1) * dayMs).toISOString(),
    to: new Date(todayMs + dayMs).toISOString(),
    days,
  };
}

export async function getCasesLoopFunnel(
  runtime: CasesRuntime,
  tenantId: string,
  projectId: string,
  options: { days?: number; now?: Date } = {},
): Promise<CasesLoopFunnel> {
  const daysRaw = options.days ?? 7;
  const days = Number.isFinite(daysRaw) ? Math.min(90, Math.max(1, Math.trunc(daysRaw))) : 7;
  const now = options.now ?? (runtime.now ? runtime.now() : new Date());
  const window = casesFunnelWindow(days, now);
  const clusters = await runtime.db.all<CaseClusterRow>(
    `SELECT * FROM case_clusters WHERE tenant_id = ? AND project_id = ?`,
    [tenantId, projectId],
  );
  let pendingGovernance = 0;
  let attributedPending = 0;
  let attributedRuleTrack = 0;
  let attributedModelTrack = 0;
  let closedRecent = 0;
  let recoveredPv = 0;
  for (const cluster of clusters) {
    const category = cluster.root_cause_category;
    if (cluster.status !== "closed" && (cluster.status === "open" || !category)) {
      pendingGovernance += 1;
    }
    if (cluster.status === "attributed" && category) {
      attributedPending += 1;
      if (RULE_TRACK_CATEGORIES.has(category)) attributedRuleTrack += 1;
      else if (MODEL_TRACK_CATEGORIES.has(category)) attributedModelTrack += 1;
    }
    if (
      (cluster.status === "verified" || cluster.status === "closed") &&
      cluster.updated_at >= window.from &&
      cluster.updated_at < window.to
    ) {
      closedRecent += 1;
      recoveredPv += Number(cluster.affected_pv ?? 0);
    }
  }
  return {
    pending_governance: pendingGovernance,
    attributed_pending: attributedPending,
    attributed_rule_track: attributedRuleTrack,
    attributed_model_track: attributedModelTrack,
    closed_recent: closedRecent,
    recovered_pv: recoveredPv,
    window,
  };
}
