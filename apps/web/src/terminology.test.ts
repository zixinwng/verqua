import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import zhCN from "./locales/zh-CN";
import { ALL_MODULES } from "./api/client";
import { SIDEBAR_NAV, TOP_NAV } from "./navigation";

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
      eval: "离线评测",
      cases: "问题治理",
      rules: "干预与规则",
      experiments: "流量实验",
      admin: "系统设置",
    });
    expect(zhCN.nav.sidebar.overview).toMatchObject({
      health: "健康度总览",
      autopilot: "AI 自动修复驾驶舱",
    });
    expect(zhCN.nav.sidebar.eval).toMatchObject({
      projects: "评测项目",
      rounds: "标注与仲裁",
      gates: "回归门禁",
    });
    expect(zhCN.nav.sidebar.cases).toMatchObject({
      clusters: "AI 问题簇",
      items: "明细 Badcase",
      import: "多源导入",
    });
    expect(zhCN.nav.sidebar.rules).toMatchObject({
      rulesets: "规则集管理",
      sandbox: "沙箱预览",
      blocklist: "全局黑名单",
      releases: "发布与审批",
    });
    expect(zhCN.nav.sidebar.experiments).toMatchObject({
      list: "实验列表",
      new: "AI 建实验向导",
      guardrails: "护栏与结题",
    });
    expect(zhCN.nav.sidebar.admin).toMatchObject({
      modules: "模块开关",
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
      for (const item of section.items) {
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

  it("uses pure ui-kit primitives with no Element Plus dependency or import", () => {
    const packageJson = readFileSync(join(process.cwd(), "package.json"), "utf8");
    expect(packageJson).not.toContain("element-plus");
    expect(packageJson).not.toContain("@element-plus");

    const sourceFiles = readAllSourceFiles(SRC_ROOT, [".ts", ".vue"]).filter(
      (file) => !file.endsWith("terminology.test.ts"),
    );
    for (const file of sourceFiles) {
      const content = readFileSync(file, "utf8");
      expect(content, relative(SRC_ROOT, file)).not.toMatch(/element-plus|ElButton|ElTable|ElMessage/);
    }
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

  it("has no secondary locale copy source", () => {
    const locales = readdirSync(join(SRC_ROOT, "locales"));
    expect(locales).toEqual(["zh-CN.ts"]);
  });
});
