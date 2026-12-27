import {
  createSampledQuerySet,
  DEFAULT_LLM_MAX_TOKENS,
  resolveRuntimeLlmClient,
  tryGenerateStructured,
  type LlmClient,
} from "@verqua/platform";
import {
  normalizeQuery,
  queryHash,
  type MetricsReader,
} from "@verqua/shared";
import { getClusterRow, recomputeCluster } from "./clustering.js";
import { CasesError } from "./errors.js";
import { ingestBadcases } from "./ingest.js";
import {
  aggregateOnlineMetrics,
  loadQueryMetricSummaries,
  resolveMetricsWindow,
  type MetricsWindow,
} from "./metrics.js";
import {
  insertHistory,
  isRecord,
  resolveCasesProjectId,
  runtimeNow,
  safeJson,
  type CaseClusterRow,
  type CaseItemRow,
  type CasesActor,
  type CasesRuntime,
} from "./model.js";
import type {
  CaseAutoDiagnoser,
  AutoDiagnosisEvidence,
} from "./auto-diagnose.js";
import type { CaseSeverity, CaseSignalType } from "./db/schema.shared.js";

export const SIMILAR_RISK_FLAGS = [
  "zero_result",
  "low_relevance",
  "same_false_positive_rule",
] as const;
export type SimilarRiskFlag = (typeof SIMILAR_RISK_FLAGS)[number];

export interface SimilarCandidatePreviewItem {
  rank: number | null;
  item_id: string | null;
  title: string | null;
  score: number | null;
  category: string | null;
  price: string | number | null;
}

export interface SimilarCandidateProbe {
  available: boolean;
  env: string;
  result_count: number;
  effective_query: string;
  snapshot_items: SimilarCandidatePreviewItem[];
  matched_rule_ids: string[];
  metrics_known: boolean;
  online_pv: number | null;
  reason: string | null;
}

export interface SimilarBadcaseCandidate {
  query: string;
  query_hash: string;
  origin: "llm" | "heuristic" | "library" | "online_log";
  origins: Array<"llm" | "heuristic" | "library" | "online_log">;
  reasons: string[];
  real_pv: number | null;
  real_pv_known: boolean;
  real_pv_source: "live" | "snapshot" | "none";
  exists_as_case: boolean;
  high_risk: boolean;
  risk_flags: SimilarRiskFlag[];
  top3: SimilarCandidatePreviewItem[];
  probe: SimilarCandidateProbe | null;
  suggested_signal_type: CaseSignalType;
  suggested_severity: CaseSeverity;
}

export interface DiscoverSimilarInput {
  tenantId: string;
  clusterId?: string;
  caseId?: string;
  projectKey?: string;
  query?: string;
  env?: "primary" | "staging";
  limit?: number;
  days?: number;
  useAi?: boolean;
  metricsReader?: MetricsReader;
  now?: Date;
}

export interface DiscoverSimilarResult {
  project_id: string;
  cluster_id: string | null;
  case_id: string | null;
  seed_queries: string[];
  expansion_source: "llm" | "heuristic";
  fallback: boolean;
  llm_error?: string;
  window: MetricsWindow;
  candidates: SimilarBadcaseCandidate[];
  scanned_library: number;
  probed: number;
  probe_errors: number;
}

export interface ExpandedBadcasesResult {
  cluster_id: string;
  created: number;
  deduplicated: number;
  assigned: number;
  skipped_existing: number;
  case_ids: string[];
  queries: string[];
  query_set?: {
    query_set_id: string;
    name: string;
    item_count: number;
  };
  cluster: {
    cluster_id: string;
    case_count: number;
    affected_pv: number;
  };
}

const MAX_EXPAND_QUERIES = 200;
const MAX_QUERY_CHARS = 500;
const MAX_CANDIDATE_QUERIES = 30;
const VALID_SIGNAL_TYPES: readonly CaseSignalType[] = [
  "zero_result",
  "low_relevance",
  "low_ctr",
  "feedback",
  "other",
];
const VALID_SEVERITIES: readonly CaseSeverity[] = ["low", "medium", "high", "critical"];

interface LlmExpansionPlan {
  queries: Array<{ query: string; reasons: string[] }>;
}

function parseLlmPlan(raw: unknown): LlmExpansionPlan {
  if (!isRecord(raw) || !Array.isArray(raw.queries)) {
    throw new Error("queries array is required");
  }
  const queries: Array<{ query: string; reasons: string[] }> = [];
  for (const entry of raw.queries) {
    if (!isRecord(entry) || typeof entry.query !== "string" || !entry.query.trim()) continue;
    const reasons = Array.isArray(entry.reasons)
      ? entry.reasons
          .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
          .map((value) => value.trim().slice(0, 120))
          .slice(0, 4)
      : [];
    queries.push({ query: entry.query.trim().slice(0, 80), reasons });
    if (queries.length >= MAX_CANDIDATE_QUERIES) break;
  }
  if (queries.length === 0) throw new Error("no valid queries returned");
  return { queries };
}

async function expandWithLlm(
  client: LlmClient | null,
  seeds: string[],
  cluster: CaseClusterRow | null,
): Promise<{ queries: Array<{ query: string; reasons: string[] }>; error?: string }> {
  if (!client) return { queries: [], error: "llm_not_configured" };
  const attempt = await tryGenerateStructured<LlmExpansionPlan>(client, {
    system: [
      "你是 Verqua 的搜索 Query 拓词助手。",
      "基于种子查询词和问题簇上下文，扩展同义变体、常见错别字、中英混输、同品牌/同类目长尾词。",
      '只输出 JSON：{"queries":[{"query":"相似查询词","reasons":["拓词依据"]}]}。',
      "不要编造与种子查询完全无关的词，最多返回 12 条。",
    ].join("\n"),
    user: JSON.stringify({
      seed_queries: seeds.slice(0, 8),
      cluster_title: cluster?.title ?? null,
      signal_bucket: cluster?.signal_bucket ?? null,
      root_cause_category: cluster?.root_cause_category ?? null,
    }),
    temperature: 0.3,
    maxTokens: DEFAULT_LLM_MAX_TOKENS,
    parse: parseLlmPlan,
  });
  if (!attempt.ok) return { queries: [], error: attempt.error.code };
  return { queries: attempt.result.data.queries };
}

function heuristicExpand(seeds: string[]): Array<{ query: string; reasons: string[] }> {
  const out: Array<{ query: string; reasons: string[] }> = [];
  const suffixes = ["推荐", "价格", "评测", "怎么样", "哪款好"];
  for (const seed of seeds.slice(0, 3)) {
    const base = seed.trim();
    if (!base) continue;
    const compact = base.replace(/\s+/gu, "");
    if (compact && compact !== base) {
      out.push({ query: compact, reasons: ["去除空格形态变体"] });
    }
    if (/[A-Za-z]/u.test(base)) {
      out.push({ query: base.toLowerCase(), reasons: ["英文大小写变体"] });
    }
    for (const suffix of suffixes.slice(0, 3)) {
      out.push({ query: `${base} ${suffix}`, reasons: [`常见长尾修饰：${suffix}`] });
    }
  }
  return out.slice(0, 12);
}

function charBigrams(text: string): Set<string> {
  const normalized = normalizeQuery(text).replace(/\s+/gu, "");
  const out = new Set<string>();
  if (normalized.length <= 1) {
    if (normalized) out.add(normalized);
    return out;
  }
  for (let index = 0; index < normalized.length - 1; index += 1) {
    out.add(normalized.slice(index, index + 2));
  }
  return out;
}

function similarityToSeeds(seedBigrams: Set<string>[], candidate: string): number {
  const bigrams = charBigrams(candidate);
  if (bigrams.size === 0) return 0;
  let best = 0;
  for (const seed of seedBigrams) {
    if (seed.size === 0) continue;
    let overlap = 0;
    for (const gram of bigrams) {
      if (seed.has(gram)) overlap += 1;
    }
    if (overlap === 0) continue;
    const score = overlap / Math.min(seed.size, bigrams.size);
    if (score > best) best = score;
  }
  return best;
}

async function safeAll<T>(
  runtime: CasesRuntime,
  sql: string,
  params: unknown[],
): Promise<T[]> {
  try {
    return await runtime.db.all<T>(sql, params);
  } catch {
    return [];
  }
}

async function loadLibraryCandidates(
  runtime: CasesRuntime,
  tenantId: string,
  projectId: string,
  seeds: string[],
): Promise<{
  scanned: number;
  candidates: Array<{
    query: string;
    origin: "library" | "online_log";
    score: number;
    dailyPv: number | null;
  }>;
}> {
  const seedSet = new Set(seeds.map((seed) => normalizeQuery(seed)));
  const seedBigrams = seeds.map((seed) => charBigrams(seed));
  const libraryRows = await safeAll<{ query: string; daily_pv: number | null }>(
    runtime,
    `SELECT qsi.query AS query, MAX(qsi.daily_pv) AS daily_pv
     FROM query_set_items qsi
     INNER JOIN query_sets qs ON qs.id = qsi.query_set_id AND qs.tenant_id = qsi.tenant_id
     WHERE qs.tenant_id = ? AND qs.project_id = ?
     GROUP BY qsi.query
     LIMIT 2000`,
    [tenantId, projectId],
  );
  const evalRows = await safeAll<{ query: string; daily_pv: number | null }>(
    runtime,
    `SELECT text AS query, daily_pv FROM eval_queries
     WHERE tenant_id = ? AND project_id = ?
     LIMIT 2000`,
    [tenantId, projectId],
  );
  const logRows = await safeAll<{ query: string; pv: number | string | null }>(
    runtime,
    `SELECT query, COUNT(*) AS pv FROM tel_events
     WHERE tenant_id = ? AND project_id = ? AND event_name = 'search'
       AND query IS NOT NULL AND query <> ''
     GROUP BY query ORDER BY pv DESC LIMIT 500`,
    [tenantId, projectId],
  );

  const scanned = libraryRows.length + evalRows.length + logRows.length;
  const merged = new Map<
    string,
    { query: string; origin: "library" | "online_log"; score: number; dailyPv: number | null }
  >();
  const consider = (
    query: string,
    origin: "library" | "online_log",
    dailyPv: number | null,
  ) => {
    const trimmed = query?.trim();
    if (!trimmed || trimmed.length > 80) return;
    const normalized = normalizeQuery(trimmed);
    if (!normalized || seedSet.has(normalized)) return;
    const key = trimmed.toLowerCase();
    const score = similarityToSeeds(seedBigrams, trimmed);
    if (score <= 0) return;
    const existing = merged.get(key);
    if (!existing || score > existing.score || (score === existing.score && (dailyPv ?? 0) > (existing.dailyPv ?? 0))) {
      merged.set(key, {
        query: trimmed,
        origin: origin === "online_log" && existing?.origin === "library" ? "library" : origin,
        score,
        dailyPv: dailyPv ?? existing?.dailyPv ?? null,
      });
    }
  };

  for (const row of libraryRows) {
    consider(row.query, "library", row.daily_pv === null ? null : Number(row.daily_pv));
  }
  for (const row of evalRows) {
    consider(row.query, "library", row.daily_pv === null ? null : Number(row.daily_pv));
  }
  for (const row of logRows) {
    const pv = row.pv === null ? null : Number(row.pv);
    consider(row.query, "online_log", Number.isFinite(pv) && pv !== null ? Math.round(pv) : null);
  }
  const candidates = [...merged.values()].sort(
    (left, right) =>
      right.score - left.score ||
      (right.dailyPv ?? -1) - (left.dailyPv ?? -1) ||
      left.query.localeCompare(right.query),
  );
  return { scanned, candidates: candidates.slice(0, 12) };
}

function normalizeEvidenceSafety(evidence: AutoDiagnosisEvidence): AutoDiagnosisEvidence {
  return evidence;
}

function top3FromEvidence(evidence: AutoDiagnosisEvidence): SimilarCandidatePreviewItem[] {
  return (evidence.snapshot_items ?? []).slice(0, 3).map((entry, index) => {
    const record = isRecord(entry) ? entry : {};
    const rank = typeof record.rank === "number" ? record.rank : index + 1;
    const score =
      typeof record.score === "number" && Number.isFinite(record.score) ? record.score : null;
    return {
      rank,
      item_id: typeof record.item_id === "string" ? record.item_id : null,
      title: typeof record.title === "string" ? record.title : null,
      score,
      category: typeof record.category === "string" ? record.category : null,
      price:
        typeof record.price === "string" || typeof record.price === "number"
          ? record.price
          : null,
    };
  });
}

function matchedRuleIds(evidence: AutoDiagnosisEvidence): string[] {
  const out: string[] = [];
  for (const entry of evidence.matched_rules ?? []) {
    if (!isRecord(entry)) continue;
    const id = typeof entry.id === "string" ? entry.id : null;
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

async function collectFalsePositiveRuleIds(
  runtime: CasesRuntime,
  tenantId: string,
  cluster: CaseClusterRow | null,
  seedCase: CaseItemRow | null,
): Promise<Set<string>> {
  const ids = new Set<string>();
  const addFromMetadata = (metadataJson: string | null) => {
    const meta = safeJson<Record<string, unknown> | null>(metadataJson, null);
    if (!isRecord(meta)) return;
    const context = isRecord(meta.diagnosis_context) ? meta.diagnosis_context : null;
    if (!context) return;
    const matched = Array.isArray(context.matched_rules) ? context.matched_rules : [];
    for (const entry of matched) {
      if (!isRecord(entry)) continue;
      if (typeof entry.id === "string" && entry.id) ids.add(entry.id);
    }
  };
  if (seedCase) addFromMetadata(seedCase.metadata_json);
  if (cluster) {
    const members = await safeAll<{ metadata_json: string | null }>(
      runtime,
      `SELECT metadata_json FROM case_items
       WHERE tenant_id = ? AND cluster_id = ? ORDER BY affected_pv DESC LIMIT 25`,
      [tenantId, cluster.id],
    );
    for (const member of members) addFromMetadata(member.metadata_json);
    const samples = await safeAll<{ payload_json: string | null }>(
      runtime,
      `SELECT payload_json FROM case_history_events
       WHERE tenant_id = ? AND cluster_id = ? AND kind = 'snapshot'
         AND payload_json LIKE '%verification_serp_sample%'
       ORDER BY created_at DESC LIMIT 3`,
      [tenantId, cluster.id],
    );
    for (const sample of samples) {
      const payload = safeJson<Record<string, unknown> | null>(sample.payload_json, null);
      const matched = payload && Array.isArray(payload.matched_rules) ? payload.matched_rules : [];
      for (const entry of matched) {
        if (!isRecord(entry)) continue;
        if (typeof entry.id === "string" && entry.id) ids.add(entry.id);
      }
    }
  }
  return ids;
}

export async function discoverSimilarBadcases(
  runtime: CasesRuntime,
  diagnoser: CaseAutoDiagnoser | undefined,
  input: DiscoverSimilarInput,
): Promise<DiscoverSimilarResult> {
  const tenantId = input.tenantId;
  const env = input.env ?? "primary";
  if (env !== "primary" && env !== "staging") {
    throw new CasesError(422, "invalid_params", "env must be primary or staging");
  }
  const now = input.now ?? (runtime.now ? runtime.now() : new Date());
  const window = resolveMetricsWindow(input.days ?? 7, now);
  const limitRaw = input.limit ?? 12;
  if (!Number.isFinite(limitRaw) || Math.trunc(limitRaw) < 1 || Math.trunc(limitRaw) > 30) {
    throw new CasesError(422, "invalid_params", "limit must be an integer between 1 and 30");
  }
  const limit = Math.trunc(limitRaw);

  let cluster: CaseClusterRow | null = null;
  let seedCase: CaseItemRow | null = null;
  let projectId: string;
  let clusterId: string | null = null;
  let caseId: string | null = null;
  let seeds: string[] = [];

  if (input.clusterId) {
    cluster = await getClusterRow(runtime, tenantId, input.clusterId);
    clusterId = cluster.id;
    projectId = cluster.project_id;
    const members = await safeAll<{ query: string }>(
      runtime,
      `SELECT query FROM case_items
       WHERE tenant_id = ? AND cluster_id = ? ORDER BY affected_pv DESC, id ASC LIMIT 8`,
      [tenantId, clusterId],
    );
    seeds = members.map((row) => row.query);
  } else if (input.caseId) {
    const row = await runtime.db.get<CaseItemRow>(
      "SELECT * FROM case_items WHERE id = ? AND tenant_id = ?",
      [input.caseId, tenantId],
    );
    if (!row) throw new CasesError(404, "not_found", "Case not found");
    seedCase = row;
    caseId = row.id;
    projectId = row.project_id;
    clusterId = row.cluster_id;
    if (clusterId) {
      try {
        cluster = await getClusterRow(runtime, tenantId, clusterId);
      } catch {
        cluster = null;
      }
    }
    seeds = [row.query];
  } else {
    projectId = await resolveCasesProjectId(runtime.db, tenantId, input.projectKey);
    const seed = input.query?.trim();
    if (!seed) {
      throw new CasesError(422, "invalid_params", "cluster_id, case_id or query is required");
    }
    seeds = [seed];
  }

  seeds = [...new Set(seeds.map((seed) => seed.trim()).filter(Boolean))];
  if (seeds.length === 0) {
    throw new CasesError(422, "invalid_params", "No seed queries available");
  }
  const seedNormalized = new Set(seeds.map((seed) => normalizeQuery(seed)));

  const llm =
    input.useAi === false
      ? { queries: [], error: "ai_capability_disabled" }
      : await expandWithLlm(
          await resolveRuntimeLlmClient(runtime, tenantId),
          seeds,
          cluster,
        );
  let expansionSource: "llm" | "heuristic" = "llm";
  let fallback = false;
  let llmError = llm.error;
  let expanded = llm.queries;
  if (expanded.length === 0) {
    expansionSource = "heuristic";
    fallback = true;
    expanded = heuristicExpand(seeds);
  }

  const library = await loadLibraryCandidates(runtime, tenantId, projectId, seeds);

  interface CandidateDraft {
    query: string;
    origins: Array<"llm" | "heuristic" | "library" | "online_log">;
    reasons: string[];
    snapshotDailyPv: number | null;
  }
  const drafts = new Map<string, CandidateDraft>();
  const addDraft = (
    query: string,
    origin: "llm" | "heuristic" | "library" | "online_log",
    reasons: string[],
    snapshotDailyPv: number | null = null,
  ) => {
    const trimmed = query.trim();
    if (!trimmed || trimmed.length > 120) return;
    const normalized = normalizeQuery(trimmed);
    if (!normalized || seedNormalized.has(normalized)) return;
    const key = trimmed.toLowerCase();
    const existing = drafts.get(key);
    if (existing) {
      if (!existing.origins.includes(origin)) existing.origins.push(origin);
      for (const reason of reasons) {
        if (reason && !existing.reasons.includes(reason)) existing.reasons.push(reason);
      }
      if (existing.snapshotDailyPv === null && snapshotDailyPv !== null) {
        existing.snapshotDailyPv = snapshotDailyPv;
      }
      return;
    }
    drafts.set(key, {
      query: trimmed,
      origins: [origin],
      reasons: reasons.slice(0, 4),
      snapshotDailyPv,
    });
  };

  for (const entry of expanded) {
    addDraft(entry.query, expansionSource, entry.reasons.length > 0 ? entry.reasons : ["AI 语义拓词"]);
  }
  for (const entry of library.candidates) {
    addDraft(
      entry.query,
      entry.origin,
      entry.origin === "online_log" ? ["线上搜索日志相似词"] : ["项目查询库相似词"],
      entry.dailyPv,
    );
  }

  const draftsList = [...drafts.values()].slice(0, Math.max(limit, 1) * 2);
  const candidateHashes = draftsList.map((draft) => queryHash(draft.query));
  const existsRows =
    candidateHashes.length > 0
      ? await safeAll<{ id: string; query_hash: string }>(
          runtime,
          `SELECT id, query_hash FROM case_items
           WHERE tenant_id = ? AND project_id = ?
             AND query_hash IN (${candidateHashes.map(() => "?").join(", ")})`,
          [tenantId, projectId, ...candidateHashes],
        )
      : [];
  const existingHashes = new Set(existsRows.map((row) => row.query_hash));

  const summaries = await loadQueryMetricSummaries(input.metricsReader, {
    tenantId,
    projectId,
    queryHashes: [...new Set(candidateHashes)],
    window,
  });

  const baseRuleIds = await collectFalsePositiveRuleIds(
    runtime,
    tenantId,
    cluster,
    seedCase,
  );
  const clusterBucket = cluster?.signal_bucket ?? null;
  const suggestedClusterSignal: CaseSignalType =
    clusterBucket && (VALID_SIGNAL_TYPES as readonly string[]).includes(clusterBucket)
      ? (clusterBucket as CaseSignalType)
      : "low_relevance";
  const suggestedClusterSeverity = (cluster?.severity ?? "medium") as CaseSeverity;

  const candidates: SimilarBadcaseCandidate[] = [];
  let probed = 0;
  let probeErrors = 0;

  for (const draft of draftsList.slice(0, limit)) {
    const hash = queryHash(draft.query);
    const metrics = aggregateOnlineMetrics([hash], summaries);
    const realPvKnown = metrics.known && metrics.pv !== null;
    const realPv = realPvKnown ? metrics.pv : draft.snapshotDailyPv;
    const realPvSource: "live" | "snapshot" | "none" = realPvKnown
      ? "live"
      : draft.snapshotDailyPv !== null
        ? "snapshot"
        : "none";

    const riskFlags: SimilarRiskFlag[] = [];
    let probe: SimilarCandidateProbe | null = null;
    let top3: SimilarCandidatePreviewItem[] = [];
    let matchedIds: string[] = [];
    if (diagnoser) {
      try {
        const evidence = normalizeEvidenceSafety(
          await diagnoser.diagnose({
            tenantId,
            projectId,
            query: draft.query,
            env,
          }),
        );
        probed += 1;
        top3 = top3FromEvidence(evidence);
        matchedIds = matchedRuleIds(evidence);
        const topScore = top3[0]?.score ?? null;
        if (evidence.result_count === 0 || top3.length === 0) {
          riskFlags.push("zero_result");
        }
        if (evidence.result_count > 0 && topScore !== null && topScore < 0.45) {
          riskFlags.push("low_relevance");
        }
        if (matchedIds.some((id) => baseRuleIds.has(id))) {
          riskFlags.push("same_false_positive_rule");
        }
        probe = {
          available: true,
          env,
          result_count: evidence.result_count,
          effective_query: evidence.effective_query ?? draft.query,
          snapshot_items: top3,
          matched_rule_ids: matchedIds,
          metrics_known: evidence.metrics?.known ?? false,
          online_pv: evidence.metrics?.known ? evidence.metrics.pv ?? null : null,
          reason: null,
        };
      } catch (error) {
        probeErrors += 1;
        probe = {
          available: false,
          env,
          result_count: 0,
          effective_query: draft.query,
          snapshot_items: [],
          matched_rule_ids: [],
          metrics_known: false,
          online_pv: null,
          reason: error instanceof Error ? error.message : "probe_failed",
        };
      }
    } else {
      probe = {
        available: false,
        env,
        result_count: 0,
        effective_query: draft.query,
        snapshot_items: [],
        matched_rule_ids: [],
        metrics_known: false,
        online_pv: null,
        reason: "auto_diagnosis_unavailable",
      };
    }

    const zeroRisk = riskFlags.includes("zero_result");
    const relevanceRisk = riskFlags.includes("low_relevance");
    const suggestedSignal: CaseSignalType = zeroRisk
      ? "zero_result"
      : relevanceRisk
        ? "low_relevance"
        : suggestedClusterSignal;
    const suggestedSeverity: CaseSeverity =
      zeroRisk || relevanceRisk ? "high" : suggestedClusterSeverity;

    candidates.push({
      query: draft.query,
      query_hash: hash,
      origin: draft.origins[0] ?? "heuristic",
      origins: draft.origins,
      reasons: draft.reasons,
      real_pv: realPv,
      real_pv_known: realPvKnown,
      real_pv_source: realPvSource,
      exists_as_case: existingHashes.has(hash),
      high_risk: riskFlags.length > 0,
      risk_flags: riskFlags,
      top3,
      probe,
      suggested_signal_type: suggestedSignal,
      suggested_severity: suggestedSeverity,
    });
  }

  candidates.sort(
    (left, right) =>
      Number(right.high_risk) - Number(left.high_risk) ||
      Number(right.real_pv_known) - Number(left.real_pv_known) ||
      (right.real_pv ?? -1) - (left.real_pv ?? -1) ||
      Number(left.exists_as_case) - Number(right.exists_as_case) ||
      left.query.localeCompare(right.query),
  );

  return {
    project_id: projectId,
    cluster_id: clusterId,
    case_id: caseId,
    seed_queries: seeds,
    expansion_source: expansionSource,
    fallback,
    ...(llmError ? { llm_error: llmError } : {}),
    window,
    candidates,
    scanned_library: library.scanned,
    probed,
    probe_errors: probeErrors,
  };
}

function stringList(raw: unknown, max = 12): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const value of raw) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (!trimmed || out.includes(trimmed)) continue;
    out.push(trimmed.slice(0, 200));
    if (out.length >= max) break;
  }
  return out;
}

export async function createExpandedBadcases(
  runtime: CasesRuntime,
  tenantId: string,
  clusterId: string,
  raw: unknown,
  actor: CasesActor = { type: "system", id: "cases_expansion" },
): Promise<ExpandedBadcasesResult> {
  if (!isRecord(raw)) {
    throw new CasesError(422, "invalid_params", "Request body must be an object");
  }
  const cluster = await getClusterRow(runtime, tenantId, clusterId);
  if (typeof raw.project_id === "string" && raw.project_id.trim()) {
    const resolved = await resolveCasesProjectId(runtime.db, tenantId, raw.project_id.trim());
    if (resolved !== cluster.project_id) {
      throw new CasesError(
        400,
        "cross_project_operation_forbidden",
        "Cluster belongs to a different project",
      );
    }
  }
  const rawQueries = Array.isArray(raw.queries) ? raw.queries : null;
  if (!rawQueries || rawQueries.length === 0) {
    throw new CasesError(422, "invalid_params", "queries must contain at least one item");
  }
  if (rawQueries.length > MAX_EXPAND_QUERIES) {
    throw new CasesError(
      422,
      "invalid_params",
      `queries exceeds ${MAX_EXPAND_QUERIES} items`,
    );
  }

  interface ParsedQuery {
    query: string;
    signal_type: CaseSignalType;
    severity: CaseSeverity;
    affected_pv: number;
    reasons: string[];
    symptom_tags: string[];
    snapshot_items: Array<Record<string, unknown>>;
    metadata: Record<string, unknown>;
  }
  const parsed: ParsedQuery[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of rawQueries.entries()) {
    let query: string;
    let record: Record<string, unknown>;
    if (typeof entry === "string") {
      query = entry.trim();
      record = {};
    } else if (isRecord(entry)) {
      if (typeof entry.query !== "string") {
        throw new CasesError(422, "invalid_params", `queries[${index}].query is required`);
      }
      query = entry.query.trim();
      record = entry;
    } else {
      throw new CasesError(422, "invalid_params", `queries[${index}] is invalid`);
    }
    if (!query) {
      throw new CasesError(422, "invalid_params", `queries[${index}].query is required`);
    }
    if (query.length > MAX_QUERY_CHARS) {
      throw new CasesError(422, "invalid_params", `queries[${index}].query is too long`);
    }
    const hash = queryHash(query);
    if (seen.has(hash)) continue;
    seen.add(hash);
    const signalRaw = typeof record.signal_type === "string" ? record.signal_type : null;
    const severityRaw = typeof record.severity === "string" ? record.severity : null;
    const signalType: CaseSignalType =
      signalRaw && (VALID_SIGNAL_TYPES as readonly string[]).includes(signalRaw)
        ? (signalRaw as CaseSignalType)
        : "low_relevance";
    const severity: CaseSeverity =
      severityRaw && (VALID_SEVERITIES as readonly string[]).includes(severityRaw)
        ? (severityRaw as CaseSeverity)
        : "medium";
    const pvRaw = Number(record.affected_pv ?? record.real_pv ?? 0);
    const snapshotItems = Array.isArray(record.snapshot_items)
      ? record.snapshot_items
          .filter((item): item is Record<string, unknown> => isRecord(item))
          .slice(0, 20)
      : [];
    parsed.push({
      query,
      signal_type: signalType,
      severity,
      affected_pv: Number.isFinite(pvRaw) && pvRaw > 0 ? Math.floor(pvRaw) : 0,
      reasons:
        stringList(record.reasons).length > 0
          ? stringList(record.reasons)
          : ["AI 拓词发现同类 Badcase"],
      symptom_tags: stringList(record.symptom_tags),
      snapshot_items: snapshotItems,
      metadata: {
        ...(isRecord(record.metadata) ? record.metadata : {}),
        discovered_via: "ai_query_expansion",
        target_cluster_id: clusterId,
      },
    });
  }
  if (parsed.length === 0) {
    throw new CasesError(422, "invalid_params", "queries must contain at least one valid query");
  }

  const now = runtimeNow(runtime);
  const batchId = `cluster_expand_${clusterId.slice(-8)}_${now.replace(/[^0-9]/gu, "").slice(0, 14)}`;
  const clustersBefore = await runtime.db
    .all<{ id: string }>(
      "SELECT id FROM case_clusters WHERE tenant_id = ? AND project_id = ?",
      [tenantId, cluster.project_id],
    )
    .catch(() => [] as Array<{ id: string }>);
  const preExistingClusterIds = new Set(clustersBefore.map((row) => row.id));
  const ingest = await ingestBadcases(
    runtime,
    tenantId,
    {
      project_id: cluster.project_id,
      source: "manual",
      batch_id: batchId,
      items: parsed.map((item) => ({
        query: item.query,
        source: "manual",
        signal_type: item.signal_type,
        severity: item.severity,
        affected_pv: item.affected_pv,
        reasons: item.reasons,
        ...(item.symptom_tags.length > 0 ? { symptom_tags: item.symptom_tags } : {}),
        ...(item.snapshot_items.length > 0 ? { snapshot_items: item.snapshot_items } : {}),
        metadata: item.metadata,
      })),
    },
    actor,
  );

  const hashes = parsed.map((item) => queryHash(item.query));
  const rows = await runtime.db.all<CaseItemRow>(
    `SELECT * FROM case_items
     WHERE tenant_id = ? AND project_id = ?
       AND query_hash IN (${hashes.map(() => "?").join(", ")})`,
    [tenantId, cluster.project_id, ...hashes],
  );
  const assignedCaseIds: string[] = [];
  const vacatedClusterIds = new Set<string>();
  let assigned = 0;
  let skippedExisting = 0;
  for (const row of rows) {
    if (row.cluster_id === clusterId) {
      assigned += 1;
      assignedCaseIds.push(row.id);
      continue;
    }
    const createdInThisBatch = row.batch_id === batchId;
    if (row.cluster_id && !createdInThisBatch) {
      skippedExisting += 1;
      continue;
    }
    if (row.cluster_id && row.cluster_id !== clusterId) {
      vacatedClusterIds.add(row.cluster_id);
    }
    await runtime.db.run(
      "UPDATE case_items SET cluster_id = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
      [clusterId, now, row.id, tenantId],
    );
    assigned += 1;
    assignedCaseIds.push(row.id);
  }
  await recomputeCluster(runtime, tenantId, clusterId);
  for (const vacatedId of vacatedClusterIds) {
    await recomputeCluster(runtime, tenantId, vacatedId);
    if (!preExistingClusterIds.has(vacatedId)) {
      const remaining = await runtime.db.get<{ total: number | string }>(
        "SELECT COUNT(*) AS total FROM case_items WHERE tenant_id = ? AND cluster_id = ?",
        [tenantId, vacatedId],
      );
      if (Number(remaining?.total ?? 0) === 0) {
        await runtime.db.run(
          "DELETE FROM case_history_events WHERE tenant_id = ? AND cluster_id = ?",
          [tenantId, vacatedId],
        );
        await runtime.db.run(
          "DELETE FROM case_clusters WHERE tenant_id = ? AND id = ?",
          [tenantId, vacatedId],
        );
      }
    }
  }

  let querySet: ExpandedBadcasesResult["query_set"];
  if (raw.add_to_query_set === true) {
    const requestedName =
      typeof raw.query_set_name === "string" && raw.query_set_name.trim()
        ? raw.query_set_name.trim().slice(0, 120)
        : `${cluster.title} · AI 拓词回归集`;
    const created = await createSampledQuerySet(runtime.db, {
      tenantId,
      projectId: cluster.project_id,
      name: requestedName,
      kind: "regression",
      method: "cases_cluster_expansion",
      spec: {
        source: "cases_cluster_expansion",
        cluster_id: clusterId,
        generated_at: now,
      },
      description: `从问题簇「${cluster.title}」AI 拓词入库的回归查询集`,
      createdBy: actor.userId ?? actor.id ?? null,
      items: parsed.map((item) => ({
        query: item.query,
        daily_pv: item.affected_pv > 0 ? item.affected_pv : null,
        tags: ["ai_expansion", clusterId],
      })),
      now: new Date(now),
    });
    querySet = {
      query_set_id: created.item.id,
      name: created.item.name,
      item_count: created.items.length,
    };
  }

  await insertHistory(runtime, {
    tenantId,
    projectId: cluster.project_id,
    clusterId,
    actorType: actor.type,
    actorId: actor.userId ?? actor.id ?? null,
    kind: "note",
    payload: {
      type: "cluster.expanded_badcases",
      case_ids: assignedCaseIds,
      queries: parsed.map((item) => item.query),
      created: ingest.ingested,
      assigned,
      skipped_existing: skippedExisting,
      ...(querySet ? { query_set_id: querySet.query_set_id } : {}),
    },
    createdAt: now,
  });

  const updated = await getClusterRow(runtime, tenantId, clusterId);
  return {
    cluster_id: clusterId,
    created: ingest.ingested,
    deduplicated: ingest.deduplicated,
    assigned,
    skipped_existing: skippedExisting,
    case_ids: assignedCaseIds,
    queries: parsed.map((item) => item.query),
    ...(querySet ? { query_set: querySet } : {}),
    cluster: {
      cluster_id: clusterId,
      case_count: Number(updated.case_count ?? 0),
      affected_pv: Number(updated.affected_pv ?? 0),
    },
  };
}
