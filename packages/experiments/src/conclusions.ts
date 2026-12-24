import {
  randomId,
  type DomainEventBus,
  type PlatformDatabase,
  type PublishEventResult,
} from "@verqua/platform";
import { ExperimentError } from "./errors.js";
import type { ConclusionDecision } from "./report.js";

const DECISIONS: readonly ConclusionDecision[] = [
  "rollout",
  "rollback",
  "extend",
  "investigate",
  "investigate_relevance",
];

export interface ExperimentConclusion {
  id: string;
  tenant_id: string;
  experiment_id: string;
  decision: ConclusionDecision;
  variant_key: string | null;
  ruleset_version: string | null;
  reason: string;
  human_confirmed: boolean;
  decided_by: string | null;
  evidence: unknown;
  created_at: string;
}

export interface ConfirmConclusionInput {
  tenantId: string;
  experimentId: string;
  decision: ConclusionDecision;
  variantKey?: string | null;
  reason: string;
  humanConfirmed: boolean;
  decidedBy?: string | null;
  evidence?: unknown;
}

export interface ConclusionDeps {
  bus?: DomainEventBus;
  now?: () => Date;
}

export interface ConfirmConclusionResult {
  conclusion: ExperimentConclusion;
  event_published: boolean;
  event?: PublishEventResult<Record<string, unknown>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function collectIds(
  evidence: unknown,
  keys: readonly string[],
): string[] {
  if (!isRecord(evidence)) return [];
  const sources: Record<string, unknown>[] = [evidence];
  if (isRecord(evidence.metadata)) sources.push(evidence.metadata);
  const ids: string[] = [];
  for (const source of sources) {
    for (const key of keys) {
      const value = source[key];
      if (!Array.isArray(value)) continue;
      for (const entry of value) {
        if (typeof entry === "string" && entry.trim() !== "" && !ids.includes(entry)) {
          ids.push(entry);
        }
      }
    }
  }
  return ids;
}

export async function confirmConclusion(
  db: PlatformDatabase,
  deps: ConclusionDeps,
  input: ConfirmConclusionInput,
): Promise<ConfirmConclusionResult> {
  if (!DECISIONS.includes(input.decision)) {
    throw new ExperimentError(400, "invalid_decision");
  }
  if (typeof input.reason !== "string" || input.reason.trim() === "") {
    throw new ExperimentError(400, "invalid_request", "reason is required");
  }
  const experiment = await db.get<{
    id: string;
    project_id: string;
    name: string;
    config_version: number;
  }>(
    `SELECT id, project_id, name, config_version FROM exp_experiments WHERE id = ? AND tenant_id = ?`,
    [input.experimentId, input.tenantId],
  );
  if (!experiment) throw new ExperimentError(404, "not_found");

  let rulesetVersion: string | null = null;
  let pipelineVersion: string | null = null;
  const variantKey = input.variantKey ?? null;
  if (variantKey !== null) {
    const variant = await db.get<{
      ruleset_version: string | null;
      algorithm_params_json?: string;
    }>(
      `SELECT ruleset_version, algorithm_params_json FROM exp_variants WHERE experiment_id = ? AND variant_key = ?`,
      [input.experimentId, variantKey],
    );
    if (!variant) throw new ExperimentError(400, "invalid_variant");
    rulesetVersion = variant.ruleset_version;
    if (variant.algorithm_params_json) {
      try {
        const params = JSON.parse(variant.algorithm_params_json) as unknown;
        if (
          isRecord(params) &&
          isRecord(params.pipeline) &&
          typeof params.pipeline.version === "string" &&
          params.pipeline.version.trim() !== ""
        ) {
          pipelineVersion = params.pipeline.version.trim();
        }
      } catch {
        pipelineVersion = null;
      }
    }
  }

  const now = deps.now ? deps.now() : new Date();
  const nowIso = now.toISOString();
  const humanConfirmed = input.humanConfirmed === true;
  const evidence = input.evidence ?? {};
  const row = {
    id: randomId("expc"),
    tenant_id: input.tenantId,
    project_id: experiment.project_id,
    experiment_id: input.experimentId,
    decision: input.decision,
    variant_key: variantKey,
    ruleset_version: rulesetVersion,
    reason: input.reason.trim(),
    human_confirmed: humanConfirmed,
    decided_by: input.decidedBy ?? null,
    evidence: JSON.stringify(evidence),
    created_at: nowIso,
  };
  await db.run(
    `INSERT INTO exp_conclusions
      (id, tenant_id, project_id, experiment_id, decision, variant_key, ruleset_version, reason, human_confirmed, decided_by, evidence, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.tenant_id,
      row.project_id,
      row.experiment_id,
      row.decision,
      row.variant_key,
      row.ruleset_version,
      row.reason,
      row.human_confirmed,
      row.decided_by,
      row.evidence,
      row.created_at,
    ],
  );
  await db.run(
    `UPDATE exp_experiments SET status = ?, decision = ?, concluded_at = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ?`,
    ["concluded", input.decision, nowIso, nowIso, input.experimentId, input.tenantId],
  );

  let eventResult: PublishEventResult<Record<string, unknown>> | undefined;
  let eventPublished = false;
  if (
    deps.bus &&
    humanConfirmed &&
    (input.decision === "rollout" || input.decision === "rollback")
  ) {
    const clusterIds = collectIds(evidence, ["cluster_ids", "clusterIds"]);
    const caseIds = collectIds(evidence, ["case_ids", "caseIds"]);
    eventResult = await deps.bus.publish({
      type: "experiments.concluded",
      tenantId: input.tenantId,
      projectId: experiment.project_id,
      source: "experiments",
      occurredAt: nowIso,
      payload: {
        event: "experiment.concluded",
        project_id: experiment.project_id,
        experiment_id: experiment.id,
        experiment_name: experiment.name,
        status: "concluded",
        decision: input.decision,
        variant_key: variantKey,
        ruleset_version: rulesetVersion,
        ...(pipelineVersion ? { pipeline_version: pipelineVersion } : {}),
        reason: row.reason,
        config_version: experiment.config_version,
        human_confirmed: true,
        concluded_at: nowIso,
        ...(clusterIds.length > 0 ? { cluster_ids: clusterIds } : {}),
        ...(caseIds.length > 0 ? { case_ids: caseIds } : {}),
      },
    });
    eventPublished = !eventResult.skipped;
  }

  return {
    conclusion: {
      ...row,
      evidence,
    },
    event_published: eventPublished,
    ...(eventResult ? { event: eventResult } : {}),
  };
}
