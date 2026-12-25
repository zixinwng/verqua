import { describe, expect, it } from "vitest";
import type { CompiledBlocklist } from "../src/types.js";
import {
  DEFAULT_SUGGEST_WEIGHTS,
  executeSuggest,
  type DeliveredSuggestConfig,
  type SuggestSnapshotEntry,
} from "../src/suggest/index.js";

function makeConfig(
  overrides: Partial<DeliveredSuggestConfig> = {},
): DeliveredSuggestConfig {
  return {
    project_id: "proj_demo",
    enabled: true,
    mode: "builtin",
    external_endpoint_url: null,
    provider_preset: "verqua_v1",
    auth_header: null,
    transform_config: {},
    timeout_ms: 40,
    failure_policy: "fail_open",
    weights: { ...DEFAULT_SUGGEST_WEIGHTS },
    zero_result_guard_threshold: 0.5,
    lookback_days: 30,
    snapshot_version: "snap_v1",
    snapshot: [],
    ...overrides,
  };
}

function makeBlocklist(queries: Array<{ pattern: string; mode: "exact" | "contains" }>): CompiledBlocklist {
  return {
    blocklist_version: "gb-v1",
    blocked_queries: queries,
    blocked_items: [],
    blocked_categories: [],
    blocked_shops: [],
  };
}

describe("suggest engine (builtin)", () => {
  const sampleSnapshot: SuggestSnapshotEntry[] = [
    { text: "无线降噪耳机", source: "telemetry", pv: 100, ctr: 0.25, manual_boost: 0 },
    { text: "Sony 无线降噪耳机", source: "telemetry", pv: 500, ctr: 0.35, manual_boost: 0 },
    { text: "降噪豆", source: "dictionary", pv: 0, ctr: 0, manual_boost: 1 },
    { text: "蓝牙耳机", source: "telemetry", pv: 300, ctr: 0.2, manual_boost: 0 },
    { text: "违禁商品", source: "dictionary", pv: 0, ctr: 0, manual_boost: 5 },
    { text: "小众词", source: "dictionary", pv: 0, ctr: 0, manual_boost: 2, pinyin_override: "xzc" },
  ];

  it("returns empty items with disabled provider_mode when config is missing or disabled", async () => {
    const resNull = await executeSuggest(null, { prefix: "耳机" }, null);
    expect(resNull.items).toEqual([]);
    expect(resNull.meta.provider_mode).toBe("disabled");
    expect(resNull.meta.fail_open).toBe(false);

    const resOff = await executeSuggest(
      makeConfig({ enabled: false, snapshot: sampleSnapshot }),
      { prefix: "耳机" },
      null,
    );
    expect(resOff.items).toEqual([]);
    expect(resOff.meta.provider_mode).toBe("disabled");
    expect(resOff.meta.fail_open).toBe(false);
  });

  it("returns empty items safely for empty or whitespace-only prefix", async () => {
    let fetchCalled = false;
    const res = await executeSuggest(
      makeConfig({
        mode: "external",
        external_endpoint_url: "https://suggest.example.test",
        snapshot: sampleSnapshot,
      }),
      { prefix: "   " },
      null,
      {
        fetch: async () => {
          fetchCalled = true;
          return new Response(JSON.stringify({ items: [] }));
        },
      },
    );
    expect(res.items).toEqual([]);
    expect(res.meta.fail_open).toBe(false);
    expect(fetchCalled).toBe(false);
  });

  it("ranks exact prefix matches above substring matches even with lower PV", async () => {
    const res = await executeSuggest(
      makeConfig({ snapshot: sampleSnapshot }),
      { prefix: "无线降", limit: 5 },
      null,
    );
    expect(res.items.map((item) => item.text)).toEqual([
      "无线降噪耳机",
      "Sony 无线降噪耳机",
    ]);
    expect(res.meta.provider_mode).toBe("builtin");
    expect(res.meta.fail_open).toBe(false);
    expect(res.meta.took_ms).toBeGreaterThanOrEqual(0);
  });

  it("matches Chinese terms by pinyin initials and pinyin_override", async () => {
    const res = await executeSuggest(
      makeConfig({ snapshot: sampleSnapshot }),
      { prefix: "lyej" },
      null,
    );
    expect(res.items.some((item) => item.text === "蓝牙耳机")).toBe(true);

    const resOverride = await executeSuggest(
      makeConfig({ snapshot: sampleSnapshot }),
      { prefix: "xzc" },
      null,
    );
    expect(resOverride.items.map((item) => item.text)).toEqual(["小众词"]);
  });

  it("strips items matching two-level global/project blocklist", async () => {
    const blocklist = makeBlocklist([{ pattern: "违禁", mode: "contains" }]);
    const res = await executeSuggest(
      makeConfig({ snapshot: sampleSnapshot }),
      { prefix: "违" },
      blocklist,
    );
    expect(res.items).toEqual([]);
  });
});

describe("suggest external adapter & hybrid mode", () => {
  const builtinSnapshot: SuggestSnapshotEntry[] = [
    { text: "耳机降噪", source: "telemetry", pv: 200, ctr: 0.2, manual_boost: 0 },
    { text: "耳机无线", source: "telemetry", pv: 150, ctr: 0.18, manual_boost: 0 },
    { text: "耳机蓝牙", source: "telemetry", pv: 120, ctr: 0.15, manual_boost: 0 },
    { text: "耳机运动", source: "telemetry", pv: 100, ctr: 0.1, manual_boost: 0 },
  ];

  it("fails open in external mode on timeout returning empty items", async () => {
    const res = await executeSuggest(
      makeConfig({
        mode: "external",
        external_endpoint_url: "https://suggest.example.test",
        timeout_ms: 25,
      }),
      { prefix: "耳机" },
      null,
      {
        fetch: async (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("should abort")), 500);
            init?.signal?.addEventListener("abort", () => {
              clearTimeout(timer);
              reject(new DOMException("aborted", "AbortError"));
            });
          }),
      },
    );
    expect(res.items).toEqual([]);
    expect(res.meta.provider_mode).toBe("external");
    expect(res.meta.fail_open).toBe(true);
  });

  it("falls back to built-in suggestions in hybrid mode when external returns 503", async () => {
    const res = await executeSuggest(
      makeConfig({
        mode: "hybrid",
        external_endpoint_url: "https://suggest.example.test",
        snapshot: builtinSnapshot,
      }),
      { prefix: "耳机", limit: 3 },
      null,
      {
        fetch: async () => new Response("unavailable", { status: 503 }),
      },
    );
    expect(res.items.length).toBe(3);
    expect(res.items.every((item) => item.source.startsWith("builtin"))).toBe(true);
    expect(res.meta.provider_mode).toBe("hybrid");
    expect(res.meta.fail_open).toBe(true);
  });

  it("deduplicates and fills remaining slots from built-in in hybrid mode", async () => {
    const res = await executeSuggest(
      makeConfig({
        mode: "hybrid",
        external_endpoint_url: "https://suggest.example.test",
        snapshot: builtinSnapshot,
      }),
      { prefix: "耳机", limit: 5 },
      null,
      {
        fetch: async () =>
          new Response(
            JSON.stringify({
              items: [
                { text: "耳机降噪", score: 0.99, source: "ext_trie" },
                { text: "耳机定制版", score: 0.95, source: "ext_trie", tag: "new" },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      },
    );
    expect(res.meta.fail_open).toBe(false);
    expect(res.items.map((item) => item.text)).toEqual([
      "耳机降噪",
      "耳机定制版",
      "耳机无线",
      "耳机蓝牙",
      "耳机运动",
    ]);
    expect(res.items[1]!.tag).toBe("new");
  });

  it("strips blocked terms returned by external provider", async () => {
    const blocklist = makeBlocklist([{ pattern: "违禁词", mode: "exact" }]);
    const res = await executeSuggest(
      makeConfig({
        mode: "external",
        external_endpoint_url: "https://suggest.example.test",
      }),
      { prefix: "测试" },
      blocklist,
      {
        fetch: async () =>
          new Response(
            JSON.stringify({
              items: [
                { text: "违禁词", score: 1.0 },
                { text: "安全推荐词", score: 0.9 },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      },
    );
    expect(res.items.map((item) => item.text)).toEqual(["安全推荐词"]);
  });

  it("supports es_completion and custom_json_mapping presets", async () => {
    const esRes = await executeSuggest(
      makeConfig({
        mode: "external",
        provider_preset: "es_completion",
        external_endpoint_url: "https://es.example.test/products/_search",
      }),
      { prefix: "耳机", limit: 3 },
      null,
      {
        fetch: async () =>
          new Response(
            JSON.stringify({
              suggest: {
                verqua_suggest: [
                  {
                    options: [
                      { text: "耳机 Pro", _score: 12 },
                      { text: "耳机 Mini", _score: 8 },
                    ],
                  },
                ],
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      },
    );
    expect(esRes.items.map((item) => item.text)).toEqual(["耳机 Pro", "耳机 Mini"]);
    expect(esRes.meta.fail_open).toBe(false);

    const customRes = await executeSuggest(
      makeConfig({
        mode: "external",
        provider_preset: "custom_json_mapping",
        external_endpoint_url: "https://custom.example.test/auto",
        transform_config: {
          items_path: "data.suggestions",
          text_field: "label",
          score_field: "weight",
          tag_field: "badge",
        },
      }),
      { prefix: "耳机", limit: 2 },
      null,
      {
        fetch: async () =>
          new Response(
            JSON.stringify({
              data: {
                suggestions: [
                  { label: "自定义耳机 A", weight: 0.88, badge: "hot" },
                ],
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      },
    );
    expect(customRes.items).toEqual([
      {
        text: "自定义耳机 A",
        score: 0.88,
        source: "external",
        tag: "hot",
      },
    ]);
  });
});
