import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  apiRequest,
  casesApi,
  evalApi,
  experimentsApi,
  getStoredToken,
  platformApi,
  setStoredToken,
} from "./client";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("apiRequest", () => {
  it("attaches bearer token and serializes query params", async () => {
    setStoredToken("tok-123");
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await apiRequest<{ items: unknown[] }>("/api/cases/cases", {
      query: { limit: 10, status: "open", empty: undefined },
    });

    expect(result.items).toEqual([]);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/cases/cases?limit=10&status=open");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok-123");
  });

  it("throws ApiError and clears stored token on 401", async () => {
    setStoredToken("expired-token");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ error: "unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    await expect(apiRequest("/api/platform/tenant")).rejects.toMatchObject({
      status: 401,
      code: "unauthorized",
    });
    expect(getStoredToken()).toBeNull();
  });

  it("wraps network failures into ApiError", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    const error = await apiRequest("/api/platform/tenant").catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe("network_error");
  });

  it("tests an LLM provider through the connectivity endpoint", async () => {
    setStoredToken("tok-123");
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ok: false,
          latency_ms: 42,
          model: "gpt-4o-mini",
          error: "invalid_api_key",
          status: 401,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await platformApi.testLlmProvider("llm-1");
    expect(result).toMatchObject({
      ok: false,
      latency_ms: 42,
      model: "gpt-4o-mini",
      error: "invalid_api_key",
      status: 401,
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/platform/llm-providers/llm-1/test");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok-123");
  });

  it("calls the cases eval import, organize and auto-diagnose routes", async () => {
    setStoredToken("tok-123");
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/import/eval")) {
        return new Response(
          JSON.stringify({
            ingest: { ingested: 1, deduplicated: 0, cluster_ids: ["clu_1"], batch_id: "eval_round_r1" },
            organization: { applied: false, source: "deterministic", fallback: true, clusters: [] },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/organize")) {
        return new Response(
          JSON.stringify({ applied: false, source: "deterministic", fallback: true, clusters: [] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/auto-diagnose")) {
        return new Response(
          JSON.stringify({ case: { id: "cas_1" }, analysis: { source: "heuristic" } }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/cases/overview")) {
        return new Response(
          JSON.stringify({
            project_id: "proj-1",
            generated_at: "2026-12-24T12:00:00.000Z",
            window: { from: "2026-12-18T00:00:00.000Z", to: "2026-12-25T00:00:00.000Z", days: 7, granularity: "day" },
            kpis: { active_clusters: 1 },
            type_distribution: [],
            status_progress: [],
            top_clusters: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const imported = await casesApi.importCasesFromEval({
      round_id: "r1",
      queries: [{ query: "降噪耳机", avg_score: 0.4, daily_pv: 100 }],
    });
    expect(imported.organization.source).toBe("deterministic");
    const organized = await casesApi.organizeClusters({ batch_id: "eval_round_r1" });
    expect(organized.applied).toBe(false);
    const diagnosed = await casesApi.autoDiagnoseBadcase({ query: "降噪耳机" });
    expect(diagnosed.case.id).toBe("cas_1");
    const overview = await casesApi.getCasesOverview({ project_id: "proj-1", days: 14 });
    expect(overview.kpis.active_clusters).toBe(1);

    const urls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(urls).toEqual([
      "/api/cases/import/eval",
      "/api/cases/organize",
      "/api/cases/auto-diagnose",
      "/api/cases/overview?project_id=proj-1&days=14",
    ]);
  });

  it("calls change-request approval endpoints", async () => {
    setStoredToken("tok-123");
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body =
        url.endsWith("/approve") || url.endsWith("/reject")
          ? JSON.parse(String(init?.body ?? "{}"))
          : undefined;
      return new Response(
        JSON.stringify({
          id: "chr_1",
          status: url.endsWith("/approve") ? "approved" : url.endsWith("/reject") ? "rejected" : "pending",
          ...(body ? { decision_note: (body as { note?: string }).note ?? null } : {}),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const list = await platformApi.listChangeRequests({ status: "pending" });
    expect(Array.isArray(list)).toBe(true);
    const created = await platformApi.createChangeRequest({
      kind: "telemetry.source.activate",
      title: "Activate",
      payload: { source_id: "tms_1" },
    });
    expect(created.id).toBe("chr_1");
    await platformApi.approveChangeRequest("chr_1", { note: "ok" });
    await platformApi.rejectChangeRequest("chr_1", { note: "no" });
    await platformApi.applyChangeRequest("chr_1");

    const urls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(urls).toEqual([
      "/api/platform/change-requests?status=pending",
      "/api/platform/change-requests",
      "/api/platform/change-requests/chr_1/approve",
      "/api/platform/change-requests/chr_1/reject",
      "/api/platform/change-requests/chr_1/apply",
    ]);
    const approveInit = fetchMock.mock.calls[2]?.[1] as RequestInit;
    expect(JSON.parse(String(approveInit.body))).toEqual({ note: "ok" });
  });

  it("calls experiment pause/resume routes and reads decision report fields", async () => {
    setStoredToken("tok-123");
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.endsWith("/experiments/exp-1/pause") && method === "POST") {
        return new Response(JSON.stringify({ id: "exp-1", status: "paused" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/experiments/exp-1/resume") && method === "POST") {
        return new Response(JSON.stringify({ id: "exp-1", status: "running" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/experiments/exp-1/report")) {
        return new Response(
          JSON.stringify({
            experiment_id: "exp-1",
            daily_series: [
              {
                date: "2026-12-15",
                variants: [
                  {
                    variant_key: "control",
                    is_control: true,
                    exposures: 2,
                    clicks: 1,
                    conversions: 0,
                    zero_results: 0,
                    ctr: 0.5,
                    cvr: 0,
                    zero_result_rate: 0,
                  },
                ],
              },
            ],
            ctr: {
              metric: "ctr",
              control_variant_key: "control",
              variants: [
                {
                  variant_key: "treatment",
                  is_control: false,
                  exposures: 25,
                  count: 10,
                  clicks: 10,
                  rate: 0.4,
                  control_rate: 0.2,
                  absolute_lift: 0.2,
                  relative_lift: 1,
                  z: 3.1,
                  p_value: 0.001,
                  significant: true,
                  direction: "up",
                  significance: "significant_positive",
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const paused = await experimentsApi.pauseExperiment("exp-1");
    expect(paused.status).toBe("paused");
    const resumed = await experimentsApi.resumeExperiment("exp-1");
    expect(resumed.status).toBe("running");
    const report = await experimentsApi.getReport("exp-1");
    expect(report.daily_series?.[0]?.date).toBe("2026-12-15");
    expect(report.ctr.variants[0]?.significance).toBe("significant_positive");

    const urls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(urls).toEqual([
      "/api/experiments/experiments/exp-1/pause",
      "/api/experiments/experiments/exp-1/resume",
      "/api/experiments/experiments/exp-1/report",
    ]);
    const methods = fetchMock.mock.calls.map(
      ([, init]) => (init as RequestInit | undefined)?.method,
    );
    expect(methods).toEqual(["POST", "POST", "GET"]);
  });

  it("calls /auth/change-password and returns the rotated token", async () => {
    setStoredToken("old-token");
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe("/api/platform/auth/change-password");
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual({
        current_password: "old-pass1",
        new_password: "new-pass123",
      });
      return new Response(
        JSON.stringify({
          ok: true,
          token: "vqsess.rotated",
          token_type: "bearer",
          expires_in: 3600,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await platformApi.changePassword({
      current_password: "old-pass1",
      new_password: "new-pass123",
    });
    expect(result).toMatchObject({
      ok: true,
      token: "vqsess.rotated",
      token_type: "bearer",
    });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer old-token");
  });

  it("covers the Wave 6A eval AI routes and exact cluster query params", async () => {
    setStoredToken("tok-123");
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/preannotate")) {
        return new Response(
          JSON.stringify({
            round_id: "r1",
            annotated: 2,
            source: "fallback",
            total: 2,
            remaining: 0,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/ai-insights")) {
        return new Response(
          JSON.stringify({
            round_id: "r1",
            summary: "summary",
            degradation_patterns: [],
            recommended_actions: [],
            source: "heuristic",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/push-to-cases")) {
        return new Response(JSON.stringify({ pushed: 1, cluster_ids: ["c1"] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ items: [{ cluster_id: "c1" }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const pre = await evalApi.preannotateRound("r1");
    expect(pre.annotated).toBe(2);
    const insights = await evalApi.aiInsights("r1");
    expect(insights.source).toBe("heuristic");
    const pushed = await evalApi.pushToCases("r1", { queries: ["q"] });
    expect(pushed.cluster_ids).toEqual(["c1"]);
    const clusters = await casesApi.listClusters({ status: "open", attention: true });
    expect(clusters[0]?.cluster_id).toBe("c1");
    const urls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(urls).toEqual([
      "/api/eval/rounds/r1/preannotate",
      "/api/eval/rounds/r1/ai-insights",
      "/api/eval/rounds/r1/push-to-cases",
      "/api/cases/clusters?status=open&attention=true",
    ]);
  });

  it("covers telemetry query sets, round query-set save, calibration lock, gate push and workbench summary routes", async () => {
    setStoredToken("tok-123");
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/query-sets/telemetry/preview")) {
        return new Response(JSON.stringify({ known: true, items: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/query-sets/telemetry")) {
        return new Response(JSON.stringify({ item: { id: "qset_1" }, items: [], summary: { known: true } }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/rounds/r1/query-sets")) {
        return new Response(JSON.stringify({ item: { id: "qset_2" }, items: [] }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/calibrations/cal-1/lock")) {
        return new Response(JSON.stringify({ locked_prompt: { calibration_run_id: "cal-1" } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/calibrations/lock")) {
        return new Response(JSON.stringify({ locked_prompt: null }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/gates/gate-1/push-to-cases")) {
        return new Response(JSON.stringify({ pushed: 1, cluster_ids: ["clu_1"] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/workbench/summary")) {
        return new Response(
          JSON.stringify({ project_id: "p1", pending_tasks: 2, pending_arbitrations: 1, total_pending: 3 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ round: { id: "evr_1" } }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const preview = await evalApi.previewTelemetryQuerySet("p1", {
      from: "2026-12-20T00:00:00.000Z",
      to: "2026-12-21T00:00:00.000Z",
      preset: "top_pv",
    });
    expect(preview.known).toBe(true);
    const created = await evalApi.createTelemetryQuerySet("p1", {
      from: "2026-12-20T00:00:00.000Z",
      to: "2026-12-21T00:00:00.000Z",
      preset: "zero_result",
      name: "zero",
    });
    expect(created.item.id).toBe("qset_1");
    const saved = await evalApi.saveRoundQuerySet("r1", { query_ids: ["q1"], name: "saved" });
    expect(saved.item.id).toBe("qset_2");
    const locked = await evalApi.lockCalibrationPrompt("p1", "cal-1");
    expect(locked.locked_prompt).toMatchObject({ calibration_run_id: "cal-1" });
    const unlocked = await evalApi.unlockCalibrationPrompt("p1");
    expect(unlocked.locked_prompt).toBeNull();
    const pushed = await evalApi.pushGateRegressedToCases("gate-1", { queries: ["q"] });
    expect(pushed.cluster_ids).toEqual(["clu_1"]);
    const summary = await evalApi.getWorkbenchSummary("p1");
    expect(summary.total_pending).toBe(3);
    const round = await evalApi.createRound("p1", {
      name: "cmp",
      source_mode: "connector",
      comparison_target: { type: "ruleset", ruleset_version: "rp-1" },
    });
    expect(round.round.id).toBe("evr_1");

    const calls = fetchMock.mock.calls.map(([input, init]) => ({
      url: String(input),
      method: (init as RequestInit | undefined)?.method ?? "GET",
      body: (init as RequestInit | undefined)?.body
        ? JSON.parse(String((init as RequestInit).body))
        : undefined,
    }));
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST /api/eval/projects/p1/query-sets/telemetry/preview",
      "POST /api/eval/projects/p1/query-sets/telemetry",
      "POST /api/eval/rounds/r1/query-sets",
      "POST /api/eval/projects/p1/calibrations/cal-1/lock",
      "DELETE /api/eval/projects/p1/calibrations/lock",
      "POST /api/eval/gates/gate-1/push-to-cases",
      "GET /api/eval/projects/p1/workbench/summary",
      "POST /api/eval/projects/p1/rounds",
    ]);
    expect(calls[7]!.body).toMatchObject({
      comparison_target: { type: "ruleset", ruleset_version: "rp-1" },
    });
  });
});
