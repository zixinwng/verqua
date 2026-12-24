import type { AutopilotRun } from "../api/types";
import type { StatusTone } from "../ui-kit/types";
import { formatStatusLabel } from "./labels";

export type AutopilotCockpitTab = "pending" | "progress" | "done";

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
  const stepStatus = (name: string) =>
    normalizeStageStatus(run.steps?.find((step) => step.name === name)?.status);
  const modelTrack = run.status === "model_track_recommended";
  const terminalSuccess =
    run.status === "experiment_created" ||
    run.status === "completed" ||
    Boolean(run.experiment_id);
  let diagnose = "succeeded";
  if (run.status === "queued") diagnose = "pending";
  if (run.status === "model_track_recommended") diagnose = "succeeded";
  let generate = modelTrack ? "skipped" : stepStatus("generating");
  if (
    !modelTrack &&
    run.steps?.every((step) => step.status === "pending") &&
    run.status === "awaiting_adoption"
  ) {
    generate = "succeeded";
  }
  let sandbox = modelTrack ? "skipped" : stepStatus("previewing");
  if (!modelTrack && !run.steps?.some((step) => step.name === "previewing") && generate === "succeeded") {
    sandbox = "succeeded";
  }
  const gate = stepStatus("gate");
  let approval = "pending";
  if (run.triage?.approval_submitted_at || run.status === "gate_passed") approval = "running";
  if (terminalSuccess) approval = "succeeded";
  if (run.status === "dismissed" || run.status === "cancelled" || run.status === "model_brief_created") {
    approval = "skipped";
  }
  const experiment = terminalSuccess ? "succeeded" : "pending";
  return [
    { key: "diagnose", labelKey: "overview.autopilot.steps.diagnose", status: diagnose },
    { key: "generate", labelKey: "overview.autopilot.steps.generate", status: generate },
    { key: "sandbox", labelKey: "overview.autopilot.steps.sandbox", status: sandbox },
    { key: "gate", labelKey: "overview.autopilot.steps.gate", status: gate },
    { key: "approval", labelKey: "overview.autopilot.steps.approval", status: approval },
    { key: "experiment", labelKey: "overview.autopilot.steps.onlineExperiment", status: experiment },
  ];
}
