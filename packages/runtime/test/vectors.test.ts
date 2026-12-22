import { describe, expect, it } from "vitest";
import {
  SearchError,
  bucketFor,
  createDefaultProviders,
  createSearchLabRuntime,
  executePipeline,
  mergeProviderRegistries,
  normalizeQuery,
  queryHash,
  resolveUnitId,
  validatePipelineDefinition,
  type AdMixProvider,
  type AssignmentConfig,
  type CompiledBlocklist,
  type CompiledRuleset,
  type PipelineDefinition,
  type ProviderRegistry,
  type RecallProvider,
  type RerankProvider,
  type RuntimeSearchRequest,
  type SearchAdapterItem,
  type SearchWarning,
} from "../src/index.js";
import {
  compiledBlocklistOf,
  compiledRulesetOf,
  createFixtureAdapter,
  createMockRulePilot,
  fixtureItem,
  jsonResponse,
  loadVector,
} from "./helpers.js";

interface QueryHashCase {
  id: string;
  description: string;
  input: { query: string };
  expected: { query_hash: string };
}

interface BucketingCase {
  id: string;
  description: string;
  input: {
    unit: "user" | "session" | "query" | "request";
    unit_id: string;
    layer_id: string;
    salt: string;
    query?: string;
    trace_id?: string;
    user_context?: { user_id?: string; session_id?: string };
  };
  expected: { bucket: number; unit_id: string };
}

interface PipelineCase {
  id: string;
  description: string;
  input: {
    request: RuntimeSearchRequest;
    candidates: SearchAdapterItem[];
    byId?: Record<string, SearchAdapterItem>;
    resultsByQuery?: Record<string, SearchAdapterItem[]>;
    supportsFetchByIds?: boolean;
    ruleset: CompiledRuleset;
    blocklist: CompiledBlocklist;
  };
  expected: {
    item_ids: string[];
    policy_blocked: boolean;
    applied_rules_count: number;
    warnings: string[];
    upstream_queries: string[];
    expanded_queries?: string[];
    total: number;
  };
}

interface FailOpenCase {
  id: string;
  description: string;
  input: {
    request: RuntimeSearchRequest;
    candidates: SearchAdapterItem[];
    byId?: Record<string, SearchAdapterItem>;
    ruleset?: CompiledRuleset;
    blocklist?: CompiledBlocklist;
    trafficlab_config?: AssignmentConfig;
    faults: {
      rulepilot?: "unreachable" | "invalid" | "timeout" | "500";
      trafficlab?: "unreachable" | "invalid" | "timeout" | "500";
      caseloop?: "unreachable" | "timeout" | "500";
      warmup?: boolean;
      rulepilot_request_timeout_ms?: number;
      trafficlab_request_timeout_ms?: number;
    };
  };
  expected: {
    item_ids: string[];
    policy_blocked: boolean;
    ruleset_version: string | null;
    blocklist_version: string | null;
    experiment_id: string | null;
    variant_key: string | null;
    caseloop_attempts?: number;
  };
}

const VECTOR_FILES = [
  "query-hash.json",
  "bucketing.json",
  "pipeline.json",
  "fail-open.json",
  "stage-pipeline.json",
];

describe("golden vector metadata", () => {
  for (const file of VECTOR_FILES) {
    it(`${file} exposes vector_version, contract_version and sorted cases`, () => {
      const vector = loadVector<{ id: string; input: unknown; expected: unknown }>(file);
      expect(vector.vector_version).toBeGreaterThanOrEqual(1);
      expect(vector.contract_version).toBe("2.0.1");
      expect(vector.cases.length).toBeGreaterThan(0);
      for (const testCase of vector.cases) {
        expect(typeof testCase.id).toBe("string");
        expect(testCase.input).toBeDefined();
        expect(testCase.expected).toBeDefined();
      }
      const ids = vector.cases.map((testCase) => testCase.id);
      expect(ids).toEqual([...ids].sort());
    });
  }
});

describe("query_hash golden vectors", () => {
  const vector = loadVector<QueryHashCase>("query-hash.json");
  for (const testCase of vector.cases) {
    it(`${testCase.id}: ${testCase.description}`, () => {
      expect(queryHash(testCase.input.query)).toBe(testCase.expected.query_hash);
    });
  }
});

describe("bucketing golden vectors", () => {
  const vector = loadVector<BucketingCase>("bucketing.json");
  for (const testCase of vector.cases) {
    it(`${testCase.id}: ${testCase.description}`, () => {
      const { unit, unit_id, layer_id, salt } = testCase.input;
      expect(bucketFor(unit_id, layer_id, salt)).toBe(testCase.expected.bucket);
      const resolved = resolveUnitId({
        assignmentUnit: unit,
        queryHash: testCase.input.query ? queryHash(testCase.input.query) : "q".repeat(64),
        traceId: testCase.input.trace_id ?? "trace",
        userContext: testCase.input.user_context,
      });
      expect(resolved).toBe(testCase.expected.unit_id);
    });
  }
});

describe("pipeline golden vectors", () => {
  const vector = loadVector<PipelineCase>("pipeline.json");
  for (const testCase of vector.cases) {
    it(`${testCase.id}: ${testCase.description}`, async () => {
      const adapter = createFixtureAdapter({
        candidates: testCase.input.candidates,
        byId: testCase.input.byId,
        resultsByQuery: testCase.input.resultsByQuery,
        supportsFetchByIds: testCase.input.supportsFetchByIds,
      });
      const mock = createMockRulePilot({
        ruleset: testCase.input.ruleset,
        blocklist: testCase.input.blocklist,
      });
      const runtime = createSearchLabRuntime({
        adapter,
        rulepilot: {
          baseUrl: "https://rulepilot.test",
          deliveryToken: "token",
          startPolling: false,
          fetch: mock.fetch,
        },
      });
      const response = await runtime.search(testCase.input.request);
      runtime.close();

      expect(response.items.map((item) => item.item_id)).toEqual(testCase.expected.item_ids);
      expect(response.total).toBe(testCase.expected.total);
      expect(response.meta.policy_blocked).toBe(testCase.expected.policy_blocked);
      expect(response.meta.applied_rules_count).toBe(testCase.expected.applied_rules_count);
      expect(response.meta.warnings.map((warning) => warning.code).sort()).toEqual(
        [...testCase.expected.warnings].sort(),
      );
      expect(adapter.searchCalls.map((call) => call.query)).toEqual(
        testCase.expected.upstream_queries,
      );
      if (testCase.expected.expanded_queries) {
        expect(response.meta.expanded_queries).toEqual(testCase.expected.expanded_queries);
      }
      expect(response.meta.blocklist_version).toBe(testCase.input.blocklist.blocklist_version);
    });
  }
});

describe("fail-open golden vectors", () => {
  const vector = loadVector<FailOpenCase>("fail-open.json");
  for (const testCase of vector.cases) {
    it(`${testCase.id}: ${testCase.description}`, async () => {
      const faults = testCase.input.faults;
      let caseloopAttempts = 0;
      const mock = createMockRulePilot({
        ruleset: testCase.input.ruleset ?? compiledRulesetOf([]),
        blocklist: testCase.input.blocklist ?? compiledBlocklistOf(),
      });

      const baseFetch = mock.fetch;
      let state: "ok" | "fault" = faults.warmup ? "ok" : "fault";
      const faultFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input.toString();
        if (url.includes("/v1/ingest/badcases")) {
          caseloopAttempts += 1;
          if (faults.caseloop === "timeout") return new Promise<Response>(() => undefined);
          if (faults.caseloop === "unreachable" || faults.caseloop === "500") {
            throw new TypeError("caseloop down");
          }
          return jsonResponse({ ingested: 1 });
        }
        if (state === "ok") return baseFetch(input, init);
        const fault = url.includes("trafficlab.test") ? faults.trafficlab : faults.rulepilot;
        if (fault === "timeout") return new Promise<Response>(() => undefined);
        if (fault === "invalid") return new Response("{broken", { status: 200 });
        if (fault === "500") return new Response("boom", { status: 500 });
        if (fault === "unreachable") throw new TypeError("fetch failed");
        return baseFetch(input, init);
      }) as typeof fetch;

      const trafficlabFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input.toString();
        if (!url.includes("trafficlab.test")) return faultFetch(input, init);
        if (state === "ok") return jsonResponse(testCase.input.trafficlab_config ?? { config_version: 1, experiments: [] });
        if (faults.trafficlab === "timeout") return new Promise<Response>(() => undefined);
        if (faults.trafficlab === "invalid") return new Response("{broken", { status: 200 });
        if (faults.trafficlab === "500") return new Response("boom", { status: 500 });
        throw new TypeError("trafficlab down");
      }) as typeof fetch;

      const hasRulePilot = Boolean(
        testCase.input.ruleset || testCase.input.blocklist || faults.rulepilot,
      );
      const adapter = createFixtureAdapter({
        candidates: testCase.input.candidates,
        byId: testCase.input.byId,
      });
      const runtime = createSearchLabRuntime({
        adapter,
        rulepilot: hasRulePilot
          ? {
              baseUrl: "https://rulepilot.test",
              deliveryToken: "token",
              startPolling: false,
              requestTimeoutMs: faults.rulepilot_request_timeout_ms ?? 1000,
              fetch: faultFetch,
            }
          : undefined,
        trafficlab: testCase.input.trafficlab_config
          ? {
              baseUrl: "https://trafficlab.test",
              token: "token",
              startPolling: false,
              flushIntervalMs: 0,
              requestTimeoutMs: faults.trafficlab_request_timeout_ms ?? 1000,
              fetch: trafficlabFetch,
            }
          : undefined,
        caseloop: {
          baseUrl: "https://caseloop.test",
          ingestToken: "secret",
          zeroResultSampleRate: 1,
          startFlushTimer: false,
          flushIntervalMs: 0,
          random: () => 0,
          fetch: faultFetch,
        },
      });

      if (faults.warmup) {
        await runtime.trafficlab?.refreshConfig();
        await runtime.search(testCase.input.request);
        await runtime.caseloop?.flush();
        caseloopAttempts = 0;
        state = "fault";
        await runtime.trafficlab?.refreshConfig();
      }

      const response = await runtime.search(testCase.input.request);
      await runtime.caseloop?.flush();
      runtime.close();

      expect(response.items.map((item) => item.item_id)).toEqual(testCase.expected.item_ids);
      expect(response.meta.policy_blocked).toBe(testCase.expected.policy_blocked);
      expect(response.meta.ruleset_version).toBe(testCase.expected.ruleset_version);
      expect(response.meta.blocklist_version).toBe(testCase.expected.blocklist_version);
      expect(response.meta.experiment_id).toBe(testCase.expected.experiment_id);
      expect(response.meta.variant_key).toBe(testCase.expected.variant_key);
      if (testCase.expected.caseloop_attempts !== undefined) {
        expect(caseloopAttempts).toBe(testCase.expected.caseloop_attempts);
      }
    });
  }
});

interface StagePipelineCase {
  id: string;
  description: string;
  input: {
    request: RuntimeSearchRequest & { user_context?: Record<string, string> };
    adapter_candidates?: SearchAdapterItem[];
    ruleset?: CompiledRuleset;
    blocklist?: CompiledBlocklist;
    pipeline: PipelineDefinition;
    fakes?: {
      recall?: Record<string, SearchAdapterItem[] | { mode: "error"; code?: string }>;
      rerank?: Record<string, { mode: "hang" }>;
      ad_mix?: Record<string, { items: SearchAdapterItem[] }>;
    };
  };
  expected: {
    items?: Array<{ item_id: string; score: number; source: string | null }>;
    warnings?: string[];
    applied_rules_count?: number;
    total_candidates?: number;
    trace_statuses?: Array<[string, string]>;
    error_code?: string;
  };
}

describe("stage pipeline golden vectors", () => {
  const vector = loadVector<StagePipelineCase>("stage-pipeline.json");
  for (const testCase of vector.cases) {
    it(`${testCase.id}: ${testCase.description}`, async () => {
      const { input, expected } = testCase;
      const adapter = createFixtureAdapter({
        candidates: input.adapter_candidates ?? [],
      });
      const custom: ProviderRegistry = {};
      if (input.fakes?.recall) {
        const recall: Record<string, RecallProvider> = {};
        for (const [name, spec] of Object.entries(input.fakes.recall)) {
          recall[name] = Array.isArray(spec)
            ? { async search() { return { items: spec }; } }
            : {
                async search() {
                  throw new SearchError(spec.code ?? "UPSTREAM_FAILED", "injected recall failure");
                },
              };
        }
        custom.recall = recall;
      }
      if (input.fakes?.rerank) {
        const rerank: Record<string, RerankProvider> = {};
        for (const [name, spec] of Object.entries(input.fakes.rerank)) {
          rerank[name] = {
            rerank() {
              if (spec.mode === "hang") return new Promise(() => {});
              return Promise.resolve({ order: [] });
            },
          };
        }
        custom.rerank = rerank;
      }
      if (input.fakes?.ad_mix) {
        const adMix: Record<string, AdMixProvider> = {};
        for (const [name, spec] of Object.entries(input.fakes.ad_mix)) {
          adMix[name] = { async fetchAds() { return { items: spec.items }; } };
        }
        custom.ad_mix = adMix;
      }

      const warnings: SearchWarning[] = [];
      const applied = new Set<string>();
      const run = () =>
        executePipeline({
          definition: validatePipelineDefinition(input.pipeline),
          request: input.request,
          providers: mergeProviderRegistries(createDefaultProviders(adapter), custom),
          adapter,
          top_k: input.request.top_k ?? 10,
          normalized_query: normalizeQuery(input.request.query),
          trace_id: "vector",
          query_hash: queryHash(input.request.query),
          assignment: null,
          ruleset: input.ruleset ?? null,
          blocklist: input.blocklist ?? compiledBlocklistOf(),
          warnings,
          applied,
          now: () => Date.parse("2026-12-13T00:00:00Z"),
        });

      if (expected.error_code) {
        await expect(run()).rejects.toMatchObject({
          name: "SearchError",
          code: expected.error_code,
        });
        return;
      }
      const result = await run();
      expect(
        result.items.map((item) => ({
          item_id: item.item_id,
          score: item.score,
          source: item.source ?? null,
        })),
      ).toEqual(expected.items);
      if (expected.warnings) {
        expect(warnings.map((warning) => warning.code)).toEqual(expected.warnings);
      }
      if (expected.applied_rules_count !== undefined) {
        expect(applied.size).toBe(expected.applied_rules_count);
      }
      if (expected.total_candidates !== undefined) {
        expect(result.total_candidates).toBe(expected.total_candidates);
      }
      if (expected.trace_statuses) {
        expect(result.stage_traces.map((trace) => [trace.stage_id, trace.status])).toEqual(
          expected.trace_statuses,
        );
      }
    });
  }
});

describe("vector loader rejects drift", () => {
  it("keeps fixture defaults centralized", () => {
    expect(fixtureItem({ item_id: "x" })).toMatchObject({ item_id: "x", score: 1 });
    expect(compiledBlocklistOf().blocklist_version).toBe("gb-v1");
    expect(compiledRulesetOf([]).ruleset_version).toBe("rp-main-v1");
  });
});
