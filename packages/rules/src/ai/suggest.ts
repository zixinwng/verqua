import {
  DEFAULT_LLM_MAX_TOKENS,
  randomId,
  resolveRuntimeLlmClient,
  tryGenerateStructured,
} from "@verqua/platform";
import type { MatchMode, RuleType } from "@verqua/shared";
import { RulesError } from "../errors.js";
import {
  extractSuggestionOriginMeta,
  isRecord,
  resolveRulesProject,
  rulesNowIso,
  safeJson,
  serializeSuggestion,
  toRuleInputFromStored,
  type RuleAutopilotRunRow,
  type RuleSetRow,
  type RulesRuntime,
  type StoredRule,
  type SuggestionClusterContext,
  type SuggestionOrigin,
} from "../model.js";
import { addRule, createRuleset, getRulesetRow } from "../rulesets.js";
import { parseRuleInput, type AuthoringPayload } from "../rules/schemas.js";

const SYSTEM_PROMPT = [
  "你是搜索规则助手。根据问题簇或异常词生成最多 5 条可验证的搜索规则建议。",
  "规则类型只能是 rewrite|synonym|fallback|boost|bury|pin|block；match.mode 只能是 exact|contains|regex|any。",
  "只输出 JSON：{\"rules\":[{\"type\":\"rewrite\",\"match\":{\"mode\":\"contains\",\"pattern\":\"...\"},\"priority\":100,\"payload\":{...},\"confidence\":0.8,\"reason\":\"...\",\"source_case_id\":\"...\"}]}。",
  "payload 必须是合法规则载荷：rewrite {target_query}; synonym {direction,terms}; fallback {min_results,strategy,item_ids|fallback_query}; boost {scope:items|categories|brands|shops|attr,values|parent_category+sub_categories,attr_key?,mode,weight}; bury {scope:items|categories|brands|shops|attr,values|parent_category+sub_categories,attr_key?,mode,weight?}; pin {pins}; block {scope,values,attr_key?}。",
].join("\n");

export interface GenerateSuggestionInput {
  project_id?: string;
  source_cluster_id?: string;
  source_case_id?: string;
  query?: string;
  ruleset_id?: string;
  cluster_context?: Record<string, unknown>;
  anomalies?: string[];
  idempotency_key?: string;
  actor_id?: string;
  force_fallback?: boolean;
  temporary?: boolean;
  origin?: "autopilot" | "sandbox_manual";
  enqueue_autopilot?: boolean;
}

function extractRepresentativeQuery(clusterContext?: Record<string, unknown>): string | undefined {
  if (!clusterContext) return undefined;
  if (typeof clusterContext.query === "string" && clusterContext.query.trim()) {
    return clusterContext.query.trim();
  }
  const reps = clusterContext.representative_queries;
  if (Array.isArray(reps)) {
    for (const rep of reps) {
      if (isRecord(rep) && typeof rep.query === "string" && rep.query.trim()) {
        return rep.query.trim();
      }
    }
  }
  if (typeof clusterContext.title === "string" && clusterContext.title.trim()) {
    return clusterContext.title.trim().slice(0, 120);
  }
  return undefined;
}

function inferCategory(clusterContext?: Record<string, unknown>): string {
  if (clusterContext && typeof clusterContext.root_cause_category === "string") {
    return clusterContext.root_cause_category;
  }
  return "other";
}

function buildFallbackRule(
  input: GenerateSuggestionInput,
  query: string,
  category: string,
): StoredRule {
  const pattern = query.slice(0, 200);
  let type: RuleType = "rewrite";
  let payload: AuthoringPayload = { target_query: `${pattern} 推荐` };
  let reason = "基于问题上下文的确定性降级建议";

  if (category === "synonym") {
    type = "synonym";
    payload = { direction: "two_way", terms: [pattern, `${pattern} 同义词`] };
    reason = "同义词归因降级建议：建立双向扩展";
  } else if (category === "recall" || category === "zero_result") {
    type = "fallback";
    payload = {
      min_results: 3,
      strategy: "fallback_query",
      fallback_query: `${pattern} 热门推荐`,
    };
    reason = "召回不足降级建议：增加保底召回";
  } else if (category === "ranking" || category === "low_relevance") {
    type = "bury";
    payload = {
      scope: "categories",
      values: ["低质配件"],
      mode: "multiply",
      weight: 0.5,
    };
    reason = "排序问题降级建议：降低低质类目权重";
  } else if (category === "tokenization") {
    type = "rewrite";
    payload = { target_query: pattern };
    reason = "分词问题降级建议：规范化查询改写";
  } else if (category === "data" || category === "frontend") {
    type = "boost";
    payload = {
      scope: "items",
      values: ["sku_target_item"],
      mode: "add",
      weight: 5,
    };
    reason = "数据/展示问题降级建议：提升目标商品权重";
  }
  const parsed = parseRuleInput({
    type,
    match: { mode: "contains" as MatchMode, pattern },
    priority: 100,
    payload,
    enabled: true,
    source_case_id: input.source_case_id ?? null,
  });
  return {
    index: 0,
    type: parsed.type,
    match: parsed.match,
    priority: parsed.priority,
    payload: parsed.payload,
    confidence: 0.4,
    needs_review: true,
    reason,
    source_case_id: input.source_case_id ?? null,
  };
}

function validateCandidateRules(
  rawRules: unknown[],
  sourceCaseId: string | null,
): { rules: StoredRule[]; warnings: string[] } {
  const rules: StoredRule[] = [];
  const warnings: string[] = [];
  rawRules.forEach((raw, index) => {
    if (!isRecord(raw)) {
      warnings.push(`invalid_rule:${index}:not_an_object`);
      return;
    }
    try {
      const parsed = parseRuleInput({
        type: raw.type,
        match: raw.match,
        priority: raw.priority,
        payload: raw.payload,
        enabled: true,
        source_case_id:
          typeof raw.source_case_id === "string" ? raw.source_case_id : sourceCaseId,
      });
      const confidenceRaw = Number(raw.confidence);
      const confidence = Number.isFinite(confidenceRaw)
        ? Math.min(1, Math.max(0, confidenceRaw))
        : 0.5;
      rules.push({
        index: rules.length,
        type: parsed.type,
        match: parsed.match,
        priority: parsed.priority,
        payload: parsed.payload,
        confidence,
        needs_review: confidence < 0.7,
        reason: typeof raw.reason === "string" && raw.reason.trim() ? raw.reason.trim().slice(0, 500) : "AI 建议",
        source_case_id: parsed.source_case_id,
      });
    } catch (error) {
      warnings.push(
        `invalid_rule:${index}:${error instanceof Error ? error.message : "invalid"}`,
      );
    }
  });
  return { rules, warnings };
}

export async function generateSuggestion(
  runtime: RulesRuntime,
  tenantId: string,
  input: GenerateSuggestionInput,
): Promise<ReturnType<typeof serializeSuggestion>> {
  if (input.idempotency_key) {
    const existing = await runtime.db.get<RuleAutopilotRunRow>(
      `SELECT * FROM rule_autopilot_runs
       WHERE tenant_id = ? AND kind = 'suggestion' AND idempotency_key = ?`,
      [tenantId, input.idempotency_key],
    );
    if (existing) return serializeSuggestion(existing);
  }
  const query =
    input.query?.trim() ||
    extractRepresentativeQuery(input.cluster_context) ||
    input.anomalies?.find((value) => value.trim()) ||
    "search query";
  const category = inferCategory(input.cluster_context);
  const warnings: string[] = [];
  let rules: StoredRule[] = [];
  let provider = "rule-fallback";
  let model = "deterministic-v1";

  const client = await resolveRuntimeLlmClient(runtime, tenantId);
  if (input.force_fallback) {
    warnings.push("temporary_mitigation:rule_fallback");
  }
  if (client && !input.force_fallback) {
    const attempt = await tryGenerateStructured<unknown>(client, {
      system: SYSTEM_PROMPT,
      user: JSON.stringify({
        query,
        cluster: input.cluster_context ?? null,
        anomalies: input.anomalies ?? [],
        source_cluster_id: input.source_cluster_id ?? null,
        source_case_id: input.source_case_id ?? null,
      }),
      temperature: 0.1,
      maxTokens: DEFAULT_LLM_MAX_TOKENS,
    });
    if (attempt.ok && isRecord(attempt.result.data) && Array.isArray(attempt.result.data.rules)) {
      const validated = validateCandidateRules(
        attempt.result.data.rules,
        input.source_case_id ?? null,
      );
      rules = validated.rules;
      warnings.push(...validated.warnings);
      if (rules.length > 0) {
        provider = attempt.result.provider;
        model = attempt.result.model;
      }
    } else if (!attempt.ok) {
      warnings.push(`llm_degraded:${attempt.error.code}`);
    } else {
      warnings.push("llm_degraded:invalid_envelope");
    }
  } else {
    warnings.push("llm_not_configured:rule_fallback");
  }
  if (rules.length === 0) {
    rules = [buildFallbackRule(input, query, category)];
  }
  if (input.temporary) {
    rules = rules.map((rule, index) => ({
      ...rule,
      index,
      reason: `临时兜底：${rule.reason}`,
    }));
  }

  const project = await resolveRulesProject(runtime.db, tenantId, input.project_id);
  if (input.ruleset_id) {
    const rs = await runtime.db.get<RuleSetRow>(
      "SELECT * FROM rule_sets WHERE id = ? AND tenant_id = ?",
      [input.ruleset_id, tenantId],
    );
    if (!rs) throw new RulesError(404, "ruleset_not_found", "Ruleset not found");
    if (rs.project_id !== project.id) {
      throw new RulesError(400, "cross_project_operation_forbidden", "Ruleset belongs to another project");
    }
  }
  const now = rulesNowIso(runtime);
  const id = input.idempotency_key
    ? await (async () => {
        const existing = await runtime.db.get<RuleAutopilotRunRow>(
          `SELECT * FROM rule_autopilot_runs
           WHERE tenant_id = ? AND kind = 'suggestion' AND idempotency_key = ?`,
          [tenantId, input.idempotency_key],
        );
        return existing?.id ?? randomId("sug");
      })()
    : randomId("sug");
  const confidenceMax = rules.reduce((max, rule) => Math.max(max, rule.confidence), 0);
  const enqueueAutopilot = input.enqueue_autopilot === true;
  const origin: "autopilot" | "sandbox_manual" =
    input.origin ?? (enqueueAutopilot ? "autopilot" : "sandbox_manual");
  const sourceRefPayload = {
    ...(input.cluster_context ? { cluster_context: input.cluster_context } : {}),
    origin,
    enqueue_autopilot: enqueueAutopilot,
  };
  await runtime.db.run(
    `INSERT INTO rule_autopilot_runs (
       id, tenant_id, project_id, kind, ruleset_id, suggestion_id, source_cluster_id, source_case_id,
       source_query, provider, model, confidence_max, status, rules_json, warnings_json,
       accepted_rules_json, accepted_at, current_step, steps_json, source_ref_json,
       preview_snapshot_json, ruleset_version, gate_run_id, experiment_id, error_json,
       idempotency_key, created_by, created_at, updated_at
     ) VALUES (?, ?, ?, 'suggestion', ?, NULL, ?, ?, ?, ?, ?, ?, 'ready', ?, ?, NULL, NULL, 'queued', '[]', ?, NULL, NULL, NULL, NULL, NULL, ?, ?, ?, ?)`,
    [
      id,
      tenantId,
      project.id,
      input.ruleset_id ?? null,
      input.source_cluster_id ?? null,
      input.source_case_id ?? null,
      query,
      provider,
      model,
      confidenceMax,
      JSON.stringify(rules),
      JSON.stringify(warnings),
      JSON.stringify(sourceRefPayload),
      input.idempotency_key ?? null,
      input.actor_id ?? "system",
      now,
      now,
    ],
  );
  const row = await runtime.db.get<RuleAutopilotRunRow>(
    "SELECT * FROM rule_autopilot_runs WHERE id = ? AND tenant_id = ?",
    [id, tenantId],
  );
  return serializeSuggestion(row!);
}

function extractStoredClusterContext(row: RuleAutopilotRunRow): SuggestionClusterContext | null {
  if (!row.source_cluster_id) return null;
  const raw = safeJson<Record<string, unknown>>(row.source_ref_json, {});
  const src = isRecord(raw.cluster_context) ? raw.cluster_context : raw;
  const hasAny =
    typeof src.title === "string" ||
    typeof src.root_cause_category === "string" ||
    typeof src.root_cause_summary === "string" ||
    typeof src.affected_pv === "number" ||
    typeof src.case_count === "number";
  if (!hasAny) return null;
  return {
    cluster_id: row.source_cluster_id,
    ...(typeof src.title === "string" && src.title.trim() ? { title: src.title.trim() } : {}),
    ...(typeof src.root_cause_category === "string"
      ? { root_cause_category: src.root_cause_category }
      : {}),
    ...(typeof src.root_cause_summary === "string"
      ? { root_cause_summary: src.root_cause_summary }
      : {}),
    ...(typeof src.affected_pv === "number" && Number.isFinite(src.affected_pv)
      ? { affected_pv: src.affected_pv }
      : {}),
    ...(typeof src.case_count === "number" && Number.isFinite(src.case_count)
      ? { case_count: src.case_count }
      : {}),
  };
}

function slimClusterContext(
  clusterId: string,
  ctx: {
    title?: string;
    root_cause_category?: string | null;
    root_cause_summary?: string | null;
    affected_pv?: number;
    case_count?: number;
  },
): SuggestionClusterContext {
  return {
    cluster_id: clusterId,
    ...(ctx.title !== undefined ? { title: ctx.title } : {}),
    ...(ctx.root_cause_category !== undefined
      ? { root_cause_category: ctx.root_cause_category }
      : {}),
    ...(ctx.root_cause_summary !== undefined
      ? { root_cause_summary: ctx.root_cause_summary }
      : {}),
    ...(ctx.affected_pv !== undefined ? { affected_pv: ctx.affected_pv } : {}),
    ...(ctx.case_count !== undefined ? { case_count: ctx.case_count } : {}),
  };
}

async function enrichSuggestionsWithClusterContext(
  runtime: RulesRuntime,
  tenantId: string,
  rows: RuleAutopilotRunRow[],
) {
  const cache = new Map<string, SuggestionClusterContext | null>();
  const getCluster = runtime.autopilotPorts?.getCluster;
  if (getCluster) {
    const pairs = new Map<string, { projectId: string; clusterId: string }>();
    for (const row of rows) {
      if (!row.source_cluster_id) continue;
      const key = `${row.project_id}:${row.source_cluster_id}`;
      if (!pairs.has(key)) {
        pairs.set(key, { projectId: row.project_id, clusterId: row.source_cluster_id });
      }
    }
    await Promise.all(
      [...pairs.entries()].map(async ([key, pair]) => {
        try {
          const live = await getCluster(tenantId, pair.projectId, pair.clusterId);
          cache.set(key, live ? slimClusterContext(pair.clusterId, live) : null);
        } catch {
          cache.set(key, null);
        }
      }),
    );
  }
  return rows.map((row) => {
    const record = serializeSuggestion(row);
    if (row.source_cluster_id) {
      const live = cache.get(`${row.project_id}:${row.source_cluster_id}`) ?? null;
      const context = live ?? extractStoredClusterContext(row);
      if (context) {
        record.cluster_context = context;
      }
    }
    return record;
  });
}

export async function getSuggestion(
  runtime: RulesRuntime,
  tenantId: string,
  suggestionId: string,
): Promise<ReturnType<typeof serializeSuggestion>> {
  const row = await runtime.db.get<RuleAutopilotRunRow>(
    "SELECT * FROM rule_autopilot_runs WHERE id = ? AND tenant_id = ? AND kind = 'suggestion'",
    [suggestionId, tenantId],
  );
  if (!row) throw new RulesError(404, "suggestion_not_found", "Suggestion not found");
  const [enriched] = await enrichSuggestionsWithClusterContext(runtime, tenantId, [row]);
  return enriched!;
}

export async function listSuggestions(
  runtime: RulesRuntime,
  tenantId: string,
  filters: {
    project_id?: string;
    source_cluster_id?: string;
    status?: string;
    origin?: SuggestionOrigin;
    enqueue_autopilot?: boolean;
    limit?: number;
  } = {},
) {
  const clauses = ["tenant_id = ?", "kind = 'suggestion'"];
  const params: unknown[] = [tenantId];
  if (filters.project_id) {
    clauses.push("project_id = ?");
    params.push(filters.project_id);
  }
  if (filters.source_cluster_id) {
    clauses.push("source_cluster_id = ?");
    params.push(filters.source_cluster_id);
  }
  if (filters.status) {
    clauses.push("status = ?");
    params.push(filters.status);
  }
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
  const hasOriginFilter =
    filters.origin !== undefined || typeof filters.enqueue_autopilot === "boolean";
  const fetchLimit = hasOriginFilter ? Math.min(Math.max(limit * 4, 200), 1000) : limit;
  params.push(fetchLimit);
  const rawRows = await runtime.db.all<RuleAutopilotRunRow>(
    `SELECT * FROM rule_autopilot_runs
     WHERE ${clauses.join(" AND ")}
     ORDER BY created_at DESC, id DESC LIMIT ?`,
    params,
  );
  const rows = hasOriginFilter
    ? rawRows
        .filter((row) => {
          const meta = extractSuggestionOriginMeta(row);
          if (filters.origin !== undefined && meta.origin !== filters.origin) return false;
          if (
            typeof filters.enqueue_autopilot === "boolean" &&
            meta.enqueue_autopilot !== filters.enqueue_autopilot
          ) {
            return false;
          }
          return true;
        })
        .slice(0, limit)
    : rawRows;
  return enrichSuggestionsWithClusterContext(runtime, tenantId, rows);
}

export async function acceptSuggestion(
  runtime: RulesRuntime,
  tenantId: string,
  suggestionId: string,
  input: { ruleset_id?: string; accepted_indexes?: number[]; actor_id?: string } = {},
) {
  const row = await runtime.db.get<RuleAutopilotRunRow>(
    "SELECT * FROM rule_autopilot_runs WHERE id = ? AND tenant_id = ? AND kind = 'suggestion'",
    [suggestionId, tenantId],
  );
  if (!row) throw new RulesError(404, "suggestion_not_found", "Suggestion not found");
  const suggestion = serializeSuggestion(row);
  if (suggestion.status === "accepted") {
    return {
      suggestion_id: suggestionId,
      ruleset_id: suggestion.ruleset_id ?? input.ruleset_id ?? "",
      accepted_rule_ids: [],
      rules: [],
      duplicate: true,
    };
  }
  if (suggestion.status === "dismissed" || suggestion.status === "failed") {
    throw new RulesError(409, "suggestion_not_acceptable", "Suggestion cannot be accepted");
  }
  const rules =
    input.accepted_indexes && input.accepted_indexes.length > 0
      ? suggestion.rules.filter((rule) => input.accepted_indexes!.includes(rule.index))
      : suggestion.rules;
  if (rules.length === 0) {
    throw new RulesError(422, "invalid_params", "No rules selected for acceptance");
  }
  let rulesetId = input.ruleset_id ?? suggestion.ruleset_id ?? undefined;
  if (rulesetId) {
    const targetRuleset = await getRulesetRow(runtime, tenantId, rulesetId);
    if (targetRuleset.project_id !== row.project_id) {
      throw new RulesError(
        400,
        "cross_project_operation_forbidden",
        "Ruleset belongs to another project",
      );
    }
  } else {
    const main = await runtime.db.get<RuleSetRow>(
      "SELECT * FROM rule_sets WHERE tenant_id = ? AND project_id = ? AND slug = 'main'",
      [tenantId, row.project_id],
    );
    if (main) {
      rulesetId = main.id;
    } else {
      const created = await createRuleset(runtime, tenantId, {
        project_id: row.project_id,
        slug: "main",
        name: "Main Ruleset",
      });
      rulesetId = created.id;
    }
  }
  const accepted: unknown[] = [];
  const acceptedIds: string[] = [];
  for (const rule of rules) {
    const parsed = parseRuleInput(toRuleInputFromStored(rule, suggestion.source_cluster_id));
    const created = await addRule(runtime, tenantId, rulesetId, parsed);
    accepted.push(created);
    acceptedIds.push(created.id);
  }
  const now = rulesNowIso(runtime);
  await runtime.db.run(
    `UPDATE rule_autopilot_runs SET
       status = 'accepted', ruleset_id = ?, accepted_rules_json = ?, accepted_at = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ?`,
    [rulesetId, JSON.stringify(accepted), now, now, suggestionId, tenantId],
  );
  return {
    suggestion_id: suggestionId,
    ruleset_id: rulesetId,
    accepted_rule_ids: acceptedIds,
    rules: accepted,
    duplicate: false,
  };
}

export async function dismissSuggestion(
  runtime: RulesRuntime,
  tenantId: string,
  suggestionId: string,
) {
  const now = rulesNowIso(runtime);
  const result = await runtime.db.run(
    `UPDATE rule_autopilot_runs SET status = 'dismissed', updated_at = ?
     WHERE id = ? AND tenant_id = ? AND kind = 'suggestion'`,
    [now, suggestionId, tenantId],
  );
  if (result.changes === 0) {
    throw new RulesError(404, "suggestion_not_found", "Suggestion not found");
  }
  return getSuggestion(runtime, tenantId, suggestionId);
}

export { safeJson };
