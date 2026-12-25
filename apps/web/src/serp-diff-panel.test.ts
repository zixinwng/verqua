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

  it("supports interactive rule chips, bidirectional highlighting and item rule details", async () => {
    const interactiveQuery: SerpQueryDiff = {
      query: "蓝牙耳机",
      effective_query: "蓝牙耳机 耳麦",
      expanded_queries: ["耳麦"],
      items: [
        item({
          item_id: "sku_boost",
          title: "降噪耳机",
          before_rank: 2,
          after_rank: 1,
          movement: "up",
          rank_delta: 1,
          before_score: 0.6,
          after_score: 1.2,
          score_delta: 0.6,
          matched_rules: [
            {
              rule_id: "rul_boost",
              type: "boost",
              match_mode: "contains",
              match_pattern: "耳机",
              priority: 80,
              scope: "item",
            },
          ],
        }),
        item({
          item_id: "sku_pin",
          title: "耳麦新品",
          before_rank: null,
          after_rank: 2,
          movement: "new",
          matched_rules: [
            {
              rule_id: "rul_pin",
              type: "pin",
              match_mode: "contains",
              match_pattern: "耳机",
              priority: 90,
              scope: "item",
            },
          ],
        }),
        item({
          item_id: "sku_same",
          title: "普通耳机",
          before_rank: 1,
          after_rank: 3,
          movement: "down",
          rank_delta: -2,
        }),
      ],
      blocked_items: [
        item({
          item_id: "sku_blocked",
          title: "被拦截耳机",
          before_rank: 4,
          movement: "blocked",
        }),
      ],
      matched_rules: [],
      conflicts: { blocking: [], warnings: [], conflicts: [] },
      warnings: [],
      policy_blocked: false,
    };

    const ctx = createTestApp();
    const wrapper = mount(SerpDiffPanel, {
      props: {
        queries: [interactiveQuery],
        beforeLabel: "裸引擎 / 干预前基线",
        afterLabel: "策略干预后结果",
        rules: [
          {
            rule_id: "rul_boost",
            type: "boost",
            type_label: "加权提升",
            label: "加权 ×1.5",
            summary: "类目 ×1.5：耳机",
            ruleset_label: "main · rp-main-v1",
          },
          {
            rule_id: "rul_pin",
            type: "pin",
            type_label: "置顶固定",
            label: "置顶 #1",
            summary: "置顶 #1 sku_pin",
            ruleset_label: "main · rp-main-v1",
          },
        ],
        ruleDetails: [
          {
            rule_id: "rul_boost",
            type: "boost",
            type_label: "加权提升",
            label: "加权 ×1.5",
            summary: "类目 ×1.5：耳机",
            match_mode: "contains",
            match_pattern: "耳机",
            priority: 80,
            ruleset_label: "main · rp-main-v1",
          },
          {
            rule_id: "rul_pin",
            type: "pin",
            type_label: "置顶固定",
            label: "置顶 #1",
            summary: "置顶 #1 sku_pin",
            match_mode: "contains",
            match_pattern: "耳机",
            priority: 90,
            ruleset_label: "main · rp-main-v1",
          },
        ],
        movementLabels: {
          up: "↑{n}",
          down: "↓{n}",
          new: "+新增",
          blocked: "✕被拦截",
          same: "不变",
        },
        blocklistBlocked: true,
        blocklistVersion: "gb-v1",
      },
      global: { plugins: [ctx.i18n] },
    });

    expect(wrapper.text()).toContain("裸引擎 / 干预前基线");
    expect(wrapper.text()).toContain("策略干预后结果");
    expect(wrapper.find('[data-test="serp-diff-rule-chips"]').exists()).toBe(true);

    const boostChip = wrapper.find('[data-test="serp-rule-chip-rul_boost"]');
    expect(boostChip.exists()).toBe(true);
    expect(boostChip.text()).toContain("加权 ×1.5");
    expect(boostChip.text()).toContain("影响 1 条");
    expect(wrapper.find('[data-test="serp-rule-chip-rul_pin"]').text()).toContain("置顶 #1");
    expect(wrapper.find('[data-test="serp-rule-chip-__blocklist__"]').text()).toContain(
      "黑名单拦截",
    );

    const afterRows = wrapper.findAll('[data-test="serp-after-item"]');
    expect(afterRows[0]?.attributes("data-item-id")).toBe("sku_boost");
    expect(afterRows[0]?.text()).toContain("↑1");
    expect(afterRows[0]?.text()).toContain("加权 ×1.5");
    expect(afterRows[1]?.text()).toContain("+新增");
    expect(afterRows[1]?.text()).toContain("置顶 #1");

    // Hover a rule chip highlights affected rows; clicking pins the highlight.
    await boostChip.trigger("mouseenter");
    expect(
      wrapper.find('[data-test="serp-after-item"][data-item-id="sku_boost"]').attributes(
        "data-highlighted",
      ),
    ).toBe("true");
    expect(
      wrapper.find('[data-test="serp-after-item"][data-item-id="sku_pin"]').attributes(
        "data-highlighted",
      ),
    ).toBeUndefined();
    await boostChip.trigger("mouseleave");
    expect(
      wrapper.find('[data-test="serp-after-item"][data-item-id="sku_boost"]').attributes(
        "data-highlighted",
      ),
    ).toBeUndefined();
    await boostChip.trigger("click");
    expect(boostChip.attributes("aria-pressed")).toBe("true");
    await boostChip.trigger("mouseenter");
    await boostChip.trigger("mouseleave");
    expect(
      wrapper.find('[data-test="serp-after-item"][data-item-id="sku_boost"]').attributes(
        "data-highlighted",
      ),
    ).toBe("true");
    await boostChip.trigger("click");

    // Hovering an item highlights across columns and rule chips WITHOUT inserting detail panel.
    const boostRow = wrapper.find('[data-test="serp-after-item"][data-item-id="sku_boost"]');
    await boostRow.trigger("mouseenter");
    expect(wrapper.find('[data-test="serp-item-rule-detail"]').exists()).toBe(false);
    expect(
      wrapper.find('[data-test="serp-before-item"][data-item-id="sku_boost"]').classes(),
    ).toContain("is-item-active");
    expect(
      wrapper.find('[data-test="serp-rule-chip-rul_boost"]').classes(),
    ).toContain("is-highlighted");
    await boostRow.trigger("mouseleave");

    // Clicking pins the detail panel directly below the comparison grid.
    await boostRow.trigger("click");
    const detail = wrapper.find('[data-test="serp-item-rule-detail"]');
    expect(detail.exists()).toBe(true);
    expect(detail.attributes("data-item-id")).toBe("sku_boost");
    expect(detail.text()).toContain("加权提升");
    expect(detail.text()).toContain("加权 ×1.5");
    expect(detail.text()).toContain("类目 ×1.5：耳机");
    expect(detail.text()).toContain("main · rp-main-v1");
    expect(detail.text()).toContain("rul_boost");
    expect(detail.text()).toContain("排名 #2 → #1");
    const gridEl = wrapper.find(".serp-diff-panel__grid").element;
    expect(
      gridEl.compareDocumentPosition(detail.element) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    // Close button dismisses pinned detail; Enter pins again; Escape dismisses.
    await wrapper.find('[data-test="serp-item-detail-close"]').trigger("click");
    expect(wrapper.find('[data-test="serp-item-rule-detail"]').exists()).toBe(false);
    await boostRow.trigger("keydown.enter");
    expect(wrapper.find('[data-test="serp-item-rule-detail"]').exists()).toBe(true);
    await boostRow.trigger("keydown.escape");
    expect(wrapper.find('[data-test="serp-item-rule-detail"]').exists()).toBe(false);
    await boostRow.trigger("click");
    expect(wrapper.find('[data-test="serp-item-rule-detail"]').exists()).toBe(true);
    await boostRow.trigger("click");
    expect(wrapper.find('[data-test="serp-item-rule-detail"]').exists()).toBe(false);

    // Hovering the pinned row highlights its rule chip in reverse without opening detail.
    const pinRow = wrapper.find('[data-test="serp-after-item"][data-item-id="sku_pin"]');
    await pinRow.trigger("mouseenter");
    expect(wrapper.find('[data-test="serp-item-rule-detail"]').exists()).toBe(false);
    expect(
      wrapper.find('[data-test="serp-rule-chip-rul_pin"]').classes(),
    ).toContain("is-highlighted");
    await pinRow.trigger("mouseleave");

    // Blocklist chip highlights blocked rows and shows blocklist interception tags.
    const blockedRow = wrapper.find('[data-test="serp-blocked-item"]');
    expect(blockedRow.text()).toContain("✕被拦截");
    expect(blockedRow.text()).toContain("黑名单拦截");
    const blocklistChip = wrapper.find('[data-test="serp-rule-chip-__blocklist__"]');
    await blocklistChip.trigger("mouseenter");
    expect(blockedRow.attributes("data-highlighted")).toBe("true");
    await blocklistChip.trigger("mouseleave");
    expect(blockedRow.attributes("data-highlighted")).toBeUndefined();
  });
});
