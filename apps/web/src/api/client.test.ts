import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  apiRequest,
  casesApi,
  evalApi,
  getStoredToken,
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
});
