/**
 * Millisecond-level trigger policy evaluator (AA-01).
 * Pure TS, zero Node dependencies.
 */

import { bucketFor } from "../bucketing.js";
import { queryHash } from "../query-hash.js";
import type { SearchItem } from "../types.js";
import {
  DEFAULT_TRIGGER_POLICY,
  type AiAnswerIntent,
  type AiAnswerTicket,
  type TriggerPolicyConfig,
} from "./types.js";

const SKU_PATTERN = /^[a-z]{0,6}\d{4,}[-a-z0-9]*$/iu;
const NAV_PATTERN = /^(官网|首页|登录|注册|下载|official|login|signin|homepage)$/iu;
const COMPARISON_PATTERN = /(对比|区别|哪个好|还是|差异|\bvs\b|compare|difference|versus)/iu;
const TROUBLESHOOTING_PATTERN =
  /(怎么办|故障|打不开|连不上|没声音|报错|异常|排查|维修|退货|退款|保修|售后|配对失败|troubleshoot|error|broken|fix|warranty|return|refund|not working)/iu;
const INFO_PATTERN =
  /(怎么|如何|为什么|什么|哪些|推荐|适合|攻略|指南|教程|评测|讲究|区别|作用|原理|\bhow\b|\bwhy\b|\bwhat\b|\bbest\b|\bguide\b|recommend|tips)/iu;
const TRANSACTIONAL_PATTERN = /(购买|下单|多少钱|价格|便宜|优惠券|现货|包邮|\bbuy\b|\bprice\b|\bdeal\b|discount)/iu;

export function classifyQueryIntent(
  query: string,
  extraQuestionPatterns: string[] = [],
): { intent: AiAnswerIntent; confidence: number; isSkuOrNav: boolean } {
  const trimmed = query.trim();
  const lower = trimmed.toLowerCase();

  if (!trimmed) {
    return { intent: "navigational", confidence: 1, isSkuOrNav: true };
  }
  if (SKU_PATTERN.test(trimmed) || NAV_PATTERN.test(trimmed)) {
    return { intent: "navigational", confidence: 0.95, isSkuOrNav: true };
  }
  if (COMPARISON_PATTERN.test(trimmed)) {
    return { intent: "comparison", confidence: 0.9, isSkuOrNav: false };
  }
  if (TROUBLESHOOTING_PATTERN.test(trimmed)) {
    return { intent: "troubleshooting", confidence: 0.9, isSkuOrNav: false };
  }
  if (
    INFO_PATTERN.test(trimmed) ||
    extraQuestionPatterns.some((pat) => pat && lower.includes(pat.toLowerCase()))
  ) {
    return { intent: "informational", confidence: 0.85, isSkuOrNav: false };
  }
  if (TRANSACTIONAL_PATTERN.test(trimmed)) {
    return { intent: "transactional", confidence: 0.8, isSkuOrNav: false };
  }
  if (trimmed.length >= 10) {
    return { intent: "informational", confidence: 0.6, isSkuOrNav: false };
  }
  return { intent: "transactional", confidence: 0.65, isSkuOrNav: false };
}

export interface QpsWindowState {
  windowStartMs: number;
  count: number;
}

const globalQpsState = new Map<string, QpsWindowState>();

export function resetAiAnswerQpsState(): void {
  globalQpsState.clear();
}

function checkQpsLimit(key: string, maxQps: number, nowMs: number): boolean {
  if (maxQps <= 0) return false;
  const current = globalQpsState.get(key);
  if (!current || nowMs - current.windowStartMs >= 1000) {
    globalQpsState.set(key, { windowStartMs: nowMs, count: 1 });
    return true;
  }
  if (current.count >= maxQps) return false;
  current.count += 1;
  return true;
}

export interface EvaluateTriggerInput {
  query: string;
  policy?: TriggerPolicyConfig;
  enabled?: boolean;
  serpItems?: SearchItem[];
  externalEvidenceCount?: number;
  profileSlug?: string;
  promptVersion?: string | null;
  experimentVariant?: string | null;
  routingKey?: string;
  usageToday?: { tokens_used: number; cost_usd: number };
  qpsScopeKey?: string;
  nowMs?: number;
  skipQpsCheck?: boolean;
}

export function evaluateAiAnswerTrigger(input: EvaluateTriggerInput): AiAnswerTicket {
  const nowMs = input.nowMs ?? Date.now();
  const policy = {
    ...DEFAULT_TRIGGER_POLICY,
    ...(input.policy ?? {}),
  };

  if (input.enabled === false || policy.enabled === false) {
    return {
      eligible: false,
      trigger_reason: "disabled",
      ...(input.profileSlug ? { profile_slug: input.profileSlug } : {}),
    };
  }

  const trimmed = input.query.trim();
  const lower = trimmed.toLowerCase();

  // 1. Query length bounds
  if (trimmed.length < policy.min_query_chars) {
    return {
      eligible: false,
      trigger_reason: "query_too_short",
      intent: "navigational",
      confidence: 1,
    };
  }
  if (trimmed.length > policy.max_query_chars) {
    return {
      eligible: false,
      trigger_reason: "query_too_long",
    };
  }

  // 2. Blocklist terms
  for (const term of policy.blocklist_terms) {
    const t = term.trim().toLowerCase();
    if (t && lower.includes(t)) {
      return {
        eligible: false,
        trigger_reason: `blocklist:${term.trim()}`,
        intent: "navigational",
        confidence: 1,
      };
    }
  }

  // 3. Budget circuit breaker (fail-open)
  if (input.usageToday) {
    if (
      policy.daily_token_budget > 0 &&
      input.usageToday.tokens_used >= policy.daily_token_budget
    ) {
      return {
        eligible: false,
        trigger_reason: "budget_tokens_exceeded",
      };
    }
    if (
      policy.daily_cost_budget_usd > 0 &&
      input.usageToday.cost_usd >= policy.daily_cost_budget_usd
    ) {
      return {
        eligible: false,
        trigger_reason: "budget_cost_exceeded",
      };
    }
  }

  // 4. QPS limiter (fail-open)
  if (!input.skipQpsCheck && input.qpsScopeKey) {
    if (!checkQpsLimit(input.qpsScopeKey, policy.max_qps, nowMs)) {
      return {
        eligible: false,
        trigger_reason: "qps_limit_exceeded",
      };
    }
  }

  // 5. Intent classification
  const classified = classifyQueryIntent(trimmed, policy.question_patterns);

  // 6. Allowlist override (still respects evidence gate below)
  const allowlisted = policy.allowlist_terms.some((term) => {
    const t = term.trim().toLowerCase();
    return Boolean(t && lower.includes(t));
  });

  if (!allowlisted) {
    if (classified.isSkuOrNav) {
      return {
        eligible: false,
        trigger_reason: "intent:sku_or_navigational",
        intent: classified.intent,
        confidence: classified.confidence,
      };
    }
    const allowedSet = new Set(policy.allowed_intents);
    if (!allowedSet.has(classified.intent)) {
      return {
        eligible: false,
        trigger_reason: `intent_filtered:${classified.intent}`,
        intent: classified.intent,
        confidence: classified.confidence,
      };
    }
  }

  // 7. Evidence sufficiency check (only if caller supplied SERP/external counts)
  if (input.serpItems !== undefined || input.externalEvidenceCount !== undefined) {
    const serp = input.serpItems ?? [];
    const maxScore = serp.reduce((acc, item) => Math.max(acc, item.score ?? 0), 0);
    const qualifiedSerp =
      policy.min_evidence_score > 0
        ? serp.filter((item) => (item.score ?? 0) >= policy.min_evidence_score).length
        : serp.length;
    const totalEvidence = qualifiedSerp + (input.externalEvidenceCount ?? 0);
    if (totalEvidence < policy.min_evidence_count) {
      return {
        eligible: false,
        trigger_reason: "insufficient_evidence",
        intent: classified.intent,
        confidence: classified.confidence,
      };
    }
    if (
      policy.min_evidence_score > 0 &&
      (input.externalEvidenceCount ?? 0) === 0 &&
      serp.length > 0 &&
      maxScore < policy.min_evidence_score
    ) {
      return {
        eligible: false,
        trigger_reason: "low_evidence_score",
        intent: classified.intent,
        confidence: classified.confidence,
      };
    }
  }

  // 8. Deterministic rollout bucket
  const rolloutPct = Math.max(0, Math.min(100, policy.rollout_pct));
  if (rolloutPct <= 0) {
    return {
      eligible: false,
      trigger_reason: "rollout_zero",
      intent: classified.intent,
      confidence: classified.confidence,
    };
  }
  if (rolloutPct < 100) {
    const unit = input.routingKey ?? queryHash(trimmed);
    const bucket = bucketFor(unit, input.profileSlug ?? "ai-answer", "rollout");
    if (bucket >= rolloutPct * 100) {
      return {
        eligible: false,
        trigger_reason: "rollout_holdback",
        intent: classified.intent,
        confidence: classified.confidence,
      };
    }
  }

  return {
    eligible: true,
    trigger_reason: allowlisted ? "allowlist" : `intent:${classified.intent}`,
    ...(input.profileSlug ? { profile_slug: input.profileSlug } : {}),
    ...(input.promptVersion !== undefined ? { prompt_version: input.promptVersion } : {}),
    ...(input.experimentVariant !== undefined
      ? { experiment_variant: input.experimentVariant }
      : {}),
    intent: classified.intent,
    confidence: classified.confidence,
  };
}

const VALID_INTENTS = new Set<AiAnswerIntent>([
  "informational",
  "comparison",
  "troubleshooting",
  "navigational",
  "transactional",
]);

/**
 * Optional external intent classifier hook (AA-01).
 * Fail-open: falls back to deterministic `classifyQueryIntent()` on error/timeout.
 */
export async function classifyQueryIntentAsync(
  query: string,
  policy?: TriggerPolicyConfig,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ intent: AiAnswerIntent; confidence: number; isSkuOrNav: boolean; source: "external" | "builtin" }> {
  const url = policy?.intent_classifier_url?.trim();
  if (!url) {
    return { ...classifyQueryIntent(query, policy?.question_patterns), source: "builtin" };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 150);
  (timer as unknown as { unref?: () => void }).unref?.();
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ query }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`http_${res.status}`);
    const payload = (await res.json()) as {
      intent?: string;
      confidence?: number;
      is_sku_or_nav?: boolean;
    };
    if (typeof payload.intent === "string" && VALID_INTENTS.has(payload.intent as AiAnswerIntent)) {
      return {
        intent: payload.intent as AiAnswerIntent,
        confidence:
          typeof payload.confidence === "number" && Number.isFinite(payload.confidence)
            ? Math.max(0, Math.min(1, payload.confidence))
            : 0.85,
        isSkuOrNav:
          typeof payload.is_sku_or_nav === "boolean"
            ? payload.is_sku_or_nav
            : payload.intent === "navigational",
        source: "external",
      };
    }
  } catch {
    // fail-open to deterministic classifier
  } finally {
    clearTimeout(timer);
  }
  return { ...classifyQueryIntent(query, policy?.question_patterns), source: "builtin" };
}
