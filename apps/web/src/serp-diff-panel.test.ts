import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import SerpDiffPanel from "./components/rules/SerpDiffPanel.vue";
import { createTestApp } from "./test/helpers";
import type { SerpItemDiff, SerpQueryDiff } from "./api/types";
import {
  deriveSerpQuery,
  serpQueriesFromSandboxPreview,
  serpQueriesFromSnapshot,
} from "./utils/serpDiff";

function item(overrides: Partial<SerpItemDiff> = {}): SerpItemDiff {
  return {
    item_id: "sku_1",
    title: "商品 1",
    category: "耳机",
    brand: "声学",
    shop_id: "shop_1",
    price: 199,
    image_url: "",
    before_rank: null,
    after_rank: null,
    movement: "same",
    rank_delta: null,
    before_score: null,
    after_score: null,
    score_delta: null,
    matched_rules: [],
    ...overrides,
  };
}

const QUERIES: SerpQueryDiff[] = [
  {
    query: "降噪耳机",
    effective_query: "降噪耳机 无线",
    expanded_queries: ["主动降噪耳机"],
    items: [
      item({
        item_id: "sku_up",
        title: "上升商品",
        before_rank: 2,
        after_rank: 1,
        movement: "up",
        rank_delta: 1,
        before_score: 0.5,
        after_score: 0.82,
        score_delta: 0.32,
        matched_rules: [
          {
            rule_id: "rul_boost",
            type: "boost",
            match_mode: "exact",
            match_pattern: "降噪耳机",
            priority: 10,
            scope: "item",
          },
        ],
      }),
      item({
        item_id: "sku_new",
        title: "新品商品",
        before_rank: null,
        after_rank: 2,
        movement: "new",
      }),
      item({
        item_id: "sku_down",
        title: "下降商品",
        before_rank: 1,
        after_rank: 3,
        movement: "down",
        rank_delta: -2,
      }),
      item({
        item_id: "sku_same",
        title: "不变商品",
        before_rank: 3,
        after_rank: 4,
        movement: "same",
        rank_delta: -1,
      }),
    ],
    blocked_items: [
      item({
        item_id: "sku_blocked",
        title: "被拦截商品",
        before_rank: 4,
        movement: "blocked",
      }),
    ],
    matched_rules: [],
    conflicts: {
      blocking: [
        {
          code: "boost_bury_stacking",
          severity: "blocking",
          rule_ids: ["rul_boost", "rul_bury"],
          match: { mode: "exact", pattern: "降噪耳机" },
        },
      ],
      warnings: [],
      conflicts: [],
    },
    warnings: [],
    policy_blocked: true,
  },
  {
    query: "机械键盘",
    effective_query: "机械键盘",
    expanded_queries: [],
    items: [item({ item_id: "sku_kb", title: "键盘商品", before_rank: 1, after_rank: 1, movement: "same" })],
    blocked_items: [],
    matched_rules: [],
    conflicts: { blocking: [], warnings: [], conflicts: [] },
    warnings: [],
    policy_blocked: false,
  },
];

describe("SerpDiffPanel", () => {
  it("renders visual before/after diff rows, movement badges, scores, rules, conflicts and blocked items", () => {
    const ctx = createTestApp();
    const wrapper = mount(SerpDiffPanel, {
      props: { queries: QUERIES, title: "SERP 对比" },
      global: { plugins: [ctx.i18n] },
    });

    expect(wrapper.find(".diff-panel").exists()).toBe(true);
    expect(wrapper.text()).toContain("SERP 对比");
    expect(wrapper.text()).toContain("规则前");
    expect(wrapper.text()).toContain("规则后");
    expect(wrapper.text()).toContain("降噪耳机");
    expect(wrapper.text()).toContain("生效查询: 降噪耳机 无线");
    expect(wrapper.text()).toContain("扩展查询：主动降噪耳机");

    expect(wrapper.find('[data-test="serp-query-tab-0"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.findAll('[data-test="serp-before-item"]')).toHaveLength(4);
    expect(wrapper.findAll('[data-test="serp-after-item"]')).toHaveLength(4);
    const afterRows = wrapper.findAll('[data-test="serp-after-item"]');
    expect(afterRows[0]?.text()).toContain("上升商品");
    expect(afterRows[0]?.text()).toContain("↑1");
    expect(afterRows[0]?.text()).toContain("得分 0.820");
    expect(afterRows[0]?.text()).toContain("变化 +0.320");
    expect(afterRows[0]?.text()).toContain("加权");
    expect(afterRows[1]?.text()).toContain("NEW");
    expect(afterRows[2]?.text()).toContain("↓2");
    expect(afterRows[3]?.text()).toContain("不变");

    const conflicts = wrapper.find('[data-test="serp-diff-conflicts"]');
    expect(conflicts.exists()).toBe(true);
    expect(conflicts.text()).toContain("阻塞");
    expect(conflicts.text()).toContain("同一匹配条件同时配置了加权与降权规则");
    expect(conflicts.text()).toContain("rul_boost, rul_bury");
    expect(conflicts.text()).toContain("exact 降噪耳机");

    const blocked = wrapper.find('[data-test="serp-diff-blocked"]');
    expect(blocked.exists()).toBe(true);
    expect(blocked.text()).toContain("被拦截商品");
    expect(blocked.text()).toContain("BLOCKED");
    expect(wrapper.text()).toContain("查询命中全局黑名单，已整体拦截");
  });

  it("switches between representative queries via query tabs", async () => {
    const ctx = createTestApp();
    const wrapper = mount(SerpDiffPanel, {
      props: { queries: QUERIES },
      global: { plugins: [ctx.i18n] },
    });
    await wrapper.find('[data-test="serp-query-tab-1"]').trigger("click");
    expect(wrapper.find('[data-test="serp-query-tab-1"]').attributes("aria-selected")).toBe("true");
    expect(wrapper.text()).toContain("机械键盘");
    expect(wrapper.text()).toContain("键盘商品");
    expect(wrapper.find('[data-test="serp-diff-conflicts"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="serp-diff-blocked"]').exists()).toBe(false);
  });

  it("renders readable shop and hierarchical category rule labels from payloads", () => {
    const ctx = createTestApp();
    const payloadQueries: SerpQueryDiff[] = [
      {
        ...QUERIES[0]!,
        items: [
          item({
            item_id: "sku_shop",
            title: "德龙咖啡机",
            before_rank: 2,
            after_rank: 1,
            movement: "up",
            rank_delta: 1,
            matched_rules: [
              {
                rule_id: "rul_shop_boost",
                type: "boost",
                match_mode: "contains",
                match_pattern: "咖啡机",
                priority: 100,
                scope: "item",
                payload: {
                  scope: "shops",
                  values: ["shop_vip"],
                  mode: "multiply",
                  weight: 1.5,
                },
              },
            ],
          }),
          item({
            item_id: "sku_cat",
            title: "保护膜",
            before_rank: 1,
            after_rank: 2,
            movement: "down",
            rank_delta: -1,
            matched_rules: [
              {
                rule_id: "rul_cat_bury",
                type: "bury",
                match_mode: "contains",
                match_pattern: "手机膜",
                priority: 90,
                scope: "item",
                payload: {
                  scope: "categories",
                  parent_category: "配件",
                  sub_categories: ["保护膜", "支架"],
                  mode: "multiply",
                  multiplier: 0.5,
                },
              },
            ],
          }),
        ],
        blocked_items: [],
        conflicts: { blocking: [], warnings: [], conflicts: [] },
      },
    ];
    const wrapper = mount(SerpDiffPanel, {
      props: { queries: payloadQueries },
      global: { plugins: [ctx.i18n] },
    });
    const text = wrapper.text();
    expect(text).toContain("商家「shop_vip」×1.5");
    expect(text).toContain("类目「配件」下 保护膜、支架 ×0.5");
    expect(text).not.toContain("加权提升 · 咖啡机");
  });

  it("renders empty state when there are no queries", () => {
    const ctx = createTestApp();
    const wrapper = mount(SerpDiffPanel, {
      props: { queries: [] },
      global: { plugins: [ctx.i18n] },
    });
    expect(wrapper.text()).toContain("暂无可对比的 SERP 结果");
  });

  it("derives legacy sandbox preview and snapshot data without serp_diff", () => {
    const derived = deriveSerpQuery({
      query: "降噪耳机",
      beforeItems: [
        { item_id: "a", title: "A", rank: 1, score: 1 },
        { item_id: "b", title: "B", rank: 2, score: 0.5 },
      ],
      resultItems: [
        { item_id: "b", title: "B", rank: 1, score: 0.9 },
        { item_id: "c", title: "C", rank: 2, score: 0.7 },
      ],
      blockedItemIds: ["a"],
      effectiveQuery: "降噪耳机 无线",
      expandedQueries: ["主动降噪耳机"],
      conflicts: { blocking: [], warnings: [{ code: "rule_expiring_soon" }] },
    });
    expect(derived.items.map((entry) => [entry.item_id, entry.movement])).toEqual([
      ["b", "up"],
      ["c", "new"],
    ]);
    expect(derived.items[0]?.score_delta).toBe(0.4);
    expect(derived.blocked_items.map((entry) => entry.item_id)).toEqual(["a"]);

    const legacyPreview = serpQueriesFromSandboxPreview(
      {
        ruleset: {},
        blocklist: {} as never,
        conflicts: [],
        result: {
          effective_query: "降噪耳机 无线",
          items: [{ item_id: "c", title: "C", rank: 1, score: 0.7 }],
          blocked_item_ids: ["a"],
        },
        before_items: [{ item_id: "a", title: "A", rank: 1, score: 1 }],
      },
      "降噪耳机",
    );
    expect(legacyPreview).toHaveLength(1);
    expect(legacyPreview[0]?.query).toBe("降噪耳机");
    expect(legacyPreview[0]?.blocked_items[0]?.item_id).toBe("a");

    const fromSnapshot = serpQueriesFromSnapshot(
      {
        query: "降噪耳机",
        before_items: [{ item_id: "a", title: "A", rank: 1 }],
        result: { items: [{ item_id: "a", title: "A", rank: 1 }], effective_query: "降噪耳机" },
      },
      "降噪耳机",
    );
    expect(fromSnapshot[0]?.items[0]?.movement).toBe("same");
  });
});
