import { parseEnabledModules, randomId, tryGenerateStructured } from "@verqua/platform";
import {
  AUTOPILOT_TRIAGE_BRIEF_EVENT,
  type AutopilotTriageBrief,
  type AutopilotTriageBriefEventPayload,
  type AutopilotTriageTrack,
} from "@verqua/shared";
import { RulesError } from "../errors.js";
import {
  rulesNowIso,
  safeJson,
  type RulesRuntime,
} from "../model.js";
import { generateSuggestion } from "../ai/suggest.js";
import { advanceAutopilotRun, classifyTriageTrack, enrichRun, resolveRulesetId } from "./pipeline.js";
import {
  getRunRow,
  initialSteps,
  updateRunRow,
  type AutopilotRunRecord,
} from "./store.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    : [];
}

async function casesModuleEnabled(
  runtime: RulesRuntime,
  tenantId: string,
): Promise<boolean> {
  const row = await runtime.db.get<{ enabled_modules: string }>(
    "SELECT enabled_modules FROM tenants WHERE id = ?",
    [tenantId],
  );
  if (!row) return true;
  return parseEnabledModules(row.enabled_modules).includes("cases");
}

function representativeQueries(context: Record<string, unknown>): string[] {
  const reps = Array.isArray(context.representative_queries)
    ? context.representative_queries
    : [];
  const out: string[] = [];
  for (const entry of reps) {
    const query =
      typeof entry === "string"
        ? entry.trim()
        : isRecord(entry) && typeof entry.query === "string"
          ? entry.query.trim()
          : "";
    if (!query || out.includes(query)) continue;
    out.push(query);
    if (out.length >= 5) break;
  }
  return out;
}

function heuristicBrief(input: {
  track: AutopilotTriageTrack;
  category: string | null;
  title: string;
  rootCauseSummary: string | null;
  affectedPv: number;
  caseCount: number;
  queries: string[];
}): {
  summary: string;
  problem_patterns: string[];
  recommended_actions: string[];
} {
  const trackLabel =
    input.track === "model"
      ? "model / ranking-recall optimization"
      : input.track === "engineering"
        ? "data / engineering investigation"
        : "rule-track mitigation";
  const summary = `${input.title} is classified as ${trackLabel}${input.category ? ` (${input.category})` : ""}. ${
    input.rootCauseSummary ??
    "The evidence points to a systemic cause that rules alone cannot resolve."
  }`;
  const patterns = [
    input.category ? `Root cause category: ${input.category}` : "Root cause category: unknown",
    `Affected PV: ${input.affectedPv}`,
    `Representative queries: ${input.queries.slice(0, 3).join(", ") || "n/a"}`,
  ];
  const actions =
    input.track === "model"
      ? [
          "Bundle representative queries and rank/recall evidence into a model optimization brief.",
          "Assign an algorithm owner to evaluate feature or recall coverage changes.",
          "Bind a regression eval round before model rollout; rules are temporary mitigation only.",
        ]
      : [
          "Check item/index attributes and frontend request parameters for the affected queries.",
          "Attach abnormal item snapshots and reproduction steps to an engineering ticket.",
          "Re-run the cluster snapshot after the fix; rules are temporary mitigation only.",
        ];
  return {
    summary,
    problem_patterns: patterns,
    recommended_actions: actions,
  };
}

export async function triageAutopilotRun(
  runtime: RulesRuntime,
  tenantId: string,
  runId: string,
  input: {
    action: "generate_brief" | "temporary_rule";
    note?: string;
    actor_id?: string;
  },
): Promise<AutopilotRunRecord> {
  if (input.action !== "generate_brief" && input.action !== "temporary_rule") {
    throw new RulesError(
      422,
      "invalid_params",
      "action must be generate_brief or temporary_rule",
    );
  }
  const row = await getRunRow(runtime, tenantId, runId);
  if (!row) throw new RulesError(404, "run_not_found", "Autopilot run not found");
  const source = safeJson<Record<string, unknown>>(row.source_ref_json, {});
  const clusterContext = isRecord(source.cluster_context) ? source.cluster_context : {};
  const existingTriage = row.triage_json
    ? safeJson<Record<string, unknown>>(row.triage_json, {})
    : {};
  const category =
    typeof clusterContext.root_cause_category === "string"
      ? clusterContext.root_cause_category
      : null;
  const track: AutopilotTriageTrack =
    typeof existingTriage.track === "string" &&
    ["rules", "model", "engineering"].includes(existingTriage.track)
      ? (existingTriage.track as AutopilotTriageTrack)
      : classifyTriageTrack(category);
  const actorId = input.actor_id ?? "system";

  if (input.action === "generate_brief") {
    if (row.status === "model_brief_created" && existingTriage.brief) {
      return enrichRun(runtime, tenantId, row);
    }
    if (row.status !== "model_track_recommended" || track === "rules") {
      throw new RulesError(
        409,
        "invalid_transition",
        "Brief generation requires a model_track_recommended run",
      );
    }
    const title =
      typeof clusterContext.title === "string" && clusterContext.title.trim()
        ? clusterContext.title.trim()
        : row.source_query ?? "Autopilot cluster";
    const rootCauseSummary =
      typeof clusterContext.root_cause_summary === "string"
        ? clusterContext.root_cause_summary
        : null;
    const affectedPv =
      typeof clusterContext.affected_pv === "number"
        ? clusterContext.affected_pv
        : Number(clusterContext.affected_pv ?? 0) || 0;
    const caseCount =
      typeof clusterContext.case_count === "number"
        ? clusterContext.case_count
        : Number(clusterContext.case_count ?? 0) || 0;
    const queries = representativeQueries(clusterContext);
    const fallback = heuristicBrief({
      track,
      category,
      title,
      rootCauseSummary,
      affectedPv,
      caseCount,
      queries,
    });
    let summary = fallback.summary;
    let problemPatterns = fallback.problem_patterns;
    let recommendedActions = fallback.recommended_actions;
    let briefSource: "llm" | "heuristic" = "heuristic";
    let model: string | undefined;
    const attempt = await tryGenerateStructured<unknown>(runtime.llmClient ?? null, {
      system:
        'You are a search quality triage assistant. Return JSON {"summary":string,"problem_patterns":string[],"recommended_actions":string[]} describing why this issue needs model/engineering optimization and what to do next. Rules are temporary mitigation only.',
      user: JSON.stringify({
        track,
        category,
        title,
        root_cause_summary: rootCauseSummary,
        affected_pv: affectedPv,
        case_count: caseCount,
        representative_queries: queries,
      }),
      temperature: 0.1,
      maxTokens: 900,
    });
    if (attempt.ok && isRecord(attempt.result.data)) {
      const data = attempt.result.data;
      const llmSummary = typeof data.summary === "string" ? data.summary.trim() : "";
      const llmPatterns = stringArray(data.problem_patterns);
      const llmActions = stringArray(data.recommended_actions);
      if (llmSummary && llmActions.length > 0) {
        summary = llmSummary;
        problemPatterns = llmPatterns.length > 0 ? llmPatterns : fallback.problem_patterns;
        recommendedActions = llmActions;
        briefSource = "llm";
        model = attempt.result.model;
      }
    }
    const brief: AutopilotTriageBrief = {
      brief_id: randomId("bri"),
      run_id: row.id,
      project_id: row.project_id,
      cluster_id:
        typeof source.cluster_id === "string"
          ? source.cluster_id
          : typeof clusterContext.cluster_id === "string"
            ? clusterContext.cluster_id
            : null,
      track,
      root_cause_category: category,
      root_cause_summary: rootCauseSummary,
      title,
      summary,
      problem_patterns: problemPatterns,
      affected_pv: affectedPv,
      case_count: caseCount,
      representative_queries: queries,
      evidence: [
        ...(rootCauseSummary
          ? [{ label: "Root cause summary", detail: rootCauseSummary }]
          : []),
        { label: "Affected PV", detail: String(affectedPv) },
        { label: "Case count", detail: String(caseCount) },
        ...(queries.length > 0
          ? [{ label: "Representative queries", detail: queries.join(", ") }]
          : []),
      ],
      recommended_actions: recommendedActions,
      temporary_mitigation: true,
      source: briefSource,
      ...(model ? { model } : {}),
      generated_at: rulesNowIso(runtime),
      generated_by: actorId,
    };
    let syncStatus: "synced" | "skipped" | "failed" = "skipped";
    let eventId: string | undefined;
    if (runtime.eventBus && (await casesModuleEnabled(runtime, tenantId))) {
      const payload: AutopilotTriageBriefEventPayload = {
        brief,
        run_id: row.id,
        cluster_id: brief.cluster_id,
        track,
      };
      try {
        const result = await runtime.eventBus.publish({
          type: AUTOPILOT_TRIAGE_BRIEF_EVENT,
          tenantId,
          projectId: row.project_id,
          source: "rules",
          payload,
        });
        eventId = result.event.id;
        syncStatus = result.skipped
          ? "skipped"
          : result.handlerErrors > 0
            ? "failed"
            : "synced";
      } catch {
        syncStatus = "failed";
      }
    }
    const now = rulesNowIso(runtime);
    const updated = await updateRunRow(runtime, tenantId, runId, {
      status: "model_brief_created",
      current_step: "triage",
      triage_json: JSON.stringify({
        ...existingTriage,
        track,
        decision: "brief_created",
        decision_note: input.note ?? null,
        decided_by: actorId,
        decided_at: now,
        brief,
        brief_sync: {
          status: syncStatus,
          ...(eventId ? { event_id: eventId } : {}),
          ...(syncStatus === "synced" ? { synced_at: now } : {}),
        },
        ...(briefSource === "heuristic"
          ? {
              brief_warning: runtime.llmClient
                ? attempt.ok
                  ? "llm_degraded:invalid_brief"
                  : `llm_degraded:${attempt.error.code}`
                : "llm_not_configured:heuristic_brief",
            }
          : {}),
      }),
    });
    return enrichRun(runtime, tenantId, updated);
  }

  // temporary_rule
  if (row.status === "awaiting_adoption" && existingTriage.temporary === true) {
    return enrichRun(runtime, tenantId, row);
  }
  if (row.status !== "model_track_recommended") {
    throw new RulesError(
      409,
      "invalid_transition",
      `Temporary rule generation requires model_track_recommended (current: ${row.status})`,
    );
  }
  const originalTrack = track;
  const rulesetId = await resolveRulesetId(
    runtime,
    tenantId,
    row.project_id,
    source.ruleset_id as string | undefined,
  );
  const query =
    row.source_query ??
    (typeof source.query === "string" ? source.query : undefined) ??
    representativeQueries(clusterContext)[0];
  const suggestion = await generateSuggestion(runtime, tenantId, {
    project_id: row.project_id,
    ...(typeof source.cluster_id === "string"
      ? { source_cluster_id: source.cluster_id }
      : typeof clusterContext.cluster_id === "string"
        ? { source_cluster_id: clusterContext.cluster_id }
        : {}),
    ...(query ? { query } : {}),
    cluster_context: clusterContext,
    ruleset_id: rulesetId,
    idempotency_key: `temporary-rule:${row.id}`,
    actor_id: actorId,
    force_fallback: true,
    temporary: true,
  });
  const now = rulesNowIso(runtime);
  const updatedSource: Record<string, unknown> = {
    ...source,
    ruleset_id: rulesetId,
    suggestion_id: suggestion.suggestion_id,
    temporary: true,
    force_rule: true,
    original_track: originalTrack,
    request_gate: true,
  };
  const updatedTriage = {
    ...existingTriage,
    track: "rules",
    original_track: originalTrack,
    temporary: true,
    decision: "temporary_rule",
    decision_note: input.note ?? null,
    decided_by: actorId,
    decided_at: now,
  };
  const updated = await updateRunRow(runtime, tenantId, runId, {
    ruleset_id: rulesetId,
    suggestion_id: suggestion.suggestion_id,
    provider: suggestion.provider,
    model: suggestion.model,
    confidence_max: suggestion.confidence_max,
    status: "queued",
    current_step: "queued",
    steps_json: JSON.stringify(initialSteps()),
    source_ref_json: JSON.stringify(updatedSource),
    triage_json: JSON.stringify(updatedTriage),
    error_json: null,
  });
  await advanceAutopilotRun(runtime, tenantId, runId, actorId, {
    resetFailed: true,
    stopAtAdoption: true,
    autoAdopt: false,
  });
  const latest = await getRunRow(runtime, tenantId, runId);
  return enrichRun(runtime, tenantId, latest ?? updated);
}
