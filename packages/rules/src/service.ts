import {
  CASES_CLUSTER_CLOSED_EVENT,
  CASES_ROUTING_TICKET_UPDATED_EVENT,
  RANKING_TRAINING_JOB_COMPLETED_EVENT,
} from "@verqua/shared";
import {
  handleCasesClusterClosedEvent,
  handleCasesTicketUpdatedEvent,
  handleClusterHandoff,
  handleEvalGateCompleted,
  handleExperimentConcludedEvent,
  handleRankingTrainingJobCompletedEvent,
} from "./events.js";
import type {
  RuleReleaseRow,
  RulesRuntime,
  RuleSetRow,
  SuggestionOrigin,
} from "./model.js";
import {
  acceptSuggestion,
  dismissSuggestion,
  generateSuggestion,
  getSuggestion,
  listSuggestions,
  type GenerateSuggestionInput,
} from "./ai/suggest.js";
import {
  addBlocklistVersion,
  addRule,
  archiveRuleset,
  createRuleset,
  deleteRule,
  getActiveBlocklistEnvelope,
  getRulesetDetail,
  getRulesetRow,
  listActiveBlocklistEntries,
  listRules,
  listRulesets,
  removeBlocklistEntry,
  updateRule,
} from "./rulesets.js";
import {
  createAbsorbRelease,
  createRevertBatchRelease,
  createSplitBatchRelease,
  listMergeBatches,
  previewAbsorbOverlay,
  previewRevertMergeBatch,
} from "./merge.js";
import {
  activateRelease,
  approveRelease,
  createReleaseDraft,
  getRelease,
  listReleases,
  rejectRelease,
  requestGate,
  rollbackRelease,
  submitReleaseForApproval,
} from "./releases.js";
import {
  getActiveDeliveryRuleset,
  getActiveBlocklistDelivery,
  getDeliveryRulesetByVersion,
  listDeliveryRulesets,
} from "./delivery.js";
import { previewRuleset, type SandboxPreviewInput } from "./sandbox.js";
import {
  diagnoseRuleset,
  estimateBlocklistImpact,
  type BlocklistImpactInput,
  type RulesetDiagnostics,
  type BlocklistImpactResult,
} from "./governance.js";
import {
  adoptAutopilotRun,
  advanceAutopilotRun,
  cancelAutopilotRun,
  completeAutopilotRun,
  dismissAutopilotRun,
  getAutopilotRun,
  linkAutopilotExperiment,
  listAutopilotRuns,
  resumeAutopilot,
  startAutopilot,
  submitAutopilotApproval,
  tuneAutopilotRun,
  type AdoptAutopilotInput,
  type CompleteAutopilotInput,
  type StartAutopilotInput,
  type TuneRulePatch,
} from "./autopilot/pipeline.js";
import {
  getAutopilotSettings,
  updateAutopilotSettings,
} from "./autopilot/settings.js";
import { patrolAutopilot } from "./autopilot/patrol.js";
import { triageAutopilotRun } from "./autopilot/triage.js";
import type { ReleaseStatus } from "./db/schema.shared.js";

export interface RulesRouteDeps extends RulesRuntime {
  sessionSecret: string;
}

export class RulesService {
  readonly runtime: RulesRuntime;
  private readonly unsubscribers: Array<() => void> = [];
  private started = false;

  constructor(deps: RulesRuntime) {
    this.runtime = deps;
    this.start();
  }

  start(): void {
    if (this.started || !this.runtime.eventBus) return;
    this.started = true;
    const bus = this.runtime.eventBus;
    this.unsubscribers.push(
      bus.on(
        "cases.cluster.handoff",
        (event) => handleClusterHandoff(this.runtime, event).catch(() => undefined),
        "rules",
      ),
      bus.on(
        "eval.gate.completed",
        (event) =>
          handleEvalGateCompleted(this.runtime, event)
            .then(() => undefined)
            .catch(() => undefined),
        "rules",
      ),
      bus.on(
        "experiments.concluded",
        (event) => handleExperimentConcludedEvent(this.runtime, event).catch(() => undefined),
        "rules",
      ),
      bus.on(
        CASES_CLUSTER_CLOSED_EVENT,
        (event) =>
          handleCasesClusterClosedEvent(this.runtime, event)
            .then(() => undefined)
            .catch(() => undefined),
        "rules",
      ),
      bus.on(
        CASES_ROUTING_TICKET_UPDATED_EVENT,
        (event) =>
          handleCasesTicketUpdatedEvent(this.runtime, event)
            .then(() => undefined)
            .catch(() => undefined),
        "rules",
      ),
      bus.on(
        RANKING_TRAINING_JOB_COMPLETED_EVENT,
        (event) =>
          handleRankingTrainingJobCompletedEvent(this.runtime, event)
            .then(() => undefined)
            .catch(() => undefined),
        "rules",
      ),
    );
  }

  stop(): void {
    for (const unsubscribe of this.unsubscribers.splice(0)) unsubscribe();
    this.started = false;
  }

  createRuleset(
    tenantId: string,
    input?: {
      project_id?: string;
      slug?: string;
      name?: string;
      kind?: "main" | "overlay";
      base_main_version?: string | null;
      is_ephemeral?: boolean;
      expires_at?: string | null;
    },
  ) {
    return createRuleset(this.runtime, tenantId, input);
  }

  archiveRuleset(tenantId: string, rulesetId: string) {
    return archiveRuleset(this.runtime, tenantId, rulesetId);
  }

  listRulesets(
    tenantId: string,
    filters?: { project_id?: string; kind?: "main" | "overlay"; lifecycle_status?: string },
  ) {
    return listRulesets(this.runtime, tenantId, filters);
  }

  previewAbsorbOverlay(tenantId: string, overlayRulesetId: string) {
    return previewAbsorbOverlay(this.runtime, tenantId, overlayRulesetId);
  }

  createAbsorbRelease(
    tenantId: string,
    overlayRulesetId: string,
    actorId: string,
    options?: { linked_experiment_id?: string | null; submit_approval?: boolean; target?: string },
  ) {
    return createAbsorbRelease(this.runtime, tenantId, overlayRulesetId, actorId, options);
  }

  listMergeBatches(tenantId: string, mainRulesetId: string) {
    return listMergeBatches(this.runtime, tenantId, mainRulesetId);
  }

  previewRevertMergeBatch(tenantId: string, mainRulesetId: string, batchId: string) {
    return previewRevertMergeBatch(this.runtime, tenantId, mainRulesetId, batchId);
  }

  createRevertBatchRelease(
    tenantId: string,
    mainRulesetId: string,
    batchId: string,
    actorId: string,
    options?: {
      conflict_resolutions?: Record<string, "keep_current" | "restore_before">;
      submit_approval?: boolean;
      target?: string;
    },
  ) {
    return createRevertBatchRelease(this.runtime, tenantId, mainRulesetId, batchId, actorId, options);
  }

  createSplitBatchRelease(
    tenantId: string,
    mainRulesetId: string,
    batchId: string,
    actorId: string,
    options?: {
      drop_rule_ids?: string[];
      edit_rules?: Array<{ rule_id: string; patch: Record<string, unknown> }>;
      submit_approval?: boolean;
      target?: string;
    },
  ) {
    return createSplitBatchRelease(this.runtime, tenantId, mainRulesetId, batchId, actorId, options);
  }

  submitReleaseForApproval(tenantId: string, version: string, actorId: string) {
    return submitReleaseForApproval(this.runtime, tenantId, version, actorId);
  }

  getRuleset(tenantId: string, rulesetId: string): Promise<RuleSetRow> {
    return getRulesetRow(this.runtime, tenantId, rulesetId);
  }

  getRulesetDetail(tenantId: string, rulesetId: string) {
    return getRulesetDetail(this.runtime, tenantId, rulesetId);
  }

  addRule(tenantId: string, rulesetId: string, rawRule: unknown) {
    return addRule(this.runtime, tenantId, rulesetId, rawRule);
  }

  listRules(tenantId: string, rulesetId: string) {
    return listRules(this.runtime, tenantId, rulesetId);
  }

  deleteRule(tenantId: string, rulesetId: string, ruleId: string) {
    return deleteRule(this.runtime, tenantId, rulesetId, ruleId);
  }

  updateRule(tenantId: string, rulesetId: string, ruleId: string, rawPatch: unknown) {
    return updateRule(this.runtime, tenantId, rulesetId, ruleId, rawPatch);
  }

  createReleaseDraft(
    tenantId: string,
    rulesetId: string,
    options?: { target?: string; status?: ReleaseStatus },
  ) {
    return createReleaseDraft(this.runtime, tenantId, rulesetId, options);
  }

  listReleases(
    tenantId: string,
    filters?: { project_id?: string; ruleset_id?: string; statuses?: string[] },
  ) {
    return listReleases(this.runtime, tenantId, filters);
  }

  getRelease(tenantId: string, version: string) {
    return getRelease(this.runtime, tenantId, version);
  }

  requestGate(
    tenantId: string,
    version: string,
    actorId: string,
    options: Parameters<typeof requestGate>[4] = {},
  ) {
    return requestGate(this.runtime, tenantId, version, actorId, options);
  }

  approveRelease(
    tenantId: string,
    version: string,
    approverId: string,
    comment?: string,
    options: Parameters<typeof approveRelease>[5] = {},
  ) {
    return approveRelease(this.runtime, tenantId, version, approverId, comment, options);
  }

  rejectRelease(tenantId: string, version: string, approverId: string, comment?: string) {
    return rejectRelease(this.runtime, tenantId, version, approverId, comment);
  }

  activateRelease(tenantId: string, version: string) {
    return activateRelease(this.runtime, tenantId, version);
  }

  rollbackRelease(tenantId: string, version: string, reason?: string) {
    return rollbackRelease(this.runtime, tenantId, version, reason);
  }

  addBlocklistEntries(
    tenantId: string,
    input: Parameters<typeof addBlocklistVersion>[2],
  ) {
    return addBlocklistVersion(this.runtime, tenantId, input);
  }

  getActiveBlocklist(tenantId: string, projectId?: string | null) {
    return getActiveBlocklistEnvelope(this.runtime, tenantId, projectId);
  }

  listBlocklistEntries(
    tenantId: string,
    options?: { scope?: "org" | "project"; project_id?: string | null },
  ) {
    return listActiveBlocklistEntries(this.runtime, tenantId, options);
  }

  removeBlocklistEntry(
    tenantId: string,
    input: Parameters<typeof removeBlocklistEntry>[2],
  ) {
    return removeBlocklistEntry(this.runtime, tenantId, input);
  }

  preview(input: SandboxPreviewInput) {
    return previewRuleset(this.runtime, input);
  }

  diagnoseRuleset(tenantId: string, rulesetId: string): Promise<RulesetDiagnostics> {
    return diagnoseRuleset(this.runtime, tenantId, rulesetId);
  }

  estimateBlocklistImpact(
    tenantId: string,
    input: BlocklistImpactInput,
  ): Promise<BlocklistImpactResult> {
    return estimateBlocklistImpact(this.runtime, tenantId, input);
  }

  generateSuggestion(tenantId: string, input: GenerateSuggestionInput) {
    return generateSuggestion(this.runtime, tenantId, input);
  }

  listSuggestions(
    tenantId: string,
    filters?: {
      project_id?: string;
      source_cluster_id?: string;
      status?: string;
      origin?: SuggestionOrigin;
      enqueue_autopilot?: boolean;
      limit?: number;
    },
  ) {
    return listSuggestions(this.runtime, tenantId, filters);
  }

  getSuggestion(tenantId: string, suggestionId: string) {
    return getSuggestion(this.runtime, tenantId, suggestionId);
  }

  acceptSuggestion(
    tenantId: string,
    suggestionId: string,
    input?: { ruleset_id?: string; accepted_indexes?: number[]; actor_id?: string },
  ) {
    return acceptSuggestion(this.runtime, tenantId, suggestionId, input);
  }

  dismissSuggestion(tenantId: string, suggestionId: string) {
    return dismissSuggestion(this.runtime, tenantId, suggestionId);
  }

  startAutopilot(tenantId: string, input: StartAutopilotInput) {
    return startAutopilot(this.runtime, tenantId, input);
  }

  advanceAutopilotRun(
    tenantId: string,
    runId: string,
    actorId: string,
    options?: { forceGate?: boolean; resetFailed?: boolean },
  ) {
    return advanceAutopilotRun(this.runtime, tenantId, runId, actorId, options);
  }

  resumeAutopilot(
    tenantId: string,
    runId: string,
    actorId: string,
    options?: { forceGate?: boolean },
  ) {
    return resumeAutopilot(this.runtime, tenantId, runId, actorId, options);
  }

  getAutopilotRun(tenantId: string, runId: string) {
    return getAutopilotRun(this.runtime, tenantId, runId);
  }

  listAutopilotRuns(
    tenantId: string,
    filters?: { project_id?: string; ruleset_id?: string; status?: string; limit?: number },
  ) {
    return listAutopilotRuns(this.runtime, tenantId, filters);
  }

  cancelAutopilotRun(tenantId: string, runId: string) {
    return cancelAutopilotRun(this.runtime, tenantId, runId);
  }

  completeAutopilotRun(tenantId: string, runId: string, input: CompleteAutopilotInput = {}) {
    return completeAutopilotRun(this.runtime, tenantId, runId, input);
  }

  getAutopilotSettings(tenantId: string, projectId?: string) {
    return getAutopilotSettings(this.runtime, tenantId, projectId);
  }

  updateAutopilotSettings(
    tenantId: string,
    input: { project_id?: string; mode: unknown; actor_id?: string },
  ) {
    return updateAutopilotSettings(this.runtime, tenantId, input);
  }

  patrolAutopilot(
    tenantId: string,
    input: { project_id?: string; cluster_ids?: string[]; actor_id?: string },
  ) {
    return patrolAutopilot(this.runtime, tenantId, input);
  }

  adoptAutopilotRun(tenantId: string, runId: string, input: AdoptAutopilotInput = {}) {
    return adoptAutopilotRun(this.runtime, tenantId, runId, input);
  }

  tuneAutopilotRun(
    tenantId: string,
    runId: string,
    input: { rules: TuneRulePatch[]; actor_id?: string },
  ) {
    return tuneAutopilotRun(this.runtime, tenantId, runId, input);
  }

  dismissAutopilotRun(
    tenantId: string,
    runId: string,
    input: { reason?: string; actor_id?: string },
  ) {
    return dismissAutopilotRun(this.runtime, tenantId, runId, input);
  }

  submitAutopilotApproval(
    tenantId: string,
    runId: string,
    input: { actor_id?: string } = {},
  ) {
    return submitAutopilotApproval(this.runtime, tenantId, runId, input);
  }

  linkAutopilotExperiment(
    tenantId: string,
    runId: string,
    input: { experiment_id?: string; project_id?: string; actor_id?: string },
  ) {
    return linkAutopilotExperiment(this.runtime, tenantId, runId, input);
  }

  triageAutopilotRun(
    tenantId: string,
    runId: string,
    input: { action: "generate_brief" | "temporary_rule"; note?: string; actor_id?: string },
  ) {
    return triageAutopilotRun(this.runtime, tenantId, runId, input);
  }

  deliveryRuleset(tenantId: string, version: string) {
    return getDeliveryRulesetByVersion(this.runtime, tenantId, version);
  }

  deliveryActiveRuleset(
    tenantId: string,
    selector?: { project_id?: string; ruleset_id?: string; ruleset_slug?: string },
  ) {
    return getActiveDeliveryRuleset(this.runtime, tenantId, selector);
  }

  deliveryListRulesets(tenantId: string, statuses?: string[], projectId?: string) {
    return listDeliveryRulesets(this.runtime, tenantId, statuses, projectId);
  }

  deliveryBlocklist(tenantId: string, projectId?: string | null) {
    return getActiveBlocklistDelivery(this.runtime, tenantId, projectId);
  }

  handleClusterHandoff(event: Parameters<typeof handleClusterHandoff>[1]) {
    return handleClusterHandoff(this.runtime, event);
  }

  handleEvalGateCompleted(event: Parameters<typeof handleEvalGateCompleted>[1]) {
    return handleEvalGateCompleted(this.runtime, event);
  }

  handleGateCompleted(event: Parameters<typeof handleEvalGateCompleted>[1]) {
    return handleEvalGateCompleted(this.runtime, event);
  }

  handleExperimentConcluded(event: Parameters<typeof handleExperimentConcludedEvent>[1]) {
    return handleExperimentConcludedEvent(this.runtime, event);
  }

  handleCasesClusterClosed(event: Parameters<typeof handleCasesClusterClosedEvent>[1]) {
    return handleCasesClusterClosedEvent(this.runtime, event);
  }

  handleCasesTicketUpdated(event: Parameters<typeof handleCasesTicketUpdatedEvent>[1]) {
    return handleCasesTicketUpdatedEvent(this.runtime, event);
  }

  handleRankingTrainingJobCompleted(
    event: Parameters<typeof handleRankingTrainingJobCompletedEvent>[1],
  ) {
    return handleRankingTrainingJobCompletedEvent(this.runtime, event);
  }

  async getReleaseRowForGate(tenantId: string, gateRunId: string): Promise<RuleReleaseRow | undefined> {
    return this.runtime.db.get<RuleReleaseRow>(
      "SELECT * FROM rule_releases WHERE tenant_id = ? AND gate_run_id = ?",
      [tenantId, gateRunId],
    );
  }
}

export function createRulesService(deps: RulesRuntime): RulesService {
  return new RulesService(deps);
}
