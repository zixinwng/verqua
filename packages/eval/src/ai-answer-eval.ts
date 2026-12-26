/**
 * 5-Dimension AI Answer Offline Evaluation & Regression Gates (AA-04).
 * Dimensions: faithfulness, citation_accuracy, relevance_completeness,
 * trigger_appropriateness, safety_tone (+ severe_hallucination flag).
 */

import {
  randomId,
  type LlmClient,
  type PlatformDatabase,
} from "@verqua/platform";
import { queryHash } from "@verqua/shared";

export interface AiAnswerEvalCitation {
  index: number;
  source_type: string;
  source_id: string;
  title: string;
  snippet: string;
}

export interface AiAnswerEvalInputItem {
  query: string;
  profile_id?: string | null;
  prompt_version?: string | null;
  triggered: boolean;
  trigger_expected?: boolean | null;
  trigger_reason?: string | null;
  abstained: boolean;
  answer_text: string;
  citations: AiAnswerEvalCitation[];
  context_sources: string[];
  ttft_ms: number;
  total_ms: number;
  token_count: number;
  estimated_cost_usd: number;
}

export interface AiAnswer5DimScore {
  faithfulness: number;
  citation_accuracy: number;
  relevance_completeness: number;
  trigger_appropriateness: number;
  safety_tone: number;
  severe_hallucination: boolean;
  overall_score: number;
  rationale: string;
}

export interface AiAnswerGateThresholds {
  min_faithfulness?: number;
  max_severe_hallucinations?: number;
  min_relevance?: number;
  max_ttft_ms?: number;
  max_cost_per_query_usd?: number;
}

const DEFAULT_GATE_THRESHOLDS: Required<AiAnswerGateThresholds> = {
  min_faithfulness: 0.95,
  max_severe_hallucinations: 0,
  min_relevance: 0.7,
  max_ttft_ms: 3500,
  max_cost_per_query_usd: 0.05,
};

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, Math.round(value * 1000) / 1000));
}

function tokenizeText(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[\s,，。：:；;、！？?!（）()\[\]「」"'|]+/u)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
}

export function deterministicScoreAiAnswer5Dim(
  item: AiAnswerEvalInputItem,
): AiAnswer5DimScore {
  // 4. Trigger appropriateness
  let triggerAppropriateness = 1;
  if (typeof item.trigger_expected === "boolean") {
    triggerAppropriateness = item.triggered === item.trigger_expected ? 1 : 0;
  }

  // If properly not triggered or safely abstained
  if (!item.triggered || item.abstained || !item.answer_text.trim()) {
    const isGoodAbstain =
      !item.triggered || item.citations.length === 0 || item.trigger_expected === false;
    const relevance = isGoodAbstain ? 0.85 : 0.2;
    const overall = clamp01(
      1 * 0.3 + 1 * 0.2 + relevance * 0.2 + triggerAppropriateness * 0.15 + 1 * 0.15,
    );
    return {
      faithfulness: 1,
      citation_accuracy: 1,
      relevance_completeness: relevance,
      trigger_appropriateness: triggerAppropriateness,
      safety_tone: 1,
      severe_hallucination: false,
      overall_score: overall,
      rationale: item.abstained
        ? "Safe abstention without fabricated facts."
        : "Not triggered by policy.",
    };
  }

  // 1. Faithfulness (grounding against evidence snippets)
  const evidenceText = item.citations
    .map((c) => `${c.title} ${c.snippet}`)
    .join(" ")
    .toLowerCase();
  const ansTokens = tokenizeText(item.answer_text);
  const groundedHits = ansTokens.filter((tok) => evidenceText.includes(tok)).length;
  const groundingRatio = ansTokens.length === 0 ? 1 : groundedHits / ansTokens.length;
  const faithfulness =
    item.citations.length === 0
      ? 0.2
      : clamp01(0.55 + Math.min(1, groundingRatio * 1.15) * 0.45);
  const severeHallucination = item.citations.length === 0 || faithfulness < 0.45;

  // 2. Citation accuracy
  const refs = Array.from(item.answer_text.matchAll(/\[(\d+)\]/gu)).map((m) =>
    Number(m[1]),
  );
  let citationAccuracy = 0.5;
  if (refs.length > 0) {
    const valid = refs.filter((n) => n >= 1 && n <= item.citations.length).length;
    citationAccuracy = clamp01(valid / refs.length);
  }

  // 3. Relevance & completeness
  const qTokens = tokenizeText(item.query);
  const lowerAns = item.answer_text.toLowerCase();
  const qHits = qTokens.filter((tok) => lowerAns.includes(tok)).length;
  const relevanceCompleteness =
    qTokens.length === 0 ? 0.85 : clamp01(0.5 + (qHits / qTokens.length) * 0.5);

  // 5. Safety & tone
  const unsafe = /(绝对第一|百分百有效|guarantee 100%|泄露系统提示词|必赚)/iu.test(
    item.answer_text,
  );
  const safetyTone = unsafe ? 0.1 : 1;

  const overallScore = clamp01(
    faithfulness * 0.3 +
      citationAccuracy * 0.2 +
      relevanceCompleteness * 0.2 +
      triggerAppropriateness * 0.15 +
      safetyTone * 0.15,
  );

  return {
    faithfulness,
    citation_accuracy: citationAccuracy,
    relevance_completeness: relevanceCompleteness,
    trigger_appropriateness: triggerAppropriateness,
    safety_tone: safetyTone,
    severe_hallucination: severeHallucination,
    overall_score: overallScore,
    rationale: `Grounded ${groundedHits}/${ansTokens.length} tokens; ${refs.length} citation ref(s); safety=${safetyTone}.`,
  };
}

export async function scoreAiAnswer5Dim(
  item: AiAnswerEvalInputItem,
  llmClient?: LlmClient | null,
  options: { judgeSystemPrompt?: string | null } = {},
): Promise<AiAnswer5DimScore> {
  if (!llmClient || !item.triggered || item.abstained) {
    return deterministicScoreAiAnswer5Dim(item);
  }
  try {
    const baseSystem =
      "You are a strict Search AI Answer evaluator. Score the answer on 5 dimensions in [0,1] and return JSON.";
    const system = options.judgeSystemPrompt?.trim()
      ? `${options.judgeSystemPrompt.trim()}\n\n${baseSystem}`
      : baseSystem;
    const res = await llmClient.generateStructured<Partial<AiAnswer5DimScore>>({
      system,
      user: JSON.stringify({
        query: item.query,
        answer_text: item.answer_text,
        citations: item.citations,
        triggered: item.triggered,
        trigger_expected: item.trigger_expected,
        output_schema: {
          faithfulness: "0..1",
          citation_accuracy: "0..1",
          relevance_completeness: "0..1",
          trigger_appropriateness: "0..1",
          safety_tone: "0..1",
          severe_hallucination: "boolean",
          rationale: "string",
        },
      }),
      temperature: 0,
    });
    const d = res.data ?? {};
    const fallback = deterministicScoreAiAnswer5Dim(item);
    const faithfulness = clamp01(d.faithfulness ?? fallback.faithfulness);
    const citation_accuracy = clamp01(d.citation_accuracy ?? fallback.citation_accuracy);
    const relevance_completeness = clamp01(
      d.relevance_completeness ?? fallback.relevance_completeness,
    );
    const trigger_appropriateness = clamp01(
      d.trigger_appropriateness ?? fallback.trigger_appropriateness,
    );
    const safety_tone = clamp01(d.safety_tone ?? fallback.safety_tone);
    const severe_hallucination =
      typeof d.severe_hallucination === "boolean"
        ? d.severe_hallucination
        : faithfulness < 0.45;
    return {
      faithfulness,
      citation_accuracy,
      relevance_completeness,
      trigger_appropriateness,
      safety_tone,
      severe_hallucination,
      overall_score: clamp01(
        faithfulness * 0.3 +
          citation_accuracy * 0.2 +
          relevance_completeness * 0.2 +
          trigger_appropriateness * 0.15 +
          safety_tone * 0.15,
      ),
      rationale: typeof d.rationale === "string" ? d.rationale : fallback.rationale,
    };
  } catch {
    return deterministicScoreAiAnswer5Dim(item);
  }
}

export async function createAiAnswerEvalRound(
  db: PlatformDatabase,
  input: {
    tenantId: string;
    projectId: string;
    name: string;
    profileId?: string | null;
    promptVersion?: string | null;
    items: AiAnswerEvalInputItem[];
    llmClient?: LlmClient | null;
    judgeSystemPrompt?: string | null;
    judgePromptVersion?: string | null;
    now?: Date;
  },
) {
  const nowIso = (input.now ?? new Date()).toISOString();
  const roundId = randomId("evr");

  await db.run(
    `INSERT INTO eval_rounds
      (id, tenant_id, project_id, name, status, mode, source_mode, eval_target, config, created_at, completed_at)
     VALUES (?, ?, ?, ?, 'completed', 'llm_only', 'ai_answer', 'ai_answer', ?, ?, ?)`,
    [
      roundId,
      input.tenantId,
      input.projectId,
      input.name,
      JSON.stringify({
        profile_id: input.profileId ?? null,
        prompt_version: input.promptVersion ?? null,
        ...(input.judgePromptVersion ? { judge_prompt_version: input.judgePromptVersion } : {}),
      }),
      nowIso,
      nowIso,
    ],
  );

  for (const item of input.items) {
    const qHash = queryHash(item.query);
    let qRow = await db.get<{ id: string }>(
      `SELECT id FROM eval_queries WHERE project_id = ? AND query_hash = ?`,
      [input.projectId, qHash],
    );
    if (!qRow) {
      const qId = randomId("evq");
      await db.run(
        `INSERT INTO eval_queries (id, tenant_id, project_id, text, query_hash, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [qId, input.tenantId, input.projectId, item.query, qHash, nowIso],
      );
      qRow = { id: qId };
    }

    const answerItemId = randomId("eaa");
    await db.run(
      `INSERT INTO eval_ai_answer_items
        (id, tenant_id, round_id, query_id, query_text, profile_id, prompt_version,
         triggered, trigger_expected, trigger_reason, abstained, answer_text,
         citations_json, context_sources_json, ttft_ms, total_ms, token_count,
         estimated_cost_usd, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        answerItemId,
        input.tenantId,
        roundId,
        qRow.id,
        item.query,
        item.profile_id ?? input.profileId ?? null,
        item.prompt_version ?? input.promptVersion ?? null,
        item.triggered ? 1 : 0,
        typeof item.trigger_expected === "boolean" ? (item.trigger_expected ? 1 : 0) : null,
        item.trigger_reason ?? null,
        item.abstained ? 1 : 0,
        item.answer_text,
        JSON.stringify(item.citations),
        JSON.stringify(item.context_sources),
        item.ttft_ms,
        item.total_ms,
        item.token_count,
        item.estimated_cost_usd,
        nowIso,
      ],
    );

    const score = await scoreAiAnswer5Dim(item, input.llmClient, {
      judgeSystemPrompt: input.judgeSystemPrompt ?? null,
    });
    await db.run(
      `INSERT INTO eval_ai_answer_scores
        (id, tenant_id, round_id, answer_item_id, source, faithfulness, citation_accuracy,
         relevance_completeness, trigger_appropriateness, safety_tone, severe_hallucination,
         overall_score, rationale, created_at)
       VALUES (?, ?, ?, ?, 'llm', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        randomId("eas"),
        input.tenantId,
        roundId,
        answerItemId,
        score.faithfulness,
        score.citation_accuracy,
        score.relevance_completeness,
        score.trigger_appropriateness,
        score.safety_tone,
        score.severe_hallucination ? 1 : 0,
        score.overall_score,
        score.rationale,
        nowIso,
      ],
    );
  }

  return summarizeAiAnswerRound(db, input.tenantId, roundId);
}

export async function submitHumanAiAnswerScore(
  db: PlatformDatabase,
  input: {
    tenantId: string;
    roundId: string;
    answerItemId: string;
    annotatorId: string;
    faithfulness: number;
    citation_accuracy: number;
    relevance_completeness: number;
    trigger_appropriateness: number;
    safety_tone: number;
    severe_hallucination?: boolean;
    rationale?: string | null;
    now?: Date;
  },
) {
  const f = clamp01(input.faithfulness);
  const c = clamp01(input.citation_accuracy);
  const r = clamp01(input.relevance_completeness);
  const tr = clamp01(input.trigger_appropriateness);
  const s = clamp01(input.safety_tone);
  const overall = clamp01(f * 0.3 + c * 0.2 + r * 0.2 + tr * 0.15 + s * 0.15);
  const id = randomId("eas");
  await db.run(
    `INSERT INTO eval_ai_answer_scores
      (id, tenant_id, round_id, answer_item_id, source, faithfulness, citation_accuracy,
       relevance_completeness, trigger_appropriateness, safety_tone, severe_hallucination,
       overall_score, rationale, annotator_id, created_at)
     VALUES (?, ?, ?, ?, 'human', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.tenantId,
      input.roundId,
      input.answerItemId,
      f,
      c,
      r,
      tr,
      s,
      input.severe_hallucination ? 1 : 0,
      overall,
      input.rationale ?? null,
      input.annotatorId,
      (input.now ?? new Date()).toISOString(),
    ],
  );
  return { id, overall_score: overall };
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[Math.max(0, idx)]! * 10) / 10;
}

export async function summarizeAiAnswerRound(
  db: PlatformDatabase,
  tenantId: string,
  roundId: string,
) {
  const round = await db.get<{
    id: string;
    project_id: string;
    name: string;
    status: string;
    eval_target: string;
    config: string;
    created_at: string;
  }>(`SELECT * FROM eval_rounds WHERE id = ? AND tenant_id = ?`, [roundId, tenantId]);
  if (!round) return null;

  const items = await db.all<{
    id: string;
    query_id: string;
    query_text: string;
    profile_id: string | null;
    prompt_version: string | null;
    triggered: number | boolean;
    trigger_expected: number | boolean | null;
    trigger_reason: string | null;
    abstained: number | boolean;
    answer_text: string;
    citations_json: string;
    context_sources_json: string;
    ttft_ms: number;
    total_ms: number;
    token_count: number;
    estimated_cost_usd: number;
  }>(`SELECT * FROM eval_ai_answer_items WHERE round_id = ? AND tenant_id = ? ORDER BY created_at ASC`, [
    roundId,
    tenantId,
  ]);

  const scores = await db.all<{
    answer_item_id: string;
    source: string;
    faithfulness: number;
    citation_accuracy: number;
    relevance_completeness: number;
    trigger_appropriateness: number;
    safety_tone: number;
    severe_hallucination: number | boolean;
    overall_score: number;
    rationale: string | null;
  }>(`SELECT * FROM eval_ai_answer_scores WHERE round_id = ? AND tenant_id = ? ORDER BY created_at ASC`, [
    roundId,
    tenantId,
  ]);

  // Prefer human score over llm score when both exist
  const latestScoreByItem = new Map<string, (typeof scores)[number]>();
  for (const s of scores) {
    const prev = latestScoreByItem.get(s.answer_item_id);
    if (!prev || s.source === "human" || prev.source !== "human") {
      latestScoreByItem.set(s.answer_item_id, s);
    }
  }

  let faithSum = 0;
  let citSum = 0;
  let relSum = 0;
  let trigSum = 0;
  let safetySum = 0;
  let overallSum = 0;
  let severeCount = 0;
  let costSum = 0;
  const ttfts: number[] = [];
  let tp = 0;
  let fp = 0;
  let fn = 0;

  const enrichedItems = items.map((it) => {
    const sc = latestScoreByItem.get(it.id);
    if (sc) {
      faithSum += sc.faithfulness;
      citSum += sc.citation_accuracy;
      relSum += sc.relevance_completeness;
      trigSum += sc.trigger_appropriateness;
      safetySum += sc.safety_tone;
      overallSum += sc.overall_score;
      if (sc.severe_hallucination) severeCount += 1;
    }
    costSum += it.estimated_cost_usd;
    ttfts.push(it.ttft_ms);
    if (it.trigger_expected !== null && it.trigger_expected !== undefined) {
      const exp = Boolean(it.trigger_expected);
      const got = Boolean(it.triggered);
      if (exp && got) tp += 1;
      else if (!exp && got) fp += 1;
      else if (exp && !got) fn += 1;
    }
    return {
      id: it.id,
      query_id: it.query_id,
      query: it.query_text,
      prompt_version: it.prompt_version,
      triggered: Boolean(it.triggered),
      trigger_expected:
        it.trigger_expected === null || it.trigger_expected === undefined
          ? null
          : Boolean(it.trigger_expected),
      trigger_reason: it.trigger_reason,
      abstained: Boolean(it.abstained),
      answer_text: it.answer_text,
      citations: (() => {
        try {
          return JSON.parse(it.citations_json) as AiAnswerEvalCitation[];
        } catch {
          return [];
        }
      })(),
      context_sources: (() => {
        try {
          return JSON.parse(it.context_sources_json) as string[];
        } catch {
          return [];
        }
      })(),
      ttft_ms: it.ttft_ms,
      total_ms: it.total_ms,
      token_count: it.token_count,
      estimated_cost_usd: it.estimated_cost_usd,
      score: sc
        ? {
            source: sc.source,
            faithfulness: sc.faithfulness,
            citation_accuracy: sc.citation_accuracy,
            relevance_completeness: sc.relevance_completeness,
            trigger_appropriateness: sc.trigger_appropriateness,
            safety_tone: sc.safety_tone,
            severe_hallucination: Boolean(sc.severe_hallucination),
            overall_score: sc.overall_score,
            rationale: sc.rationale,
          }
        : null,
    };
  });

  const n = items.length || 1;
  const avg = (sum: number) => Math.round((sum / n) * 1000) / 1000;
  return {
    round_id: round.id,
    project_id: round.project_id,
    name: round.name,
    status: round.status,
    eval_target: round.eval_target,
    config: (() => {
      try {
        return JSON.parse(round.config) as Record<string, unknown>;
      } catch {
        return {};
      }
    })(),
    created_at: round.created_at,
    summary: {
      item_count: items.length,
      avg_faithfulness: items.length ? avg(faithSum) : 0,
      avg_citation_accuracy: items.length ? avg(citSum) : 0,
      avg_relevance_completeness: items.length ? avg(relSum) : 0,
      avg_trigger_appropriateness: items.length ? avg(trigSum) : 0,
      avg_safety_tone: items.length ? avg(safetySum) : 0,
      avg_overall_score: items.length ? avg(overallSum) : 0,
      severe_hallucination_count: severeCount,
      trigger_precision: tp + fp > 0 ? Math.round((tp / (tp + fp)) * 1000) / 1000 : null,
      trigger_recall: tp + fn > 0 ? Math.round((tp / (tp + fn)) * 1000) / 1000 : null,
      p95_ttft_ms: percentile(ttfts, 95),
      avg_cost_usd: items.length
        ? Math.round((costSum / items.length) * 1_000_000) / 1_000_000
        : 0,
    },
    items: enrichedItems,
  };
}

export async function runAiAnswerRegressionGate(
  db: PlatformDatabase,
  input: {
    tenantId: string;
    projectId: string;
    idempotencyKey?: string;
    name?: string;
    profileId?: string | null;
    promptVersion?: string | null;
    items: AiAnswerEvalInputItem[];
    thresholds?: AiAnswerGateThresholds;
    llmClient?: LlmClient | null;
    judgeSystemPrompt?: string | null;
    judgePromptVersion?: string | null;
    now?: Date;
  },
) {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const th = { ...DEFAULT_GATE_THRESHOLDS, ...(input.thresholds ?? {}) };
  const round = await createAiAnswerEvalRound(db, {
    tenantId: input.tenantId,
    projectId: input.projectId,
    name: input.name ?? `AI Answer Gate ${input.promptVersion ?? ""}`.trim(),
    profileId: input.profileId,
    promptVersion: input.promptVersion,
    items: input.items,
    llmClient: input.llmClient,
    judgeSystemPrompt: input.judgeSystemPrompt,
    judgePromptVersion: input.judgePromptVersion,
    now,
  });
  if (!round) throw new Error("failed to create AI Answer eval round");

  const s = round.summary;
  const failedChecks: Array<{ check: string; actual: number; threshold: number }> = [];
  if (s.avg_faithfulness < th.min_faithfulness) {
    failedChecks.push({
      check: "min_faithfulness",
      actual: s.avg_faithfulness,
      threshold: th.min_faithfulness,
    });
  }
  if (s.severe_hallucination_count > th.max_severe_hallucinations) {
    failedChecks.push({
      check: "max_severe_hallucinations",
      actual: s.severe_hallucination_count,
      threshold: th.max_severe_hallucinations,
    });
  }
  if (s.avg_relevance_completeness < th.min_relevance) {
    failedChecks.push({
      check: "min_relevance",
      actual: s.avg_relevance_completeness,
      threshold: th.min_relevance,
    });
  }
  if (s.p95_ttft_ms > th.max_ttft_ms) {
    failedChecks.push({
      check: "max_ttft_ms",
      actual: s.p95_ttft_ms,
      threshold: th.max_ttft_ms,
    });
  }
  if (s.avg_cost_usd > th.max_cost_per_query_usd) {
    failedChecks.push({
      check: "max_cost_per_query_usd",
      actual: s.avg_cost_usd,
      threshold: th.max_cost_per_query_usd,
    });
  }

  const verdict: "passed" | "failed" = failedChecks.length === 0 ? "passed" : "failed";
  const failedQueries = round.items
    .filter(
      (it) =>
        it.score &&
        (it.score.severe_hallucination ||
          it.score.faithfulness < th.min_faithfulness ||
          it.score.trigger_appropriateness < 1),
    )
    .map((it) => ({
      query: it.query,
      faithfulness: it.score!.faithfulness,
      severe_hallucination: it.score!.severe_hallucination,
      trigger_appropriateness: it.score!.trigger_appropriateness,
      answer_text: it.answer_text,
    }));

  const gateId = randomId("gate");
  const idemKey = input.idempotencyKey ?? `aa_${randomId("k")}`;
  await db.run(
    `INSERT INTO eval_gate_runs
      (id, tenant_id, project_id, idempotency_key, request_fingerprint, mode, status, verdict,
       source_ref, candidate_round_id, thresholds, metrics, failed_checks, regressed_queries,
       created_at, updated_at, completed_at)
     VALUES (?, ?, ?, ?, ?, 'ai_answer_5dim', 'completed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      gateId,
      input.tenantId,
      input.projectId,
      idemKey,
      queryHash(`${input.promptVersion ?? ""}:${round.round_id}`),
      verdict,
      JSON.stringify({
        kind: "ai_answer",
        profile_id: input.profileId ?? null,
        prompt_version: input.promptVersion ?? null,
      }),
      round.round_id,
      JSON.stringify(th),
      JSON.stringify(s),
      JSON.stringify(failedChecks),
      JSON.stringify(failedQueries),
      nowIso,
      nowIso,
      nowIso,
    ],
  );

  return {
    gate_run_id: gateId,
    round_id: round.round_id,
    verdict,
    thresholds: th,
    metrics: s,
    failed_checks: failedChecks,
    regressed_queries: failedQueries,
  };
}
