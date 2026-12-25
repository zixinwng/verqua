/**
 * Dual-track Search AI Answer generator & streamer (AA-01 + AA-02).
 * Built-in multi-source RAG (LLM callback or faithful extractive fallback) +
 * external Verqua AI Answer Protocol v1 service takeover.
 */

import { generateTraceId } from "../runtime.js";
import type { SearchItem } from "../types.js";
import { streamExternalAiAnswer } from "./external.js";
import { applyOutputGuardrails } from "./guardrails.js";
import { assembleMultiSourceContext } from "./knowledge.js";
import { decodeAiAnswerToken } from "./token.js";
import { evaluateAiAnswerTrigger } from "./trigger.js";
import {
  DEFAULT_AI_ANSWER_GUARDRAILS,
  DEFAULT_SYSTEM_PROMPT,
  DEFAULT_USER_TEMPLATE,
  type AiAnswerCitation,
  type AiAnswerGenerateResult,
  type AiAnswerRequest,
  type AiAnswerStreamEvent,
  type DeliveredAiAnswerConfig,
} from "./types.js";

export function renderPromptTemplate(
  template: string,
  vars: {
    query: string;
    serp_context: string;
    external_kb_context: string;
    tool_context: string;
    user_locale: string;
    constraints: string;
  },
): string {
  return template
    .replaceAll("{{query}}", vars.query)
    .replaceAll("{{serp_context}}", vars.serp_context)
    .replaceAll("{{external_kb_context}}", vars.external_kb_context)
    .replaceAll("{{tool_context}}", vars.tool_context)
    .replaceAll("{{user_locale}}", vars.user_locale)
    .replaceAll("{{constraints}}", vars.constraints);
}

/**
 * Deterministic, faithful extractive synthesizer used when no LLM provider is
 * configured or in offline sandbox/CI tests. Strictly cites real `[1]..[k]`
 * evidence chunks without hallucinating ungrounded claims.
 */
export function buildExtractiveGroundedAnswer(
  query: string,
  citations: AiAnswerCitation[],
  locale = "zh-CN",
): string {
  if (citations.length === 0) return "[ABSTAIN]";
  const isEn = locale.toLowerCase().startsWith("en");
  const lines: string[] = [];
  if (isEn) {
    lines.push(`Based on ${Math.min(citations.length, 3)} retrieved source(s) for "${query}":`);
  } else {
    lines.push(`针对「${query}」，综合以下 ${Math.min(citations.length, 3)} 条多源证据给出要点：`);
  }
  for (const c of citations.slice(0, 3)) {
    const label =
      c.source_type === "external_kb"
        ? isEn
          ? "KB"
          : "知识库"
        : c.source_type === "tool"
          ? isEn
            ? "Policy"
            : "政策"
          : isEn
            ? "SERP"
            : "商品";
    lines.push(`- ${label}「${c.title}」：${c.snippet} [${c.index}]`);
  }
  return lines.join("\n");
}

function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 2.5));
}

function estimateCostUsd(tokens: number): number {
  return Math.round(tokens * 0.000002 * 1_000_000) / 1_000_000;
}

function chunkTextForStreaming(text: string, size = 18): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += size) {
    chunks.push(text.slice(i, i + size));
  }
  return chunks.length > 0 ? chunks : [];
}

function resolveRequestInputs(request: AiAnswerRequest, nowMs: number) {
  const tokenPayload = request.answer_token
    ? decodeAiAnswerToken(request.answer_token, { nowMs })
    : null;
  const query = (request.query ?? tokenPayload?.query ?? "").trim();
  const traceId = request.trace_id ?? tokenPayload?.trace_id ?? generateTraceId(nowMs);
  const serpItems: SearchItem[] =
    request.serp_items && request.serp_items.length > 0
      ? request.serp_items
      : (tokenPayload?.serp_items_compact ?? []).map((item, idx) => ({
          item_id: item.item_id,
          title: item.title,
          score: item.score,
          rank: idx + 1,
          category: item.category,
          brand: item.brand,
          shop_id: null,
          price: item.price,
          image_url: null,
          attributes: item.attributes ?? {},
          raw: {},
        }));
  return {
    tokenPayload,
    query,
    traceId,
    serpItems,
    profileSlug: request.profile_slug ?? tokenPayload?.profile_slug ?? null,
    promptVersion: request.prompt_version ?? tokenPayload?.prompt_version ?? null,
  };
}

export async function* streamAiAnswer(
  config: DeliveredAiAnswerConfig | null | undefined,
  request: AiAnswerRequest,
): AsyncGenerator<AiAnswerStreamEvent, void, void> {
  const now = request.now ?? Date.now;
  const startedAt = now();
  const resolved = resolveRequestInputs(request, startedAt);
  const fetchImpl = request.fetchImpl ?? globalThis.fetch;

  if (!config || !config.enabled || !config.profile || !config.profile.enabled) {
    yield { type: "abstain", reason: "disabled" };
    yield {
      type: "done",
      abstained: true,
      abstain_reason: "disabled",
      ttft_ms: 0,
      total_ms: Math.max(0, now() - startedAt),
      token_count: 0,
      estimated_cost_usd: 0,
      citations_count: 0,
      sources_used: [],
    };
    return;
  }

  const profile = config.profile;
  const guardrails = {
    ...DEFAULT_AI_ANSWER_GUARDRAILS,
    ...(profile.guardrails ?? {}),
  };

  if (!resolved.query) {
    yield { type: "abstain", reason: "missing_query" };
    yield {
      type: "done",
      abstained: true,
      abstain_reason: "missing_query",
      ttft_ms: 0,
      total_ms: Math.max(0, now() - startedAt),
      token_count: 0,
      estimated_cost_usd: 0,
      citations_count: 0,
      sources_used: [],
    };
    return;
  }

  // Re-evaluate trigger if caller did not come through a pre-issued ticket
  const trigger = resolved.tokenPayload
    ? {
        eligible: true,
        trigger_reason: resolved.tokenPayload.trigger_reason,
        intent: undefined,
      }
    : evaluateAiAnswerTrigger({
        query: resolved.query,
        policy: profile.trigger_policy,
        enabled: profile.enabled,
        profileSlug: profile.slug,
        promptVersion: resolved.promptVersion ?? profile.active_version ?? null,
        usageToday: config.usage_today,
        nowMs: startedAt,
        skipQpsCheck: true,
      });

  if (!trigger.eligible) {
    yield { type: "abstain", reason: trigger.trigger_reason };
    yield {
      type: "done",
      abstained: true,
      abstain_reason: trigger.trigger_reason,
      ttft_ms: 0,
      total_ms: Math.max(0, now() - startedAt),
      token_count: 0,
      estimated_cost_usd: 0,
      citations_count: 0,
      sources_used: [],
    };
    return;
  }

  yield {
    type: "meta",
    trace_id: resolved.traceId,
    profile_slug: profile.slug,
    prompt_version: resolved.promptVersion ?? profile.active_version ?? null,
    mode: profile.mode,
    trigger_reason: trigger.trigger_reason,
    ...(trigger.intent ? { intent: trigger.intent } : {}),
  };

  // Multi-source retrieval (SERP + External KB + Structured Tool sources)
  const context = await assembleMultiSourceContext({
    query: resolved.query,
    serpItems: resolved.serpItems,
    sources: config.knowledge_sources ?? [],
    strategy: profile.context_strategy,
    maxContextChars: guardrails.max_context_chars,
    fetchImpl,
  });

  if (guardrails.abstain_on_insufficient_evidence && context.citations.length === 0) {
    yield { type: "abstain", reason: "insufficient_evidence" };
    yield {
      type: "done",
      abstained: true,
      abstain_reason: "insufficient_evidence",
      ttft_ms: 0,
      total_ms: Math.max(0, now() - startedAt),
      token_count: 0,
      estimated_cost_usd: 0,
      citations_count: 0,
      sources_used: context.sourcesUsed,
    };
    return;
  }

  let citations = context.citations;
  let fullText = "";
  let ttftMs = 0;
  let externalTokens = 0;
  let externalCost = 0;

  if (profile.mode === "external_service" && profile.external_endpoint_url) {
    let abortedReason: string | null = null;
    for await (const ev of streamExternalAiAnswer({
      endpointUrl: profile.external_endpoint_url,
      protocol: profile.external_protocol,
      authHeader: profile.external_auth_header,
      query: resolved.query,
      traceId: resolved.traceId,
      citations,
      locale: request.user_context?.locale ?? "zh-CN",
      timeoutMs: guardrails.total_timeout_ms,
      fetchImpl,
    })) {
      if (ev.kind === "abstain") {
        abortedReason = ev.reason;
        break;
      }
      if (ev.kind === "error") {
        abortedReason = ev.code;
        break;
      }
      if (ev.kind === "citations") {
        citations = ev.citations;
        continue;
      }
      if (ev.kind === "delta") {
        if (ttftMs === 0) ttftMs = Math.max(1, now() - startedAt);
        fullText += ev.text;
      }
    }
    if (abortedReason) {
      yield { type: "abstain", reason: abortedReason };
      yield {
        type: "done",
        abstained: true,
        abstain_reason: abortedReason,
        ttft_ms: ttftMs,
        total_ms: Math.max(0, now() - startedAt),
        token_count: 0,
        estimated_cost_usd: 0,
        citations_count: 0,
        sources_used: context.sourcesUsed,
      };
      return;
    }
  } else {
    const systemPrompt = profile.system_prompt?.trim() || DEFAULT_SYSTEM_PROMPT;
    const userTemplate = profile.user_template?.trim() || DEFAULT_USER_TEMPLATE;
    const userPrompt = renderPromptTemplate(userTemplate, {
      query: resolved.query,
      serp_context: context.serpContextText,
      external_kb_context: context.externalKbContextText,
      tool_context: context.toolContextText,
      user_locale: request.user_context?.locale ?? "zh-CN",
      constraints: "严格基于证据并标注编号引文 [1][2]；证据不足时返回 [ABSTAIN]。",
    });

    if (request.llmGenerate) {
      try {
        const llmOut = await Promise.race([
          request.llmGenerate({
            systemPrompt,
            userPrompt,
            temperature: profile.model_config?.temperature ?? 0.2,
            maxTokens: profile.model_config?.max_tokens ?? 512,
            model: profile.model_config?.model ?? null,
          }),
          new Promise<never>((_, reject) => {
            const timer = setTimeout(
              () => reject(new Error("ttft_timeout")),
              guardrails.ttft_timeout_ms,
            );
            (timer as unknown as { unref?: () => void }).unref?.();
          }),
        ]);
        ttftMs = Math.max(1, now() - startedAt);
        fullText = llmOut.text;
        externalTokens = llmOut.tokens ?? 0;
        externalCost = llmOut.costUsd ?? 0;
      } catch (err) {
        const reason =
          err instanceof Error && err.message === "ttft_timeout"
            ? "ttft_timeout"
            : "llm_generation_failed";
        yield { type: "abstain", reason };
        yield {
          type: "done",
          abstained: true,
          abstain_reason: reason,
          ttft_ms: 0,
          total_ms: Math.max(0, now() - startedAt),
          token_count: 0,
          estimated_cost_usd: 0,
          citations_count: 0,
          sources_used: context.sourcesUsed,
        };
        return;
      }
    } else {
      fullText = buildExtractiveGroundedAnswer(
        resolved.query,
        citations,
        request.user_context?.locale ?? "zh-CN",
      );
      ttftMs = Math.max(1, now() - startedAt);
    }
  }

  const guard = applyOutputGuardrails({
    text: fullText,
    citations,
    guardrails,
    evidenceCount: citations.length,
  });

  if (guard.abstained) {
    yield { type: "abstain", reason: guard.abstainReason ?? "abstained" };
    yield {
      type: "done",
      abstained: true,
      abstain_reason: guard.abstainReason,
      ttft_ms: ttftMs,
      total_ms: Math.max(0, now() - startedAt),
      token_count: externalTokens || estimateTokens(fullText),
      estimated_cost_usd: externalCost || estimateCostUsd(estimateTokens(fullText)),
      citations_count: 0,
      sources_used: context.sourcesUsed,
    };
    return;
  }

  for (const chunk of chunkTextForStreaming(guard.sanitizedText)) {
    yield { type: "delta", text: chunk };
  }
  yield { type: "citations", citations };
  const tokenCount = externalTokens || estimateTokens(guard.sanitizedText);
  const costUsd = externalCost || estimateCostUsd(tokenCount);
  yield {
    type: "done",
    abstained: false,
    abstain_reason: null,
    ttft_ms: ttftMs,
    total_ms: Math.max(0, now() - startedAt),
    token_count: tokenCount,
    estimated_cost_usd: costUsd,
    invalid_citations: guard.invalidCitations,
    citations_count: citations.length,
    sources_used: context.sourcesUsed,
  };
}

export async function generateAiAnswer(
  config: DeliveredAiAnswerConfig | null | undefined,
  request: AiAnswerRequest,
): Promise<AiAnswerGenerateResult> {
  let eligible = false;
  let triggerReason = "disabled";
  let intent: AiAnswerGenerateResult["intent"];
  let abstained = false;
  let abstainReason: string | null = null;
  let answerText = "";
  let citations: AiAnswerCitation[] = [];
  let invalidCitations: number[] = [];
  let sourcesUsed: string[] = [];
  let mode: AiAnswerGenerateResult["mode"] = config?.profile?.mode ?? "builtin_rag";
  let profileSlug: string | null = config?.profile?.slug ?? null;
  let promptVersion: string | null = config?.profile?.active_version ?? null;
  let ttftMs = 0;
  let totalMs = 0;
  let tokenCount = 0;
  let estimatedCostUsd = 0;
  const warnings: string[] = [];

  for await (const ev of streamAiAnswer(config, request)) {
    switch (ev.type) {
      case "meta":
        eligible = true;
        triggerReason = ev.trigger_reason;
        intent = ev.intent;
        mode = ev.mode;
        profileSlug = ev.profile_slug;
        promptVersion = ev.prompt_version;
        break;
      case "delta":
        answerText += ev.text;
        break;
      case "citations":
        citations = ev.citations;
        break;
      case "abstain":
        abstained = true;
        abstainReason = ev.reason;
        if (!eligible) triggerReason = ev.reason;
        break;
      case "done":
        abstained = ev.abstained;
        abstainReason = ev.abstain_reason ?? abstainReason;
        ttftMs = ev.ttft_ms;
        totalMs = ev.total_ms;
        tokenCount = ev.token_count;
        estimatedCostUsd = ev.estimated_cost_usd;
        invalidCitations = ev.invalid_citations ?? [];
        sourcesUsed = ev.sources_used;
        break;
      case "error":
        warnings.push(`${ev.code}:${ev.message}`);
        break;
    }
  }

  return {
    eligible,
    trigger_reason: triggerReason,
    ...(intent ? { intent } : {}),
    abstained,
    abstain_reason: abstainReason,
    answer_text: answerText,
    citations,
    invalid_citations: invalidCitations,
    sources_used: sourcesUsed,
    mode,
    profile_slug: profileSlug,
    prompt_version: promptVersion,
    ttft_ms: ttftMs,
    total_ms: totalMs,
    token_count: tokenCount,
    estimated_cost_usd: estimatedCostUsd,
    warnings,
  };
}
