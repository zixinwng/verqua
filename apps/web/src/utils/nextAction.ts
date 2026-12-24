export type NextActionKind =
  | "alerts"
  | "pendingApprovals"
  | "autopilot"
  | "attributions"
  | "evalArbitration"
  | "clear";

export type NextActionTone = "danger" | "warn" | "accent" | "neutral";

export interface NextActionSummary {
  kind: NextActionKind;
  priority: number;
  titleKey: string;
  descriptionKey: string;
  ctaKey: string;
  params: Record<string, string | number>;
  to: string;
  tone: NextActionTone;
  count: number;
}

export interface NextActionInput {
  alertsCount: number;
  pendingApprovalsCount?: number;
  pendingRuleReleases?: number;
  pendingChangeRequests?: number;
  pendingPipelineReleases?: number;
  pendingSuggestions?: number;
  autopilotPendingCount?: number;
  highPvAttributionsCount?: number;
  attributionsCount?: number;
  evalArbitrationCount?: number;
  /** Legacy input kept for callers not yet migrated. */
  suggestionsCount?: number;
  /** Legacy input: recent runs no longer outrank actionable decisions. */
  recentRunsCount?: number;
  firstAlertExperimentId?: string;
  firstClusterId?: string;
  firstAutopilotClusterId?: string;
}

/**
 * Computes the single highest-priority recommended next action as i18n keys
 * and params only (no hardcoded copy). Priority order:
 * alerts -> pending approvals -> autopilot pending decisions ->
 * high-PV unattributed clusters -> eval arbitration -> routine eval.
 */
export function recommendNextAction(input: NextActionInput): NextActionSummary {
  if (input.alertsCount > 0) {
    return {
      kind: "alerts",
      priority: 1,
      titleKey: "nextAction.alerts.title",
      descriptionKey: "nextAction.alerts.description",
      ctaKey: "nextAction.alerts.cta",
      params: { count: input.alertsCount },
      to: input.firstAlertExperimentId
        ? `/experiments/${input.firstAlertExperimentId}`
        : "/experiments/guardrails",
      tone: "danger",
      count: input.alertsCount,
    };
  }

  const pipelineReleases = input.pendingPipelineReleases ?? 0;
  let ruleReleases: number;
  if (input.pendingRuleReleases !== undefined) {
    ruleReleases = input.pendingRuleReleases + pipelineReleases;
  } else if (
    input.pendingApprovalsCount !== undefined &&
    input.pendingChangeRequests === undefined
  ) {
    ruleReleases = input.pendingApprovalsCount;
  } else {
    ruleReleases = pipelineReleases;
  }
  const changeRequests = input.pendingChangeRequests ?? 0;
  const pendingApprovals =
    input.pendingApprovalsCount ?? ruleReleases + changeRequests;
  if (pendingApprovals > 0) {
    return {
      kind: "pendingApprovals",
      priority: 2,
      titleKey: "nextAction.pendingApprovals.title",
      descriptionKey: "nextAction.pendingApprovals.description",
      ctaKey: "nextAction.pendingApprovals.cta",
      params: { count: pendingApprovals },
      to:
        ruleReleases > 0
          ? "/rules/releases?status=pending_approval"
          : changeRequests > 0
            ? "/admin/approvals"
            : "/rules/releases",
      tone: "warn",
      count: pendingApprovals,
    };
  }

  const autopilotPending =
    input.autopilotPendingCount ??
    (input.pendingSuggestions ?? input.suggestionsCount ?? 0);
  if (autopilotPending > 0) {
    return {
      kind: "autopilot",
      priority: 3,
      titleKey: "nextAction.autopilot.title",
      descriptionKey: "nextAction.autopilot.description",
      ctaKey: "nextAction.autopilot.cta",
      params: { count: autopilotPending },
      to: input.firstAutopilotClusterId
        ? `/overview/autopilot?cluster_id=${encodeURIComponent(input.firstAutopilotClusterId)}`
        : "/overview/autopilot",
      tone: "warn",
      count: autopilotPending,
    };
  }

  const unattributed =
    input.highPvAttributionsCount ?? input.attributionsCount ?? 0;
  if (unattributed > 0) {
    return {
      kind: "attributions",
      priority: 4,
      titleKey: "nextAction.attributions.title",
      descriptionKey: "nextAction.attributions.description",
      ctaKey: "nextAction.attributions.cta",
      params: { count: unattributed },
      to: input.firstClusterId
        ? `/cases/clusters/${input.firstClusterId}`
        : "/cases/clusters?queue=pending_attribution",
      tone: "accent",
      count: unattributed,
    };
  }

  const arbitration = input.evalArbitrationCount ?? 0;
  if (arbitration > 0) {
    return {
      kind: "evalArbitration",
      priority: 5,
      titleKey: "nextAction.evalArbitration.title",
      descriptionKey: "nextAction.evalArbitration.description",
      ctaKey: "nextAction.evalArbitration.cta",
      params: { count: arbitration },
      to: "/eval/arbitration",
      tone: "accent",
      count: arbitration,
    };
  }

  return {
    kind: "clear",
    priority: 6,
    titleKey: "nextAction.clear.title",
    descriptionKey: "nextAction.clear.description",
    ctaKey: "nextAction.clear.cta",
    params: { count: 0 },
    to: "/eval/rounds",
    tone: "neutral",
    count: 0,
  };
}
