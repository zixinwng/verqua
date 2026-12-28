import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { flushPromises, mount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import { createMemoryHistory, createRouter } from "vue-router";
import { defineComponent, nextTick } from "vue";
import { ElConfigProvider, ElDialog, ElInput, ElOption, ElSelect, ElTable } from "element-plus";
import { describe, expect, it } from "vitest";
import App from "./App.vue";
import { controlValue, setControlValue } from "./test/helpers";
import enUS from "./locales/en-US";
import zhCN from "./locales/zh-CN";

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

/** Quote-aware extraction of opening tags (handles `>` inside attribute bindings). */
export function extractTags(source: string, tagName: string): string[] {
  const pattern = new RegExp(`<${tagName}(?=[\\s/>])`, "g");
  const tags: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    let i = match.index + tagName.length + 1;
    let quote: string | null = null;
    while (i < source.length) {
      const ch = source[i]!;
      if (quote) {
        if (ch === "\\") {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      i += 1;
    }
    tags.push(source.slice(match.index, i + 1));
    pattern.lastIndex = i + 1;
  }
  return tags;
}

function cssRuleBlock(css: string, selectorPattern: RegExp): string {
  const match = css.match(selectorPattern);
  return match?.[0] ?? "";
}

describe("UI-01 form grid alignment and grid modifiers", () => {
  const primitives = readFileSync(join(SRC_ROOT, "ui-kit/primitives.css"), "utf8");

  it("aligns .sl-form-grid to start and fixes label line-height", () => {
    const gridRule = cssRuleBlock(primitives, /\.sl-form-grid\s*\{[^}]*\}/u);
    expect(gridRule).toContain("align-items: start");
    expect(gridRule).not.toContain("align-items: end");

    const labelRule = cssRuleBlock(primitives, /\.sl-field__label\s*\{[^}]*\}/u);
    expect(labelRule).toMatch(/line-height:\s*1\.4/u);
  });

  it("provides .sl-form-grid__action for inline trailing buttons", () => {
    const actionRule = cssRuleBlock(primitives, /\.sl-form-grid__action\s*\{[^}]*\}/u);
    expect(actionRule).toMatch(/align-self:\s*end/u);
  });

  it("has zero sl-grid--2 or sl-grid--3 class usages or local CSS definitions", () => {
    for (const file of vueFiles(SRC_ROOT)) {
      const source = readFileSync(file, "utf8");
      const rel = relative(SRC_ROOT, file);
      expect(/\bsl-grid--[23]\b/u.test(source), rel).toBe(false);
    }
  });
});

describe("UI-05.1 Element Plus control height tiers", () => {
  const overrides = readFileSync(join(SRC_ROOT, "ui-kit/el-overrides.css"), "utf8");

  it("defines explicit small/default/large wrapper heights for input and select", () => {
    const smallInput = cssRuleBlock(
      overrides,
      /\.el-input--small\s+\.el-input__wrapper\s*,\s*\.el-select--small\s+\.el-select__wrapper\s*\{[^}]*\}/u,
    );
    expect(smallInput).toMatch(/min-height:\s*var\(--control-sm\)/u);
    expect(smallInput).toMatch(/height:\s*var\(--control-sm\)/u);

    const largeInput = cssRuleBlock(
      overrides,
      /\.el-input--large\s+\.el-input__wrapper\s*,\s*\.el-select--large\s+\.el-select__wrapper\s*\{[^}]*\}/u,
    );
    expect(largeInput).toMatch(/min-height:\s*var\(--control-lg\)/u);

    const defaultBlock = cssRuleBlock(
      overrides,
      /\.el-input__wrapper,\s*\.el-select__wrapper\s*\{[^}]*\}/u,
    );
    expect(defaultBlock).toMatch(/min-height:\s*var\(--control-md\)/u);
    expect(defaultBlock).toMatch(/height:\s*var\(--control-md\)/u);
  });

  it("aligns default and small radio-button segmented controls to 36px and 28px", () => {
    const groupRule = cssRuleBlock(
      overrides,
      /\.el-radio-group:has\(\.el-radio-button\)\s*\{[^}]*\}/u,
    );
    expect(groupRule).toMatch(/height:\s*var\(--control-md\)/u);

    const smallGroupRule = cssRuleBlock(
      overrides,
      /\.el-radio-group:has\(\.el-radio-button--small\)\s*\{[^}]*\}/u,
    );
    expect(smallGroupRule).toMatch(/height:\s*var\(--control-sm\)/u);

    const smallInnerRule = cssRuleBlock(
      overrides,
      /\.el-radio-button--small\s+\.el-radio-button__inner\s*\{[^}]*\}/u,
    );
    expect(smallInnerRule).toMatch(/height:\s*22px/u);
  });
});

describe("UI-02 Element Plus locale provider and select placeholders", () => {
  it("every ElSelect in Vue sources declares an explicit placeholder", () => {
    const offenders: string[] = [];
    for (const file of vueFiles(SRC_ROOT)) {
      const source = readFileSync(file, "utf8");
      for (const tag of extractTags(source, "ElSelect")) {
        if (!/(?:\s|:)placeholder\s*=/.test(tag)) {
          offenders.push(`${relative(SRC_ROOT, file)}: ${tag.slice(0, 100)}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("renders default option label for empty-string modelValue when empty-values excludes empty string", async () => {
    const Host = defineComponent({
      components: { ElSelect, ElOption },
      data: () => ({ policy: "" }),
      template: `
        <ElSelect v-model="policy" :empty-values="[undefined, null]" placeholder="选择失败策略" data-test="fp-select">
          <ElOption label="默认（失败熔断）" value="" />
          <ElOption label="必须成功" value="required" />
        </ElSelect>
      `,
    });
    const wrapper = mount(Host);
    await flushPromises();
    const label = wrapper.find(".el-select__placeholder");
    expect(label.text()).toBe("默认（失败熔断）");
    expect(label.classes()).not.toContain("is-transparent");
  });

  it("App.vue wraps router-view in a reactive ElConfigProvider driven by vue-i18n locale", async () => {
    const Probe = defineComponent({
      components: { ElSelect, ElTable },
      template: `<div><ElSelect data-test="probe-select" /><ElTable :data="[]" data-test="probe-table" /></div>`,
    });
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: "/", component: Probe }],
    });
    await router.push("/");
    await router.isReady();

    const i18n = createI18n({
      legacy: false,
      locale: "zh-CN",
      fallbackLocale: "zh-CN",
      messages: { "zh-CN": zhCN, "en-US": enUS },
    });

    const wrapper = mount(App, {
      global: { plugins: [i18n, router] },
    });
    await flushPromises();

    const configProvider = wrapper.findComponent(ElConfigProvider);
    expect(configProvider.exists()).toBe(true);

    const selectPlaceholder = () => wrapper.find(".el-select__placeholder").text();
    expect(selectPlaceholder()).toBe("请选择");
    expect(wrapper.find(".el-table__empty-text").text()).toBe("暂无数据");

    i18n.global.locale.value = "en-US";
    await nextTick();
    await flushPromises();

    expect(selectPlaceholder()).toBe("Select");
    expect(wrapper.find(".el-table__empty-text").text()).toBe("No Data");
    wrapper.unmount();
  });
});

describe("UI-03 native select retirement and control test helpers", () => {
  it("contains zero native <select> elements in Vue sources", () => {
    const offenders: string[] = [];
    for (const file of vueFiles(SRC_ROOT)) {
      const source = readFileSync(file, "utf8");
      for (const _tag of extractTags(source, "select")) {
        offenders.push(relative(SRC_ROOT, file));
      }
    }
    expect(offenders).toEqual([]);
  });

  it("removes .sl-select styles from primitives.css while keeping .sl-project-switcher sizing", () => {
    const primitives = readFileSync(join(SRC_ROOT, "ui-kit/primitives.css"), "utf8");
    expect(primitives).not.toMatch(/\.sl-select\b/u);
    expect(primitives).toMatch(/\.sl-project-switcher\s*\{[^}]*width:/u);
  });

  it("setControlValue and controlValue handle ElSelect (including value='' option, @change, and teleported dialogs) and ElInput", async () => {
    const changes: unknown[] = [];
    const Host = defineComponent({
      components: { ElDialog, ElInput, ElOption, ElSelect },
      data: () => ({
        open: true,
        policy: "",
        reason: "",
        name: "",
      }),
      methods: {
        onPolicyChange(val: unknown) {
          changes.push(val);
        },
      },
      template: `
        <ElDialog v-model="open" append-to-body>
          <ElSelect v-model="policy" data-test="dlg-policy" :empty-values="[undefined, null]" placeholder="策略" @change="onPolicyChange">
            <ElOption value="" label="默认" />
            <ElOption value="required" label="必须" />
          </ElSelect>
          <ElInput v-model="name" data-test="dlg-name" placeholder="名称" />
        </ElDialog>
        <ElInput v-model="reason" data-test="native-like-input" />
      `,
    });
    const wrapper = mount(Host, { attachTo: document.body });
    await flushPromises();

    expect(controlValue(wrapper, "dlg-policy")).toBe("");
    expect(wrapper.findComponent(ElSelect).find(".el-select__placeholder").text()).toBe("默认");

    await setControlValue(wrapper, "dlg-policy", "required");
    expect(controlValue(wrapper, "dlg-policy")).toBe("required");
    expect(changes).toEqual(["required"]);
    // displayed label also updates (proving internal select state synced, not just model)
    expect(wrapper.findComponent(ElSelect).find(".el-select__placeholder").text()).toBe("必须");

    await setControlValue(wrapper, "dlg-policy", "");
    expect(controlValue(wrapper, "dlg-policy")).toBe("");

    await setControlValue(wrapper, "dlg-name", "新名称");
    expect(controlValue(wrapper, "dlg-name")).toBe("新名称");

    await setControlValue(wrapper, "native-like-input", "hello");
    expect(controlValue(wrapper, "native-like-input")).toBe("hello");

    wrapper.unmount();
    document.body.innerHTML = "";
  });
});

import { FilterBar, TimeRangeFilter } from "./ui-kit";

describe("UI-04 FilterBar container and segmented retirement", () => {
  it("FilterBar renders primary/default/actions slots, reactive reset label and emits reset", async () => {
    const i18n = createI18n({
      legacy: false,
      locale: "zh-CN",
      fallbackLocale: "zh-CN",
      messages: { "zh-CN": zhCN, "en-US": enUS },
    });
    const wrapper = mount(FilterBar, {
      props: { appliedCount: 0 },
      slots: {
        primary: '<div data-test="fb-primary">seg</div>',
        default: '<div data-test="fb-fields">fields</div>',
        actions: '<button data-test="fb-action">go</button>',
      },
      global: { plugins: [i18n] },
    });

    expect(wrapper.classes()).toContain("sl-filter-bar");
    expect(wrapper.classes()).not.toContain("sl-card");
    expect(wrapper.find('[data-test="fb-primary"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="fb-fields"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="fb-action"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="filter-reset"]').exists()).toBe(false);

    await wrapper.setProps({ appliedCount: 2 });
    const reset = wrapper.find('[data-test="filter-reset"]');
    expect(reset.exists()).toBe(true);
    expect(reset.text()).toBe("重置");

    i18n.global.locale.value = "en-US";
    await nextTick();
    expect(wrapper.find('[data-test="filter-reset"]').text()).toBe("Reset");

    await wrapper.find('[data-test="filter-reset"]').trigger("click");
    expect(wrapper.emitted("reset")).toHaveLength(1);
  });

  it("FilterBar CSS is a lightweight toolbar without card border/shadow", () => {
    const shell = readFileSync(join(SRC_ROOT, "ui-kit/shell.css"), "utf8");
    const rule = cssRuleBlock(shell, /\.sl-filter-bar\s*\{[^}]*\}/u);
    expect(rule).not.toMatch(/box-shadow\s*:/u);
    expect(rule).not.toMatch(/border\s*:/u);
    expect(rule).toMatch(/margin-bottom:\s*var\(--space-3\)/u);
  });

  it("TimeRangeFilter renders ElRadioGroup/ElRadioButton and keeps contract without sl-segmented", async () => {
    const source = readFileSync(join(SRC_ROOT, "ui-kit/TimeRangeFilter.vue"), "utf8");
    expect(source).not.toContain("sl-segmented");
    expect(source).toContain("ElRadioGroup");
    expect(source).toContain("ElRadioButton");

    const wrapper = mount(TimeRangeFilter, {
      props: { modelValue: 7, presets: [7, 14], size: "sm" },
    });
    expect(wrapper.findAllComponents({ name: "ElRadioGroup" }).length).toBe(1);
    expect(wrapper.findAllComponents({ name: "ElRadioButton" })).toHaveLength(2);
    expect(wrapper.find('[data-test="time-range-option-7"]').attributes("aria-checked")).toBe("true");
    await wrapper.find('[data-test="time-range-option-7"]').trigger("click");
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    await wrapper.find('[data-test="time-range-option-14"]').trigger("click");
    expect(wrapper.emitted("update:modelValue")).toEqual([[14]]);
    expect(wrapper.emitted("change")).toEqual([[14]]);
  });

  it("ExperimentCreateDialog mode switch uses ElRadioGroup without sl-segmented", () => {
    const source = readFileSync(
      join(SRC_ROOT, "components/experiments/ExperimentCreateDialog.vue"),
      "utf8",
    );
    expect(source).not.toContain("sl-segmented");
    expect(source).toContain("ElRadioGroup");
  });
});

describe("UI-04 target list pages adopt FilterBar", () => {
  const targetPages = [
    "pages/eval/EvalRoundsPage.vue",
    "pages/eval/EvalGatesPage.vue",
    "pages/eval/EvalTasksPage.vue",
    "pages/eval/EvalArbitrationPage.vue",
    "pages/eval/EvalSettingsPage.vue",
    "pages/experiments/ExperimentsListPage.vue",
    "pages/experiments/ExperimentsGuardrailsPage.vue",
    "pages/cases/CasesClustersPage.vue",
    "pages/cases/CasesItemsPage.vue",
    "pages/cases/CasesClusterDetailPage.vue",
    "pages/rules/RulesReleasesPage.vue",
    "pages/admin/AdminApprovalsPage.vue",
    "pages/admin/AdminTelemetryPage.vue",
    "pages/admin/AdminAuditPage.vue",
  ];

  it("all 14 target list pages render their filter bar through FilterBar", () => {
    for (const rel of targetPages) {
      const source = readFileSync(join(SRC_ROOT, rel), "utf8");
      expect(source, rel).toContain("<FilterBar");
      expect(source, rel).not.toContain("sl-segmented");
    }
  });

  it("EvalRoundsPage keeps only typeFilter segmented and uses distinct targetAll label", () => {
    const source = readFileSync(join(SRC_ROOT, "pages/eval/EvalRoundsPage.vue"), "utf8");
    expect((source.match(/<ElRadioGroup\b/gu) ?? []).length).toBe(1);
    expect(source).toContain("eval.roundsExt.targetAll");
    expect(zhCN.eval.roundsExt.targetAll).toBe("全部评测对象");
    expect(enUS.eval.roundsExt.targetAll).toBe("All Targets");
  });

  it("shared primitives CSS contains no .sl-segmented rules", () => {
    const primitives = readFileSync(join(SRC_ROOT, "ui-kit/primitives.css"), "utf8");
    expect(primitives).not.toMatch(/\.sl-segmented\b/u);
  });
});

describe("UI-05.2 inputs converge to ElInput", () => {
  it("AppInput.vue is deleted and no business .vue uses AppInput or native sl-input", () => {
    expect(existsSync(join(SRC_ROOT, "ui-kit/AppInput.vue"))).toBe(false);
    const offenders: string[] = [];
    for (const file of vueFiles(SRC_ROOT)) {
      const rel = relative(SRC_ROOT, file);
      if (rel.startsWith("ui-kit/")) continue;
      const source = readFileSync(file, "utf8");
      if (/<AppInput\b/u.test(source)) offenders.push(`${rel} (AppInput)`);
      for (const tag of extractTags(source, "input")) {
        const cls = tag.match(/\bclass="([^"]*)"/u)?.[1] ?? "";
        if (cls.split(/\s+/u).includes("sl-input")) {
          offenders.push(`${rel} (sl-input)`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("UI-05.3 buttons converge to ElButton", () => {
  it("AppButton.vue is deleted and no AppButton, sl-segmented or sl-button markup remains", () => {
    expect(existsSync(join(SRC_ROOT, "ui-kit/AppButton.vue"))).toBe(false);
    const indexTs = readFileSync(join(SRC_ROOT, "ui-kit/index.ts"), "utf8");
    expect(indexTs).not.toMatch(/AppButton|AppInput/u);

    const offenders: string[] = [];
    for (const file of vueFiles(SRC_ROOT)) {
      const source = readFileSync(file, "utf8");
      const rel = relative(SRC_ROOT, file);
      if (/<AppButton\b/u.test(source)) offenders.push(`${rel} (AppButton)`);
      if (/\bsl-segmented\b/u.test(source)) offenders.push(`${rel} (sl-segmented)`);
      for (const tag of extractTags(source, "button")) {
        const cls = tag.match(/\bclass="([^"]*)"/u)?.[1] ?? "";
        if (cls.split(/\s+/u).some((c) => c === "sl-button" || c.startsWith("sl-button--"))) {
          offenders.push(`${rel} (button sl-button)`);
        }
      }
      if (/\bclass="[^"]*\bsl-button\b/u.test(source)) {
        offenders.push(`${rel} (sl-button class)`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("primitives.css retires legacy .sl-button CSS rules", () => {
    const primitives = readFileSync(join(SRC_ROOT, "ui-kit/primitives.css"), "utf8");
    expect(primitives).not.toMatch(/\.sl-button\b/u);
  });
});

describe("UI-06 semantic utilities and static inline style reduction", () => {
  it("primitives.css provides width, spacing and inline layout utilities", () => {
    const primitives = readFileSync(join(SRC_ROOT, "ui-kit/primitives.css"), "utf8");
    expect(cssRuleBlock(primitives, /\.sl-w-xs\s*\{[^}]*\}/u)).toContain("120px");
    expect(cssRuleBlock(primitives, /\.sl-w-sm\s*\{[^}]*\}/u)).toContain("160px");
    expect(cssRuleBlock(primitives, /\.sl-w-md\s*\{[^}]*\}/u)).toContain("220px");
    expect(cssRuleBlock(primitives, /\.sl-mt-2\s*\{[^}]*\}/u)).toMatch(/margin-top:\s*var\(--space-2\)/u);
    expect(cssRuleBlock(primitives, /\.sl-mt-3\s*\{[^}]*\}/u)).toMatch(/margin-top:\s*var\(--space-3\)/u);
    expect(cssRuleBlock(primitives, /\.sl-inline--between\s*\{[^}]*\}/u)).toContain(
      "justify-content: space-between",
    );
    expect(cssRuleBlock(primitives, /\.sl-flex-1\s*\{[^}]*\}/u)).toMatch(/flex:\s*1\s+1\s+auto/u);
  });

  it("Top 10 hotspot files reduce static layout style attributes by at least 70% each", () => {
    const baselines: Record<string, number> = {
      "pages/eval/EvalRoundDetailPage.vue": 48,
      "pages/experiments/ExperimentsDetailPage.vue": 39,
      "pages/cases/CasesClusterDetailPage.vue": 32,
      "pages/admin/AdminTelemetryPage.vue": 22,
      "pages/eval/EvalGatesPage.vue": 21,
      "pages/rules/RulesPipelineDetailPage.vue": 19,
      "pages/eval/EvalCalibrationPage.vue": 18,
      "pages/admin/AdminAuditPage.vue": 17,
      "pages/rules/RulesRulesetDetailPage.vue": 17,
      "pages/rules/RulesAiAnswersPage.vue": 15,
    };
    for (const [rel, base] of Object.entries(baselines)) {
      const source = readFileSync(join(SRC_ROOT, rel), "utf8");
      const count = (source.match(/(?<![\w:-])style\s*=\s*"/gu) ?? []).length;
      expect(count, `${rel} static style count ${count} vs baseline ${base}`).toBeLessThanOrEqual(
        Math.floor(base * 0.3),
      );
    }
  });
});

function stripTagsQuoteAware(fragment: string): string {
  let out = "";
  let i = 0;
  while (i < fragment.length) {
    if (fragment[i] === "<") {
      let j = i + 1;
      let quote: string | null = null;
      while (j < fragment.length) {
        const ch = fragment[j]!;
        if (quote) {
          if (ch === "\\") {
            j += 2;
            continue;
          }
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === ">") {
          break;
        }
        j += 1;
      }
      i = j + 1;
    } else {
      out += fragment[i];
      i += 1;
    }
  }
  return out;
}

describe("UI-03/05 select width and slot hygiene guards", () => {
  it("ElSelect default slots contain no stray text nodes and small selects declare width", () => {
    const strayTextOffenders: string[] = [];
    const smallWidthOffenders: string[] = [];
    for (const file of vueFiles(SRC_ROOT)) {
      const source = readFileSync(file, "utf8");
      const rel = relative(SRC_ROOT, file);
      // find exact opening tags with positions via quote-aware scan
      const pattern = /<ElSelect(?=[\s/>])/gu;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(source)) !== null) {
        // find end of opening tag respecting quotes
        let i = match.index + "<ElSelect".length;
        let quote: string | null = null;
        while (i < source.length) {
          const ch = source[i]!;
          if (quote) {
            if (ch === "\\") {
              i += 2;
              continue;
            }
            if (ch === quote) quote = null;
          } else if (ch === '"' || ch === "'") {
            quote = ch;
          } else if (ch === ">") {
            break;
          }
          i += 1;
        }
        const openTag = source.slice(match.index, i + 1);
        const closeIdx = source.indexOf("</ElSelect>", i + 1);
        const inner = closeIdx === -1 ? "" : source.slice(i + 1, closeIdx);
        pattern.lastIndex = i + 1;
        const textOnly = stripTagsQuoteAware(inner).trim();
        if (textOnly.length > 0) {
          strayTextOffenders.push(`${rel}: ${textOnly.slice(0, 60)}`);
        }
        if (/size="small"/u.test(openTag)) {
          const cls = openTag.match(/class="([^"]*)"/u)?.[1] ?? "";
          const style = openTag.match(/style="([^"]*)"/u)?.[1] ?? "";
          const hasWidth =
            /sl-w-/.test(cls) ||
            /qc-grade-select/.test(cls) ||
            /sl-project-switcher/.test(cls) ||
            /\bst-\d+/.test(cls) ||
            /width\s*:/.test(style);
          if (!hasWidth) {
            smallWidthOffenders.push(`${rel}: ${openTag.replace(/\s+/gu, " ").slice(0, 120)}`);
          }
        }
      }
    }
    expect(strayTextOffenders).toEqual([]);
    expect(smallWidthOffenders).toEqual([]);
  });
});

describe("Link button and dropdown styling guards", () => {
  const overrides = readFileSync(join(SRC_ROOT, "ui-kit/el-overrides.css"), "utf8");

  it("removes anchor decoration from router-link ElButtons and dropdown links", () => {
    expect(overrides).toMatch(/a\.el-button[^{]*\{[^}]*text-decoration:\s*none/u);
    expect(overrides).toMatch(/\.el-dropdown-menu__item a\s*\{[^}]*text-decoration:\s*none/u);
  });

  it("keeps KPI grids in equal-height stretch mode instead of form-grid alignment", () => {
    const experiments = readFileSync(
      join(SRC_ROOT, "pages/experiments/ExperimentsDetailPage.vue"),
      "utf8",
    );
    expect(experiments).toContain('class="sl-grid experiment-kpi-grid"');
    expect(experiments).not.toMatch(
      /<div class="sl-form-grid">\s*<MetricTile/u,
    );
    expect(experiments).toMatch(
      /\.experiment-kpi-grid\s*\{[^}]*align-items:\s*stretch/u,
    );
  });

  it("renders every multi-action table column through the shared single-line wrapper", () => {
    const offenders: string[] = [];
    for (const file of vueFiles(SRC_ROOT)) {
      const source = readFileSync(file, "utf8");
      const rel = relative(SRC_ROOT, file);
      const openRe = /<ElTableColumn\b([^>]*?)(\/?)>/gu;
      let match: RegExpExecArray | null;
      while ((match = openRe.exec(source)) !== null) {
        if (match[2] === "/") continue;
        const attrs = match[1] ?? "";
        const closeIdx = source.indexOf("</ElTableColumn>", openRe.lastIndex);
        if (closeIdx === -1) continue;
        const body = source.slice(openRe.lastIndex, closeIdx);
        const label = attrs.match(/:label="t\(['"]([^'"]+)['"]\)"/u)?.[1] ?? "";
        const isActions =
          /colActions|actionsLabel|\.actions|actionLabel|colAction|colUse|colOperate/iu.test(
            `${attrs} ${label}`,
          );
        const buttons = (body.match(/<ElButton\b/gu) ?? []).length;
        const hasMenu = /<RowActionsMenu\b/u.test(body);
        if (isActions && (buttons >= 2 || hasMenu)) {
          if (!/class="[^"]*\bsl-table-actions\b/u.test(body)) {
            offenders.push(`${rel}: missing sl-table-actions`);
          }
          if (/sl-wrap|flex-wrap/u.test(body)) {
            offenders.push(`${rel}: wrapping action container`);
          }
        }
        openRe.lastIndex = closeIdx + 1;
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("Modern web hygiene, RowActionsMenu, dialog footer, and token guards", () => {
  it("contains zero undefined CSS custom properties across src (.css and .vue)", () => {
    const allFiles: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) walk(full);
        else if ((entry.endsWith(".css") || entry.endsWith(".vue")) && !entry.endsWith(".test.ts")) {
          allFiles.push(full);
        }
      }
    };
    walk(SRC_ROOT);

    const defined = new Set<string>();
    const defRe = /(?<![a-zA-Z0-9_-])(--[a-zA-Z0-9_-]+)\s*:/gu;
    const useRe = /var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,|\))/gu;

    for (const file of allFiles) {
      const source = readFileSync(file, "utf8");
      let m: RegExpExecArray | null;
      defRe.lastIndex = 0;
      while ((m = defRe.exec(source)) !== null) defined.add(m[1]!);
    }

    const undefinedUses: string[] = [];
    for (const file of allFiles) {
      const source = readFileSync(file, "utf8");
      const rel = relative(SRC_ROOT, file);
      let m: RegExpExecArray | null;
      useRe.lastIndex = 0;
      while ((m = useRe.exec(source)) !== null) {
        const token = m[1]!;
        if (token.startsWith("--el-")) continue;
        if (!defined.has(token)) {
          undefinedUses.push(`${rel}: ${token}`);
        }
      }
    }
    expect(undefinedUses).toEqual([]);
  });

  it("never renders RowActionsMenu with fewer than 2 dropdown items", () => {
    const offenders: string[] = [];
    const menuRe = /<RowActionsMenu\b[\s\S]*?<\/RowActionsMenu>/gu;
    for (const file of vueFiles(SRC_ROOT)) {
      const source = readFileSync(file, "utf8");
      const rel = relative(SRC_ROOT, file);
      let match: RegExpExecArray | null;
      menuRe.lastIndex = 0;
      while ((match = menuRe.exec(source)) !== null) {
        const items = match[0].match(/<ElDropdownItem\b/gu) ?? [];
        if (items.length < 2) {
          offenders.push(`${rel}: only ${items.length} ElDropdownItem(s)`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("retires AppSwitch in favor of ElSwitch and avoids solid small danger buttons in dialog bodies", () => {
    expect(existsSync(join(SRC_ROOT, "ui-kit/AppSwitch.vue"))).toBe(false);
    const indexTs = readFileSync(join(SRC_ROOT, "ui-kit/index.ts"), "utf8");
    expect(indexTs).not.toContain("AppSwitch");

    const switchOffenders: string[] = [];
    const solidDangerOffenders: string[] = [];
    for (const file of vueFiles(SRC_ROOT)) {
      const source = readFileSync(file, "utf8");
      const rel = relative(SRC_ROOT, file);
      if (/\bAppSwitch\b/u.test(source)) switchOffenders.push(rel);

      const dialogs = source.match(/<ElDialog\b[\s\S]*?<\/ElDialog>/gu) ?? [];
      for (const dialog of dialogs) {
        const body = dialog.replace(/<template\s+#footer>[\s\S]*?<\/template>/gu, "");
        for (const tag of extractTags(body, "ElButton")) {
          const isSmall = /size="small"/u.test(tag);
          const isDanger = /type="danger"/u.test(tag);
          const isSubdued = /\b(?:plain|text|link)\b/u.test(tag);
          if (isSmall && isDanger && !isSubdued) {
            solidDangerOffenders.push(`${rel}: ${tag.replace(/\s+/gu, " ").slice(0, 100)}`);
          }
        }
      }
    }
    expect(switchOffenders).toEqual([]);
    expect(solidDangerOffenders).toEqual([]);
  });

  it("guards AssistantHomePage Enter submit against IME composition", () => {
    const source = readFileSync(join(SRC_ROOT, "pages/AssistantHomePage.vue"), "utf8");
    expect(source).toMatch(/event\.isComposing\s*\|\|\s*event\.keyCode\s*===\s*229/u);
  });

  it("declares color-scheme support in index.html and tokens.css", () => {
    const html = readFileSync(join(SRC_ROOT, "..", "index.html"), "utf8");
    expect(html).toMatch(/<meta\s+name="color-scheme"\s+content="light dark"/u);
    const tokens = readFileSync(join(SRC_ROOT, "ui-kit/tokens.css"), "utf8");
    expect(tokens).toMatch(/color-scheme:\s*light;/u);
    expect(tokens).toMatch(/color-scheme:\s*dark;/u);
  });

  it("resets Element Plus sibling button margin-left in flex containers and keeps Guardrails actions unclipped", () => {
    const overrides = readFileSync(join(SRC_ROOT, "ui-kit/el-overrides.css"), "utf8");
    expect(overrides).toMatch(/\.sl-table-actions\s+\.el-button\s*\+\s*\.el-button/u);
    expect(overrides).toMatch(/\.sl-inline\s+\.el-button\s*\+\s*\.el-button/u);
    expect(overrides).toMatch(/\.el-dialog__footer\s+\.el-button\s*\+\s*\.el-button/u);
    expect(overrides).toMatch(/\.el-dialog__footer\s+\.el-button\s*\+\s*\.el-button\s*\{\s*margin-left:\s*0;/u);

    const guardrails = readFileSync(
      join(SRC_ROOT, "pages/experiments/ExperimentsGuardrailsPage.vue"),
      "utf8",
    );
    const minWidthMatch = guardrails.match(
      /:label="t\('experiments\.guardrails\.colActions'\)"[^>]*min-width="(\d+)"/u,
    );
    expect(Number(minWidthMatch?.[1] ?? 0)).toBeGreaterThanOrEqual(360);
  });

  it("keeps original hairline control borders and suppresses programmatic focus outline on sl-main", () => {
    const shell = readFileSync(join(SRC_ROOT, "ui-kit/shell.css"), "utf8");
    expect(shell).toMatch(/\.sl-main:focus\s*\{\s*outline:\s*none;/u);

    const overrides = readFileSync(join(SRC_ROOT, "ui-kit/el-overrides.css"), "utf8");
    const defaultInputBlock = cssRuleBlock(
      overrides,
      /\.el-input__wrapper,\s*\.el-select__wrapper\s*\{[^}]*\}/u,
    );
    expect(defaultInputBlock).toMatch(/var\(--line\)/u);
    expect(defaultInputBlock).not.toMatch(/var\(--line-strong\)/u);
  });

  it("enforces unified small bordered button variants inside table action columns", () => {
    const offenders: string[] = [];

    const checkActionBody = (rel: string, body: string) => {
      const withoutMenus = body.replace(/<RowActionsMenu\b[\s\S]*?<\/RowActionsMenu>/gu, "");
      if (/<RouterLink\b/u.test(withoutMenus)) {
        offenders.push(`${rel}: bare <RouterLink> in action column`);
      }
      for (const tag of extractTags(withoutMenus, "ElButton")) {
        const snippet = tag.replace(/\s+/gu, " ").slice(0, 120);
        if (!/\bsize="small"/u.test(tag)) {
          offenders.push(`${rel}: missing size="small" -> ${snippet}`);
        }
        if (/(?<![\w:-])(?:link|text)(?=[\s/>])/u.test(tag)) {
          offenders.push(`${rel}: forbidden link/text variant -> ${snippet}`);
        }
        if (/\btype="(?:primary|success|warning)"/u.test(tag)) {
          offenders.push(`${rel}: forbidden button type -> ${snippet}`);
        }
        if (/\btype="danger"/u.test(tag) && !/(?<![\w:-])plain(?=[\s/>])/u.test(tag)) {
          offenders.push(`${rel}: solid danger button (must be plain) -> ${snippet}`);
        }
      }
    };

    for (const file of vueFiles(SRC_ROOT)) {
      const source = readFileSync(file, "utf8");
      const rel = relative(SRC_ROOT, file);

      const colRe = /<ElTableColumn\b([^>]*?)(\/?)>/gu;
      let match: RegExpExecArray | null;
      while ((match = colRe.exec(source)) !== null) {
        if (match[2] === "/") continue;
        const attrs = match[1] ?? "";
        const closeIdx = source.indexOf("</ElTableColumn>", colRe.lastIndex);
        if (closeIdx === -1) continue;
        const body = source.slice(colRe.lastIndex, closeIdx);
        const label = attrs.match(/:label="t\(['"]([^'"]+)['"]\)"/u)?.[1] ?? "";
        const hasLabel = /(?:\s|:)label=/u.test(attrs);
        const isActionCol =
          /colActions|actionsLabel|\.actions|actionLabel|colAction|colOperate/iu.test(
            `${attrs} ${label}`,
          ) ||
          (!hasLabel && /<ElButton\b/u.test(body));
        if (isActionCol) {
          checkActionBody(rel, body);
        }
        colRe.lastIndex = closeIdx + 1;
      }

      const slotRe = /<template\s+#cell-actions\b[^>]*>/gu;
      while ((match = slotRe.exec(source)) !== null) {
        const closeIdx = source.indexOf("</template>", slotRe.lastIndex);
        if (closeIdx === -1) continue;
        const body = source.slice(slotRe.lastIndex, closeIdx);
        checkActionBody(rel, body);
        slotRe.lastIndex = closeIdx + 1;
      }
    }

    expect(offenders).toEqual([]);
  });
});
