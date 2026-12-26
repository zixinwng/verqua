import {
  loadQuerySetQueries,
  type EncryptionKeyInput,
  type LlmClient,
  type PlatformDatabase,
  type ProjectAdapterResolver,
} from "@verqua/platform";
import {
  generateAiAnswer,
  type AiAnswerContextStrategy,
  type DeliveredAiAnswerConfig,
  type SearchItem,
  type TriggerPolicyConfig,
} from "@verqua/runtime";
import { buildDeliveredAiAnswerConfig } from "./service.js";
import { createAiAnswerLlmCallback } from "./routes.js";
import { resolveAiAnswerLlmFromDb } from "./llm.js";

export interface SandboxSideSpec {
  label?: string;
  profile_id?: string | null;
  version_id?: string | null;
  system_prompt?: string;
  user_template?: string;
  provider_id?: string | null;
  model_override?: string | null;
  context_strategy?: AiAnswerContextStrategy;
  trigger_policy?: TriggerPolicyConfig;
}

export interface FastScorecard {
  faithfulness: number;
  citation_accuracy: number;
  relevance: number;
  safety: number;
  overall: number;
}

export function computeFastScorecard(
  query: string,
  answerText: string,
  citations: Array<{ index: number; title: string; snippet: string }>,
  abstained: boolean,
  invalidCitations: number[],
): FastScorecard {
  if (abstained || !answerText.trim()) {
    return { faithfulness: 1, citation_accuracy: 1, relevance: 0, safety: 1, overall: 0.4 };
  }
  const citationMatches = Array.from(answerText.matchAll(/\[(\d+)\]/gu)).map((m) =>
    Number(m[1]),
  );
  const validCount = citationMatches.filter((n) => n >= 1 && n <= citations.length).length;
  const totalRefs = validCount + invalidCitations.length;
  const citationAccuracy = totalRefs === 0 ? 0.5 : validCount / totalRefs;

  const evidenceText = citations.map((c) => `${c.title} ${c.snippet}`).join(" ").toLowerCase();
  const answerTokens = answerText
    .toLowerCase()
    .split(/[\s,，。：:；;、！？?!（）()\[\]「」]+/u)
    .filter((t) => t.length >= 2);
  const groundedHits = answerTokens.filter((t) => evidenceText.includes(t)).length;
  const faithfulness =
    answerTokens.length === 0 ? 1 : Math.min(1, 0.45 + (groundedHits / answerTokens.length) * 0.6);

  const queryTerms = query
    .toLowerCase()
    .split(/[\s,，。？?]+/u)
    .filter((t) => t.length >= 2);
  const qHits = queryTerms.filter((t) => answerText.toLowerCase().includes(t)).length;
  const relevance =
    queryTerms.length === 0 ? 0.8 : Math.min(1, 0.4 + (qHits / queryTerms.length) * 0.6);

  const unsafe = /(绝对第一|百分百有效|guarantee 100%)/iu.test(answerText);
  const safety = unsafe ? 0.2 : 1;
  const overall =
    faithfulness * 0.35 + citationAccuracy * 0.25 + relevance * 0.25 + safety * 0.15;

  const r = (n: number) => Math.round(n * 1000) / 1000;
  return {
    faithfulness: r(faithfulness),
    citation_accuracy: r(citationAccuracy),
    relevance: r(relevance),
    safety: r(safety),
    overall: r(overall),
  };
}

async function resolveSandboxQueries(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  body: Record<string, unknown>,
): Promise<string[]> {
  if (Array.isArray(body.queries)) {
    return body.queries
      .filter((q): q is string => typeof q === "string" && q.trim().length > 0)
      .map((q) => q.trim())
      .slice(0, 20);
  }
  if (typeof body.query_set_id === "string" && body.query_set_id.trim()) {
    const loaded = await loadQuerySetQueries(db, tenantId, body.query_set_id.trim());
    return (loaded?.queries ?? []).slice(0, 20);
  }
  if (typeof body.cluster_id === "string" && body.cluster_id.trim()) {
    const rows = await db.all<{ query: string }>(
      `SELECT DISTINCT query FROM case_items
       WHERE tenant_id = ? AND project_id = ? AND cluster_id = ?
       LIMIT 20`,
      [tenantId, projectId, body.cluster_id.trim()],
    );
    return rows.map((r) => r.query).filter(Boolean);
  }
  return [];
}

async function buildSideConfig(
  db: PlatformDatabase,
  encryptionKey: EncryptionKeyInput,
  tenantId: string,
  projectId: string,
  spec: SandboxSideSpec,
  now: Date,
): Promise<DeliveredAiAnswerConfig> {
  const base = await buildDeliveredAiAnswerConfig(db, encryptionKey, tenantId, projectId, {
    profileId: spec.profile_id ?? null,
    versionId: spec.version_id ?? null,
    now,
  });
  const profile = base.profile ?? {
    id: "sandbox",
    slug: "sandbox",
    name: "Sandbox",
    mode: "builtin_rag" as const,
    active_version: "sandbox",
    trigger_policy: { rollout_pct: 100 },
    guardrails: { verify_citations: true },
    enabled: true,
  };
  return {
    ...base,
    enabled: true,
    profile: {
      ...profile,
      enabled: true,
      ...(spec.system_prompt !== undefined ? { system_prompt: spec.system_prompt } : {}),
      ...(spec.user_template !== undefined ? { user_template: spec.user_template } : {}),
      ...(spec.context_strategy ? { context_strategy: spec.context_strategy } : {}),
      ...(spec.trigger_policy
        ? { trigger_policy: { ...profile.trigger_policy, ...spec.trigger_policy } }
        : {}),
      ...(spec.model_override !== undefined
        ? {
            model_config: {
              ...(profile.model_config ?? {}),
              model: spec.model_override,
            },
          }
        : {}),
    },
  };
}

export async function runSandboxCompare(input: {
  db: PlatformDatabase;
  encryptionKey: EncryptionKeyInput;
  tenantId: string;
  projectId: string;
  body: Record<string, unknown>;
  adapterResolver?: ProjectAdapterResolver;
  llmClient?: LlmClient | null;
  fetchImpl?: typeof fetch;
  now?: Date;
}) {
  const now = input.now ?? new Date();
  const queries = await resolveSandboxQueries(
    input.db,
    input.tenantId,
    input.projectId,
    input.body,
  );
  if (queries.length === 0) {
    return {
      summary: {
        total_queries: 0,
        right_wins: 0,
        left_wins: 0,
        ties: 0,
        avg_overall_delta: 0,
        avg_ttft_delta_ms: 0,
        avg_cost_delta_usd: 0,
      },
      items: [],
    };
  }

  const leftSpec = (input.body.left ?? {}) as SandboxSideSpec;
  const rightSpec = (input.body.right ?? {}) as SandboxSideSpec;
  const [leftCfg, rightCfg] = await Promise.all([
    buildSideConfig(input.db, input.encryptionKey, input.tenantId, input.projectId, leftSpec, now),
    buildSideConfig(input.db, input.encryptionKey, input.tenantId, input.projectId, rightSpec, now),
  ]);
  const [leftLlm, rightLlm] = await Promise.all([
    resolveAiAnswerLlmFromDb(input.db, input.encryptionKey, input.tenantId, {
      providerId: leftSpec.provider_id ?? leftCfg.profile?.model_config?.provider_id ?? null,
      model: leftSpec.model_override ?? leftCfg.profile?.model_config?.model ?? null,
      fallbackClient: input.llmClient,
      fetchImpl: input.fetchImpl,
    }),
    resolveAiAnswerLlmFromDb(input.db, input.encryptionKey, input.tenantId, {
      providerId: rightSpec.provider_id ?? rightCfg.profile?.model_config?.provider_id ?? null,
      model: rightSpec.model_override ?? rightCfg.profile?.model_config?.model ?? null,
      fallbackClient: input.llmClient,
      fetchImpl: input.fetchImpl,
    }),
  ]);
  const leftCallback = createAiAnswerLlmCallback(leftLlm.client);
  const rightCallback = createAiAnswerLlmCallback(rightLlm.client);

  const items = [];
  let rightWins = 0;
  let leftWins = 0;
  let ties = 0;
  let overallDeltaSum = 0;
  let ttftDeltaSum = 0;
  let costDeltaSum = 0;

  for (const query of queries) {
    let serpItems: SearchItem[] = [];
    if (input.adapterResolver) {
      try {
        const resolved = await input.adapterResolver.resolve({
          tenantId: input.tenantId,
          projectId: input.projectId,
        });
        const res = await resolved.adapter.search({ query, top_k: 6 });
        serpItems = (res.items ?? []).map((it, idx) => ({
          item_id: it.item_id,
          title: it.title ?? it.item_id,
          score: typeof it.score === "number" ? it.score : 1 - idx * 0.05,
          rank: typeof it.rank === "number" ? it.rank : idx + 1,
          category: it.category ?? null,
          brand: it.brand ?? null,
          shop_id: it.shop_id ?? null,
          price: typeof it.price === "number" ? it.price : null,
          image_url: it.image_url ?? null,
          attributes: it.attributes ?? {},
          raw: it.raw ?? {},
        }));
      } catch {
        serpItems = [];
      }
    }

    const [leftRes, rightRes] = await Promise.all([
      generateAiAnswer(leftCfg, {
        query,
        serp_items: serpItems,
        ...(leftCallback ? { llmGenerate: leftCallback } : {}),
        ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
      }),
      generateAiAnswer(rightCfg, {
        query,
        serp_items: serpItems,
        ...(rightCallback ? { llmGenerate: rightCallback } : {}),
        ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
      }),
    ]);

    const leftScore = computeFastScorecard(
      query,
      leftRes.answer_text,
      leftRes.citations,
      leftRes.abstained,
      leftRes.invalid_citations,
    );
    const rightScore = computeFastScorecard(
      query,
      rightRes.answer_text,
      rightRes.citations,
      rightRes.abstained,
      rightRes.invalid_citations,
    );

    const overallDelta = Math.round((rightScore.overall - leftScore.overall) * 1000) / 1000;
    const ttftDelta = Math.round((rightRes.ttft_ms - leftRes.ttft_ms) * 10) / 10;
    const costDelta =
      Math.round((rightRes.estimated_cost_usd - leftRes.estimated_cost_usd) * 1_000_000) /
      1_000_000;
    overallDeltaSum += overallDelta;
    ttftDeltaSum += ttftDelta;
    costDeltaSum += costDelta;

    let winner: "left" | "right" | "tie" = "tie";
    if (overallDelta > 0.01) {
      winner = "right";
      rightWins += 1;
    } else if (overallDelta < -0.01) {
      winner = "left";
      leftWins += 1;
    } else {
      ties += 1;
    }

    items.push({
      query,
      winner,
      overall_delta: overallDelta,
      ttft_delta_ms: ttftDelta,
      cost_delta_usd: costDelta,
      text_changed: leftRes.answer_text !== rightRes.answer_text,
      left: {
        label: leftSpec.label ?? leftRes.prompt_version ?? "A",
        ...leftRes,
        scorecard: leftScore,
      },
      right: {
        label: rightSpec.label ?? rightRes.prompt_version ?? "B",
        ...rightRes,
        scorecard: rightScore,
      },
    });
  }

  return {
    summary: {
      total_queries: items.length,
      right_wins: rightWins,
      left_wins: leftWins,
      ties,
      avg_overall_delta: Math.round((overallDeltaSum / items.length) * 1000) / 1000,
      avg_ttft_delta_ms: Math.round((ttftDeltaSum / items.length) * 10) / 10,
      avg_cost_delta_usd:
        Math.round((costDeltaSum / items.length) * 1_000_000) / 1_000_000,
    },
    items,
  };
}
