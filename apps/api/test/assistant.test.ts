import { describe, expect, it } from "vitest";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";
import { hashPassword, signSessionToken } from "@verqua/platform";
import { createApiApp } from "../src/app.js";
import { createApi } from "../src/index.js";
import {
  seedTenant,
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
} from "./helpers.js";
import { createVerquaAgentTools } from "../src/assistant/mcp-bridge.js";
import {
  compactToolOutput,
  DEFAULT_MAX_TOOL_OUTPUT_CHARS,
  normalizeToolInput,
} from "../src/assistant/tool-output.js";

function makeUsage() {
  return {
    inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 10, text: 10, reasoning: 0 },
  };
}

function makeTextStreamModel(text: string) {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: "stream-start", warnings: [] },
          { type: "text-start", id: "txt_1" },
          { type: "text-delta", id: "txt_1", delta: text },
          { type: "text-end", id: "txt_1" },
          {
            type: "finish",
            finishReason: { unified: "stop", raw: "stop" },
            usage: makeUsage(),
          },
        ],
      }),
    }),
  });
}

function makeToolThenTextModel() {
  let calls = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      calls += 1;
      if (calls === 1) {
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: "stream-start", warnings: [] },
              {
                type: "tool-call",
                toolCallId: "tc_overview_1",
                toolName: "get_overview_summary",
                input: JSON.stringify({ days: 7 }),
              },
              {
                type: "finish",
                finishReason: { unified: "tool-calls", raw: "tool_calls" },
                usage: makeUsage(),
              },
            ],
          }),
        };
      }
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: "stream-start", warnings: [] },
            { type: "text-start", id: "txt_2" },
            { type: "text-delta", id: "txt_2", delta: "Summary report ready." },
            { type: "text-end", id: "txt_2" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage: makeUsage(),
            },
          ],
        }),
      };
    },
  });
}

function makeBufferedToolThenTextModel() {
  let calls = 0;
  return new MockLanguageModelV4({
    doGenerate: async () => {
      calls += 1;
      if (calls === 1) {
        return {
          content: [
            { type: "reasoning", text: "Fetching overview first." },
            {
              type: "tool-call",
              toolCallId: "tc_buf_1",
              toolName: "get_overview_summary",
              input: JSON.stringify({ days: 7 }),
            },
          ],
          finishReason: { unified: "tool-calls", raw: "tool_calls" },
          usage: makeUsage(),
          warnings: [],
        };
      }
      return {
        content: [{ type: "text", text: "Buffered report ready." }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: makeUsage(),
        warnings: [],
      };
    },
  });
}

async function setupBase() {
  const api = await createApi({
    sqlite: ":memory:",
    sessionSecret: TEST_SESSION_SECRET,
    encryptionKey: TEST_ENCRYPTION_KEY,
  });
  const seeded = await seedTenant(api.db);
  const headers = {
    authorization: `Bearer ${seeded.token}`,
    "content-type": "application/json",
  };
  const projRes = await api.app.request("/api/platform/projects", {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "Main Search", slug: "main-search", is_default: true }),
  });
  expect(projRes.status).toBe(201);
  const project = ((await projRes.json()) as { item: { id: string } }).item;
  return { api, seeded, headers, project };
}

describe("assistant API and MCP bridge", () => {
  it("returns 503 llm_not_configured when no LLM provider is configured", async () => {
    const { api, headers, project } = await setupBase();
    try {
      const res = await api.app.request("/v1/platform/assistant/chat", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "Hello" }] }],
        }),
      });
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "llm_not_configured" });
    } finally {
      await api.close();
    }
  });

  it("returns 403 ai_capability_disabled when project master AI switch is off", async () => {
    const { api, headers, project } = await setupBase();
    try {
      await api.db.run("UPDATE projects SET ai_capabilities_json = ? WHERE id = ?", [
        JSON.stringify({ enabled: false }),
        project.id,
      ]);
      const res = await api.app.request("/v1/platform/assistant/chat", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "Status?" }] }],
        }),
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({
        error: "ai_capability_disabled",
        project_id: project.id,
        capability: "assistant",
        master_disabled: true,
      });
    } finally {
      await api.close();
    }
  });

  it("never exposes restricted L2 tools and enforces RBAC passthrough via MCP bridge", async () => {
    const { api, seeded, project } = await setupBase();
    try {
      const pw = await hashPassword("pw123");
      const at = "2026-12-25T00:00:00.000Z";
      await api.db.run(
        "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
        ["usr_viewer_1", "viewer1@example.com", "Viewer", pw, at],
      );
      await api.db.run(
        "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
        ["mem_viewer_1", seeded.tenantId, "usr_viewer_1", "viewer", at],
      );
      const viewerToken = signSessionToken(
        { userId: "usr_viewer_1", tenantId: seeded.tenantId, role: "viewer" },
        TEST_SESSION_SECRET,
      );

      const tools = createVerquaAgentTools({
        app: api.app,
        token: viewerToken,
        projectId: project.id,
      });
      expect("conclude_experiment" in tools).toBe(false);
      expect("get_overview_summary" in tools).toBe(true);
      expect("create_eval_round" in tools).toBe(true);
      expect((tools.create_eval_round as { needsApproval?: boolean }).needsApproval).toBe(true);

      // Viewer calling write tool create_experiment receives forbidden error payload
      const expRes = await (tools.create_experiment as { execute: Function }).execute(
        {
          layer_id: "lyr_missing",
          name: "Unauthorized Exp",
          variants: [{ variant_key: "control", is_control: true, weight: 100 }],
        },
        { toolCallId: "tc_1", messages: [] },
      );
      expect(expRes).toMatchObject({ ok: false, status: 403 });
    } finally {
      await api.close();
    }
  });

  it("streams multi-step read tool calls and persists conversation CRUD", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    const seeded = await seedTenant(api.db);
    const appWithModel = createApiApp({
      db: api.db,
      bus: api.bus,
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      services: api.services,
      registerEvents: false,
      assistantModel: makeToolThenTextModel(),
    });
    const headers = {
      authorization: `Bearer ${seeded.token}`,
      "content-type": "application/json",
    };
    const projRes = await appWithModel.request("/api/platform/projects", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Main Search", slug: "main-search", is_default: true }),
    });
    const project = ((await projRes.json()) as { item: { id: string } }).item;

    try {
      const chatRes = await appWithModel.request("/v1/platform/assistant/chat", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          messages: [
            {
              id: "msg_user_1",
              role: "user",
              parts: [{ type: "text", text: "给我一份近 7 天搜索概览报告" }],
            },
          ],
        }),
      });
      expect(chatRes.status).toBe(200);
      const convId = chatRes.headers.get("x-verqua-conversation-id");
      expect(convId).toBeTruthy();
      const sseText = await chatRes.text();
      expect(sseText).toContain("Summary report ready.");
      expect(sseText).toContain("get_overview_summary");

      // List conversations
      const listRes = await appWithModel.request("/api/platform/assistant/conversations", {
        headers: { authorization: `Bearer ${seeded.token}` },
      });
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as { items: Array<{ id: string; title: string }> };
      expect(listBody.items).toHaveLength(1);
      expect(listBody.items[0]!.id).toBe(convId);
      expect(listBody.items[0]!.title).toContain("搜索概览报告");

      // Get conversation detail with persisted messages
      const detailRes = await appWithModel.request(
        `/api/platform/assistant/conversations/${convId}`,
        { headers: { authorization: `Bearer ${seeded.token}` } },
      );
      expect(detailRes.status).toBe(200);
      const detailBody = (await detailRes.json()) as {
        conversation: { id: string };
        messages: Array<{ role: string; parts: unknown[] }>;
      };
      expect(detailBody.conversation.id).toBe(convId);
      expect(detailBody.messages.some((m) => m.role === "user")).toBe(true);
      expect(detailBody.messages.some((m) => m.role === "assistant")).toBe(true);

      // Delete conversation
      const delRes = await appWithModel.request(
        `/api/platform/assistant/conversations/${convId}`,
        { method: "DELETE", headers: { authorization: `Bearer ${seeded.token}` } },
      );
      expect(delRes.status).toBe(200);
      const afterDel = await appWithModel.request(
        `/api/platform/assistant/conversations/${convId}`,
        { headers: { authorization: `Bearer ${seeded.token}` } },
      );
      expect(afterDel.status).toBe(404);
    } finally {
      await api.close();
    }
  });

  it("generates buffered UI messages with tool output in one response for CPU-constrained runtimes", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    const seeded = await seedTenant(api.db);
    const appWithModel = createApiApp({
      db: api.db,
      bus: api.bus,
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      services: api.services,
      registerEvents: false,
      assistantModel: makeBufferedToolThenTextModel(),
      assistantStreaming: false,
    });
    const headers = {
      authorization: `Bearer ${seeded.token}`,
      "content-type": "application/json",
    };
    const projRes = await appWithModel.request("/api/platform/projects", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Main Search", slug: "main-search", is_default: true }),
    });
    const project = ((await projRes.json()) as { item: { id: string } }).item;
    try {
      const chatRes = await appWithModel.request("/v1/platform/assistant/chat", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          messages: [
            {
              id: "msg_buf_user_1",
              role: "user",
              parts: [{ type: "text", text: "给我一份近 7 天搜索概览报告" }],
            },
          ],
        }),
      });
      expect(chatRes.status).toBe(200);
      const convId = chatRes.headers.get("x-verqua-conversation-id");
      expect(convId).toBeTruthy();
      const sse = await chatRes.text();
      expect(sse).toContain("Buffered report ready.");
      expect(sse).toContain("get_overview_summary");
      expect(sse).toContain("tool-output-available");
      expect(sse).toContain('"type":"finish"');

      const detailRes = await appWithModel.request(
        `/api/platform/assistant/conversations/${convId}`,
        { headers: { authorization: `Bearer ${seeded.token}` } },
      );
      expect(detailRes.status).toBe(200);
      const detail = (await detailRes.json()) as {
        messages: Array<{ role: string; parts: Array<Record<string, unknown>> }>;
      };
      const assistant = detail.messages.find((message) => message.role === "assistant");
      expect(assistant).toBeTruthy();
      const toolPart = assistant!.parts.find(
        (part) => part.type === "tool-get_overview_summary",
      );
      expect(toolPart).toMatchObject({ state: "output-available" });
      expect(
        assistant!.parts.some((part) => part.type === "text" && part.text === "Buffered report ready."),
      ).toBe(true);
    } finally {
      await api.close();
    }
  });

  it("buffers approval-requested write tools without executing them", async () => {
    const approvalModel = new MockLanguageModelV4({
      doGenerate: async () => ({
        content: [
          {
            type: "tool-call",
            toolCallId: "tc_buf_approval",
            toolName: "create_eval_round",
            input: JSON.stringify({ name: "Buffered Round", mode: "human" }),
          },
        ],
        finishReason: { unified: "tool-calls", raw: "tool_calls" },
        usage: makeUsage(),
        warnings: [],
      }),
    });
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    const seeded = await seedTenant(api.db);
    const appWithModel = createApiApp({
      db: api.db,
      bus: api.bus,
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      services: api.services,
      registerEvents: false,
      assistantModel: approvalModel,
      assistantStreaming: false,
    });
    try {
      const res = await appWithModel.request("/api/platform/assistant/chat", {
        method: "POST",
        headers: {
          authorization: `Bearer ${seeded.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          messages: [
            {
              id: "u_buf_approval",
              role: "user",
              parts: [{ type: "text", text: "新建一轮人工测评" }],
            },
          ],
        }),
      });
      expect(res.status).toBe(200);
      const convId = res.headers.get("x-verqua-conversation-id");
      const sse = await res.text();
      expect(sse).toContain("tool-approval-request");
      expect(sse).toContain("create_eval_round");
      const detailRes = await appWithModel.request(
        `/api/platform/assistant/conversations/${convId}`,
        { headers: { authorization: `Bearer ${seeded.token}` } },
      );
      const detail = (await detailRes.json()) as {
        messages: Array<{ role: string; parts: Array<Record<string, unknown>> }>;
      };
      const assistant = detail.messages.find((message) => message.role === "assistant");
      const approvalPart = assistant?.parts.find(
        (part) => part.type === "tool-create_eval_round",
      );
      expect(approvalPart).toMatchObject({ state: "approval-requested" });
      expect((approvalPart?.approval as { id?: string })?.id).toBeTruthy();
    } finally {
      await api.close();
    }
  });

  it("maps buffered generation errors to a UI error chunk", async () => {
    const failingModel = new MockLanguageModelV4({
      doGenerate: async () => {
        const error = new Error("Request timed out after 90000ms");
        error.name = "TimeoutError";
        throw error;
      },
    });
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    const seeded = await seedTenant(api.db);
    const appWithModel = createApiApp({
      db: api.db,
      bus: api.bus,
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      services: api.services,
      registerEvents: false,
      assistantModel: failingModel,
      assistantStreaming: false,
    });
    try {
      const res = await appWithModel.request("/api/platform/assistant/chat", {
        method: "POST",
        headers: {
          authorization: `Bearer ${seeded.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          messages: [{ id: "u_buf_err", role: "user", parts: [{ type: "text", text: "Hi" }] }],
        }),
      });
      expect(res.status).toBe(200);
      const sse = await res.text();
      expect(sse).toContain("upstream_timeout");
      expect(sse).not.toContain("An error occurred.");
    } finally {
      await api.close();
    }
  });

  it("supports plain text streaming with injected assistantModel", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    const seeded = await seedTenant(api.db);
    const appWithModel = createApiApp({
      db: api.db,
      bus: api.bus,
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      services: api.services,
      registerEvents: false,
      assistantModel: makeTextStreamModel("Hello from Verqua!"),
    });
    try {
      const res = await appWithModel.request("/api/platform/assistant/chat", {
        method: "POST",
        headers: {
          authorization: `Bearer ${seeded.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "Hi" }] }],
        }),
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("Hello from Verqua!");
    } finally {
      await api.close();
    }
  });

  it("normalizes list limits and compacts large tool outputs within budget", () => {
    expect(normalizeToolInput("list_clusters", {})).toEqual({ limit: 8 });
    expect(normalizeToolInput("list_clusters", { limit: 100 })).toEqual({ limit: 15 });
    expect(normalizeToolInput("list_approval_inbox", { limit: 50 })).toEqual({ limit: 20 });
    expect(normalizeToolInput("list_change_requests", {})).toEqual({ limit: 10 });
    expect(normalizeToolInput("preview_sandbox", { top_k: 99 })).toEqual({ top_k: 10 });

    const verboseClusters = {
      total: 20,
      limit: 20,
      offset: 0,
      queue_counts: { pending_attribution: 5 },
      pending_unclustered_badcases: 3,
      window: { from: "2026-12-19T00:00:00.000Z", to: "2026-12-26T00:00:00.000Z", days: 7 },
      items: Array.from({ length: 20 }, (_, i) => ({
        cluster_id: `clu_${i}`,
        title: `Issue cluster ${i}`,
        severity: i < 2 ? "high" : "medium",
        status: "open",
        signal_bucket: "zero_result",
        root_cause_category: "recall_miss",
        root_cause_summary: "A".repeat(400),
        recommendation: "B".repeat(400),
        case_count: 3,
        pv: 10000 - i * 100,
        pv_source: "live",
        affected_pv: 1000,
        metrics: {
          known: true,
          coverage: 1,
          pv: 10000 - i * 100,
          clicks: 500,
          conversions: 50,
          ctr: 0.05123456,
          cvr: 0.00512345,
          zero_result_rate: 0.25123456,
          sources: ["embedded"],
          updated_at: "2026-12-25T00:00:00.000Z",
        },
        offline_metrics: {
          known: true,
          avg_ndcg: 0.654321,
          topk_avg_score: 2.12345,
          low_score_rate: 0.4321,
          avg_relevance_score: 1.9876,
          rounds: [{ id: "rnd_1" }],
        },
        stage: {
          key: "pending_disposition",
          track: "rule",
          main_status: "open",
          sub_stage: "waiting",
          links: [{ kind: "ruleset", target_id: "rs_1", label: "huge", to: "/rules/1" }],
        },
        provenance: {
          disposition_links: [
            { kind: "suggestion", target_id: `sug_${i}`, label: "AI", to: "/autopilot" },
          ],
          blob: "X".repeat(1200),
        },
        attribution_meta: { model: "gpt-test", provider: "openai_compatible" },
        metrics_window: { days: 7, from: "2026-12-19", to: "2026-12-26" },
        representative_queries: ["q1", "q2", "q3", "q4", "q5"],
      })),
    };

    const compactedClusters = compactToolOutput("list_clusters", verboseClusters) as {
      items: Array<Record<string, unknown>>;
      _truncated?: boolean;
      _omitted_items?: number;
      preview?: string;
    };
    expect(JSON.stringify(compactedClusters).length).toBeLessThanOrEqual(
      DEFAULT_MAX_TOOL_OUTPUT_CHARS,
    );
    if (Array.isArray(compactedClusters.items)) {
      expect(compactedClusters.items.length).toBeLessThanOrEqual(15);
      expect(compactedClusters._truncated).toBe(true);
      expect(compactedClusters.items[0]!.cluster_id).toBe("clu_0");
      expect(compactedClusters.items[0]!.provenance).toBeUndefined();
      expect(compactedClusters.items[0]!.attribution_meta).toBeUndefined();
      expect(compactedClusters.items[0]!.pending_suggestion_id).toBe("sug_0");
    } else {
      expect(compactedClusters._truncated).toBe(true);
      expect(compactedClusters.preview).toContain("clu_0");
    }

    const metricsPayload = {
      items: Array.from({ length: 14 }, (_, i) => ({
        query_hash: `hash_${i}_${"a".repeat(50)}`,
        query: `query_${i}`,
        granularity: "day",
        known: true,
        buckets: Array.from({ length: 14 }, (__, d) => ({
          bucket_start: `2026-12-${String(d + 1).padStart(2, "0")}T00:00:00.000Z`,
          pv: (i + 1) * 100,
          clicks: (i + 1) * 10,
          conversions: i + 1,
          zero_result_count: i,
          rewrite_count: 0,
          ctr: 0.1,
          cvr: 0.01,
          zero_result_rate: 0.02,
          source: "embedded",
          updated_at: "2026-12-25T00:00:00.000Z",
        })),
      })),
    };
    const compactedMetrics = compactToolOutput("get_query_metrics", metricsPayload) as {
      items: Array<{ query: string; summary: { pv: number; bucket_count: number }; buckets: unknown[] }>;
      _truncated?: boolean;
      _omitted_items?: number;
    };
    expect(compactedMetrics._truncated).toBe(true);
    expect(compactedMetrics._omitted_items).toBe(4);
    expect(compactedMetrics.items).toHaveLength(10);
    // Sorted by total PV descending: query_13 (1400 * 14) first
    expect(compactedMetrics.items[0]!.query).toBe("query_13");
    expect(compactedMetrics.items[0]!.summary.pv).toBe(14 * 1400);
    expect(compactedMetrics.items[0]!.summary.bucket_count).toBe(14);
    expect(compactedMetrics.items[0]!.buckets).toHaveLength(3);

    // Single-query metrics retain the full 7 recent buckets
    const singleMetrics = compactToolOutput("get_query_metrics", {
      items: [metricsPayload.items[0]],
    }) as {
      items: Array<{ buckets: unknown[] }>;
    };
    expect(singleMetrics.items[0]!.buckets).toHaveLength(7);

    // Universal hard budget fallback for oversized unknown tool output
    const hugeStringObj = { data: "Z".repeat(20_000) };
    const compactedStringObj = compactToolOutput("unknown_tool", hugeStringObj, 1200);
    expect(JSON.stringify(compactedStringObj).length).toBeLessThanOrEqual(1200);

    const wideUnknown = Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [`field_${i}`, "W".repeat(120)]),
    );
    const compactedUnknown = compactToolOutput("unknown_tool", wideUnknown, 1200) as {
      _truncated: boolean;
      _original_chars: number;
      preview: string;
    };
    expect(compactedUnknown._truncated).toBe(true);
    expect(compactedUnknown._original_chars).toBeGreaterThan(4_000);
    expect(JSON.stringify(compactedUnknown).length).toBeLessThanOrEqual(1200);
  });

  it("keeps list_clusters structured under budget with progressive trimming and paging", () => {
    const demoClusters = {
      total: 7,
      limit: 8,
      offset: 0,
      queue_counts: { all: 7, pending_attribution: 1, merge_suggestion: 2 },
      pending_unclustered_badcases: 0,
      window: { from: "2026-12-21T00:00:00.000Z", to: "2026-12-28T00:00:00.000Z", days: 7 },
      items: Array.from({ length: 7 }, (_, i) => ({
        cluster_id: `clu_demo_${i}`,
        title: `示例头部热词召回与排序问题簇 ${i}`,
        severity: i < 2 ? "high" : "medium",
        status: "fixing",
        signal_bucket: "low_relevance",
        root_cause_category: "ranking",
        root_cause_summary: "根因摘要".repeat(45),
        recommendation: "优化建议".repeat(45),
        case_count: 3,
        pv: 35000 - i * 100,
        pv_source: "live",
        affected_pv: 6000,
        assignee_id: "usr_demo_reviewer",
        linked_ruleset_version: "rp-main-search-main-v2",
        linked_experiment_id: "exp_demo_search_rank",
        metrics: {
          known: true,
          pv: 35000 - i * 100,
          ctr: 0.0658,
          cvr: 0.0163,
          zero_result_rate: 0.1511,
        },
        offline_metrics: {
          known: true,
          avg_ndcg: null,
          topk_avg_score: 1.7778,
          low_score_rate: 0.4286,
          avg_relevance_score: 1.7778,
        },
        stage: {
          key: "online_experiment_running",
          track: "verification",
          main_status: "fixing",
          sub_stage: "online_experiment",
          reason: null,
          ticket_status: null,
        },
        provenance: { blob: "X".repeat(1200) },
        representative_queries: ["机械键盘", "儿童防晒衣", "户外露营灯"],
      })),
    };
    const compacted = compactToolOutput("list_clusters", demoClusters) as {
      items?: Array<Record<string, unknown>>;
      preview?: string;
      _truncated?: boolean;
      _omitted_items?: number;
      _next_offset?: number;
    };
    expect(Array.isArray(compacted.items)).toBe(true);
    expect(compacted.preview).toBeUndefined();
    expect(compacted.items).toHaveLength(7);
    expect(compacted.items!.map((item) => item.cluster_id)).toEqual(
      demoClusters.items.map((item) => item.cluster_id),
    );
    expect(JSON.stringify(compacted).length).toBeLessThanOrEqual(
      DEFAULT_MAX_TOOL_OUTPUT_CHARS,
    );
    const firstSummary = String(compacted.items![0]!.root_cause_summary);
    expect(firstSummary.length).toBeLessThan(180);
    expect(firstSummary.endsWith("…")).toBe(true);

    const tight = compactToolOutput("list_clusters", demoClusters, 1500) as {
      items: Array<Record<string, unknown>>;
      preview?: string;
      _truncated?: boolean;
      _omitted_items?: number;
      _next_offset?: number;
    };
    expect(tight.preview).toBeUndefined();
    expect(tight._truncated).toBe(true);
    expect(tight.items.length).toBeGreaterThan(0);
    expect(tight.items.length).toBeLessThan(7);
    expect(tight._omitted_items).toBe(7 - tight.items.length);
    expect(tight._next_offset).toBe(tight.items.length);
    expect(JSON.stringify(tight).length).toBeLessThanOrEqual(1500);
  });

  it("forces final-step text synthesis when tool call budget is reached", async () => {
    let calls = 0;
    const seenToolChoices: unknown[] = [];
    const loopingModel = new MockLanguageModelV4({
      doStream: async (options) => {
        calls += 1;
        seenToolChoices.push(options.toolChoice);
        if (options.toolChoice?.type === "none") {
          return {
            stream: simulateReadableStream({
              chunks: [
                { type: "stream-start", warnings: [] },
                { type: "text-start", id: "txt_final" },
                { type: "text-delta", id: "txt_final", delta: "Forced final synthesis." },
                { type: "text-end", id: "txt_final" },
                {
                  type: "finish",
                  finishReason: { unified: "stop", raw: "stop" },
                  usage: makeUsage(),
                },
              ],
            }),
          };
        }
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: "stream-start", warnings: [] },
              {
                type: "tool-call",
                toolCallId: `tc_loop_${calls}`,
                toolName: "list_projects",
                input: JSON.stringify({}),
              },
              {
                type: "finish",
                finishReason: { unified: "tool-calls", raw: "tool_calls" },
                usage: makeUsage(),
              },
            ],
          }),
        };
      },
    });

    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    const seeded = await seedTenant(api.db);
    const appWithModel = createApiApp({
      db: api.db,
      bus: api.bus,
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      services: api.services,
      registerEvents: false,
      assistantModel: loopingModel,
    });
    try {
      const res = await appWithModel.request("/api/platform/assistant/chat", {
        method: "POST",
        headers: {
          authorization: `Bearer ${seeded.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "Keep checking" }] }],
        }),
      });
      expect(res.status).toBe(200);
      const sse = await res.text();
      expect(sse).toContain("Forced final synthesis.");
      expect(seenToolChoices.at(-1)).toEqual({ type: "none" });
      expect(calls).toBeLessThanOrEqual(8);
    } finally {
      await api.close();
    }
  });

  it("maps upstream streaming errors to safe error codes instead of opaque text", async () => {
    const failingModel = new MockLanguageModelV4({
      doStream: async () => {
        const err = new Error("Request timed out after 90000ms");
        err.name = "TimeoutError";
        throw err;
      },
    });

    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    const seeded = await seedTenant(api.db);
    const appWithModel = createApiApp({
      db: api.db,
      bus: api.bus,
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      services: api.services,
      registerEvents: false,
      assistantModel: failingModel,
    });
    try {
      const res = await appWithModel.request("/api/platform/assistant/chat", {
        method: "POST",
        headers: {
          authorization: `Bearer ${seeded.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "Hi" }] }],
        }),
      });
      expect(res.status).toBe(200);
      const sse = await res.text();
      expect(sse).toContain("upstream_timeout");
      expect(sse).not.toContain("An error occurred.");
    } finally {
      await api.close();
    }
  });
});
