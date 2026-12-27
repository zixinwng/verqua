import {
  DEFAULT_LLM_MAX_TOKENS,
  resolveRuntimeLlmClient,
  tryGenerateStructured,
  type LlmClient,
} from "@verqua/platform";
import { queryHash } from "@verqua/shared";
import type { CaseSeverity, CaseSignalType } from "./db/schema.shared.js";
import { CasesError } from "./errors.js";
import { ingestBadcases } from "./ingest.js";
import {
  isRecord,
  resolveCasesProjectId,
  runtimeNow,
  serializeCase,
  type CaseDto,
  type CasesActor,
  type CasesRuntime,
  type CaseItemRow,
  type IngestBatchResult,
} from "./model.js";

export interface AutoDiagnosisMetrics {
  known: boolean;
  pv: number | null;
  clicks: number | null;
  conversions: number | null;
  ctr: number | null;
  cvr: number | null;
  zero_result_rate: number | null;
  sources: string[];
  window: { from: string; to: string; granularity: "day" | "hour" } | null;
  updated_at: string | null;
  reason?: string;
}

export interface AutoDiagnosisEvidence {
  query: string;
  query_hash: string;
  env: string;
  snapshot_items: Array<Record<string, unknown>>;
  result_count: number;
  effective_query?: string;
  expanded_queries?: string[];
  matched_rules?: Array<Record<string, unknown>>;
  connector?: { name?: string; type?: string } | null;
  ruleset_version?: string | null;
  ruleset?: {
    id?: string | null;
    slug?: string | null;
    name?: string | null;
  } | null;
  pipeline?: {
    profile_id?: string | null;
    slug?: string | null;
    name?: string | null;
    version?: string | null;
  } | null;
  warnings?: unknown[];
  metrics: AutoDiagnosisMetrics;
}

export interface CaseAutoDiagnoser {
  diagnose(input: {
    tenantId: string;
    projectId: string;
    query: string;
    env?: "primary" | "staging";
  }): Promise<AutoDiagnosisEvidence>;
}

export interface AutoDiagnosisAnalysis {
  title: string;
  description: string;
  signal_type: CaseSignalType;
  severity: CaseSeverity;
  symptom_tags: string[];
  reasons: string[];
  source: "llm" | "heuristic";
  fallback: boolean;
  llm_error?: string;
  model?: string | null;
  provider?: string | null;
}

export interface AutoDiagnoseResult {
  case: CaseDto;
  analysis: AutoDiagnosisAnalysis;
  evidence: AutoDiagnosisEvidence;
  ingest: IngestBatchResult;
}

const SIGNAL_TYPES: readonly CaseSignalType[] = [
  "zero_result",
  "low_relevance",
  "low_ctr",
  "feedback",
  "other",
];
const SEVERITIES: readonly CaseSeverity[] = ["low", "medium", "high", "critical"];

const SYSTEM_PROMPT = [
  "你是 Verqua 的搜索 Badcase 诊断助手。",
  "根据实时搜索结果、命中规则、查询指标（PV/CTR/转化率/零结果率）为一条新 Badcase 生成结构化草案。",
  '只输出 JSON：{"title":"简短标题","description":"证据摘要","signal_type":"zero_result|low_relevance|low_ctr|feedback|other","severity":"low|medium|high|critical","symptom_tags":["标签"],"reasons":["原因"]}。',
  "指标 known=false 表示暂无遥测数据，不得编造数字。",
].join("\n");

function cleanStringList(value: unknown, max = 12): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const trimmed = entry.trim();
    if (!trimmed) continue;
    if (!out.includes(trimmed)) out.push(trimmed.slice(0, 160));
    if (out.length >= max) break;
  }
  return out;
}

function parseLlmAnalysis(raw: unknown): Omit<
  AutoDiagnosisAnalysis,
  "source" | "fallback" | "llm_error"
> {
  if (!isRecord(raw)) throw new Error("analysis must be an object");
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  const description = typeof raw.description === "string" ? raw.description.trim() : "";
  if (!title || !description) throw new Error("title and description are required");
  const signalType = raw.signal_type;
  if (typeof signalType !== "string" || !SIGNAL_TYPES.includes(signalType as CaseSignalType)) {
    throw new Error("invalid signal_type");
  }
  const severity = raw.severity;
  if (typeof severity !== "string" || !SEVERITIES.includes(severity as CaseSeverity)) {
    throw new Error("invalid severity");
  }
  const tags = cleanStringList(raw.symptom_tags);
  const reasons = cleanStringList(raw.reasons);
  return {
    title: title.slice(0, 200),
    description: description.slice(0, 2000),
    signal_type: signalType as CaseSignalType,
    severity: severity as CaseSeverity,
    symptom_tags: tags.length > 0 ? tags : [signalType],
    reasons: reasons.length > 0 ? reasons : [title],
  };
}

function heuristicAnalysis(evidence: AutoDiagnosisEvidence): Omit<
  AutoDiagnosisAnalysis,
  "source" | "fallback" | "llm_error"
> {
  const metrics = evidence.metrics;
  const zeroRate = metrics.known ? metrics.zero_result_rate : null;
  const ctr = metrics.known ? metrics.ctr : null;
  const pv = metrics.known ? metrics.pv : null;
  const emptySnapshot = evidence.snapshot_items.length === 0 || evidence.result_count === 0;
  const zeroResult = emptySnapshot || (zeroRate !== null && zeroRate >= 0.5);
  const lowCtr = !zeroResult && ctr !== null && ctr < 0.02;
  const signalType: CaseSignalType = zeroResult
    ? "zero_result"
    : lowCtr
      ? "low_ctr"
      : "low_relevance";
  const severity: CaseSeverity =
    zeroResult || (pv !== null && pv >= 1000) ? "high" : "medium";
  const top = evidence.snapshot_items[0];
  const topTitle =
    top && typeof top.title === "string" && top.title.trim()
      ? top.title.trim()
      : top && typeof top.item_id === "string"
        ? top.item_id
        : "";
  const effective = evidence.effective_query ?? evidence.query;
  let description = emptySnapshot
    ? `查询「${evidence.query}」实时搜索无结果（生效查询：${effective}）。`
    : `查询「${evidence.query}」实时搜索返回 ${evidence.result_count} 条结果${
        topTitle ? `，首条为「${topTitle}」` : ""
      }。`;
  if (metrics.known) {
    const parts: string[] = [];
    if (pv !== null) parts.push(`PV ${pv}`);
    if (ctr !== null) parts.push(`CTR ${(ctr * 100).toFixed(2)}%`);
    if (metrics.cvr !== null) parts.push(`转化率 ${(metrics.cvr * 100).toFixed(2)}%`);
    if (zeroRate !== null) parts.push(`零结果率 ${(zeroRate * 100).toFixed(2)}%`);
    if (parts.length > 0) description += `近 7 天遥测指标：${parts.join("、")}。`;
  } else {
    description += "暂无遥测指标数据。";
  }
  const reasons: string[] = [];
  if (emptySnapshot) reasons.push("实时搜索无结果");
  if (zeroRate !== null && zeroRate >= 0.5) reasons.push(`零结果率偏高（${(zeroRate * 100).toFixed(1)}%）`);
  if (lowCtr && ctr !== null) reasons.push(`点击率偏低（${(ctr * 100).toFixed(2)}%）`);
  if (reasons.length === 0) reasons.push("搜索结果相关性待人工复核");
  const suffix = zeroResult
    ? "搜索无结果"
    : lowCtr
      ? "点击率偏低"
      : "搜索结果待治理";
  return {
    title: `${evidence.query.slice(0, 80)} · ${suffix}`,
    description,
    signal_type: signalType,
    severity,
    symptom_tags: [signalType],
    reasons,
  };
}

async function analyzeWithLlm(
  client: LlmClient,
  evidence: AutoDiagnosisEvidence,
): Promise<Omit<AutoDiagnosisAnalysis, "source" | "fallback" | "llm_error">> {
  const attempt = await tryGenerateStructured<
    Omit<AutoDiagnosisAnalysis, "source" | "fallback" | "llm_error">
  >(client, {
    system: SYSTEM_PROMPT,
    user: JSON.stringify({
      query: evidence.query,
      env: evidence.env,
      effective_query: evidence.effective_query ?? evidence.query,
      result_count: evidence.result_count,
      top_items: evidence.snapshot_items.slice(0, 10),
      matched_rules: evidence.matched_rules ?? [],
      ruleset_version: evidence.ruleset_version ?? null,
      metrics: evidence.metrics,
    }),
    temperature: 0.1,
    maxTokens: DEFAULT_LLM_MAX_TOKENS,
    parse: parseLlmAnalysis,
  });
  if (!attempt.ok) throw new Error(attempt.error.code);
  return attempt.result.data;
}

export async function analyzeAutoDiagnosis(
  runtime: CasesRuntime,
  evidence: AutoDiagnosisEvidence,
  tenantId = "",
): Promise<AutoDiagnosisAnalysis> {
  const client = await resolveRuntimeLlmClient(runtime, tenantId);
  if (client) {
    try {
      const result = await analyzeWithLlm(client, evidence);
      return {
        ...result,
        source: "llm",
        fallback: false,
        model: client.model,
        provider: client.provider,
      };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return {
        ...heuristicAnalysis(evidence),
        source: "heuristic",
        fallback: true,
        llm_error: reason,
        model: "heuristic-rules",
        provider: "heuristic",
      };
    }
  }
  return {
    ...heuristicAnalysis(evidence),
    source: "heuristic",
    fallback: true,
    llm_error: "llm_not_configured",
    model: "heuristic-rules",
    provider: "heuristic",
  };
}

export async function autoDiagnoseBadcase(
  runtime: CasesRuntime,
  diagnoser: CaseAutoDiagnoser,
  input: {
    tenantId: string;
    projectKey?: string;
    query: string;
    env?: "primary" | "staging";
    actor?: CasesActor;
  },
): Promise<AutoDiagnoseResult> {
  const query = input.query.trim();
  if (!query) {
    throw new CasesError(422, "invalid_params", "query is required");
  }
  const projectId = await resolveCasesProjectId(runtime.db, input.tenantId, input.projectKey);
  let evidence: AutoDiagnosisEvidence;
  try {
    evidence = await diagnoser.diagnose({
      tenantId: input.tenantId,
      projectId,
      query,
      ...(input.env ? { env: input.env } : {}),
    });
  } catch (error) {
    if (error instanceof CasesError) throw error;
    const message = error instanceof Error ? error.message : "diagnosis failed";
    throw new CasesError(502, "diagnosis_failed", message);
  }
  const analysis = await analyzeAutoDiagnosis(runtime, evidence, input.tenantId);
  const metrics = evidence.metrics;
  const affectedPv =
    metrics.known && typeof metrics.pv === "number" && Number.isFinite(metrics.pv)
      ? Math.max(0, Math.round(metrics.pv))
      : 0;
  const metadata = {
    auto_diagnosed: true,
    analysis_source: analysis.source,
    analysis_fallback: analysis.fallback,
    analysis_model: analysis.model ?? null,
    analysis_provider: analysis.provider ?? null,
    analyzed_at: runtimeNow(runtime),
    ...(analysis.llm_error ? { llm_error: analysis.llm_error } : {}),
    metrics,
    diagnosis_context: {
      env: evidence.env,
      effective_query: evidence.effective_query ?? query,
      expanded_queries: evidence.expanded_queries ?? [],
      matched_rules: evidence.matched_rules ?? [],
      connector: evidence.connector ?? null,
      ruleset_version: evidence.ruleset_version ?? null,
      ...(evidence.ruleset ? { ruleset: evidence.ruleset } : {}),
      ...(evidence.pipeline ? { pipeline: evidence.pipeline } : {}),
      result_count: evidence.result_count,
      ...(evidence.warnings !== undefined ? { warnings: evidence.warnings } : {}),
    },
  };
  const ingest = await ingestBadcases(
    runtime,
    input.tenantId,
    {
      project_id: projectId,
      source: "online_signal",
      batch_id: `auto_${queryHash(query).slice(0, 16)}`,
      items: [
        {
          query,
          source: "online_signal",
          signal_type: analysis.signal_type,
          severity: analysis.severity,
          affected_pv: affectedPv,
          title: analysis.title,
          description: analysis.description,
          symptom_tags: analysis.symptom_tags,
          reasons: analysis.reasons,
          snapshot_items: evidence.snapshot_items,
          metadata,
        },
      ],
    },
    input.actor ?? { type: "system", id: "auto_diagnose" },
  );
  const caseRow = await runtime.db.get<CaseItemRow>(
    `SELECT * FROM case_items
     WHERE tenant_id = ? AND project_id = ? AND query_hash = ?
     ORDER BY updated_at DESC, id DESC LIMIT 1`,
    [input.tenantId, projectId, queryHash(query)],
  );
  if (!caseRow) {
    throw new CasesError(500, "auto_diagnose_failed", "Case was not persisted");
  }
  return { case: serializeCase(caseRow), analysis, evidence, ingest };
}
