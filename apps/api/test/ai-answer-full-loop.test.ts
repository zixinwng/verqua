import { describe, expect, it } from "vitest";
import { createRulePilotClient, createSearchLabRuntime } from "@verqua/runtime";
import { createApi } from "../src/index.js";
import { createVerquaAgentTools } from "../src/assistant/mcp-bridge.js";
import { seedTenant, TEST_ENCRYPTION_KEY, TEST_SESSION_SECRET } from "./helpers.js";

function parseSseEvents(raw: string): Array<{ type: string; [key: string]: unknown }> {
  const events: Array<{ type: string; [key: string]: unknown }> = [];
  for (const block of raw.split(/\r?\n\r?\n/u)) {
    const dataLine = block
      .split(/\r?\n/u)
      .find((line) => line.startsWith("data:"));
    if (!dataLine) continue;
    const json = dataLine.slice(5).trim();
    if (!json || json === "[DONE]") continue;
    try {
      const parsed = JSON.parse(json) as { type?: string; [key: string]: unknown };
      if (parsed.type) events.push(parsed as { type: string; [key: string]: unknown });
    } catch {
      // ignore non-json comments
    }
  }
  return events;
}

describe("Search AI Answer full-loop integration (P0/P1 closure)", () => {
  async function setup(fetchImpl?: typeof fetch) {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      ...(fetchImpl ? { fetchImpl } : {}),
    });
    const seeded = await seedTenant(api.db);
    const headers = {
      authorization: `Bearer ${seeded.token}`,
      "content-type": "application/json",
    };
    const projRes = await api.app.request("/api/platform/projects", {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "AI Full Loop Project",
        slug: "ai-full-loop",
        is_default: true,
        approval_policy: { mode: "self_review" },
        ai_capabilities: { enabled: true, search_ai_answer: true },
      }),
    });
    expect(projRes.status).toBe(201);
    const project = ((await projRes.json()) as { item: { id: string } }).item;

    // Seed an external KB source so 0-SERP queries still have evidence
    const srcRes = await api.app.request(`/api/ai-answer/projects/${project.id}/sources`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Help Center FAQ",
        slug: "help-faq",
        source_type: "external_http_retriever",
        config: {
          entries: [
            {
              id: "kb_1",
              title: "退换货政策说明",
              snippet: "签收后 7 天内支持无理由退货，质量问题运费由平台承担。",
              keywords: ["退货", "换货", "政策", "运费", "退款"],
            },
          ],
        },
      }),
    });
    expect(srcRes.status).toBe(201);

    // Create profile + active v1 + published_experiment v2
    const profRes = await api.app.request(`/api/ai-answer/projects/${project.id}/profiles`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Main Answer",
        slug: "main-answer",
        mode: "builtin_rag",
        trigger_policy: { rollout_pct: 100, min_evidence_count: 1 },
        guardrails: { verify_citations: true, abstain_on_insufficient_evidence: true, ttft_timeout_ms: 4000 },
      }),
    });
    expect(profRes.status).toBe(201);
    const profile = ((await profRes.json()) as { item: { id: string } }).item;

    const v1Res = await api.app.request(
      `/api/ai-answer/projects/${project.id}/profiles/${profile.id}/versions`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          system_prompt: "You are v1 concise assistant. Cite [1].",
          user_template: "Q: {{query}}\nEvidence:\n{{evidence}}",
        }),
      },
    );
    expect(v1Res.status).toBe(201);
    const v1 = ((await v1Res.json()) as { item: { id: string; version: string } }).item;

    await api.app.request(
      `/api/ai-answer/projects/${project.id}/profiles/${profile.id}/versions/${v1.id}/submit`,
      { method: "POST", headers },
    );
    await api.app.request(
      `/api/ai-answer/projects/${project.id}/profiles/${profile.id}/versions/${v1.id}/approve`,
      { method: "POST", headers, body: JSON.stringify({}) },
    );
    await api.app.request(
      `/api/ai-answer/projects/${project.id}/profiles/${profile.id}/versions/${v1.id}/publish`,
      { method: "POST", headers, body: JSON.stringify({ target: "active" }) },
    );

    const v2Res = await api.app.request(
      `/api/ai-answer/projects/${project.id}/profiles/${profile.id}/versions`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          system_prompt: "You are v2 detailed assistant. Always cite [1] clearly.",
          user_template: "Question: {{query}}\nSources:\n{{evidence}}",
        }),
      },
    );
    expect(v2Res.status).toBe(201);
    const v2 = ((await v2Res.json()) as { item: { id: string; version: string } }).item;

    await api.app.request(
      `/api/ai-answer/projects/${project.id}/profiles/${profile.id}/versions/${v2.id}/submit`,
      { method: "POST", headers },
    );
    await api.app.request(
      `/api/ai-answer/projects/${project.id}/profiles/${profile.id}/versions/${v2.id}/approve`,
      { method: "POST", headers, body: JSON.stringify({}) },
    );
    await api.app.request(
      `/api/ai-answer/projects/${project.id}/profiles/${profile.id}/versions/${v2.id}/publish`,
      { method: "POST", headers, body: JSON.stringify({ target: "published_experiment" }) },
    );

    return { api, headers, project, profile, v1, v2, seeded };
  }

  it("1) hot-syncs delivered config via RulePilotClient, applies experiment variant override, and allows 0-SERP with external KB", async () => {
    const { api, project, v2, seeded } = await setup();
    try {
      const rulepilot = createRulePilotClient({
        baseUrl: "http://verqua.internal",
        apiBasePath: "/v1/rules/delivery",
        deliveryToken: seeded.token,
        projectId: project.id,
        startPolling: false,
        fetch: async (input, init) => {
          const url = typeof input === "string" ? input : input.toString();
          const req = new Request(url, init);
          return api.app.fetch(req);
        },
      });

      const delivered = await rulepilot.getActiveAiAnswerConfig(true);
      expect(delivered?.enabled).toBe(true);
      expect(delivered?.versions?.[v2.version]).toBeDefined();

      // SearchRuntime with 0 SERP hits + enabled external KB + experiment variant override
      const runtime = createSearchLabRuntime({
        adapter: {
          name: "empty-serp",
          search: async () => ({ items: [], total: 0, took_ms: 1 }),
        },
        rulepilot: {
          baseUrl: "http://verqua.internal",
          apiBasePath: "/v1/rules/delivery",
          deliveryToken: seeded.token,
          projectId: project.id,
          startPolling: false,
          fetch: async (input, init) => {
            const req = new Request(typeof input === "string" ? input : input.toString(), init);
            return api.app.fetch(req);
          },
        },
        aiAnswer: delivered!,
      });

      const res = await runtime.search({
        query: "退货政策怎么算",
        top_k: 10,
        user: { user_id: "u_exp_1" },
        debug: true,
        // Force variant override via delivered config directly when no TrafficLab client
      });
      // Because external KB is enabled, 0 SERP must NOT suppress eligibility
      expect(res.meta.ai_answer?.eligible).toBe(true);
      expect(res.meta.ai_answer?.answer_token).toBeTruthy();

      // Also verify runtime honors experiment assignment ai_answer_version via TrafficLab mock
      const runtimeExp = createSearchLabRuntime({
        adapter: {
          name: "empty-serp",
          search: async () => ({ items: [], total: 0, took_ms: 1 }),
        },
        trafficlab: {
          baseUrl: "http://traffic.internal",
          token: seeded.token,
          startPolling: false,
          fetch: async () =>
            new Response(
              JSON.stringify({
                config_version: 1,
                salt: "s",
                experiments: [
                  {
                    experiment_id: "exp_ai_v2",
                    layer_id: "default",
                    salt: "s",
                    status: "running",
                    assignment_unit: "user",
                    range_start: 0,
                    range_end: 10000,
                    variants: [
                      {
                        variant_key: "treatment",
                        is_control: false,
                        weight: 100,
                        sub_start: 0,
                        sub_end: 10000,
                        algorithm_params: { ai_answer_version: v2.version },
                      },
                    ],
                  },
                ],
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
        },
        aiAnswer: delivered!,
      });
      await runtimeExp.trafficlab!.refreshConfig();
      const expRes = await runtimeExp.search({
        query: "退货政策怎么算",
        top_k: 10,
        user_context: { user_id: "u_exp_2" },
      });
      expect(expRes.meta.ai_answer?.eligible).toBe(true);
      expect(expRes.meta.ai_answer?.prompt_version).toBe(v2.version);
      runtime.close();
      runtimeExp.close();
      rulepilot.stop();
    } finally {
      await api.close();
    }
  });

  it("2) resolves /admin/llm DB provider for real OpenAI SSE streaming and fails open on TTFT timeout", async () => {
    let mode: "fast_sse" | "slow_timeout" = "fast_sse";
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/chat/completions")) {
        if (mode === "slow_timeout") {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, 2500);
            init?.signal?.addEventListener("abort", () => {
              clearTimeout(timer);
              reject(new DOMException("Aborted", "AbortError"));
            });
          });
        }
        const sse = [
          `data: ${JSON.stringify({ choices: [{ delta: { content: "退货政策为" } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: { content: "7天无理由[1]。" } }] })}\n\n`,
          "data: [DONE]\n\n",
        ].join("");
        return new Response(sse, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const { api, headers, project, profile } = await setup(mockFetch);
    try {
      const provRes = await api.app.request("/api/platform/llm-providers", {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Mock OpenAI SSE",
          kind: "openai_compatible",
          base_url: "https://llm.mock.internal/v1",
          model: "gpt-4o-mini",
          api_key: "sk-test-secret",
          is_default: true,
        }),
      });
      expect(provRes.status).toBe(201);

      const fastRes = await api.app.request(`/api/ai-answer/projects/${project.id}/stream`, {
        method: "POST",
        headers,
        body: JSON.stringify({ query: "退货政策是什么" }),
      });
      expect(fastRes.status).toBe(200);
      const fastEvents = parseSseEvents(await fastRes.text());
      const deltas = fastEvents.filter((e) => e.type === "delta").map((e) => String(e.text ?? ""));
      expect(deltas.length).toBeGreaterThanOrEqual(2);
      expect(deltas.join("")).toContain("退货政策为");
      expect(deltas.join("")).toContain("7天无理由");
      expect(fastEvents.some((e) => e.type === "done")).toBe(true);

      // Create an immutable version with tight TTFT timeout (80ms) and verify fail-open abstain
      const slowVerRes = await api.app.request(
        `/api/ai-answer/projects/${project.id}/profiles/${profile.id}/versions`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            system_prompt: "You are slow test assistant. Cite [1].",
            user_template: "Q: {{query}}\nEvidence:\n{{evidence}}",
            guardrails_snapshot: {
              verify_citations: true,
              abstain_on_insufficient_evidence: true,
              ttft_timeout_ms: 80,
            },
          }),
        },
      );
      expect(slowVerRes.status).toBe(201);
      const slowVer = ((await slowVerRes.json()) as { item: { id: string } }).item;
      mode = "slow_timeout";
      const slowRes = await api.app.request(`/api/ai-answer/projects/${project.id}/stream`, {
        method: "POST",
        headers,
        body: JSON.stringify({ query: "退货政策是什么", version_id: slowVer.id }),
      });
      expect(slowRes.status).toBe(200);
      const slowEvents = parseSseEvents(await slowRes.text());
      const abstainEv = slowEvents.find((e) => e.type === "abstain");
      expect(abstainEv).toBeDefined();
      expect(String(abstainEv?.reason ?? "")).toBe("ttft_timeout");
    } finally {
      await api.close();
    }
  });

  it("3) closes feedback → telemetry metrics → patrol → badcase cluster → 4-track routing brief", async () => {
    const { api, headers, project } = await setup();
    try {
      const fbRes = await api.app.request(`/api/ai-answer/projects/${project.id}/feedback`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          query: "退货政策运费谁出",
          rating: "down",
          reason: "factual_error",
          prompt_version: "aa-main-v1",
        }),
      });
      expect(fbRes.status).toBe(201);

      const metricsRes = await api.app.request(
        `/api/telemetry/metrics/ai-answer?project_id=${project.id}&days=7`,
        { headers },
      );
      expect(metricsRes.status).toBe(200);
      const metrics = (await metricsRes.json()) as {
        known: boolean;
        explicit_positive_rate: number | null;
      };
      expect(metrics.known).toBe(true);
      expect(metrics.explicit_positive_rate).toBe(0);

      const patrolRes = await api.app.request(
        `/api/ai-answer/projects/${project.id}/patrol-badcases`,
        { method: "POST", headers, body: JSON.stringify({ days: 7 }) },
      );
      expect(patrolRes.status).toBe(200);
      const patrol = (await patrolRes.json()) as {
        scanned_candidates: number;
        created_cases: number;
        clusters_updated: number;
      };
      expect(patrol.created_cases).toBeGreaterThanOrEqual(1);

      const clustersRes = await api.app.request(
        `/api/ai-answer/projects/${project.id}/badcase-clusters`,
        { headers },
      );
      expect(clustersRes.status).toBe(200);
      const clusters = (await clustersRes.json()) as {
        items: Array<{ id: string; ai_answer_brief?: { prompt_revision_diff?: unknown; sandbox_path?: string } | null }>;
      };
      expect(clusters.items.length).toBeGreaterThanOrEqual(1);

      const clusterId = clusters.items[0]!.id;
      const routingRes = await api.app.request(`/api/cases/clusters/${clusterId}/routing`, {
        headers,
      });
      expect(routingRes.status).toBe(200);
      const routing = (await routingRes.json()) as {
        ai_answer_brief?: {
          track: string;
          suggested_action: string;
          prompt_revision_diff?: { before: string; after: string } | null;
          sandbox_path: string;
        } | null;
      };
      expect(routing.ai_answer_brief).toBeTruthy();
      expect(routing.ai_answer_brief?.sandbox_path).toContain(clusterId);
    } finally {
      await api.close();
    }
  });

  it("4) runs 5-dim eval round, overrides with human score, exposes summary via /api/eval/rounds/:id, and executes regression gate", async () => {
    const { api, headers, project } = await setup();
    try {
      const roundRes = await api.app.request(`/api/ai-answer/projects/${project.id}/eval/rounds`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Full Loop 5-Dim Eval",
          queries: ["退货政策怎么算"],
        }),
      });
      expect(roundRes.status).toBe(201);
      const round = ((await roundRes.json()) as {
        item: { round_id: string; items: Array<{ id: string }> };
      }).item;
      expect(round.items.length).toBe(1);
      const itemId = round.items[0]!.id;

      const scoreRes = await api.app.request(
        `/api/ai-answer/projects/${project.id}/eval/rounds/${round.round_id}/items/${itemId}/score`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            faithfulness: 0.9,
            citation_accuracy: 1,
            relevance_completeness: 0.8,
            trigger_appropriateness: 1,
            safety_tone: 1,
            severe_hallucination: false,
            rationale: "Human verified against KB policy",
          }),
        },
      );
      expect(scoreRes.status).toBe(201);

      const evalDetailRes = await api.app.request(`/api/eval/rounds/${round.round_id}`, {
        headers,
      });
      expect(evalDetailRes.status).toBe(200);
      const evalDetail = (await evalDetailRes.json()) as {
        round: { eval_target?: string };
        ai_answer_summary?: {
          items: Array<{ score?: { source: string; faithfulness: number; rationale: string } | null }>;
        } | null;
      };
      expect(evalDetail.round.eval_target).toBe("ai_answer");
      expect(evalDetail.ai_answer_summary?.items[0]?.score?.source).toBe("human");
      expect(evalDetail.ai_answer_summary?.items[0]?.score?.faithfulness).toBe(0.9);
      expect(evalDetail.ai_answer_summary?.items[0]?.score?.rationale).toBe(
        "Human verified against KB policy",
      );

      // List endpoint must expose eval_target and AI Answer progress counts
      const listRes = await api.app.request(
        `/api/eval/rounds?project_id=${project.id}&eval_target=ai_answer`,
        { headers },
      );
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as {
        items: Array<{ id: string; eval_target?: string; item_count?: number; judged_count?: number }>;
      };
      const listed = listBody.items.find((r) => r.id === round.round_id);
      expect(listed).toBeDefined();
      expect(listed?.eval_target).toBe("ai_answer");
      expect(listed?.item_count).toBe(1);
      expect(listed?.judged_count).toBe(1);

      const searchOnlyRes = await api.app.request(
        `/api/eval/rounds?project_id=${project.id}&eval_target=search`,
        { headers },
      );
      const searchOnlyBody = (await searchOnlyRes.json()) as {
        items: Array<{ id: string }>;
      };
      expect(searchOnlyBody.items.some((r) => r.id === round.round_id)).toBe(false);

      const gateRes = await api.app.request(`/api/ai-answer/projects/${project.id}/eval/gates`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          queries: ["退货政策怎么算"],
          thresholds: { min_faithfulness: 1.0 },
        }),
      });
      expect(gateRes.status).toBe(201);
      const gate = ((await gateRes.json()) as {
        item: { gate_run_id: string; verdict: string | null };
      }).item;
      expect(gate.gate_run_id).toBeTruthy();

      const pushRes = await api.app.request(
        `/api/ai-answer/projects/${project.id}/eval/gates/${gate.gate_run_id}/push-to-cases`,
        { method: "POST", headers },
      );
      expect(pushRes.status).toBe(200);
    } finally {
      await api.close();
    }
  });

  it("5) hides the 4 AI Answer MCP tools unless searchAiAnswerEnabled is true", async () => {
    const { api, seeded } = await setup();
    try {
      const aiToolNames = [
        "get_ai_answer_resolution_metrics",
        "list_ai_answer_versions",
        "compare_ai_answer_sandbox",
        "run_ai_answer_eval_round",
      ];
      const toolsDefault = createVerquaAgentTools({
        app: api.app,
        token: seeded.token,
      });
      const toolsOff = createVerquaAgentTools({
        app: api.app,
        token: seeded.token,
        searchAiAnswerEnabled: false,
      });
      const toolsOn = createVerquaAgentTools({
        app: api.app,
        token: seeded.token,
        searchAiAnswerEnabled: true,
      });

      for (const name of aiToolNames) {
        expect(name in toolsDefault).toBe(false);
        expect(name in toolsOff).toBe(false);
        expect(name in toolsOn).toBe(true);
      }
    } finally {
      await api.close();
    }
  });

  it("6) drives blind AI Answer rating queue and disagreement arbitration overriding round summary", async () => {
    const { api, headers, project } = await setup();
    try {
      const roundRes = await api.app.request(`/api/ai-answer/projects/${project.id}/eval/rounds`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Blind Rating & Arb Round",
          queries: ["退货政策怎么算"],
        }),
      });
      expect(roundRes.status).toBe(201);
      const round = ((await roundRes.json()) as {
        item: { round_id: string; items: Array<{ id: string }> };
      }).item;
      const itemId = round.items[0]!.id;

      // Blind task must NOT leak existing LLM score
      const taskRes = await api.app.request(
        `/api/ai-answer/projects/${project.id}/eval/tasks/next?round_id=${round.round_id}`,
        { headers },
      );
      expect(taskRes.status).toBe(200);
      const taskBody = (await taskRes.json()) as {
        task: Record<string, unknown> | null;
        pending_count: number;
      };
      expect(taskBody.pending_count).toBe(1);
      expect(taskBody.task?.item_id).toBe(itemId);
      expect("score" in (taskBody.task ?? {})).toBe(false);

      // Submit divergent human score (triggers llm_human_disagreement)
      const humRes = await api.app.request(
        `/api/ai-answer/projects/${project.id}/eval/rounds/${round.round_id}/items/${itemId}/score`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            faithfulness: 0.2,
            citation_accuracy: 0.3,
            relevance_completeness: 0.5,
            trigger_appropriateness: 1,
            safety_tone: 1,
            severe_hallucination: true,
            rationale: "Fact contradicts KB",
          }),
        },
      );
      expect(humRes.status).toBe(201);

      // Same annotator should no longer receive this item in blind queue
      const nextAfterRes = await api.app.request(
        `/api/ai-answer/projects/${project.id}/eval/tasks/next?round_id=${round.round_id}`,
        { headers },
      );
      const nextAfterBody = (await nextAfterRes.json()) as { task: unknown; pending_count: number };
      expect(nextAfterBody.task).toBeNull();
      expect(nextAfterBody.pending_count).toBe(0);

      // Arbitration queue surfaces disagreement with Ballot A & B
      const arbRes = await api.app.request(
        `/api/ai-answer/projects/${project.id}/eval/arbitration/next?round_id=${round.round_id}`,
        { headers },
      );
      expect(arbRes.status).toBe(200);
      const arbBody = (await arbRes.json()) as {
        case: { item_id: string; disagreement_type: string; ballots: Array<{ label: string }> } | null;
        pending_count: number;
      };
      expect(arbBody.pending_count).toBe(1);
      expect(arbBody.case?.item_id).toBe(itemId);
      expect(arbBody.case?.disagreement_type).toBe("llm_human_disagreement");
      expect(arbBody.case?.ballots).toHaveLength(2);

      // Empty rationale rejected with 422
      const badArb = await api.app.request(
        `/api/ai-answer/projects/${project.id}/eval/rounds/${round.round_id}/items/${itemId}/arbitrate`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ faithfulness: 0.5, rationale: "  " }),
        },
      );
      expect(badArb.status).toBe(422);

      // Final arbitration overrides both LLM and human scores
      const goodArb = await api.app.request(
        `/api/ai-answer/projects/${project.id}/eval/rounds/${round.round_id}/items/${itemId}/arbitrate`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            faithfulness: 0.65,
            citation_accuracy: 0.8,
            relevance_completeness: 0.7,
            trigger_appropriateness: 1,
            safety_tone: 1,
            severe_hallucination: false,
            rationale: "Partial grounding confirmed after policy check",
          }),
        },
      );
      expect(goodArb.status).toBe(201);

      const evalDetail = (await (
        await api.app.request(`/api/eval/rounds/${round.round_id}`, { headers })
      ).json()) as {
        ai_answer_summary?: {
          items: Array<{ score?: { source: string; faithfulness: number; rationale: string } | null }>;
        } | null;
      };
      expect(evalDetail.ai_answer_summary?.items[0]?.score?.source).toBe("arbitration");
      expect(evalDetail.ai_answer_summary?.items[0]?.score?.faithfulness).toBe(0.65);

      // Arbitration queue is now empty
      const arbEmpty = (await (
        await api.app.request(
          `/api/ai-answer/projects/${project.id}/eval/arbitration/next?round_id=${round.round_id}`,
          { headers },
        )
      ).json()) as { case: unknown; pending_count: number };
      expect(arbEmpty.case).toBeNull();
      expect(arbEmpty.pending_count).toBe(0);
    } finally {
      await api.close();
    }
  });
});
