import { readFileSync, readdirSync, statSync } from "node:fs";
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
