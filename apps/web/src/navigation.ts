import type { EnabledModule } from "./api/client";
import type { NavSection } from "./ui-kit";

export type ModuleArea = EnabledModule | "overview" | "admin";

export interface TopNavDefinition {
  id: ModuleArea;
  to: string;
  labelKey: string;
  module?: EnabledModule;
  adminOnly?: boolean;
}

export interface SidebarItemDefinition {
  id: string;
  to: string;
  labelKey: string;
}

export interface SidebarDefinition {
  headingKey: string;
  items: SidebarItemDefinition[];
}

export const TOP_NAV: readonly TopNavDefinition[] = [
  { id: "overview", to: "/overview", labelKey: "nav.top.overview" },
  { id: "eval", to: "/eval/projects", labelKey: "nav.top.eval", module: "eval" },
  { id: "cases", to: "/cases/clusters", labelKey: "nav.top.cases", module: "cases" },
  { id: "rules", to: "/rules/rulesets", labelKey: "nav.top.rules", module: "rules" },
  {
    id: "experiments",
    to: "/experiments/list",
    labelKey: "nav.top.experiments",
    module: "experiments",
  },
  { id: "admin", to: "/admin/modules", labelKey: "nav.top.admin", adminOnly: true },
] as const;

export function canAccessAdmin(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin";
}

export const SIDEBAR_NAV: Record<ModuleArea, SidebarDefinition> = {
  overview: {
    headingKey: "nav.sidebar.overview.heading",
    items: [
      { id: "overview-health", to: "/overview", labelKey: "nav.sidebar.overview.health" },
      {
        id: "overview-autopilot",
        to: "/overview/autopilot",
        labelKey: "nav.sidebar.overview.autopilot",
      },
    ],
  },
  eval: {
    headingKey: "nav.sidebar.eval.heading",
    items: [
      { id: "eval-projects", to: "/eval/projects", labelKey: "nav.sidebar.eval.projects" },
      { id: "eval-rounds", to: "/eval/rounds", labelKey: "nav.sidebar.eval.rounds" },
      { id: "eval-gates", to: "/eval/gates", labelKey: "nav.sidebar.eval.gates" },
    ],
  },
  cases: {
    headingKey: "nav.sidebar.cases.heading",
    items: [
      { id: "cases-clusters", to: "/cases/clusters", labelKey: "nav.sidebar.cases.clusters" },
      { id: "cases-items", to: "/cases/items", labelKey: "nav.sidebar.cases.items" },
      { id: "cases-import", to: "/cases/import", labelKey: "nav.sidebar.cases.import" },
    ],
  },
  rules: {
    headingKey: "nav.sidebar.rules.heading",
    items: [
      { id: "rules-rulesets", to: "/rules/rulesets", labelKey: "nav.sidebar.rules.rulesets" },
      { id: "rules-sandbox", to: "/rules/sandbox", labelKey: "nav.sidebar.rules.sandbox" },
      { id: "rules-blocklist", to: "/rules/blocklist", labelKey: "nav.sidebar.rules.blocklist" },
      { id: "rules-releases", to: "/rules/releases", labelKey: "nav.sidebar.rules.releases" },
    ],
  },
  experiments: {
    headingKey: "nav.sidebar.experiments.heading",
    items: [
      {
        id: "experiments-list",
        to: "/experiments/list",
        labelKey: "nav.sidebar.experiments.list",
      },
      {
        id: "experiments-new",
        to: "/experiments/new",
        labelKey: "nav.sidebar.experiments.new",
      },
      {
        id: "experiments-guardrails",
        to: "/experiments/guardrails",
        labelKey: "nav.sidebar.experiments.guardrails",
      },
    ],
  },
  admin: {
    headingKey: "nav.sidebar.admin.heading",
    items: [
      { id: "admin-modules", to: "/admin/modules", labelKey: "nav.sidebar.admin.modules" },
      { id: "admin-connectors", to: "/admin/connectors", labelKey: "nav.sidebar.admin.connectors" },
      { id: "admin-llm", to: "/admin/llm", labelKey: "nav.sidebar.admin.llm" },
      { id: "admin-tokens", to: "/admin/tokens", labelKey: "nav.sidebar.admin.tokens" },
      { id: "admin-webhooks", to: "/admin/webhooks", labelKey: "nav.sidebar.admin.webhooks" },
      { id: "admin-audit", to: "/admin/audit", labelKey: "nav.sidebar.admin.audit" },
    ],
  },
};

export function resolveArea(path: string): ModuleArea {
  if (path.startsWith("/eval")) return "eval";
  if (path.startsWith("/cases")) return "cases";
  if (path.startsWith("/rules")) return "rules";
  if (path.startsWith("/experiments")) return "experiments";
  if (path.startsWith("/admin")) return "admin";
  return "overview";
}

export function isTopNavActive(item: TopNavDefinition, path: string): boolean {
  if (item.module) return path === item.to || path.startsWith(`/${item.module}/`);
  if (item.id === "overview") return path === "/overview" || path.startsWith("/overview/");
  if (item.id === "admin") return path === "/admin" || path.startsWith("/admin/");
  return path === item.to;
}

export function buildSidebarSections(
  area: ModuleArea,
  translate: (key: string) => string,
): NavSection[] {
  const def = SIDEBAR_NAV[area];
  return [
    {
      id: area,
      label: translate(def.headingKey),
      items: def.items.map((item) => ({
        id: item.id,
        to: item.to,
        label: translate(item.labelKey),
        exact: item.to === "/overview",
      })),
    },
  ];
}
