import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import {
  AiInsightCard,
  CascadeFunnel,
  CoverageBar,
  DiffPanel,
  MetricTile,
  SerpDiffPanel,
  WorkflowGuide,
} from "./ui-kit";

describe("search-domain ui-kit components", () => {
  it("renders MetricTile label, value and hint", () => {
    const wrapper = mount(MetricTile, {
      props: { label: "Open cases", value: 7, hint: "status=open", tone: "warning" },
    });
    expect(wrapper.text()).toContain("Open cases");
    expect(wrapper.text()).toContain("7");
    expect(wrapper.text()).toContain("status=open");
    expect(wrapper.classes()).toContain("metric-tile--warning");
  });

  it("computes CoverageBar percentage and clamp", () => {
    const wrapper = mount(CoverageBar, {
      props: { label: "Labeled", value: 3, max: 4, tone: "success" },
    });
    expect(wrapper.text()).toContain("75%");
    expect(wrapper.find('[role="progressbar"]').attributes("aria-valuenow")).toBe("75");
  });

  it("renders CascadeFunnel stages with relative ratios", () => {
    const wrapper = mount(CascadeFunnel, {
      props: {
        title: "Funnel",
        stages: [
          { label: "Impressions", count: 100 },
          { label: "Clicks", count: 25, tone: "warning" },
          { label: "Conversions", count: 5, tone: "success" },
        ],
      },
    });
    expect(wrapper.text()).toContain("Impressions");
    expect(wrapper.text()).toContain("25%");
    expect(wrapper.findAll(".cascade-funnel__stage")).toHaveLength(3);
  });

  it("renders DiffPanel before/after with change state", () => {
    const wrapper = mount(DiffPanel, {
      props: { title: "Ruleset diff", before: "a", after: "b" },
    });
    expect(wrapper.text()).toContain("Ruleset diff");
    expect(wrapper.text()).toContain("a");
    expect(wrapper.text()).toContain("b");
    expect(wrapper.text()).toContain("Changed");
  });

  it("renders structured SerpDiffPanel with movement badges, score deltas and rule provenance", () => {
    const wrapper = mount(SerpDiffPanel, {
      props: {
        title: "SERP diff",
        effectiveQuery: "降噪耳机",
        beforeLabel: "规则前",
        afterLabel: "规则后",
        labels: {
          changed: "已变化",
          unchanged: "无变化",
          before: "规则前",
          after: "规则后",
          effectiveQuery: "生效查询",
          expandedQueries: "扩展查询",
          matchedRules: "命中规则",
          warnings: "告警",
          blockedItems: "屏蔽",
          score: "得分",
          rank: "排名",
          empty: "空",
          movements: {
            up: "上升",
            down: "下降",
            new: "新增",
            blocked: "屏蔽",
            dropped: "移出",
            same: "不变",
          },
        },
        items: [
          {
            item_id: "b",
            title: "新第一",
            before_rank: 2,
            after_rank: 1,
            rank_delta: 1,
            before_score: 0.5,
            after_score: 0.9,
            score_delta: 0.4,
            movement: "up",
          },
          {
            item_id: "a",
            title: "旧第一",
            before_rank: 1,
            after_rank: 2,
            rank_delta: -1,
            before_score: 1,
            after_score: 1,
            score_delta: 0,
            movement: "down",
          },
          {
            item_id: "c",
            title: "被屏蔽",
            before_rank: 3,
            after_rank: null,
            rank_delta: null,
            before_score: 0.2,
            after_score: null,
            score_delta: null,
            movement: "blocked",
          },
          {
            item_id: "d",
            title: "新商品",
            before_rank: null,
            after_rank: 3,
            rank_delta: null,
            before_score: null,
            after_score: 0.4,
            score_delta: null,
            movement: "new",
          },
        ],
        rules: [
          {
            rule_id: "rul-1",
            type_label: "查询改写",
            summary: "包含 耳机",
            ruleset_label: "main · rp-main-v1",
          },
        ],
        warnings: [{ code: "pin_missing", label: "置顶商品不存在" }],
        blockedItemIds: ["c"],
      },
    });
    expect(wrapper.classes()).toContain("diff-panel");
    expect(wrapper.text()).toContain("SERP diff");
    expect(wrapper.text()).toContain("降噪耳机");
    expect(wrapper.text()).toContain("↑ +1");
    expect(wrapper.text()).toContain("↓ -1");
    expect(wrapper.text()).toContain("新增");
    expect(wrapper.text()).toContain("屏蔽");
    expect(wrapper.text()).toContain("Δ +0.4");
    expect(wrapper.find('[data-test="serp-rule-rul-1"]').text()).toContain("查询改写");
    expect(wrapper.find('[data-test="serp-rule-rul-1"]').text()).toContain("rp-main-v1");
    expect(wrapper.find('[data-test="serp-diff-warnings"]').text()).toContain("置顶商品不存在");
  });

  it("renders AiInsightCard summary, patterns and actions with source badge", () => {
    const wrapper = mount(AiInsightCard, {
      props: {
        title: "Insights",
        summary: "Low relevance queries increased",
        degradationPatterns: ["zero_result"],
        recommendedActions: ["add fallback rule"],
        source: "llm",
      },
    });
    expect(wrapper.text()).toContain("Low relevance queries increased");
    expect(wrapper.text()).toContain("zero_result");
    expect(wrapper.text()).toContain("add fallback rule");
    expect(wrapper.text()).toContain("LLM");
  });

  it("renders WorkflowGuide stages, hint and actions slot", () => {
    const wrapper = mount(WorkflowGuide, {
      props: {
        stages: [
          { key: "eval", label: "离线评测", status: "done" },
          { key: "cases", label: "Badcase 治理", status: "current" },
          { key: "rules", label: "规则修复", status: "upcoming" },
        ],
        hint: "完成归因后可转交规则修复。",
      },
      slots: {
        actions: '<button data-test="guide-cta">转交规则</button>',
      },
    });
    expect(wrapper.find('[data-test="workflow-guide"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("离线评测");
    expect(wrapper.text()).toContain("Badcase 治理");
    expect(wrapper.text()).toContain("完成归因后可转交规则修复。");
    expect(wrapper.find('[data-test="guide-cta"]').exists()).toBe(true);
  });
});
