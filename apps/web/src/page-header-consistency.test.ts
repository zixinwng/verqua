import { mount } from "@vue/test-utils";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import enUS from "./locales/en-US";
import zhCN from "./locales/zh-CN";
import { SIDEBAR_NAV, TOP_NAV, flattenSidebarItems } from "./navigation";
import PageHeader from "./ui-kit/PageHeader.vue";

const SRC_ROOT = join(process.cwd(), "src");
const PAGES_ROOT = join(SRC_ROOT, "pages");

const EXEMPT_PAGES = new Set([
  "InboxPage.vue",
  "LandingPage.vue",
  "LoginPage.vue",
  "NotFoundPage.vue",
  "ModuleDisabledPage.vue",
  "AdminApprovalsPage.vue",
  "RulesPipelinePage.vue",
]);

const AREA_SOURCES: Array<{ prefix: string; area: string }> = [
  { prefix: "pages/AssistantHomePage.vue", area: "overview" },
  { prefix: "pages/OverviewPage.vue", area: "overview" },
  { prefix: "pages/eval/", area: "evaluation" },
  { prefix: "pages/experiments/", area: "evaluation" },
  { prefix: "pages/AutopilotPage.vue", area: "governance" },
  { prefix: "pages/OverviewWorkbenchPage.vue", area: "governance" },
  { prefix: "pages/cases/", area: "governance" },
  { prefix: "pages/rules/", area: "governance" },
  { prefix: "pages/admin/", area: "admin" },
];

const SIDEBAR_PAGE_FILES: Record<string, string> = {
  "/assistant": "pages/AssistantHomePage.vue",
  "/overview": "pages/OverviewPage.vue",
  "/eval/rounds": "pages/eval/EvalRoundsPage.vue",
  "/eval/tasks": "pages/eval/EvalTasksPage.vue",
  "/eval/arbitration": "pages/eval/EvalArbitrationPage.vue",
  "/eval/gates": "pages/eval/EvalGatesPage.vue",
  "/eval/query-sets": "pages/eval/EvalQuerySetsPage.vue",
  "/eval/calibration": "pages/eval/EvalCalibrationPage.vue",
  "/eval/settings": "pages/eval/EvalSettingsPage.vue",
  "/overview/autopilot": "pages/AutopilotPage.vue",
  "/overview/workbench": "pages/OverviewWorkbenchPage.vue",
  "/cases/overview": "pages/cases/CasesOverviewPage.vue",
  "/cases/clusters": "pages/cases/CasesClustersPage.vue",
  "/cases/items": "pages/cases/CasesItemsPage.vue",
  "/rules/rulesets": "pages/rules/RulesRulesetsPage.vue",
  "/rules/models": "pages/rules/RulesRankingModelsPage.vue",
  "/rules/personalization": "pages/rules/RulesPersonalizationPage.vue",
  "/rules/suggest": "pages/rules/RulesSuggestPage.vue",
  "/rules/ai-answers": "pages/rules/RulesAiAnswersPage.vue",
  "/rules/sandbox": "pages/rules/RulesSandboxPage.vue",
  "/rules/releases": "pages/rules/RulesReleasesPage.vue",
  "/rules/overview": "pages/rules/RulesStrategyOverviewPage.vue",
  "/rules/blocklist": "pages/rules/RulesBlocklistPage.vue",
  "/rules/pipelines": "pages/rules/RulesPipelinesPage.vue",
  "/rules/query-understanding": "pages/rules/RulesQueryUnderstandingPage.vue",
  "/admin/organization": "pages/admin/AdminOrganizationPage.vue",
  "/admin/projects": "pages/admin/AdminProjectsPage.vue",
  "/admin/members": "pages/admin/AdminMembersPage.vue",
  "/admin/connectors": "pages/admin/AdminConnectorsPage.vue",
  "/admin/gateways": "pages/admin/AdminGatewaysPage.vue",
  "/admin/llm": "pages/admin/AdminLlmPage.vue",
  "/admin/telemetry": "pages/admin/AdminTelemetryPage.vue",
  "/admin/tokens": "pages/admin/AdminTokensPage.vue",
  "/admin/webhooks": "pages/admin/AdminWebhooksPage.vue",
  "/admin/audit": "pages/admin/AdminAuditPage.vue",
};

const EXPERIMENT_SUBPAGES = [
  {
    file: "pages/experiments/ExperimentsListPage.vue",
    tabKey: "ux.experiments.nav.tabList",
  },
  {
    file: "pages/experiments/ExperimentsGuardrailsPage.vue",
    tabKey: "ux.experiments.nav.tabGuardrails",
  },
  {
    file: "pages/experiments/ExperimentsLayersPage.vue",
    tabKey: "ux.experiments.nav.tabLayers",
  },
];

const DETAIL_PAGE_FILES = [
  "pages/eval/EvalRoundDetailPage.vue",
  "pages/eval/EvalGateDetailPage.vue",
  "pages/experiments/ExperimentsDetailPage.vue",
  "pages/eval/EvalExamPage.vue",
  "pages/cases/CasesClusterDetailPage.vue",
  "pages/rules/RulesRulesetDetailPage.vue",
  "pages/rules/RulesRankingModelDetailPage.vue",
  "pages/rules/RulesPipelineDetailPage.vue",
];

const LEGACY_PAGE_EYEBROW_KEYS: Record<string, string> = {
  "overview.health.eyebrow": "nav.top.overview",
  "eval.settings.eyebrow": "nav.top.evaluation",
  "eval.projects.eyebrow": "nav.top.evaluation",
  "eval.rounds.eyebrow": "nav.top.evaluation",
  "eval.roundDetail.eyebrow": "nav.top.evaluation",
  "eval.gates.eyebrow": "nav.top.evaluation",
  "querySets.eyebrow": "nav.top.evaluation",
  "calibrationPage.eyebrow": "nav.top.evaluation",
  "uxStandards.eval.gateDetailEyebrow": "nav.top.evaluation",
  "experiments.list.eyebrow": "nav.top.evaluation",
  "experiments.new.eyebrow": "nav.top.evaluation",
  "experiments.guardrails.eyebrow": "nav.top.evaluation",
  "experiments.detail.eyebrow": "nav.top.evaluation",
  "uxStandards.experiments.layersPageEyebrow": "nav.top.evaluation",
  "overview.autopilot.eyebrow": "nav.top.governance",
  "workbench.eyebrow": "nav.top.governance",
  "cases.overview.eyebrow": "nav.top.governance",
  "cases.clusters.eyebrow": "nav.top.governance",
  "cases.items.eyebrow": "nav.top.governance",
  "rules.rulesets.eyebrow": "nav.top.governance",
  "rules.pipeline.eyebrow": "nav.top.governance",
  "rules.blocklist.eyebrow": "nav.top.governance",
  "rules.releases.eyebrow": "nav.top.governance",
  "admin.projects.eyebrow": "nav.top.admin",
  "admin.organization.eyebrow": "nav.top.admin",
  "admin.modules.eyebrow": "nav.top.admin",
  "admin.connectors.eyebrow": "nav.top.admin",
  "admin.llm.eyebrow": "nav.top.admin",
  "admin.tokens.eyebrow": "nav.top.admin",
  "admin.webhooks.eyebrow": "nav.top.admin",
  "admin.audit.eyebrow": "nav.top.admin",
  "admin.approvals.eyebrow": "nav.top.admin",
  "admin.telemetry.eyebrow": "nav.top.admin",
  "adminMembers.eyebrow": "nav.top.admin",
  "adminGateways.eyebrow": "nav.top.admin",
};

const NATURAL_LANGUAGE_KEYS = new Set([
  "landing.ctaBody",
  "landing.featuresSubtitle",
  "login.panelBody",
]);

function walkVueFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      files.push(...walkVueFiles(full));
    } else if (entry.endsWith(".vue")) {
      files.push(full);
    }
  }
  return files.sort();
}

function resolveKey(obj: unknown, key: string): string {
  const value = key.split(".").reduce<unknown>((current, part) => {
    if (current && typeof current === "object" && part in (current as Record<string, unknown>)) {
      return (current as Record<string, unknown>)[part];
    }
    return undefined;
  }, obj);
  if (typeof value !== "string") {
    throw new Error(`Missing locale string for ${key}`);
  }
  return value;
}

function flattenLocale(value: unknown, prefix = "", out = new Map<string, string>()): Map<string, string> {
  if (typeof value === "string") {
    out.set(prefix, value);
  } else if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      flattenLocale((value as Record<string, unknown>)[key], prefix ? `${prefix}.${key}` : key, out);
    }
  }
  return out;
}

function pageHeaderOpeningTag(file: string): string {
  const source = readFileSync(join(SRC_ROOT, file), "utf8");
  const match = source.match(/<PageHeader[\s\S]*?>/);
  if (!match) throw new Error(`Missing PageHeader in ${file}`);
  return match[0];
}

function extractTitleKey(file: string): string {
  const tag = pageHeaderOpeningTag(file);
  const title = tag.match(/:title="([^"]+)"/);
  if (!title?.[1]) throw new Error(`Missing :title in ${file}`);
  const keyMatch = title[1].match(/^t\('([^']+)'\)$/);
  if (!keyMatch?.[1]) {
    throw new Error(`Expected simple :title="t('...')" in ${file}, got ${title[1]}`);
  }
  return keyMatch[1];
}

function isTitleCase(label: string): boolean {
  const tokens = label.split(/[\s-]+/).filter(Boolean);
  return tokens.every(
    (token) => token === "&" || /^[A-Z0-9][A-Za-z0-9'’]*$/.test(token),
  );
}

function isExemptPage(file: string): boolean {
  const name = file.split("/").at(-1) ?? "";
  return EXEMPT_PAGES.has(name) || name.endsWith("Dialog.vue");
}

describe("page header and navigation alignment guards", () => {
  it("renders a unified module eyebrow on every mounted business page", () => {
    const files = walkVueFiles(PAGES_ROOT);
    const checked: string[] = [];
    for (const full of files) {
      const rel = relative(SRC_ROOT, full).replaceAll("\\", "/");
      if (isExemptPage(rel)) continue;
      const tag = pageHeaderOpeningTag(rel);
      const eyebrow = tag.match(/:eyebrow="([^"]+)"/);
      expect(eyebrow?.[1], `${rel} must pass :eyebrow`).toBeTruthy();
      const expectedArea = AREA_SOURCES.find((entry) => rel.startsWith(entry.prefix))?.area;
      expect(expectedArea, `Unknown area for ${rel}`).toBeTruthy();
      expect(eyebrow?.[1], rel).toBe(`t('nav.top.${expectedArea}')`);
      checked.push(rel);
    }
    expect(checked.length).toBeGreaterThanOrEqual(38);
  });

  it("renders eyebrow before breadcrumbs, H1, and subtitle", () => {
    const wrapper = mount(PageHeader, {
      props: {
        eyebrow: "质量治理",
        breadcrumbs: [{ label: "问题簇", to: "/cases/clusters" }, { label: "示例簇" }],
        title: "示例簇",
        subtitle: "副标题",
      },
    });
    const html = wrapper.html();
    expect(html.indexOf("sl-page-header__eyebrow")).toBeGreaterThan(-1);
    expect(html.indexOf("sl-page-header__eyebrow")).toBeLessThan(
      html.indexOf("sl-page-header__breadcrumbs"),
    );
    expect(html.indexOf("sl-page-header__breadcrumbs")).toBeLessThan(
      html.indexOf("sl-page-header__title"),
    );
    expect(html.indexOf("sl-page-header__title")).toBeLessThan(
      html.indexOf("sl-page-header__subtitle"),
    );
  });

  it("keeps detail pages and the qualification exam on module eyebrow plus breadcrumbs", () => {
    for (const file of DETAIL_PAGE_FILES) {
      const tag = pageHeaderOpeningTag(file);
      expect(tag, file).toContain(":eyebrow=");
      expect(tag, file).toContain(':breadcrumbs="breadcrumbs"');
      expect(tag, file).toContain('@navigate="router.push"');
    }
  });

  it("keeps legacy eyebrow keys in sync with the four top-level modules", () => {
    for (const [key, moduleKey] of Object.entries(LEGACY_PAGE_EYEBROW_KEYS)) {
      expect(resolveKey(zhCN, key), `zh-CN ${key}`).toBe(resolveKey(zhCN, moduleKey));
      expect(resolveKey(enUS, key), `en-US ${key}`).toBe(resolveKey(enUS, moduleKey));
    }
  });

  it("keeps sidebar labels equal to page H1s in both locales", () => {
    const statuses = ["overview", "evaluation", "governance", "admin"] as const;
    for (const area of statuses) {
      const section = SIDEBAR_NAV[area];
      for (const item of flattenSidebarItems(section)) {
        if (item.id === "experiments-center") continue;
        const file = SIDEBAR_PAGE_FILES[item.to];
        expect(file, `Missing page mapping for ${item.to}`).toBeTruthy();
        const titleKey = extractTitleKey(file!);
        expect(resolveKey(zhCN, item.labelKey), `zh-CN ${item.id}`).toBe(
          resolveKey(zhCN, titleKey),
        );
        expect(resolveKey(enUS, item.labelKey), `en-US ${item.id}`).toBe(
          resolveKey(enUS, titleKey),
        );
      }
    }
  });

  it("aligns the three experiment subpages with their tab labels and sidebar entry", () => {
    expect(resolveKey(zhCN, "ux.experiments.nav.center")).toBe("流量实验");
    expect(resolveKey(enUS, "ux.experiments.nav.center")).toBe("Traffic Experiments");
    for (const entry of EXPERIMENT_SUBPAGES) {
      const titleKey = extractTitleKey(entry.file);
      expect(resolveKey(zhCN, titleKey), `zh-CN ${entry.file}`).toBe(
        resolveKey(zhCN, entry.tabKey),
      );
      expect(resolveKey(enUS, titleKey), `en-US ${entry.file}`).toBe(
        resolveKey(enUS, entry.tabKey),
      );
    }
  });

  it("removes retired terminology and old page names from both locale catalogs", () => {
    for (const [localeName, locale] of [
      ["zh-CN", zhCN],
      ["en-US", enUS],
    ] as const) {
      for (const [key, value] of flattenLocale(locale)) {
        for (const forbidden of ["驾驶舱", "工作台", "中心", "Cockpit", "Workbench"]) {
          expect(value.includes(forbidden), `${localeName} ${key}: ${value}`).toBe(false);
        }
        expect(/\bcenter\b/i.test(value), `${localeName} ${key}: ${value}`).toBe(false);
        if (!NATURAL_LANGUAGE_KEYS.has(key)) {
          expect(value.includes("发现问题"), `${localeName} ${key}: ${value}`).toBe(false);
        }
        expect(value.includes("发布与审批"), `${localeName} ${key}: ${value}`).toBe(false);
        for (const oldName of [
          "Discover Issues",
          "Find Issues",
          "Releases & Approvals",
          "Release & Approval",
          "Approval Center",
        ]) {
          expect(value.includes(oldName), `${localeName} ${key}: ${value}`).toBe(false);
        }
      }
    }
  });

  it("uses Title Case for English top nav, sidebar groups/items, and page H1s", () => {
    const labels: Array<[string, string]> = [];
    for (const item of TOP_NAV) {
      labels.push([item.labelKey, resolveKey(enUS, item.labelKey)]);
    }
    for (const area of Object.values(SIDEBAR_NAV)) {
      labels.push([area.headingKey, resolveKey(enUS, area.headingKey)]);
      for (const group of area.groups ?? []) {
        labels.push([group.labelKey, resolveKey(enUS, group.labelKey)]);
      }
      for (const item of flattenSidebarItems(area)) {
        labels.push([item.labelKey, resolveKey(enUS, item.labelKey)]);
      }
    }
    for (const file of Object.values(SIDEBAR_PAGE_FILES)) {
      const titleKey = extractTitleKey(file);
      labels.push([titleKey, resolveKey(enUS, titleKey)]);
    }
    for (const entry of EXPERIMENT_SUBPAGES) {
      const titleKey = extractTitleKey(entry.file);
      labels.push([titleKey, resolveKey(enUS, titleKey)]);
    }
    for (const [key, value] of labels) {
      expect(isTitleCase(value), `${key}: ${value}`).toBe(true);
    }
  });

  it("locks desktop header grid, top-nav weight, and sidebar footer cleanup", () => {
    const shellCss = readFileSync(join(SRC_ROOT, "ui-kit/shell.css"), "utf8");
    const primitivesCss = readFileSync(join(SRC_ROOT, "ui-kit/primitives.css"), "utf8");
    const layout = readFileSync(join(SRC_ROOT, "layout/AppLayout.vue"), "utf8");
    const appShell = readFileSync(join(SRC_ROOT, "ui-kit/AppShell.vue"), "utf8");

    expect(shellCss).toContain("@media (min-width: 960px)");
    expect(shellCss).toMatch(
      /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto\s+minmax\(0,\s*1fr\)/,
    );
    expect(shellCss).not.toContain(".sl-loop-footer");
    expect(layout).not.toContain("sidebar-loop-guidance");
    expect(layout).not.toContain("sidebar-footer");
    expect(appShell).toContain("$slots['sidebar-footer']");
    const topnavBase = primitivesCss.match(/\.sl-topnav__link\s*\{[\s\S]*?\}/)?.[0] ?? "";
    const topnavActive =
      primitivesCss.match(/\.sl-topnav__link\.is-active\s*\{[\s\S]*?\}/)?.[0] ?? "";
    expect(topnavBase).toContain("font-weight: 500;");
    expect(topnavActive).toContain("font-weight: 500;");
    expect(topnavActive).not.toContain("550");
  });

  it("orders ruleset releases first and defaults the releases page to it", () => {
    const page = readFileSync(join(SRC_ROOT, "pages/rules/RulesReleasesPage.vue"), "utf8");
    expect(page).toContain('route.query.tab === "pipelines" ? "pipelines" : "rulesets"');
    const rulesetsIndex = page.indexOf('name="rulesets"');
    const pipelinesIndex = page.indexOf('name="pipelines"');
    expect(rulesetsIndex).toBeGreaterThan(-1);
    expect(pipelinesIndex).toBeGreaterThan(-1);
    expect(rulesetsIndex).toBeLessThan(pipelinesIndex);
  });
});
