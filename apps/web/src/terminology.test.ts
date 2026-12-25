import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import zhCN from "./locales/zh-CN";
import { ALL_MODULES } from "./api/client";
import { SIDEBAR_NAV, TOP_NAV, flattenSidebarItems } from "./navigation";

const SRC_ROOT = join(process.cwd(), "src");

function readAllSourceFiles(dir: string, extensions: string[]): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      files.push(...readAllSourceFiles(full, extensions));
    } else if (extensions.some((ext) => entry.endsWith(ext))) {
      files.push(full);
    }
  }
  return files;
}

function resolveKey(obj: unknown, key: string): unknown {
  return key.split(".").reduce<unknown>((current, part) => {
    if (current && typeof current === "object" && part in (current as Record<string, unknown>)) {
      return (current as Record<string, unknown>)[part];
    }
    return undefined;
  }, obj);
}

describe("terminology guard (zh-CN single source)", () => {
  it("contains the locked top-level and sidebar navigation labels", () => {
    expect(zhCN.nav.top).toEqual({
      overview: "总览",
      evaluation: "效果评估",
      eval: "离线评测",
      cases: "问题治理",
      rules: "干预与规则",
      experiments: "流量实验",
      governance: "质量治理",
      admin: "系统设置",
    });
    expect(zhCN.nav.sidebar.governance).toMatchObject({
      heading: "质量治理",
      groups: {
        diagnose: "诊断与修复",
        cases: "问题管理",
        rules: "策略干预",
        foundations: "底层配置",
      },
    });
    expect(zhCN.loop.guidance).toMatchObject({
      evaluationStage: "阶段 1 · 效果评估",
      evalNext: "下一步：质量治理",
      governanceStage: "阶段 2 · 质量治理",
      governanceNext: "下一步：效果评估",
      adminStage: "平台与组织管理",
    });
    expect(zhCN.nav.sidebar.overview).toMatchObject({
      health: "健康度总览",
      workbench: "Query 诊断",
      autopilot: "AI 自动修复",
    });
    expect(zhCN.nav.sidebar.eval).toMatchObject({
      rounds: "评测轮次",
      tasks: "标注台",
      arbitration: "仲裁台",
      querySets: "查询集",
      calibration: "标准题库与校准",
      gates: "回归门禁",
      settings: "评测设置",
    });
    expect(zhCN.nav.sidebar.cases).toMatchObject({
      overview: "问题概览",
      items: "Badcase 明细",
      clusters: "问题簇",
    });
    expect(zhCN.nav.sidebar.rules).toMatchObject({
      pipeline: "管线总览",
      rulesets: "规则集管理",
      sandbox: "沙箱测试",
      releases: "版本与发布",
      blocklist: "全局黑名单",
    });
    expect(zhCN.nav.sidebar.experiments).toMatchObject({
      list: "实验列表",
      new: "AI 建实验向导",
      guardrails: "护栏告警与结题",
    });
    expect(zhCN.nav.sidebar.admin).toMatchObject({
      organization: "组织设置",
      connectors: "连接器",
      llm: "LLM 提供方",
      tokens: "API Token",
      webhooks: "外部 Webhook",
      audit: "审计日志",
    });
  });

  it("every navigation key resolves to a non-empty zh-CN string", () => {
    for (const item of TOP_NAV) {
      expect(resolveKey(zhCN, item.labelKey), item.labelKey).toEqual(expect.any(String));
    }
    for (const area of Object.keys(SIDEBAR_NAV) as Array<keyof typeof SIDEBAR_NAV>) {
      const section = SIDEBAR_NAV[area];
      expect(resolveKey(zhCN, section.headingKey)).toEqual(expect.any(String));
      for (const group of section.groups ?? []) {
        const groupLabel = resolveKey(zhCN, group.labelKey);
        expect(typeof groupLabel, group.labelKey).toBe("string");
        expect((groupLabel as string).length).toBeGreaterThan(0);
      }
      for (const item of flattenSidebarItems(section)) {
        const value = resolveKey(zhCN, item.labelKey);
        expect(typeof value, item.labelKey).toBe("string");
        expect((value as string).length).toBeGreaterThan(0);
      }
    }
    for (const module of ALL_MODULES) {
      expect(resolveKey(zhCN, `modules.${module}.name`)).toEqual(expect.any(String));
      expect(resolveKey(zhCN, `modules.${module}.description`)).toEqual(expect.any(String));
    }
  });

  it("does not leak legacy product names or forbidden UI frameworks into copy", () => {
    const serialized = JSON.stringify(zhCN);
    for (const forbidden of [
      "QueryJudge",
      "CaseLoop",
      "RulePilot",
      "TrafficLab",
      "SearchGateway",
      "Element Plus",
      "element-plus",
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it("integrates Element Plus with token-mapped overrides alongside the ui-kit", () => {
    const packageJson = readFileSync(join(process.cwd(), "package.json"), "utf8");
    expect(packageJson).toContain("element-plus");
    expect(packageJson).toContain("@element-plus/icons-vue");

    const mainFile = readFileSync(join(SRC_ROOT, "main.ts"), "utf8");
    expect(mainFile).toContain("element-plus/dist/index.css");
    expect(mainFile).toContain("element-plus/theme-chalk/dark/css-vars.css");
    expect(mainFile).toContain("./ui-kit/el-overrides.css");
    expect(mainFile).toMatch(/app\.use\(ElementPlus\)/u);

    const overrides = readFileSync(join(SRC_ROOT, "ui-kit/el-overrides.css"), "utf8");
    expect(overrides).toContain("--el-color-primary");
    expect(overrides).toContain("--el-border-radius-base");
    expect(overrides).toContain("--el-font-family");
    expect(overrides).toContain("html.dark");
    expect(overrides).toContain("var(--accent");
    expect(overrides).toContain("var(--surface)");

    const uiKitIndex = readFileSync(join(SRC_ROOT, "ui-kit/index.ts"), "utf8");
    for (const component of [
      "MetricTile",
      "CoverageBar",
      "CascadeFunnel",
      "DiffPanel",
      "AiInsightCard",
    ]) {
      expect(uiKitIndex, component).toContain(component);
    }
    expect(
      readAllSourceFiles(SRC_ROOT, [".ts", ".vue"]).some((file) =>
        readFileSync(file, "utf8").includes("@element-plus/icons-vue"),
      ),
    ).toBe(true);
  });

  it("keeps user-facing Chinese copy in locales/zh-CN.ts for pages, layout and navigation", () => {
    const files = [
      ...readAllSourceFiles(join(SRC_ROOT, "pages"), [".vue", ".ts"]).filter(
        (file) => !file.includes(".test."),
      ),
      ...readAllSourceFiles(join(SRC_ROOT, "layout"), [".vue", ".ts"]),
      join(SRC_ROOT, "navigation.ts"),
    ];
    for (const file of files) {
      const content = readFileSync(file, "utf8")
        .replace(/<!--[\s\S]*?-->/g, "")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1");
      expect(content, relative(SRC_ROOT, file)).not.toMatch(/[\u4e00-\u9fff]/);
    }
  });

  it("ships exactly the zh-CN and en-US locale catalogs plus mirrored ux domain catalogs", () => {
    const localeRoot = join(SRC_ROOT, "locales");
    expect(readdirSync(localeRoot).sort()).toEqual(["en-US.ts", "ux", "zh-CN.ts"]);
    const uxFiles = readdirSync(join(localeRoot, "ux")).sort();
    const domains = [...new Set(uxFiles.map((file) => file.split(".")[0]))].sort();
    for (const domain of domains) {
      expect(uxFiles).toContain(`${domain}.zh-CN.ts`);
      expect(uxFiles).toContain(`${domain}.en-US.ts`);
    }
  });
});
