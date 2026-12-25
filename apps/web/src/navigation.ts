import type { EnabledModule, ProjectRole, ProjectRoleAssignment } from "./api/client";
import type { NavSection } from "./ui-kit";

export type ModuleArea = "overview" | "evaluation" | "cases" | "rules" | "admin";

export interface TopNavDefinition {
  id: ModuleArea;
  to: string;
  labelKey: string;
  module?: EnabledModule;
  modules?: readonly EnabledModule[];
  adminOnly?: boolean;
}

export interface SidebarItemDefinition {
  id: string;
  to: string;
  labelKey: string;
  icon?: string;
  aliases?: string[];
  badgeKey?: string;
  requiresArbitration?: boolean;
}

export interface SidebarGroupDefinition {
  id: string;
  labelKey: string;
  module?: EnabledModule;
  collapsible?: boolean;
  defaultCollapsed?: boolean;
  items: SidebarItemDefinition[];
}

export interface SidebarDefinition {
  headingKey: string;
  items?: SidebarItemDefinition[];
  groups?: SidebarGroupDefinition[];
}

export const TOP_NAV: readonly TopNavDefinition[] = [
  { id: "overview", to: "/overview", labelKey: "nav.top.overview" },
  {
    id: "evaluation",
    to: "/eval/rounds",
    labelKey: "nav.top.evaluation",
    modules: ["eval", "experiments"],
  },
  { id: "cases", to: "/cases/overview", labelKey: "nav.top.cases", module: "cases" },
  { id: "rules", to: "/rules/overview", labelKey: "nav.top.rules", module: "rules" },
  { id: "admin", to: "/admin/modules", labelKey: "nav.top.admin", adminOnly: true },
] as const;

export function canAccessAdmin(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin";
}

export function isTopNavVisible(
  item: TopNavDefinition,
  isModuleEnabled: (module: EnabledModule) => boolean,
  role: string | null | undefined,
): boolean {
  if (item.adminOnly && !canAccessAdmin(role)) return false;
  if (item.modules && item.modules.length > 0) {
    return item.modules.some((moduleKey) => isModuleEnabled(moduleKey));
  }
  if (item.module) return isModuleEnabled(item.module);
  return true;
}

export function resolveTopNavTo(
  item: TopNavDefinition,
  isModuleEnabled: (module: EnabledModule) => boolean,
): string {
  if (item.id === "evaluation") {
    return isModuleEnabled("eval") ? "/eval/rounds" : "/experiments/list";
  }
  return item.to;
}

export function effectiveProjectRole(
  role: string | null | undefined,
  projectRoles: readonly ProjectRoleAssignment[] | null | undefined,
  projectId?: string | null,
): ProjectRole | null {
  if (role === "owner" || role === "admin") return "project_admin";
  const matched = projectId
    ? projectRoles?.find((entry) => entry.project_id === projectId)
    : undefined;
  if (matched) return matched.role;
  if (!projectId && projectRoles?.some((entry) => entry.role === "project_admin")) {
    return "project_admin";
  }
  if (role === "editor") return "editor";
  if (role === "annotator") return "annotator";
  if (role === "viewer") return "viewer";
  return null;
}

export function canAccessArbitration(
  role: string | null | undefined,
  projectRoles: readonly ProjectRoleAssignment[] | null | undefined,
  projectId?: string | null,
): boolean {
  return effectiveProjectRole(role, projectRoles, projectId) === "project_admin";
}

export const SIDEBAR_NAV: Record<ModuleArea, SidebarDefinition> = {
  overview: {
    headingKey: "nav.sidebar.overview.heading",
    items: [
      {
        id: "overview-health",
        to: "/overview",
        labelKey: "nav.sidebar.overview.health",
        icon: "Odometer",
      },
      {
        id: "overview-workbench",
        to: "/overview/workbench",
        labelKey: "nav.sidebar.overview.workbench",
        icon: "Search",
      },
      {
        id: "overview-autopilot",
        to: "/overview/autopilot",
        labelKey: "nav.sidebar.overview.autopilot",
        icon: "MagicStick",
      },
    ],
  },
  evaluation: {
    headingKey: "nav.sidebar.evaluation.heading",
    groups: [
      {
        id: "eval-execution",
        labelKey: "nav.sidebar.evaluation.groups.offline",
        module: "eval",
        items: [
          {
            id: "eval-rounds",
            to: "/eval/rounds",
            labelKey: "nav.sidebar.eval.rounds",
            icon: "List",
          },
          {
            id: "eval-tasks",
            to: "/eval/tasks",
            labelKey: "nav.sidebar.eval.tasks",
            icon: "EditPen",
            aliases: ["/eval/exam"],
            badgeKey: "evalTasks",
          },
          {
            id: "eval-arbitration",
            to: "/eval/arbitration",
            labelKey: "nav.sidebar.eval.arbitration",
            icon: "Stamp",
            badgeKey: "evalArbitration",
            requiresArbitration: true,
          },
        ],
      },
      {
        id: "eval-online",
        labelKey: "nav.sidebar.evaluation.groups.online",
        module: "experiments",
        items: [
          {
            id: "experiments-center",
            to: "/experiments/list",
            labelKey: "ux.experiments.nav.center",
            icon: "TrendCharts",
            aliases: ["/experiments/guardrails", "/experiments/layers", "/experiments/new"],
            badgeKey: "expGuardrails",
          },
        ],
      },
      {
        id: "eval-gates-group",
        labelKey: "nav.sidebar.evaluation.groups.gates",
        module: "eval",
        items: [
          {
            id: "eval-gates",
            to: "/eval/gates",
            labelKey: "nav.sidebar.eval.gates",
            icon: "CircleCheck",
          },
        ],
      },
      {
        id: "eval-foundations",
        labelKey: "nav.sidebar.evaluation.groups.foundations",
        module: "eval",
        collapsible: true,
        defaultCollapsed: true,
        items: [
          {
            id: "eval-query-sets",
            to: "/eval/query-sets",
            labelKey: "nav.sidebar.eval.querySets",
            icon: "Collection",
          },
          {
            id: "eval-calibration",
            to: "/eval/calibration",
            labelKey: "nav.sidebar.eval.calibration",
            icon: "DataAnalysis",
          },
          {
            id: "eval-settings",
            to: "/eval/settings",
            labelKey: "nav.sidebar.eval.settings",
            icon: "Setting",
          },
        ],
      },
    ],
  },
  cases: {
    headingKey: "nav.sidebar.cases.heading",
    items: [
      {
        id: "cases-overview",
        to: "/cases/overview",
        labelKey: "nav.sidebar.cases.overview",
        icon: "DataAnalysis",
      },
      {
        id: "cases-clusters",
        to: "/cases/clusters",
        labelKey: "ux.cases.nav.clusters",
        icon: "Aim",
      },
      {
        id: "cases-items",
        to: "/cases/items",
        labelKey: "ux.cases.nav.items",
        icon: "Collection",
        aliases: ["/cases/badcases"],
      },
    ],
  },
  rules: {
    headingKey: "nav.sidebar.rules.heading",
    items: [
      {
        id: "rules-overview",
        to: "/rules/overview",
        labelKey: "ux.rules.nav.overview",
        icon: "DataAnalysis",
        aliases: ["/rules/pipeline"],
      },
      {
        id: "rules-rulesets",
        to: "/rules/rulesets",
        labelKey: "nav.sidebar.rules.rulesets",
        icon: "SetUp",
      },
      {
        id: "rules-sandbox",
        to: "/rules/sandbox",
        labelKey: "nav.sidebar.rules.sandbox",
        icon: "Brush",
      },
      {
        id: "rules-releases",
        to: "/rules/releases",
        labelKey: "nav.sidebar.rules.releases",
        icon: "Stamp",
      },
      {
        id: "rules-blocklist",
        to: "/rules/blocklist",
        labelKey: "nav.sidebar.rules.blocklist",
        icon: "Warning",
      },
      {
        id: "rules-pipelines",
        to: "/rules/pipelines",
        labelKey: "ux.rules.nav.pipelines",
        icon: "Connection",
      },
    ],
  },
  admin: {
    headingKey: "nav.sidebar.admin.heading",
    groups: [
      {
        id: "admin-org",
        labelKey: "nav.sidebar.admin.groups.org",
        items: [
          {
            id: "admin-modules",
            to: "/admin/modules",
            labelKey: "nav.sidebar.admin.modules",
            icon: "Operation",
          },
          {
            id: "admin-projects",
            to: "/admin/projects",
            labelKey: "nav.sidebar.admin.projects",
            icon: "FolderOpened",
          },
          {
            id: "admin-members",
            to: "/admin/members",
            labelKey: "nav.sidebar.admin.members",
            icon: "User",
          },
        ],
      },
      {
        id: "admin-infra",
        labelKey: "nav.sidebar.admin.groups.infra",
        items: [
          {
            id: "admin-connectors",
            to: "/admin/connectors",
            labelKey: "nav.sidebar.admin.connectors",
            icon: "Connection",
          },
          {
            id: "admin-gateways",
            to: "/admin/gateways",
            labelKey: "nav.sidebar.admin.gateways",
            icon: "Monitor",
          },
          {
            id: "admin-llm",
            to: "/admin/llm",
            labelKey: "nav.sidebar.admin.llm",
            icon: "Cpu",
          },
          {
            id: "admin-telemetry",
            to: "/admin/telemetry",
            labelKey: "nav.sidebar.admin.telemetry",
            icon: "DataAnalysis",
          },
          {
            id: "admin-tokens",
            to: "/admin/tokens",
            labelKey: "nav.sidebar.admin.tokens",
            icon: "Key",
          },
          {
            id: "admin-webhooks",
            to: "/admin/webhooks",
            labelKey: "nav.sidebar.admin.webhooks",
            icon: "Link",
          },
        ],
      },
      {
        id: "admin-governance",
        labelKey: "nav.sidebar.admin.groups.governance",
        items: [
          {
            id: "admin-audit",
            to: "/admin/audit",
            labelKey: "nav.sidebar.admin.audit",
            icon: "Document",
          },
        ],
      },
    ],
  },
};

export function resolveArea(path: string): ModuleArea {
  if (path.startsWith("/eval") || path.startsWith("/experiments")) return "evaluation";
  if (path.startsWith("/cases")) return "cases";
  if (path.startsWith("/rules")) return "rules";
  if (path.startsWith("/admin")) return "admin";
  return "overview";
}

export function isTopNavActive(item: TopNavDefinition, path: string): boolean {
  if (path === "/inbox" || path.startsWith("/inbox/")) return false;
  if (item.modules && item.modules.length > 0) {
    return item.modules.some((moduleKey) => path === `/${moduleKey}` || path.startsWith(`/${moduleKey}/`));
  }
  if (item.module) return path === item.to || path.startsWith(`/${item.module}/`);
  if (item.id === "overview") return path === "/overview" || path.startsWith("/overview/");
  if (item.id === "admin") return path === "/admin" || path.startsWith("/admin/");
  return path === item.to;
}

export function buildSidebarSections(
  area: ModuleArea,
  translate: (key: string) => string,
  badges: Record<string, number | string | null | undefined> = {},
  options: {
    canArbitrate?: boolean;
    isModuleEnabled?: (module: EnabledModule) => boolean;
  } = {},
): NavSection[] {
  const def = SIDEBAR_NAV[area];
  const canArbitrate = options.canArbitrate ?? true;
  const isModuleEnabled = options.isModuleEnabled ?? (() => true);
  const mapItems = (items: SidebarItemDefinition[]) =>
    items
      .filter((item) => !item.requiresArbitration || canArbitrate)
      .map((item) => ({
        id: item.id,
        to: item.to,
        label: translate(item.labelKey),
        icon: item.icon,
        exact: item.to === "/overview",
        ...(item.aliases ? { aliases: item.aliases } : {}),
        ...(item.badgeKey && badges[item.badgeKey] !== undefined
          ? { badge: badges[item.badgeKey] }
          : {}),
      }));
  if (def.groups && def.groups.length > 0) {
    return def.groups
      .filter((group) => !group.module || isModuleEnabled(group.module))
      .map((group) => ({
        id: group.id,
        label: translate(group.labelKey),
        items: mapItems(group.items),
        ...(group.collapsible ? { collapsible: true } : {}),
        ...(group.defaultCollapsed ? { defaultCollapsed: true } : {}),
      }))
      .filter((section) => section.items.length > 0);
  }
  return [
    {
      id: area,
      label: translate(def.headingKey),
      items: mapItems(def.items ?? []),
    },
  ];
}

export function flattenSidebarItems(def: SidebarDefinition): SidebarItemDefinition[] {
  if (def.items && def.items.length > 0) return def.items;
  return (def.groups ?? []).flatMap((group) => group.items);
}

export interface LoopGuidance {
  stageLabelKey: string;
  next: { labelKey: string; to: string } | null;
}

const LOOP_GUIDANCE_MAP: Record<
  ModuleArea,
  { stageLabelKey: string; nextLabelKey?: string; nextTo?: string; nextModule?: EnabledModule }
> = {
  overview: {
    stageLabelKey: "loop.guidance.overviewStage",
    nextLabelKey: "loop.guidance.overviewNext",
    nextTo: "/eval/rounds",
    nextModule: "eval",
  },
  evaluation: {
    stageLabelKey: "loop.guidance.evaluationStage",
    nextLabelKey: "loop.guidance.evalNext",
    nextTo: "/cases/items",
    nextModule: "cases",
  },
  cases: {
    stageLabelKey: "loop.guidance.casesStage",
    nextLabelKey: "loop.guidance.casesNext",
    nextTo: "/rules/overview",
    nextModule: "rules",
  },
  rules: {
    stageLabelKey: "loop.guidance.rulesStage",
    nextLabelKey: "loop.guidance.rulesNext",
    nextTo: "/experiments/list",
    nextModule: "experiments",
  },
  admin: {
    stageLabelKey: "loop.guidance.adminStage",
  },
};

export function getLoopGuidance(
  area: ModuleArea,
  isModuleEnabled: (module: EnabledModule) => boolean,
): LoopGuidance {
  const entry = LOOP_GUIDANCE_MAP[area];
  const canShowNext =
    Boolean(entry.nextLabelKey && entry.nextTo) &&
    (!entry.nextModule || isModuleEnabled(entry.nextModule));
  return {
    stageLabelKey: entry.stageLabelKey,
    next: canShowNext ? { labelKey: entry.nextLabelKey!, to: entry.nextTo! } : null,
  };
}
