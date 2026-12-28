import type { EnabledModule, ProjectAiCapabilityKey, ProjectRole, ProjectRoleAssignment } from "./api/client";
import type { NavSection } from "./ui-kit";

export type ModuleArea = "overview" | "evaluation" | "governance" | "admin";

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
  requiresAiCapability?: ProjectAiCapabilityKey;
  module?: EnabledModule;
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
  { id: "overview", to: "/assistant", labelKey: "nav.top.overview" },
  {
    id: "evaluation",
    to: "/eval/rounds",
    labelKey: "nav.top.evaluation",
    modules: ["eval", "experiments"],
  },
  { id: "governance", to: "/overview/autopilot", labelKey: "nav.top.governance" },
  { id: "admin", to: "/admin/organization", labelKey: "nav.top.admin", adminOnly: true },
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

function resolveGovernanceLanding(isModuleEnabled: (module: EnabledModule) => boolean): string {
  if (isModuleEnabled("rules")) return "/overview/autopilot";
  if (isModuleEnabled("cases")) return "/cases/overview";
  return "/overview/workbench";
}

export function resolveTopNavTo(
  item: TopNavDefinition,
  isModuleEnabled: (module: EnabledModule) => boolean,
): string {
  if (item.id === "evaluation") {
    return isModuleEnabled("eval") ? "/eval/rounds" : "/experiments/list";
  }
  if (item.id === "governance") {
    return resolveGovernanceLanding(isModuleEnabled);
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
        id: "overview-assistant",
        to: "/assistant",
        labelKey: "nav.sidebar.overview.assistant",
        icon: "ChatDotRound",
      },
      {
        id: "overview-health",
        to: "/overview",
        labelKey: "nav.sidebar.overview.health",
        icon: "Odometer",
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
            aliases: [
              "/experiments/metrics",
              "/experiments/guardrails",
              "/experiments/layers",
              "/experiments/new",
            ],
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
  governance: {
    headingKey: "nav.sidebar.governance.heading",
    groups: [
      {
        id: "gov-diagnose",
        labelKey: "nav.sidebar.governance.groups.diagnose",
        items: [
          {
            id: "overview-autopilot",
            to: "/overview/autopilot",
            labelKey: "nav.sidebar.overview.autopilot",
            icon: "MagicStick",
            module: "rules",
            badgeKey: "govAutopilot",
          },
          {
            id: "overview-workbench",
            to: "/overview/workbench",
            labelKey: "nav.sidebar.overview.workbench",
            icon: "Search",
          },
        ],
      },
      {
        id: "gov-cases",
        labelKey: "nav.sidebar.governance.groups.cases",
        module: "cases",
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
            badgeKey: "govPendingAttribution",
          },
          {
            id: "cases-items",
            to: "/cases/items",
            labelKey: "ux.cases.nav.items",
            icon: "Collection",
            aliases: ["/cases/badcases"],
            badgeKey: "govPendingBadcases",
          },
        ],
      },
      {
        id: "gov-rules",
        labelKey: "nav.sidebar.governance.groups.rules",
        module: "rules",
        items: [
          {
            id: "rules-rulesets",
            to: "/rules/rulesets",
            labelKey: "nav.sidebar.rules.rulesets",
            icon: "SetUp",
          },
          {
            id: "rules-models",
            to: "/rules/models",
            labelKey: "nav.sidebar.rules.models",
            icon: "Cpu",
          },
          {
            id: "rules-personalization",
            to: "/rules/personalization",
            labelKey: "nav.sidebar.rules.personalization",
            icon: "MagicStick",
          },
          {
            id: "rules-suggest",
            to: "/rules/suggest",
            labelKey: "nav.sidebar.rules.suggest",
            icon: "Search",
          },
          {
            id: "rules-ai-answers",
            to: "/rules/ai-answers",
            labelKey: "nav.sidebar.rules.aiAnswers",
            icon: "ChatDotRound",
            requiresAiCapability: "search_ai_answer",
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
            badgeKey: "govPendingReleases",
          },
        ],
      },
      {
        id: "gov-foundations",
        labelKey: "nav.sidebar.governance.groups.foundations",
        module: "rules",
        collapsible: true,
        defaultCollapsed: true,
        items: [
          {
            id: "rules-overview",
            to: "/rules/overview",
            labelKey: "ux.rules.nav.overview",
            icon: "DataAnalysis",
            aliases: ["/rules/pipeline"],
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
          {
            id: "rules-qu",
            to: "/rules/query-understanding",
            labelKey: "qu.navLabel",
            icon: "MagicStick",
          },
        ],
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
            id: "admin-organization",
            to: "/admin/organization",
            labelKey: "nav.sidebar.admin.organization",
            icon: "Setting",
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
  if (path === "/overview" || path === "/assistant" || path.startsWith("/assistant/")) {
    return "overview";
  }
  if (
    path.startsWith("/overview/autopilot") ||
    path.startsWith("/overview/workbench") ||
    path.startsWith("/cases") ||
    path.startsWith("/rules")
  ) {
    return "governance";
  }
  if (path.startsWith("/admin")) return "admin";
  return "overview";
}

export function isTopNavActive(item: TopNavDefinition, path: string): boolean {
  if (path === "/inbox" || path.startsWith("/inbox/")) return false;
  if (item.id === "overview") {
    return path === "/overview" || path === "/assistant" || path.startsWith("/assistant/");
  }
  if (item.id === "governance") {
    return (
      path === "/overview/autopilot" ||
      path.startsWith("/overview/autopilot/") ||
      path === "/overview/workbench" ||
      path.startsWith("/overview/workbench/") ||
      path === "/cases" ||
      path.startsWith("/cases/") ||
      path === "/rules" ||
      path.startsWith("/rules/")
    );
  }
  if (item.modules && item.modules.length > 0) {
    return item.modules.some((moduleKey) => path === `/${moduleKey}` || path.startsWith(`/${moduleKey}/`));
  }
  if (item.module) return path === item.to || path.startsWith(`/${item.module}/`);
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
    isAiCapabilityEnabled?: (key: ProjectAiCapabilityKey) => boolean;
  } = {},
): NavSection[] {
  const def = SIDEBAR_NAV[area];
  const canArbitrate = options.canArbitrate ?? true;
  const isModuleEnabled = options.isModuleEnabled ?? (() => true);
  const isAiCapabilityEnabled = options.isAiCapabilityEnabled ?? (() => false);
  const mapItems = (items: SidebarItemDefinition[]) =>
    items
      .filter(
        (item) =>
          (!item.requiresArbitration || canArbitrate) &&
          (!item.requiresAiCapability || isAiCapabilityEnabled(item.requiresAiCapability)) &&
          (!item.module || isModuleEnabled(item.module)),
      )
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


