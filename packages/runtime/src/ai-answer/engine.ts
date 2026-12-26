/**
 * Dual-track Search AI Answer generator & true incremental streamer (AA-01 + AA-02).
 * Built-in multi-source RAG (streaming LLM callback, structured LLM callback, or
 * faithful extractive fallback) + external Verqua AI Answer Protocol v1 SSE/JSON.
 */

import { generateTraceId } from "../runtime.js";
import type { SearchItem } from "../types.js";
import { streamExternalAiAnswer } from "./external.js";
import { applyOutputGuardrails } from "./guardrails.js";
import { assembleMultiSourceContext } from "./knowledge.js";
import { decodeAiAnswerToken } from "./token.js";
import { classifyQueryIntentAsync, evaluateAiAnswerTrigger } from "./trigger.js";
import {
  DEFAULT_AI_ANSWER_GUARDRAILS,
  DEFAULT_SYSTEM_PROMPT,
  DEFAULT_USER_TEMPLATE,
  type AiAnswerCitation,
  type AiAnswerGenerateResult,
  type AiAnswerRequest,
  type AiAnswerStreamEvent,
  type DeliveredAiAnswerConfig,
  type DeliveredAiAnswerProfile,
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

function findBlockedTerm(text: string, terms: string[]): string | null {
  const lower = text.toLowerCase();
  for (const term of terms) {
    const t = term.trim();
    if (t && lower.includes(t.toLowerCase())) return t;
  }
  return null;
}

function findInvalidCitations(text: string, maxIndex: number): number[] {
  const seen = new Set<number>();
  const invalid: number[] = [];
  for (const match of text.matchAll(/\[(\d+)\]/gu)) {
    const idx = Number(match[1]);
    if (!Number.isInteger(idx) || idx < 1 || idx > maxIndex) {
      if (!seen.has(idx)) {
        seen.add(idx);
        invalid.push(idx);
      }
    }
  }
  return invalid;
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

function applyVersionSnapshot(
  profile: DeliveredAiAnswerProfile,
  config: DeliveredAiAnswerConfig,
  requestedVersion: string | null,
): DeliveredAiAnswerProfile {
  if (!requestedVersion || !config.versions) return profile;
  const snap = config.versions[requestedVersion];
  if (!snap) return profile;
  return {
    ...profile,
    active_version: snap.version,
    system_prompt: snap.system_prompt,
    user_template: snap.user_template,
    context_strategy: snap.context_strategy ?? profile.context_strategy,
    model_config: snap.model_config ?? profile.model_config,
    trigger_policy: snap.trigger_policy
      ? { ...profile.trigger_policy, ...snap.trigger_policy }
      : profile.trigger_policy,
    guardrails: snap.guardrails
      ? { ...profile.guardrails, ...snap.guardrails }
      : profile.guardrails,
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

  const profile = applyVersionSnapshot(config.profile, config, resolved.promptVersion);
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

  // Re-evaluate trigger (with optional external intent classifier) when not using a pre-issued ticket
  let trigger: { eligible: boolean; trigger_reason: string; intent?: AiAnswerGenerateResult["intent"] };
  if (resolved.tokenPayload) {
    trigger = {
      eligible: true,
      trigger_reason: resolved.tokenPayload.trigger_reason,
    };
  } else {
    const policy = profile.trigger_policy;
    const extIntent = policy?.intent_classifier_url
      ? await classifyQueryIntentAsync(resolved.query, policy, fetchImpl)
      : null;
    const baseTrigger = evaluateAiAnswerTrigger({
      query: resolved.query,
      policy:
        extIntent && extIntent.source === "external"
          ? {
              ...policy,
              allowed_intents:
                extIntent.intent && !extIntent.isSkuOrNav
                  ? policy?.allowed_intents
                  : [],
            }
          : policy,
      enabled: profile.enabled,
      profileSlug: profile.slug,
      promptVersion: profile.active_version ?? null,
      usageToday: config.usage_today,
      nowMs: startedAt,
      skipQpsCheck: true,
    });
    if (extIntent && extIntent.source === "external") {
      const allowedSet = new Set(policy?.allowed_intents ?? ["informational", "comparison", "troubleshooting"]);
      const allowlisted = (policy?.allowlist_terms ?? []).some((term) => {
        const t = term.trim().toLowerCase();
        return Boolean(t && resolved.query.toLowerCase().includes(t));
      });
      if (!allowlisted && (extIntent.isSkuOrNav || !allowedSet.has(extIntent.intent))) {
        trigger = {
          eligible: false,
          trigger_reason: extIntent.isSkuOrNav
            ? "intent:sku_or_navigational"
            : `intent_filtered:${extIntent.intent}`,
          intent: extIntent.intent,
        };
      } else {
        trigger = {
          eligible: baseTrigger.eligible,
          trigger_reason: baseTrigger.eligible ? `external_intent:${extIntent.intent}` : baseTrigger.trigger_reason,
          intent: extIntent.intent,
        };
      }
    } else {
      trigger = baseTrigger;
    }
  }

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
    prompt_version: profile.active_version ?? resolved.promptVersion ?? null,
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

  // True incremental streaming path for external Verqua AI Answer Protocol v1
  if (profile.mode === "external_service" && profile.external_endpoint_url) {
    const abortCtrl = new AbortController();
    let abortedReason: string | null = null;
    let emittedCitations = false;
    try {
      for await (const ev of streamExternalAiAnswer({
        endpointUrl: profile.external_endpoint_url,
        protocol: profile.external_protocol,
        authHeader: profile.external_auth_header,
        query: resolved.query,
        traceId: resolved.traceId,
        citations,
        locale: request.user_context?.locale ?? "zh-CN",
        timeoutMs: guardrails.total_timeout_ms,
        ttftTimeoutMs: guardrails.ttft_timeout_ms,
        signal: abortCtrl.signal,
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
          yield { type: "citations", citations };
          emittedCitations = true;
          continue;
        }
        if (ev.kind === "delta") {
          if (ttftMs === 0) ttftMs = Math.max(1, now() - startedAt);
          fullText += ev.text;
          const blockedTerm = findBlockedTerm(fullText, guardrails.blocked_output_terms);
          if (blockedTerm) {
            abortedReason = `blocked_output_term:${blockedTerm}`;
            abortCtrl.abort();
            break;
          }
          if (fullText.trim().toLowerCase().includes("[abstain]")) {
            abortedReason = "model_abstained";
            abortCtrl.abort();
            break;
          }
          yield { type: "delta", text: ev.text };
        }
      }
    } catch {
      abortedReason = abortedReason ?? "external_stream_failed";
    }

    if (abortedReason) {
      yield { type: "abstain", reason: abortedReason };
      yield {
        type: "done",
        abstained: true,
        abstain_reason: abortedReason,
        ttft_ms: ttftMs,
        total_ms: Math.max(0, now() - startedAt),
        token_count: estimateTokens(fullText),
        estimated_cost_usd: estimateCostUsd(estimateTokens(fullText)),
        citations_count: 0,
        sources_used: context.sourcesUsed,
      };
      return;
    }

    if (!emittedCitations && citations.length > 0) {
      yield { type: "citations", citations };
    }
    const invalidCitations = guardrails.verify_citations
      ? findInvalidCitations(fullText, citations.length)
      : [];
    const tokenCount = estimateTokens(fullText);
    yield {
      type: "done",
      abstained: false,
      abstain_reason: null,
      ttft_ms: ttftMs,
      total_ms: Math.max(0, now() - startedAt),
      token_count: tokenCount,
      estimated_cost_usd: estimateCostUsd(tokenCount),
      invalid_citations: invalidCitations,
      citations_count: citations.length,
      sources_used: context.sourcesUsed,
    };
    return;
  }

  // Built-in multi-source RAG track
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

  // Prefer true incremental LLM stream when provided
  if (request.llmStream) {
    const abortCtrl = new AbortController();
    let ttftTimer: ReturnType<typeof setTimeout> | null = setTimeout(
      () => abortCtrl.abort(new Error("ttft_timeout")),
      guardrails.ttft_timeout_ms,
    );
    (ttftTimer as unknown as { unref?: () => void }).unref?.();
    const clearTtft = () => {
      if (ttftTimer) {
        clearTimeout(ttftTimer);
        ttftTimer = null;
      }
    };
    let abortedReason: string | null = null;
    try {
      const iter = request.llmStream({
        systemPrompt,
        userPrompt,
        temperature: profile.model_config?.temperature ?? 0.2,
        maxTokens: profile.model_config?.max_tokens ?? 512,
        model: profile.model_config?.model ?? null,
        signal: abortCtrl.signal,
      });
      while (true) {
        const nextPromise = iter.next();
        const result =
          ttftMs === 0
            ? await Promise.race([
                nextPromise,
                new Promise<never>((_, reject) => {
                  abortCtrl.signal.addEventListener(
                    "abort",
                    () => reject(new Error("ttft_timeout")),
                    { once: true },
                  );
                }),
              ])
            : await nextPromise;
        if (result.done) {
          if (result.value) {
            externalTokens = result.value.tokens ?? 0;
            externalCost = result.value.costUsd ?? 0;
          }
          break;
        }
        const delta = result.value;
        if (!delta) continue;
        if (ttftMs === 0) {
          ttftMs = Math.max(1, now() - startedAt);
          clearTtft();
        }
        fullText += delta;
        const blockedTerm = findBlockedTerm(fullText, guardrails.blocked_output_terms);
        if (blockedTerm) {
          abortedReason = `blocked_output_term:${blockedTerm}`;
          abortCtrl.abort();
          break;
        }
        if (fullText.trim().toLowerCase().includes("[abstain]")) {
          abortedReason = "model_abstained";
          abortCtrl.abort();
          break;
        }
        yield { type: "delta", text: delta };
      }
    } catch (err) {
      abortedReason =
        err instanceof Error && err.message === "ttft_timeout"
          ? "ttft_timeout"
          : "llm_generation_failed";
    } finally {
      clearTtft();
    }

    if (abortedReason || !fullText.trim()) {
      const reason = abortedReason ?? "empty_output";
      yield { type: "abstain", reason };
      yield {
        type: "done",
        abstained: true,
        abstain_reason: reason,
        ttft_ms: ttftMs,
        total_ms: Math.max(0, now() - startedAt),
        token_count: externalTokens || estimateTokens(fullText),
        estimated_cost_usd: externalCost || estimateCostUsd(estimateTokens(fullText)),
        citations_count: 0,
        sources_used: context.sourcesUsed,
      };
      return;
    }

    yield { type: "citations", citations };
    const invalidCitations = guardrails.verify_citations
      ? findInvalidCitations(fullText, citations.length)
      : [];
    const tokenCount = externalTokens || estimateTokens(fullText);
    const costUsd = externalCost || estimateCostUsd(tokenCount);
    yield {
      type: "done",
      abstained: false,
      abstain_reason: null,
      ttft_ms: ttftMs,
      total_ms: Math.max(0, now() - startedAt),
      token_count: tokenCount,
      estimated_cost_usd: costUsd,
      invalid_citations: invalidCitations,
      citations_count: citations.length,
      sources_used: context.sourcesUsed,
    };
    return;
  }

  // Non-streaming callback or extractive fallback
  if (request.llmGenerate) {
    try {
      const abortCtrl = new AbortController();
      const llmOut = await Promise.race([
        request.llmGenerate({
          systemPrompt,
          userPrompt,
          temperature: profile.model_config?.temperature ?? 0.2,
          maxTokens: profile.model_config?.max_tokens ?? 512,
          model: profile.model_config?.model ?? null,
          signal: abortCtrl.signal,
        }),
        new Promise<never>((_, reject) => {
          const timer = setTimeout(() => {
            abortCtrl.abort(new Error("ttft_timeout"));
            reject(new Error("ttft_timeout"));
          }, guardrails.ttft_timeout_ms);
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
