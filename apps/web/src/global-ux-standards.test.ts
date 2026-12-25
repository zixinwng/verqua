import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { createI18n } from "vue-i18n";
import { defineComponent, h } from "vue";
import { useTimeWindow } from "./composables/useTimeWindow";
import enUS from "./locales/en-US";
import zhCN from "./locales/zh-CN";
import {
  AdvancedJsonDisclosure,
  DATA_TABLE_COLUMN_WIDTHS,
  DataTable,
  FormSection,
  MetricTile,
  PercentRangeControl,
  TimeRangeFilter,
  TimeWindowBadge,
} from "./ui-kit";
import type { DataTableColumn } from "./ui-kit/types";
import {
  TIME_RANGE_PRESETS,
  inclusiveUtcWindowDates,
  normalizeTimeWindowDays,
  resolveUtcTimeWindow,
} from "./utils/timeWindow";

const SRC_ROOT = join(process.cwd(), "src");

function vueFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...vueFiles(full));
    else if (entry.endsWith(".vue")) out.push(full);
  }
  return out;
}

describe("time window utilities", () => {
  it("exposes ordered presets and computes the UTC current and previous windows", () => {
    expect([...TIME_RANGE_PRESETS]).toEqual([7, 14, 30, 90, 180]);

    const seven = resolveUtcTimeWindow(7, new Date("2026-12-24T23:30:00.000Z"));
    expect(seven).toMatchObject({
      days: 7,
      from: "2026-12-18",
      to: "2026-12-24",
      previous_from: "2026-12-11",
      previous_to: "2026-12-17",
    });

    const thirty = resolveUtcTimeWindow(30, new Date("2026-12-24T12:00:00.000Z"));
    expect(thirty.from).toBe("2026-11-25");
    expect(thirty.to).toBe("2026-12-24");
    expect(thirty.previous_from).toBe("2026-10-26");
    expect(thirty.previous_to).toBe("2026-11-24");

    const halfYear = resolveUtcTimeWindow(180, new Date("2026-12-24T12:00:00.000Z"));
    expect(halfYear.from).toBe("2026-06-28");
    expect(halfYear.to).toBe("2026-12-24");
    expect(halfYear.previous_from).toBe("2025-12-30");
    expect(halfYear.previous_to).toBe("2026-06-27");
  });

  it("uses UTC day boundaries rather than the local calendar date", () => {
    expect(resolveUtcTimeWindow(7, new Date("2026-12-24T00:10:00+08:00")).to).toBe(
      "2026-12-23",
    );
    expect(resolveUtcTimeWindow(7, new Date("2026-12-24T23:59:59.000Z")).to).toBe(
      "2026-12-24",
    );
  });

  it("converts half-open API window timestamps into inclusive display dates", () => {
    expect(
      inclusiveUtcWindowDates({
        from: "2026-12-18T00:00:00.000Z",
        to: "2026-12-25T00:00:00.000Z",
      }),
    ).toEqual({ from: "2026-12-18", to: "2026-12-24" });
    expect(inclusiveUtcWindowDates({ from: "2026-12-18", to: "2026-12-24" })).toEqual({
      from: "2026-12-18",
      to: "2026-12-24",
    });
    expect(inclusiveUtcWindowDates({ from: "", to: "" })).toBeNull();
  });

  it("normalizes unsupported or invalid day counts to the default", () => {
    expect(normalizeTimeWindowDays(14)).toBe(14);
    expect(normalizeTimeWindowDays("30")).toBe(30);
    expect(normalizeTimeWindowDays(180, [7, 14, 30, 90])).toBe(7);
    expect(normalizeTimeWindowDays(Number.NaN)).toBe(7);
    expect(normalizeTimeWindowDays(0)).toBe(7);
  });
});

describe("time window ui-kit primitives", () => {
  it("TimeRangeFilter renders presets and window text, emits once on changed option and ignores active clicks", async () => {
    const wrapper = mount(TimeRangeFilter, {
      props: {
        modelValue: 7,
        presets: [7, 14, 30],
        from: "2026-12-18",
        to: "2026-12-24",
        formatPreset: (days: number) => `近 ${days} 天`,
        formatWindow: (from: string, to: string, days: number) =>
          `${from} ~ ${to} · 近 ${days} 天`,
        testId: "overview-time-range",
      },
    });

    expect(wrapper.attributes("data-test")).toBe("overview-time-range");
    expect(wrapper.find('[data-test="time-range-option-7"]').attributes("aria-checked")).toBe(
      "true",
    );
    expect(wrapper.find('[data-test="time-range-window"]').text()).toContain(
      "2026-12-18 ~ 2026-12-24 · 近 7 天",
    );

    await wrapper.find('[data-test="time-range-option-7"]').trigger("click");
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    expect(wrapper.emitted("change")).toBeUndefined();

    await wrapper.find('[data-test="time-range-option-14"]').trigger("click");
    expect(wrapper.emitted("update:modelValue")).toEqual([[14]]);
    expect(wrapper.emitted("change")).toEqual([[14]]);
    expect(wrapper.findAll('[role="radio"]')).toHaveLength(3);
  });

  it("TimeRangeFilter derives a UTC window when from/to are omitted", () => {
    const wrapper = mount(TimeRangeFilter, {
      props: {
        modelValue: 7,
        presets: [7, 14],
        formatPreset: (days: number) => `${days}d`,
      },
    });
    expect(wrapper.find('[data-test="time-range-window"]').text()).toMatch(
      /\d{4}-\d{2}-\d{2} ~ \d{4}-\d{2}-\d{2}/u,
    );
  });

  it("TimeWindowBadge renders window and snapshot tones", () => {
    const badge = mount(TimeWindowBadge, {
      props: { label: "导入快照 · 12-20", tone: "snapshot" },
    });
    expect(badge.text()).toBe("导入快照 · 12-20");
    expect(badge.classes()).toContain("sl-window-badge--snapshot");
  });

  it("useTimeWindow exposes localized preset, window and snapshot labels with the selected default", () => {
    const i18n = createI18n({
      legacy: false,
      locale: "zh-CN",
      messages: { "zh-CN": zhCN, "en-US": enUS },
    });
    const Host = defineComponent({
      setup() {
        const time = useTimeWindow({
          initial: 14,
          presets: [7, 14, 30, 90],
          now: () => new Date("2026-12-24T12:00:00.000Z"),
        });
        return () =>
          h("div", [
            h("span", { "data-test": "preset" }, time.presetLabel(14)),
            h("span", { "data-test": "window" }, time.windowLabel()),
            h("span", { "data-test": "snapshot" }, time.snapshotLabel("12-20")),
          ]);
      },
    });
    const zh = mount(Host, { global: { plugins: [i18n] } });
    expect(zh.find('[data-test="preset"]').text()).toBe("近 14 天");
    expect(zh.find('[data-test="window"]').text()).toBe(
      "2026-12-11 ~ 2026-12-24 · 近 14 天",
    );
    expect(zh.find('[data-test="snapshot"]').text()).toBe("导入快照 · 12-20");

    i18n.global.locale.value = "en-US";
    const en = mount(Host, { global: { plugins: [i18n] } });
    expect(en.find('[data-test="preset"]').text()).toBe("Last 14 days");
    expect(en.find('[data-test="snapshot"]').text()).toBe("Imported snapshot · 12-20");
  });

  it("MetricTile renders an explicit window label", () => {
    const wrapper = mount(MetricTile, {
      props: {
        label: "PV",
        value: "1,200",
        hint: "+200",
        windowLabel: "近 7 天 · 12-18 ~ 12-24",
      },
    });
    expect(wrapper.find('[data-test="metric-window"]').text()).toBe(
      "近 7 天 · 12-18 ~ 12-24",
    );
  });
});

describe("form ui-kit primitives", () => {
  it("FormSection renders step, title, description, actions and body", () => {
    const wrapper = mount(FormSection, {
      props: {
        title: "流量分层与区间",
        description: "控制实验流量占比",
        step: 2,
        testId: "demo-section",
      },
      slots: {
        actions: '<button data-test="section-action">自动分配</button>',
        default: '<p data-test="section-body">body</p>',
      },
    });
    expect(wrapper.attributes("data-test")).toBe("demo-section");
    expect(wrapper.classes()).toContain("sl-form-section");
    expect(wrapper.find(".sl-form-section__step").text()).toBe("2");
    expect(wrapper.text()).toContain("流量分层与区间");
    expect(wrapper.text()).toContain("控制实验流量占比");
    expect(wrapper.find('[data-test="section-action"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="section-body"]').exists()).toBe(true);
  });

  it("AdvancedJsonDisclosure is a closed native details by default and renders JSON value", () => {
    const wrapper = mount(AdvancedJsonDisclosure, {
      props: { title: "高级 / 开发者 JSON", value: { a: 1 }, testId: "advanced-json" },
    });
    expect(wrapper.element.tagName).toBe("DETAILS");
    expect(wrapper.attributes("open")).toBeUndefined();
    expect(wrapper.find("summary").text()).toBe("高级 / 开发者 JSON");
    expect(wrapper.find("pre").text()).toContain('"a": 1');
  });

  it("AdvancedJsonDisclosure can render custom slot content", () => {
    const wrapper = mount(AdvancedJsonDisclosure, {
      props: { title: "Raw", open: true },
      slots: { default: '<textarea data-test="custom-raw"></textarea>' },
    });
    expect(wrapper.attributes("open")).toBeDefined();
    expect(wrapper.find('[data-test="custom-raw"]').exists()).toBe(true);
  });

  it("PercentRangeControl synchronizes sliders and inline inputs and clamps ordering", async () => {
    const wrapper = mount(PercentRangeControl, {
      props: {
        startPct: 0,
        endPct: 20,
        summary: "0% - 20% -> 0-2000",
        startInputTestId: "experiment-range-start-pct",
        endInputTestId: "experiment-range-end-pct",
        startSliderTestId: "experiment-range-start-slider",
        endSliderTestId: "experiment-range-end-slider",
        summaryTestId: "experiment-range-conversion",
        testId: "experiment-range-percentage",
      },
    });
    expect(wrapper.find('[data-test="experiment-range-percentage"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="experiment-range-conversion"]').text()).toContain(
      "0-2000",
    );

    await wrapper.find('[data-test="experiment-range-start-pct"]').setValue("10");
    expect(wrapper.emitted("update:startPct")?.at(-1)).toEqual([10]);
    expect(wrapper.emitted("change")?.at(-1)).toEqual([{ startPct: 10, endPct: 20 }]);

    await wrapper.find('[data-test="experiment-range-end-slider"]').setValue("40");
    expect(wrapper.emitted("update:endPct")?.at(-1)).toEqual([40]);
    expect(wrapper.emitted("change")?.at(-1)).toEqual([{ startPct: 0, endPct: 40 }]);

    await wrapper.setProps({ startPct: 30, endPct: 20 });
    await wrapper.find('[data-test="experiment-range-start-pct"]').setValue("45");
    expect(wrapper.emitted("update:startPct")?.at(-1)).toEqual([20]);
    expect(wrapper.emitted("change")?.at(-1)).toEqual([{ startPct: 20, endPct: 20 }]);
  });
});

describe("DataTable semantic columns", () => {
  const wideColumns: DataTableColumn[] = [
    { key: "name", label: "名称", semantic: "name" },
    { key: "status", label: "状态", semantic: "status" },
    { key: "metric", label: "Lift", semantic: "metric" },
    { key: "layer", label: "实验层", width: "150px" },
    { key: "traffic", label: "流量", width: "140px" },
    { key: "versions", label: "策略版本", semantic: "tag" },
    { key: "decision", label: "结论", semantic: "status" },
    { key: "actions", label: "操作", semantic: "actions" },
  ];

  it("applies semantic widths, ellipsis tooltip, no-wrap and auto sticky on wide tables", () => {
    const longName = "这是一个非常非常长的实验名称用于验证省略号和完整内容提示";
    const wrapper = mount(DataTable, {
      props: {
        columns: wideColumns,
        rows: [{ id: "exp-1", name: longName, status: "running" }],
      },
    });

    expect(wrapper.classes()).toContain("sl-table-wrap--wide");
    const headers = wrapper.findAll("thead th");
    expect(headers[0].classes()).toContain("sl-table__cell--sticky-left");
    expect(headers[7].classes()).toContain("sl-table__cell--sticky-right");
    expect(headers[0].attributes("style")).toContain("width: 260px");
    expect(headers[0].attributes("style")).toContain("min-width: 240px");
    expect(headers[1].attributes("style")).toContain("width: 112px");
    expect(headers[1].classes()).toContain("sl-table__cell--nowrap");

    const cells = wrapper.findAll("tbody td");
    expect(cells[0].classes()).toContain("sl-table__cell--sticky-left");
    expect(cells[7].classes()).toContain("sl-table__cell--sticky-right");
    const ellipsis = cells[0].find(".sl-table__ellipsis");
    expect(ellipsis.exists()).toBe(true);
    expect(ellipsis.attributes("title")).toBe(longName);
    expect(ellipsis.text()).toBe(longName);
  });

  it("does not auto-pin narrow tables and honors explicit sticky and width overrides", () => {
    const columns: DataTableColumn[] = [
      { key: "name", label: "名称", semantic: "name" },
      { key: "status", label: "状态", semantic: "status", width: "150px", sticky: "right" },
      { key: "created", label: "时间", semantic: "time" },
    ];
    const wrapper = mount(DataTable, {
      props: { columns, rows: [{ id: "r1", name: "短名称", status: "ok" }] },
    });
    expect(wrapper.classes()).not.toContain("sl-table-wrap--wide");
    const headers = wrapper.findAll("thead th");
    expect(headers[0].classes()).not.toContain("sl-table__cell--sticky-left");
    expect(headers[1].classes()).toContain("sl-table__cell--sticky-right");
    expect(headers[1].attributes("style")).toContain("width: 150px");
    expect(headers[2].attributes("style")).toContain("width: 172px");
    expect(headers[2].classes()).toContain("sl-table__cell--nowrap");
  });

  it("exports the semantic width presets", () => {
    expect(DATA_TABLE_COLUMN_WIDTHS.name).toMatchObject({ width: "260px", minWidth: "240px" });
    expect(DATA_TABLE_COLUMN_WIDTHS.status).toBe("112px");
    expect(DATA_TABLE_COLUMN_WIDTHS.actions).toBe("148px");
  });
});

describe("global UX source guards", () => {
  it("keeps ElDrawer allowlisted to the read-only audit detail page only", () => {
    const violations: string[] = [];
    for (const file of vueFiles(join(SRC_ROOT, "pages")).concat(vueFiles(join(SRC_ROOT, "components")))) {
      const rel = relative(SRC_ROOT, file).replace(/\\/g, "/");
      const source = readFileSync(file, "utf8");
      if ((/\bElDrawer\b/u.test(source) || /<el-drawer\b/u.test(source)) && rel !== "pages/admin/AdminAuditPage.vue") {
        violations.push(rel);
      }
    }
    expect(violations).toEqual([]);

    for (const file of vueFiles(join(SRC_ROOT, "ui-kit"))) {
      const source = readFileSync(file, "utf8");
      expect(source).not.toMatch(/\bElDrawer\b|<el-drawer\b/u);
    }
  });

  it("keeps migrated dialogs free of outer sl-card frames and flattens nested cards in CSS", () => {
    const migrated = [
      "pages/experiments/ExperimentsLayersPage.vue",
      "components/experiments/ExperimentCreateDialog.vue",
      "pages/eval/EvalGatesPage.vue",
      "pages/eval/EvalGateDetailPage.vue",
      "pages/eval/EvalRoundDetailPage.vue",
      "pages/eval/EvalSettingsPage.vue",
      "pages/admin/AdminMembersPage.vue",
      "pages/admin/AdminProjectsPage.vue",
      "pages/AutopilotPage.vue",
      "pages/rules/RulesRulesetDetailPage.vue",
    ];
    const violations: string[] = [];
    for (const rel of migrated) {
      const source = readFileSync(join(SRC_ROOT, rel), "utf8");
      const dialogs = source.match(/<ElDialog\b[\s\S]*?<\/ElDialog>/gu) ?? [];
      for (const block of dialogs) {
        if (/\bclass="[^"]*\bsl-card\b/u.test(block)) {
          violations.push(rel);
          break;
        }
      }
    }
    expect(violations).toEqual([]);

    const primitives = readFileSync(join(SRC_ROOT, "ui-kit/primitives.css"), "utf8");
    expect(primitives).toMatch(/\.sl-card \.sl-card[\s\S]*?border:\s*0;/u);
  });

  it("enforces Round 2 acceptance invariants (R2-01..R2-06)", () => {
    // R2-01: PageHeader wraps and keeps a flexible main min-basis; no TimeRangeFilter inside #actions
    const shellCss = readFileSync(join(SRC_ROOT, "ui-kit/shell.css"), "utf8");
    expect(shellCss).toMatch(/\.sl-page-header\s*\{[^}]*flex-wrap:\s*wrap/u);
    expect(shellCss).toMatch(/\.sl-page-header__main\s*\{[^}]*flex:\s*1\s+1\s+320px/u);
    for (const rel of [
      "pages/cases/CasesOverviewPage.vue",
      "pages/cases/CasesClustersPage.vue",
      "pages/cases/CasesItemsPage.vue",
    ]) {
      const src = readFileSync(join(SRC_ROOT, rel), "utf8");
      const actionsBlocks = src.match(/<template\s+#actions>[\s\S]*?<\/template>/gu) ?? [];
      for (const block of actionsBlocks) {
        expect(block, rel).not.toContain("TimeRangeFilter");
      }
      expect(src, rel).not.toMatch(/:deep\(\.el-table\)\s*\{\s*min-width:/u);
    }

    // R2-02: CasesClusterDetailPage has exactly 1 TimeRangeFilter; ExperimentsDetailPage has report period
    const clusterDetail = readFileSync(
      join(SRC_ROOT, "pages/cases/CasesClusterDetailPage.vue"),
      "utf8",
    );
    expect((clusterDetail.match(/<TimeRangeFilter\b/gu) ?? []).length).toBe(1);
    const expDetail = readFileSync(
      join(SRC_ROOT, "pages/experiments/ExperimentsDetailPage.vue"),
      "utf8",
    );
    expect(expDetail).toContain('data-test="experiment-report-period"');

    // R2-03: OverviewWorkbenchPage has no duplicate MetricTiles inside workbench-engine
    const workbench = readFileSync(join(SRC_ROOT, "pages/OverviewWorkbenchPage.vue"), "utf8");
    expect(workbench).not.toContain("<MetricTile");
    expect(workbench).toContain('data-test="workbench-summary-bar"');

    // R2-04: GradingWorkbenchCard requires metaKey/ctrlKey for Enter submit
    const gwc = readFileSync(
      join(SRC_ROOT, "components/eval/GradingWorkbenchCard.vue"),
      "utf8",
    );
    expect(gwc).not.toMatch(/event\.key === "Enter" && !event\.shiftKey/u);
    expect(gwc).toMatch(/\(event\.metaKey \|\| event\.ctrlKey\) && event\.key === "Enter"/u);

    // R2-05: Experiments list has no duplicate layers link and embeds ExperimentCreateDialog
    const expList = readFileSync(
      join(SRC_ROOT, "pages/experiments/ExperimentsListPage.vue"),
      "utf8",
    );
    expect(expList).not.toContain("experiment-layers-open");
    expect(expList).toContain("<ExperimentCreateDialog");
    const routerSrc = readFileSync(join(SRC_ROOT, "router.ts"), "utf8");
    expect(routerSrc).toMatch(/path:\s*"experiments\/new"[\s\S]*?redirect:/u);

    // R2-06: Wide Cases tables pin left name/selection and right actions columns
    const itemsSrc = readFileSync(join(SRC_ROOT, "pages/cases/CasesItemsPage.vue"), "utf8");
    expect(itemsSrc).toContain('fixed="left"');
    expect(itemsSrc).toContain('fixed="right"');
    const clustersSrc = readFileSync(join(SRC_ROOT, "pages/cases/CasesClustersPage.vue"), "utf8");
    expect(clustersSrc).toContain('fixed="left"');
    expect(clustersSrc).toContain('fixed="right"');
  });
});
