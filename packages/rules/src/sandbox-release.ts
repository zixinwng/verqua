import { appendAudit } from "@verqua/platform";
import { sha256Hex } from "@verqua/shared";
import { RulesError } from "./errors.js";
import {
  rulesNow,
  rulesNowIso,
  rowToConflictRule,
  rowToRuleSource,
  safeJson,
  serializeRelease,
  type RuleReleaseRow,
  type RulesRuntime,
} from "./model.js";
import { createReleaseDraft, requestGate } from "./releases.js";
import { getActiveBlocklistEnvelope, getRulesetRow, loadRulesetItemRows } from "./rulesets.js";
import { detectConflicts, type ConflictSummary } from "./rules/conflicts.js";
import { compileRuleset, type RuleSource } from "./rules/compiler.js";
import type { SandboxBatchResolver } from "./sandbox-batch.js";
import type { RulesService } from "./service.js";

export interface SandboxReleaseSourceResult {
  cluster_id?: string;
  query_set_id?: string;
  query_count: number;
  kind: "explicit" | "cluster" | "query_set" | "rule_patterns";
}

export interface SandboxReleaseHandoffResponse {
  release: ReturnType<typeof serializeRelease>;
  reused_release: boolean;
  gate_already_requested: boolean;
  source: SandboxReleaseSourceResult;
  event_id?: string;
}

function trimmedString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function normalizeQueries(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const query = entry.trim();
    if (!query || seen.has(query)) continue;
    seen.add(query);
    out.push(query);
  }
  return out;
}

function rulesEqual(row: RuleReleaseRow, candidateRules: unknown[]): boolean {
  const compiled = safeJson<{ rules?: unknown[] } | null>(row.compiled_payload_json, null);
  if (!compiled || !Array.isArray(compiled.rules)) return false;
  return JSON.stringify(compiled.rules) === JSON.stringify(candidateRules);
}

export async function runSandboxReleaseHandoff(
  service: RulesService,
  tenantId: string,
  body: Record<string, unknown>,
  resolver: SandboxBatchResolver | undefined,
  actorId: string,
  actorType = "user",
): Promise<SandboxReleaseHandoffResponse> {
  const runtime: RulesRuntime = service.runtime;
  const rulesetId = trimmedString(body.ruleset_id);
  if (!rulesetId) {
    throw new RulesError(422, "invalid_params", "ruleset_id is required");
  }
  const ruleset = await getRulesetRow(runtime, tenantId, rulesetId);
  const explicitProjectId = trimmedString(body.project_id);
  if (explicitProjectId && explicitProjectId !== ruleset.project_id) {
    throw new RulesError(
      400,
      "cross_project_operation_forbidden",
      "ruleset belongs to a different project",
    );
  }

  const now = rulesNow(runtime);
  const nowIso = now.toISOString();
  const itemRows = await loadRulesetItemRows(runtime, tenantId, rulesetId);
  const enabledRows = itemRows.filter((row) => Boolean(row.enabled));
  if (enabledRows.length === 0) {
    throw new RulesError(422, "ruleset_empty", "Ruleset has no enabled rules");
  }
  const sources: RuleSource[] = enabledRows.map(rowToRuleSource);
  const blocklist = await getActiveBlocklistEnvelope(runtime, tenantId, ruleset.project_id);
  const conflicts = detectConflicts(enabledRows.map(rowToConflictRule), { now, blocklist });
  if (conflicts.blocking.length > 0) {
    throw new RulesError(
      409,
      "blocking_conflicts",
      "Ruleset has blocking conflicts",
      conflicts,
    );
  }
  const candidate = compileRuleset({
    ruleset_id: ruleset.id,
    ruleset_slug: ruleset.slug,
    ruleset_version: "candidate",
    status: "draft",
    compiled_at: nowIso,
    rules: sources,
  });

  const clusterId = trimmedString(body.cluster_id);
  const querySetId = trimmedString(body.query_set_id);
  let queries: string[] = [];
  let sourceKind: SandboxReleaseSourceResult["kind"] = "rule_patterns";
  let gateCanUseQuerySetId = false;
  let resolvedClusterId: string | undefined;
  let resolvedQuerySetId: string | undefined;

  const explicitQueries = normalizeQueries(body.queries);
  if (explicitQueries.length > 0) {
    queries = explicitQueries;
    sourceKind = "explicit";
  } else if (clusterId) {
    if (!resolver) {
      throw new RulesError(503, "sandbox_batch_unavailable", "Sandbox batch resolver is not configured");
    }
    const resolved = await resolver.resolveCluster({ tenantId, clusterId, limit: 10 });
    if (!resolved) {
      throw new RulesError(404, "sandbox_source_not_found", "Sandbox source not found");
    }
    if (resolved.projectId !== ruleset.project_id) {
      throw new RulesError(
        400,
        "cross_project_operation_forbidden",
        "source belongs to a different project",
      );
    }
    resolvedClusterId = clusterId;
    queries = resolved.queries
      .map((entry) => (typeof entry?.query === "string" ? entry.query.trim() : ""))
      .filter(Boolean)
      .slice(0, 10);
    sourceKind = "cluster";
  } else if (querySetId) {
    if (!resolver) {
      throw new RulesError(503, "sandbox_batch_unavailable", "Sandbox batch resolver is not configured");
    }
    const resolved = await resolver.resolveQuerySet({ tenantId, querySetId, limit: 10 });
    if (!resolved) {
      throw new RulesError(404, "sandbox_source_not_found", "Sandbox source not found");
    }
    if (resolved.projectId !== ruleset.project_id) {
      throw new RulesError(
        400,
        "cross_project_operation_forbidden",
        "source belongs to a different project",
      );
    }
    resolvedQuerySetId = querySetId;
    queries = resolved.queries
      .map((entry) => (typeof entry?.query === "string" ? entry.query.trim() : ""))
      .filter(Boolean)
      .slice(0, 10);
    sourceKind = "query_set";
    gateCanUseQuerySetId = queries.length > 0;
  } else {
    const seen = new Set<string>();
    for (const rule of candidate.rules) {
      if (!rule.match || rule.match.mode === "any") continue;
      const pattern = typeof rule.match.pattern === "string" ? rule.match.pattern.trim() : "";
      if (!pattern || seen.has(pattern)) continue;
      seen.add(pattern);
      queries.push(pattern);
    }
    sourceKind = "rule_patterns";
  }
  if (queries.length === 0) {
    throw new RulesError(422, "gate_queries_required", "No gate queries could be resolved");
  }

  const target = body.target === "production" ? "production" : "trafficlab";
  const topK =
    typeof body.top_k === "number" && Number.isFinite(body.top_k)
      ? Math.min(Math.max(Math.trunc(body.top_k), 1), 100)
      : 10;
  const env = body.env === "staging" ? "staging" : "primary";
  const pipelineProfileId =
    trimmedString(body.pipeline_profile_id) ?? trimmedString(body.pipeline_id);
  const pipelineVersion = trimmedString(body.pipeline_version);
  const pipelineMode = body.pipeline_mode === "active" ? "active" : "draft";
  const previewSnapshot = {
    source: {
      kind: sourceKind,
      ...(resolvedClusterId ? { cluster_id: resolvedClusterId } : {}),
      ...(resolvedQuerySetId ? { query_set_id: resolvedQuerySetId } : {}),
      query_count: queries.length,
    },
    pipeline: {
      ...(pipelineProfileId ? { profile_id: pipelineProfileId } : {}),
      ...(pipelineVersion ? { version: pipelineVersion } : {}),
      mode: pipelineMode,
    },
    ruleset_id: ruleset.id,
    env,
    top_k: topK,
    requested_by: actorId,
    requested_at: nowIso,
  };

  const latest = await runtime.db.get<RuleReleaseRow>(
    `SELECT * FROM rule_releases
     WHERE tenant_id = ? AND ruleset_id = ?
     ORDER BY seq DESC, id DESC LIMIT 1`,
    [tenantId, rulesetId],
  );
  const sameRules = latest ? rulesEqual(latest, candidate.rules) : false;
  let version: string;
  let reusedRelease = false;
  let gateAlreadyRequested = false;
  let created: ReturnType<typeof serializeRelease> | null = null;

  if (latest && sameRules && latest.status === "pending_gate") {
    version = latest.ruleset_version;
    reusedRelease = true;
    gateAlreadyRequested = true;
    created = await service.getRelease(tenantId, version);
  } else if (latest && sameRules && latest.status === "draft") {
    version = latest.ruleset_version;
    reusedRelease = true;
    await runtime.db.run(
      `UPDATE rule_releases SET preview_snapshot_json = ? WHERE tenant_id = ? AND ruleset_version = ?`,
      [JSON.stringify(previewSnapshot), tenantId, version],
    );
  } else {
    const draft = await createReleaseDraft(runtime, tenantId, rulesetId, {
      target,
      previewSnapshot,
    });
    version = draft.ruleset_version;
  }

  let eventId: string | undefined;
  if (!gateAlreadyRequested) {
    const gateInput =
      body.gate && typeof body.gate === "object" && !Array.isArray(body.gate)
        ? (body.gate as Record<string, unknown>)
        : {};
    const gateMode = gateInput.mode === "hybrid_async" ? "hybrid_async" : "fast_llm";
    const baselineRoundId = trimmedString(gateInput.baseline_round_id);
    const idempotencyKey =
      trimmedString(body.idempotency_key) ??
      `sandbox-handoff-${rulesetId}-${sha256Hex(JSON.stringify(candidate.rules)).slice(0, 16)}-${
        resolvedClusterId ?? resolvedQuerySetId ?? sourceKind
      }`;
    const ruleQuerySetId = gateCanUseQuerySetId ? resolvedQuerySetId : undefined;
    const gateRequest: Record<string, unknown> = {
      idempotency_key: idempotencyKey,
      mode: gateMode,
      env: "primary",
      top_k: topK,
      source_ref: {
        system: "rulepilot",
        ruleset_id: ruleset.id,
        ruleset_version: version,
      },
      ...(baselineRoundId ? { baseline_round_id: baselineRoundId } : {}),
      ...(ruleQuerySetId
        ? { query_set_id: ruleQuerySetId }
        : {
            queries: queries.map((query) => ({
              query,
              role: "target",
              baseline_items: [],
              candidate_items: [],
            })),
          }),
    };
    const gateResult = await requestGate(runtime, tenantId, version, actorId, {
      projectId: ruleset.project_id,
      gateRequest,
    });
    created = gateResult.release;
    eventId = gateResult.event_id;
  }

  const release = created ?? (await service.getRelease(tenantId, version));
  const source: SandboxReleaseSourceResult = {
    ...(resolvedClusterId ? { cluster_id: resolvedClusterId } : {}),
    ...(resolvedQuerySetId ? { query_set_id: resolvedQuerySetId } : {}),
    query_count: queries.length,
    kind: sourceKind,
  };
  await appendAudit(runtime.db, {
    tenantId,
    actorId,
    actorType,
    action: "rules.release.handoff",
    resourceType: "rule_release",
    resourceId: version,
    detail: {
      project_id: ruleset.project_id,
      ruleset_id: ruleset.id,
      ruleset_version: version,
      source_kind: sourceKind,
      ...(resolvedClusterId ? { cluster_id: resolvedClusterId } : {}),
      ...(resolvedQuerySetId ? { query_set_id: resolvedQuerySetId } : {}),
      query_count: queries.length,
      reused_release: reusedRelease,
      gate_already_requested: gateAlreadyRequested,
      ...(eventId ? { event_id: eventId } : {}),
    },
    now,
  });

  return {
    release,
    reused_release: reusedRelease,
    gate_already_requested: gateAlreadyRequested,
    source,
    ...(eventId ? { event_id: eventId } : {}),
  };
}
