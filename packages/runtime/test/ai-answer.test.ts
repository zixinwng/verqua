import { beforeEach, describe, expect, it } from "vitest";
import {
  applyOutputGuardrails,
  assembleMultiSourceContext,
  classifyQueryIntent,
  decodeAiAnswerToken,
  encodeAiAnswerToken,
  evaluateAiAnswerTrigger,
  generateAiAnswer,
  resetAiAnswerQpsState,
  streamAiAnswer,
  type DeliveredAiAnswerConfig,
  type SearchItem,
} from "../src/index.js";

const SAMPLE_SERP: SearchItem[] = [
  {
    item_id: "sku_1001",
    title: "Sony WH-1000XM5 无线降噪耳机",
    score: 0.92,
    rank: 1,
    category: "耳机",
    brand: "Sony",
    shop_id: "shop_1",
    price: 2499,
    image_url: null,
    attributes: { battery: "30h", weight: "250g" },
    raw: {},
  },
  {
    item_id: "sku_1002",
    title: "Bose QC Ultra 头戴式降噪耳机",
    score: 0.88,
    rank: 2,
    category: "耳机",
    brand: "Bose",
    shop_id: "shop_2",
    price: 2799,
    image_url: null,
    attributes: { battery: "24h", weight: "253g" },
    raw: {},
  },
];

describe("Search AI Answer runtime core (AA-01 & AA-02)", () => {
  beforeEach(() => {
    resetAiAnswerQpsState();
  });

  it("classifies query intent accurately across CN and EN patterns", () => {
    expect(classifyQueryIntent("XM5 对比 QC Ultra").intent).toBe("comparison");
    expect(classifyQueryIntent("降噪耳机连不上蓝牙怎么办").intent).toBe("troubleshooting");
    expect(classifyQueryIntent("how to choose noise cancelling headphones").intent).toBe(
      "informational",
    );
    expect(classifyQueryIntent("12345678").isSkuOrNav).toBe(true);
    expect(classifyQueryIntent("官网").isSkuOrNav).toBe(true);
  });

  it("enforces trigger policy blocklist, allowlist, rollout, QPS and budget gates", () => {
    expect(
      evaluateAiAnswerTrigger({ query: "降噪耳机怎么选", enabled: false }).eligible,
    ).toBe(false);

    expect(
      evaluateAiAnswerTrigger({
        query: "违禁词怎么买",
        policy: { blocklist_terms: ["违禁词"] },
      }),
    ).toMatchObject({ eligible: false, trigger_reason: "blocklist:违禁词" });

    expect(
      evaluateAiAnswerTrigger({
        query: "XM5",
        policy: { allowlist_terms: ["xm5"] },
      }),
    ).toMatchObject({ eligible: true, trigger_reason: "allowlist" });

    expect(
      evaluateAiAnswerTrigger({
        query: "降噪耳机怎么选",
        usageToday: { tokens_used: 5000, cost_usd: 1 },
        policy: { daily_token_budget: 1000 },
      }),
    ).toMatchObject({ eligible: false, trigger_reason: "budget_tokens_exceeded" });

    const first = evaluateAiAnswerTrigger({
      query: "降噪耳机怎么选",
      qpsScopeKey: "test-proj",
      policy: { max_qps: 1 },
      nowMs: 10_000,
    });
    const second = evaluateAiAnswerTrigger({
      query: "降噪耳机怎么选",
      qpsScopeKey: "test-proj",
      policy: { max_qps: 1 },
      nowMs: 10_100,
    });
    expect(first.eligible).toBe(true);
    expect(second.eligible).toBe(false);
    expect(second.trigger_reason).toBe("qps_limit_exceeded");
  });

  it("assembles multi-source evidence from SERP, external KB HTTP retriever and tool policy records", async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          items: [
            {
              id: "kb_204",
              title: "降噪耳机选购指南",
              url: "https://help.example.test/docs/204",
              snippet: "通勤场景优先看低频降噪深度与佩戴夹力。",
              score: 0.95,
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const assembled = await assembleMultiSourceContext({
      query: "降噪耳机保修怎么选",
      serpItems: SAMPLE_SERP,
      sources: [
        {
          id: "src_serp",
          slug: "serp-top-k",
          name: "SERP",
          source_type: "serp_top_k",
          enabled: true,
          config: { top_k: 2, field_whitelist: ["brand", "price", "battery"] },
        },
        {
          id: "src_kb",
          slug: "faq-kb",
          name: "FAQ KB",
          source_type: "external_http_retriever",
          provider_preset: "verqua_kb_v1",
          endpoint_url: "https://kb.example.test/search",
          enabled: true,
          config: { top_k: 2, weight: 1.1 },
        },
        {
          id: "src_tool",
          slug: "policy-tool",
          name: "Policy Tool",
          source_type: "structured_tool_source",
          enabled: true,
          config: {
            entries: [
              {
                id: "pol_1",
                title: "耳机售后保修政策",
                snippet: "支持 1 年官方联保与 30 天质量退换。",
                keywords: ["保修", "退换", "耳机"],
              },
            ],
          },
        },
      ],
      fetchImpl: fakeFetch,
    });

    expect(assembled.citations.map((c) => c.source_type)).toEqual(
      expect.arrayContaining(["serp_item", "external_kb", "tool"]),
    );
    expect(assembled.citations.map((c) => c.index)).toEqual(
      assembled.citations.map((_, idx) => idx + 1),
    );
    expect(assembled.sourcesUsed).toEqual(
      expect.arrayContaining(["serp-top-k", "faq-kb", "policy-tool"]),
    );
  });

  it("enforces output guardrails: invalid citation stripping, blocked output terms, and abstain", () => {
    const citations = [
      {
        index: 1,
        source_type: "external_kb" as const,
        source_id: "kb_1",
        title: "Doc",
        snippet: "Snippet",
      },
    ];

    const stripped = applyOutputGuardrails({
      text: "推荐这款耳机 [1]，并附带无效引用 [9]。",
      citations,
      evidenceCount: 1,
    });
    expect(stripped.abstained).toBe(false);
    expect(stripped.invalidCitations).toEqual([9]);
    expect(stripped.sanitizedText).not.toContain("[9]");
    expect(stripped.sanitizedText).toContain("[1]");

    const blocked = applyOutputGuardrails({
      text: "这款产品绝对第一。",
      citations,
      evidenceCount: 1,
    });
    expect(blocked.abstained).toBe(true);
    expect(blocked.abstainReason).toContain("blocked_output_term");

    const abstained = applyOutputGuardrails({
      text: "[ABSTAIN]",
      citations,
      evidenceCount: 1,
    });
    expect(abstained.abstained).toBe(true);
    expect(abstained.abstainReason).toBe("model_abstained");
  });

  it("round-trips answer tokens and enforces TTL expiration", () => {
    const token = encodeAiAnswerToken({
      query: "降噪耳机对比",
      trace_id: "tr_1",
      profile_slug: "main-answer",
      prompt_version: "ap-main-answer-v1",
      experiment_id: "exp_1",
      variant_key: "treatment",
      trigger_reason: "intent:comparison",
      serp_items_compact: [],
      issued_at: 1000,
    });
    expect(token.startsWith("aat_")).toBe(true);
    expect(decodeAiAnswerToken(token, { nowMs: 2000 })?.query).toBe("降噪耳机对比");
    expect(decodeAiAnswerToken(token, { nowMs: 10 * 60 * 1000 })).toBeNull();
  });

  it("supports builtin RAG streaming and external Verqua AI Answer Protocol v1 SSE takeover", async () => {
    const builtinConfig: DeliveredAiAnswerConfig = {
      enabled: true,
      version: "ap-main-v1",
      profile: {
        id: "p1",
        slug: "main",
        name: "Main",
        mode: "builtin_rag",
        active_version: "ap-main-v1",
        trigger_policy: { rollout_pct: 100 },
        guardrails: { verify_citations: true },
        enabled: true,
      },
      knowledge_sources: [
        {
          id: "ks1",
          slug: "serp-top-k",
          name: "SERP",
          source_type: "serp_top_k",
          enabled: true,
          config: { top_k: 2 },
        },
      ],
    };

    const res = await generateAiAnswer(builtinConfig, {
      query: "XM5 对比 QC Ultra",
      serp_items: SAMPLE_SERP,
    });
    expect(res.eligible).toBe(true);
    expect(res.abstained).toBe(false);
    expect(res.answer_text).toContain("[1]");
    expect(res.citations.length).toBeGreaterThanOrEqual(2);

    const externalConfig: DeliveredAiAnswerConfig = {
      enabled: true,
      version: "ap-ext-v1",
      profile: {
        id: "p2",
        slug: "ext",
        name: "External RAG",
        mode: "external_service",
        external_endpoint_url: "https://rag.example.test/answer",
        external_protocol: "verqua_ai_answer_v1_sse",
        trigger_policy: { rollout_pct: 100 },
        guardrails: { verify_citations: true },
        enabled: true,
      },
      knowledge_sources: [],
    };
    const sseFetch: typeof fetch = async () =>
      new Response(
        [
          'event: citations\ndata: {"citations":[{"index":1,"source_type":"external_kb","source_id":"doc_9","title":"FAQ","snippet":"External fact"}]}\n\n',
          'event: delta\ndata: {"text":"外部答案基于文档 [1]。"}\n\n',
          "data: [DONE]\n\n",
        ].join(""),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );

    const events = [];
    for await (const ev of streamAiAnswer(externalConfig, {
      query: "如何配对耳机",
      serp_items: SAMPLE_SERP,
      fetchImpl: sseFetch,
    })) {
      events.push(ev);
    }
    expect(events.some((e) => e.type === "delta" && e.text.includes("外部答案"))).toBe(true);
    expect(events.some((e) => e.type === "citations" && e.citations[0]?.source_id === "doc_9")).toBe(
      true,
    );
    expect(events.at(-1)).toMatchObject({ type: "done", abstained: false });
  });
});
