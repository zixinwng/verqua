import type { AutopilotRun, RuleSuggestion, SerpQueryDiff } from "../api/types";
import type { StatusTone } from "../ui-kit/types";
import { formatStatusLabel } from "./labels";

export type AutopilotCockpitTab = "pending" | "progress" | "done";
export type AutopilotTrack = "rules" | "model" | "engineering";
export type SuggestionQueueBucket = "autopilot" | "legacy" | "excluded";

export function classifySuggestionOrigin(
  suggestion: Pick<RuleSuggestion, "origin" | "enqueue_autopilot">,
): SuggestionQueueBucket {
  if (suggestion.enqueue_autopilot === true) return "autopilot";
  if (suggestion.enqueue_autopilot === false) {
    return suggestion.origin === "legacy_suggestion" ? "legacy" : "excluded";
  }
  if (suggestion.origin === "autopilot") return "autopilot";
  if (suggestion.origin === "sandbox_manual") return "excluded";
  return "legacy";
}

const PENDING_STATUSES = new Set(["awaiting_adoption", "model_track_recommended"]);

const IN_PROGRESS_STATUSES = new Set([
  "queued",
  "generating",
  "validating",
  "previewing",
  "version_created",
  "waiting_gate",
  "model_brief_created",
]);

export function autopilotRunTrack(run: AutopilotRun): AutopilotTrack {
  const triageTrack = run.triage?.track;
  if (triageTrack === "model" || triageTrack === "engineering" || triageTrack === "rules") {
    return triageTrack;
  }
  const category = run.cluster_context?.root_cause_category;
  if (category === "ranking" || category === "recall") return "model";
  if (category === "data" || category === "frontend") return "engineering";
  return "rules";
}

export function autopilotCasesRoutingLink(run: AutopilotRun): string {
  const fromContext = run.decision_context?.links.clusters;
  const clusterId = autopilotRunClusterId(run);
  const raw =
    typeof fromContext === "string" && fromContext
      ? fromContext
      : clusterId
        ? `/cases/clusters/${clusterId}`
        : "";
  if (!raw) return "/cases/clusters";
  const [path, queryString = ""] = raw.split("?");
  const params = new URLSearchParams(queryString);
  params.set("tab", "routing");
  return `${path}?${params.toString()}`;
}

export interface SerpDiffSummaryStats {
  queryCount: number;
  zeroBeforeCount: number;
  afterCount: number;
  top3ChangedCount: number;
  movedCount: number;
  firstQuery: string;
}

export function summarizeSerpDiff(queries: SerpQueryDiff[]): SerpDiffSummaryStats {
  const first = queries[0];
  if (!first) {
    return {
      queryCount: 0,
      zeroBeforeCount: 0,
      afterCount: 0,
      top3ChangedCount: 0,
      movedCount: 0,
      firstQuery: "",
    };
  }
  let zeroBeforeCount = 0;
  let afterCount = 0;
  let top3ChangedCount = 0;
  let movedCount = 0;
  for (const query of queries) {
    const beforeItems = query.items.filter((item) => item.before_rank !== null);
    const afterItems = query.items.filter((item) => item.after_rank !== null);
    if (beforeItems.length === 0) zeroBeforeCount += 1;
    afterCount += afterItems.length;
    for (const item of query.items) {
      if (item.movement !== "same") {
        movedCount += 1;
        if (
          (item.after_rank !== null && item.after_rank <= 3) ||
          (item.before_rank !== null && item.before_rank <= 3)
        ) {
          top3ChangedCount += 1;
        }
      }
    }
  }
  return {
    queryCount: queries.length,
    zeroBeforeCount,
    afterCount,
    top3ChangedCount,
    movedCount,
    firstQuery: first.query,
  };
}

export function isApprovalSubmitted(
  run: AutopilotRun,
  submittedIds?: ReadonlySet<string>,
): boolean {
  return Boolean(run.triage?.approval_submitted_at) || Boolean(submittedIds?.has(run.run_id));
}

/**
 * Groups an Autopilot run into the three cockpit state tabs.
 *
 * `gate_passed` normally needs a human decision (submit approval / start
 * experiment), but once approval has been submitted from the cockpit it is
 * waiting on other people and belongs in "in progress" until approved.
 */
export function classifyAutopilotRun(
  run: AutopilotRun,
  submittedIds?: ReadonlySet<string>,
): AutopilotCockpitTab {
  const status = String(run.status ?? "");
  if (PENDING_STATUSES.has(status)) return "pending";
  if (status === "gate_passed") {
    const eligible = run.decision_context?.experiment?.eligible === true;
    const approvalStatus = run.decision_context?.approval?.status;
    if (eligible || approvalStatus === "approved") return "pending";
    if (isApprovalSubmitted(run, submittedIds)) return "progress";
    return "pending";
  }
  if (IN_PROGRESS_STATUSES.has(status)) return "progress";
  return "done";
}

export function isGateOrApprovalProgress(run: AutopilotRun): boolean {
  const status = String(run.status ?? "");
  return status === "waiting_gate" || status === "version_created" || status === "gate_passed";
}

export function autopilotRunClusterId(run: AutopilotRun): string | null {
  const contextId = run.cluster_context?.cluster_id;
  if (typeof contextId === "string" && contextId) return contextId;
  const sourceId = run.source?.cluster_id;
  return typeof sourceId === "string" && sourceId ? sourceId : null;
}

export function autopilotRunTitle(run: AutopilotRun, clusterTitle?: string): string {
  const clusterId = autopilotRunClusterId(run);
  if (clusterTitle && clusterTitle !== clusterId) return clusterTitle;
  if (typeof run.cluster_context?.title === "string" && run.cluster_context.title) {
    return run.cluster_context.title;
  }
  if (run.suggestion?.source_query) return run.suggestion.source_query;
  if (typeof run.source?.query === "string" && run.source.query) return run.source.query;
  return run.run_id;
}

export function autopilotStatusLabel(
  status: unknown,
  translate: (key: string, params?: Record<string, unknown>) => string,
): string {
  if (typeof status !== "string" || !status) return "—";
  const key = `overview.autopilot.status.${status}`;
  const translated = translate(key);
  return translated === key ? formatStatusLabel(status) : translated;
}

export function autopilotStatusTone(status: unknown): StatusTone {
  if (status === "completed" || status === "model_brief_created" || status === "experiment_created") {
    return "success";
  }
  if (status === "gate_passed") return "warning";
  if (status === "cancelled" || status === "dismissed") return "neutral";
  if (
    status === "generation_failed" ||
    status === "validation_failed" ||
    status === "preview_failed" ||
    status === "version_failed" ||
    status === "gate_failed"
  ) {
    return "danger";
  }
  if (status === "waiting_gate" || status === "awaiting_adoption") return "warning";
  if (status === "model_track_recommended" || status === "version_created") return "accent";
  return "info";
}

export function autopilotStepStatusLabel(
  status: unknown,
  translate: (key: string, params?: Record<string, unknown>) => string,
): string {
  if (typeof status !== "string" || !status) return "—";
  const key = `overview.autopilot.stepStatuses.${status}`;
  const translated = translate(key);
  return translated === key ? status : translated;
}

export function autopilotStepNameLabel(
  name: unknown,
  translate: (key: string, params?: Record<string, unknown>) => string,
): string {
  if (typeof name !== "string" || !name) return "—";
  const key = `overview.autopilot.steps.${name}`;
  const translated = translate(key);
  return translated === key ? name : translated;
}

export function autopilotStepStatusTone(status: unknown): StatusTone {
  if (status === "succeeded") return "success";
  if (status === "failed") return "danger";
  if (status === "running") return "accent";
  if (status === "skipped") return "neutral";
  return "info";
}

export interface AutopilotPipelineStage {
  key: string;
  labelKey: string;
  status: string;
}

function normalizeStageStatus(status: string | undefined): string {
  if (
    status === "succeeded" ||
    status === "running" ||
    status === "failed" ||
    status === "skipped"
  ) {
    return status;
  }
  return "pending";
}

export function autopilotPipelineStages(run: AutopilotRun): AutopilotPipelineStage[] {
  const status = String(run.status ?? "");
  const track = autopilotRunTrack(run);
  const temporary = run.triage?.temporary === true;
  const cancelledOrDismissed = status === "dismissed" || status === "cancelled";

  if (!temporary && (track === "model" || track === "engineering")) {
    const prefix = `ux.autopilot.stages.${track}`;
    const briefSynced =
      status === "model_brief_created" || status === "completed"
        ? "succeeded"
        : cancelledOrDismissed
          ? "skipped"
          : "pending";
    const verify =
      status === "completed"
        ? "succeeded"
        : status === "model_brief_created"
          ? "running"
          : cancelledOrDismissed
            ? "skipped"
            : "pending";
    const closed =
      status === "completed"
        ? "succeeded"
        : cancelledOrDismissed
          ? "skipped"
          : "pending";
    return [
      { key: "triage", labelKey: `${prefix}.diagnose`, status: status === "queued" ? "pending" : "succeeded" },
      { key: "brief", labelKey: `${prefix}.briefSynced`, status: briefSynced },
      { key: "verify", labelKey: `${prefix}.verify`, status: verify },
      { key: "closed", labelKey: `${prefix}.closed`, status: closed },
    ];
  }

  const stepStatus = (name: string) =>
    normalizeStageStatus(run.steps?.find((step) => step.name === name)?.status);
  const terminalSuccess =
    status === "experiment_created" ||
    status === "completed" ||
    Boolean(run.experiment_id);
  const diagnose = status === "queued" ? "pending" : "succeeded";

  const proposalSteps = ["generating", "validating", "previewing"].map(stepStatus);
  let proposal = "pending";
  if (proposalSteps.includes("failed")) {
    proposal = "failed";
  } else if (proposalSteps.includes("running")) {
    proposal = "running";
  } else if (
    proposalSteps.includes("succeeded") ||
    status === "awaiting_adoption" ||
    status === "version_created" ||
    status === "waiting_gate" ||
    status === "gate_passed" ||
    status === "gate_failed" ||
    terminalSuccess
  ) {
    proposal = "succeeded";
  } else if (cancelledOrDismissed) {
    proposal = "skipped";
  }

  const gateRaw = stepStatus("gate");
  const gate =
    status === "waiting_gate"
      ? "running"
      : status === "gate_passed" || terminalSuccess
        ? "succeeded"
        : status === "gate_failed"
          ? "failed"
          : gateRaw;

  let approval = "pending";
  if (run.triage?.approval_submitted_at || status === "gate_passed") approval = "running";
  if (terminalSuccess) approval = "succeeded";
  if (cancelledOrDismissed) approval = "skipped";

  const stages: AutopilotPipelineStage[] = [
    { key: "diagnose", labelKey: "ux.autopilot.stages.rules.diagnose", status: diagnose },
    { key: "proposal", labelKey: "ux.autopilot.stages.rules.proposal", status: proposal },
    { key: "gate", labelKey: "ux.autopilot.stages.rules.gate", status: gate },
    { key: "approval", labelKey: "ux.autopilot.stages.rules.approval", status: approval },
  ];

  const showExperiment =
    Boolean(run.experiment_id) ||
    status === "experiment_created" ||
    run.decision_context?.experiment?.eligible === true;
  if (showExperiment) {
    stages.push({
      key: "experiment",
      labelKey: "ux.autopilot.stages.rules.experiment",
      status: Boolean(run.experiment_id) || status === "experiment_created" ? "succeeded" : "pending",
    });
  }
  return stages;
}
