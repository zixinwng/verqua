import { describe, expect, it } from "vitest";
import {
  createRulePilotClient,
  createSearchLabRuntime,
  type PipelineDefinition,
} from "../src/index.js";
import {
  compiledBlocklistOf,
  compiledRulesetOf,
  createFixtureAdapter,
  createMockRulePilot,
  fixtureItem,
  jsonResponse,
} from "./helpers.js";

const deliveredDefault: PipelineDefinition = {
  schema_version: "1.0",
  pipeline_id: "default",
  pipeline_version: "pl-delivered-v1",
  stages: [
    { stage_id: "recall", kind: "recall", provider: "adapter" },
    { stage_id: "reverse_rank", kind: "rank", provider: "reverse" },
  ],
};

describe("pipeline delivery client", () => {
  it("caches delivered profiles, sends ETag on refresh and fails open to cache", async () => {
    let nowMs = 1_000;
    let calls = 0;
    let mode: "ok" | "304" | "fail" = "ok";
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (mode === "fail") return jsonResponse({ error: "down" }, { status: 500 });
      if (mode === "304") {
        expect(headers["if-none-match"]).toBe('"pls-1"');
        return new Response(null, { status: 304 });
      }
      return jsonResponse(
        { profiles: [deliveredDefault, { schema_version: "1.0", stages: "bad" }] },
        { headers: { etag: '"pls-1"' } },
      );
    }) as typeof fetch;
    const client = createRulePilotClient({
      baseUrl: "https://rulepilot.test",
      deliveryToken: "token",
      projectId: "proj_1",
      activeTtlMs: 100,
      startPolling: false,
      fetch: fetchImpl,
      now: () => nowMs,
    });

    const first = await client.getActivePipelines();
    expect(calls).toBe(1);
    expect(first && Object.keys(first)).toEqual(["default"]);
    expect(first?.default?.pipeline_version).toBe("pl-delivered-v1");

    await client.getActivePipelines();
    expect(calls).toBe(1);
    expect(client.getCachedPipelines()?.default?.pipeline_id).toBe("default");

    nowMs += 200;
    mode = "304";
    const refreshed = await client.getActivePipelines();
    expect(calls).toBe(2);
    expect(refreshed?.default?.pipeline_version).toBe("pl-delivered-v1");

    nowMs += 200;
    mode = "fail";
    const degraded = await client.getActivePipelines();
    expect(calls).toBe(3);
    expect(degraded?.default?.pipeline_version).toBe("pl-delivered-v1");
    client.stop();
  });
});

describe("runtime delivered pipeline override", () => {
  it("merges a delivered default profile over the built-in default before resolution", async () => {
    const adapter = createFixtureAdapter({
      candidates: [
        fixtureItem({ item_id: "a", score: 1 }),
        fixtureItem({ item_id: "b", score: 2 }),
      ],
    });
    const mock = createMockRulePilot({
      ruleset: compiledRulesetOf([]),
      blocklist: compiledBlocklistOf(),
      pipelines: [deliveredDefault],
    });
    const runtime = createSearchLabRuntime({
      adapter,
      rulepilot: {
        baseUrl: "https://rulepilot.test",
        deliveryToken: "token",
        startPolling: false,
        fetch: mock.fetch,
      },
      pipeline: {
        providers: {
          rank: {
            reverse: {
              async rank(input) {
                return {
                  order: [...input.candidates]
                    .reverse()
                    .map((candidate) => ({
                      item_id: candidate.item_id,
                      score: candidate.score,
                    })),
                };
              },
            },
          },
        },
      },
    });
    try {
      const response = await runtime.search({ query: "phone", top_k: 5 });
      expect(response.items.map((item) => item.item_id)).toEqual(["b", "a"]);
      expect(response.meta.pipeline_id).toBe("default");
      expect(response.meta.pipeline_version).toBe("pl-delivered-v1");
      expect(response.meta.stage_traces.map((trace) => trace.stage_id)).toEqual([
        "recall",
        "reverse_rank",
      ]);
    } finally {
      runtime.close();
    }
  });
});
