import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import {
  AiInsightCard,
  CascadeFunnel,
  CoverageBar,
  DiffPanel,
  MetricTile,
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
