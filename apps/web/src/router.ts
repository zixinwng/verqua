import { watch } from "vue";
import {
  createRouter,
  createWebHistory,
  type NavigationGuard,
  type RouteLocationNormalized,
  type Router,
  type RouterHistory,
  type RouteRecordRaw,
} from "vue-router";
import type { EnabledModule, ProjectRoleAssignment } from "./api/client";
import { i18n } from "./i18n";
import { canAccessAdmin, canAccessArbitration } from "./navigation";
import { useAuthStore } from "./stores/auth";
import { useProjectStore } from "./stores/project";
import { useTenantStore } from "./stores/tenant";
import AppLayout from "./layout/AppLayout.vue";

declare module "vue-router" {
  interface RouteMeta {
    module?: EnabledModule;
    public?: boolean;
    layout?: boolean;
    admin?: boolean;
    requiresArbitration?: boolean;
    titleKey?: string;
  }
}

export function buildRoutes(): RouteRecordRaw[] {
  return [
    {
      path: "/",
      name: "landing",
      component: () => import("./pages/LandingPage.vue"),
      meta: { public: true },
    },
    {
      path: "/login",
      name: "login",
      component: () => import("./pages/LoginPage.vue"),
      meta: { public: true, titleKey: "login.title" },
    },
    {
      path: "/",
      component: AppLayout,
      children: [
        {
          path: "assistant",
          name: "assistant",
          component: () => import("./pages/AssistantHomePage.vue"),
          meta: { titleKey: "nav.sidebar.overview.assistant" },
        },
        {
          path: "assistant/:conversationId",
          name: "assistant-conversation",
          component: () => import("./pages/AssistantHomePage.vue"),
          meta: { titleKey: "nav.sidebar.overview.assistant" },
        },
        {
          path: "overview",
          name: "overview",
          component: () => import("./pages/OverviewPage.vue"),
          meta: { titleKey: "nav.sidebar.overview.health" },
        },
        {
          path: "inbox",
          name: "inbox",
          component: () => import("./pages/InboxPage.vue"),
          meta: { titleKey: "ux.inbox.bell.label" },
        },
        {
          path: "overview/workbench",
          name: "overview-workbench",
          component: () => import("./pages/OverviewWorkbenchPage.vue"),
          meta: { titleKey: "nav.sidebar.overview.workbench" },
        },
        {
          path: "overview/autopilot",
          name: "overview-autopilot",
          component: () => import("./pages/AutopilotPage.vue"),
          meta: { module: "rules", titleKey: "nav.sidebar.overview.autopilot" },
        },
        {
          path: "eval/settings",
          name: "eval-settings",
          component: () => import("./pages/eval/EvalSettingsPage.vue"),
          meta: { module: "eval", titleKey: "nav.sidebar.eval.settings" },
        },
        {
          path: "eval/rounds",
          name: "eval-rounds",
          component: () => import("./pages/eval/EvalRoundsPage.vue"),
          meta: { module: "eval", titleKey: "nav.sidebar.eval.rounds" },
        },
        {
          path: "eval/rounds/:id",
          name: "eval-round-detail",
          component: () => import("./pages/eval/EvalRoundDetailPage.vue"),
          meta: { module: "eval", titleKey: "nav.sidebar.eval.rounds" },
        },
        {
          path: "eval/tasks",
          name: "eval-tasks",
          component: () => import("./pages/eval/EvalTasksPage.vue"),
          meta: { module: "eval", titleKey: "nav.sidebar.eval.tasks" },
        },
        {
          path: "eval/arbitration",
          name: "eval-arbitration",
          component: () => import("./pages/eval/EvalArbitrationPage.vue"),
          meta: {
            module: "eval",
            requiresArbitration: true,
            titleKey: "nav.sidebar.eval.arbitration",
          },
        },
        {
          path: "eval/exam",
          name: "eval-exam",
          component: () => import("./pages/eval/EvalExamPage.vue"),
          meta: { module: "eval", titleKey: "nav.sidebar.eval.tasks" },
        },
        {
          path: "eval/query-sets",
          name: "eval-query-sets",
          component: () => import("./pages/eval/EvalQuerySetsPage.vue"),
          meta: { module: "eval", titleKey: "nav.sidebar.eval.querySets" },
        },
        {
          path: "eval/calibration",
          name: "eval-calibration",
          component: () => import("./pages/eval/EvalCalibrationPage.vue"),
          meta: { module: "eval", titleKey: "nav.sidebar.eval.calibration" },
        },
        {
          path: "eval/gates",
          name: "eval-gates",
          component: () => import("./pages/eval/EvalGatesPage.vue"),
          meta: { module: "eval", titleKey: "nav.sidebar.eval.gates" },
        },
        {
          path: "eval/gates/:id",
          name: "eval-gate-detail",
          component: () => import("./pages/eval/EvalGateDetailPage.vue"),
          meta: { module: "eval", titleKey: "nav.sidebar.eval.gates" },
        },
        {
          path: "cases/overview",
          name: "cases-overview",
          component: () => import("./pages/cases/CasesOverviewPage.vue"),
          meta: { module: "cases", titleKey: "nav.sidebar.cases.overview" },
        },
        {
          path: "cases/clusters",
          name: "cases-clusters",
          component: () => import("./pages/cases/CasesClustersPage.vue"),
          meta: { module: "cases", titleKey: "ux.cases.nav.clusters" },
        },
        {
          path: "cases/clusters/:id",
          name: "cases-cluster-detail",
          component: () => import("./pages/cases/CasesClusterDetailPage.vue"),
          meta: { module: "cases", titleKey: "ux.cases.nav.clusters" },
        },
        {
          path: "cases/items",
          name: "cases-items",
          component: () => import("./pages/cases/CasesItemsPage.vue"),
          meta: { module: "cases", titleKey: "ux.cases.nav.items" },
        },
        {
          path: "cases/governance",
          name: "cases-governance",
          redirect: {
            path: "/cases/clusters",
            query: { queue: "pending_attribution" },
          },
        },
        {
          path: "cases/badcases",
          name: "cases-badcases",
          redirect: {
            path: "/cases/items",
          },
        },
        {
          path: "cases/import",
          name: "cases-import",
          redirect: {
            path: "/cases/items",
            query: { import: "1" },
          },
        },
        {
          path: "rules/rulesets",
          name: "rules-rulesets",
          component: () => import("./pages/rules/RulesRulesetsPage.vue"),
          meta: { module: "rules", titleKey: "nav.sidebar.rules.rulesets" },
        },
        {
          path: "rules/rulesets/:id",
          name: "rules-ruleset-detail",
          component: () => import("./pages/rules/RulesRulesetDetailPage.vue"),
          meta: { module: "rules", titleKey: "nav.sidebar.rules.rulesets" },
        },
        {
          path: "rules/models",
          name: "rules-models",
          component: () => import("./pages/rules/RulesRankingModelsPage.vue"),
          meta: { module: "rules", titleKey: "nav.sidebar.rules.models" },
        },
        {
          path: "rules/personalization",
          name: "rules-personalization",
          component: () => import("./pages/rules/RulesPersonalizationPage.vue"),
          meta: { module: "rules", titleKey: "nav.sidebar.rules.personalization" },
        },
        {
          path: "rules/models/:id",
          name: "rules-model-detail",
          component: () => import("./pages/rules/RulesRankingModelDetailPage.vue"),
          meta: { module: "rules", titleKey: "nav.sidebar.rules.models" },
        },
        {
          path: "rules/suggest",
          name: "rules-suggest",
          component: () => import("./pages/rules/RulesSuggestPage.vue"),
          meta: { module: "rules", titleKey: "nav.sidebar.rules.suggest" },
        },
        {
          path: "rules/query-understanding",
          name: "rules-query-understanding",
          component: () => import("./pages/rules/RulesQueryUnderstandingPage.vue"),
          meta: { module: "rules", titleKey: "qu.navLabel" },
        },
        {
          path: "rules/ai-answers",
          name: "rules-ai-answers",
          component: () => import("./pages/rules/RulesAiAnswersPage.vue"),
          meta: { module: "rules", titleKey: "nav.sidebar.rules.aiAnswers" },
        },
        {
          path: "rules/overview",
          name: "rules-overview",
          component: () => import("./pages/rules/RulesStrategyOverviewPage.vue"),
          meta: { module: "rules", titleKey: "ux.rules.nav.overview" },
        },
        {
          path: "rules/pipeline",
          name: "rules-pipeline",
          redirect: "/rules/overview",
          meta: { module: "rules" },
        },
        {
          path: "rules/pipelines",
          name: "rules-pipelines",
          component: () => import("./pages/rules/RulesPipelinesPage.vue"),
          meta: { module: "rules", titleKey: "ux.rules.nav.pipelines" },
        },
        {
          path: "rules/pipelines/:id",
          name: "rules-pipeline-detail",
          component: () => import("./pages/rules/RulesPipelineDetailPage.vue"),
          meta: { module: "rules", titleKey: "ux.rules.nav.pipelines" },
        },
        {
          path: "rules/sandbox",
          name: "rules-sandbox",
          component: () => import("./pages/rules/RulesSandboxPage.vue"),
          meta: { module: "rules", titleKey: "nav.sidebar.rules.sandbox" },
        },
        {
          path: "rules/blocklist",
          name: "rules-blocklist",
          component: () => import("./pages/rules/RulesBlocklistPage.vue"),
          meta: { module: "rules", titleKey: "nav.sidebar.rules.blocklist" },
        },
        {
          path: "rules/releases",
          name: "rules-releases",
          component: () => import("./pages/rules/RulesReleasesPage.vue"),
          meta: { module: "rules", titleKey: "nav.sidebar.rules.releases" },
        },
        {
          path: "experiments/list",
          name: "experiments-list",
          component: () => import("./pages/experiments/ExperimentsListPage.vue"),
          meta: { module: "experiments", titleKey: "nav.sidebar.experiments.list" },
        },
        {
          path: "experiments/metrics",
          name: "experiments-metrics",
          component: () => import("./pages/experiments/ExperimentsMetricsPage.vue"),
          meta: { module: "experiments", titleKey: "ux.experiments.nav.center" },
        },
        {
          path: "experiments/layers",
          name: "experiments-layers",
          component: () => import("./pages/experiments/ExperimentsLayersPage.vue"),
          meta: { module: "experiments", titleKey: "nav.sidebar.experiments.layers" },
        },
        {
          path: "experiments/new",
          name: "experiments-new",
          redirect: (to) => ({
            path: "/experiments/list",
            query: { ...to.query, create: "1" },
          }),
          meta: { module: "experiments" },
        },
        {
          path: "experiments/guardrails",
          name: "experiments-guardrails",
          component: () => import("./pages/experiments/ExperimentsGuardrailsPage.vue"),
          meta: { module: "experiments", titleKey: "nav.sidebar.experiments.guardrails" },
        },
        {
          path: "experiments/:id",
          name: "experiments-detail",
          component: () => import("./pages/experiments/ExperimentsDetailPage.vue"),
          meta: { module: "experiments", titleKey: "nav.sidebar.experiments.list" },
        },
        {
          path: "admin/organization",
          name: "admin-organization",
          component: () => import("./pages/admin/AdminOrganizationPage.vue"),
          meta: { admin: true, titleKey: "nav.sidebar.admin.organization" },
        },
        {
          path: "admin/modules",
          name: "admin-modules",
          redirect: "/admin/organization",
        },
        {
          path: "admin/projects",
          name: "admin-projects",
          component: () => import("./pages/admin/AdminProjectsPage.vue"),
          meta: { admin: true, titleKey: "nav.sidebar.admin.projects" },
        },
        {
          path: "admin/members",
          name: "admin-members",
          component: () => import("./pages/admin/AdminMembersPage.vue"),
          meta: { admin: true, titleKey: "nav.sidebar.admin.members" },
        },
        {
          path: "admin/connectors",
          name: "admin-connectors",
          component: () => import("./pages/admin/AdminConnectorsPage.vue"),
          meta: { admin: true, titleKey: "nav.sidebar.admin.connectors" },
        },
        {
          path: "admin/gateways",
          name: "admin-gateways",
          component: () => import("./pages/admin/AdminGatewaysPage.vue"),
          meta: { admin: true, titleKey: "nav.sidebar.admin.gateways" },
        },
        {
          path: "admin/llm",
          name: "admin-llm",
          component: () => import("./pages/admin/AdminLlmPage.vue"),
          meta: { admin: true, titleKey: "nav.sidebar.admin.llm" },
        },
        {
          path: "admin/tokens",
          name: "admin-tokens",
          component: () => import("./pages/admin/AdminTokensPage.vue"),
          meta: { admin: true, titleKey: "nav.sidebar.admin.tokens" },
        },
        {
          path: "admin/webhooks",
          name: "admin-webhooks",
          component: () => import("./pages/admin/AdminWebhooksPage.vue"),
          meta: { admin: true, titleKey: "nav.sidebar.admin.webhooks" },
        },
        {
          path: "admin/audit",
          name: "admin-audit",
          component: () => import("./pages/admin/AdminAuditPage.vue"),
          meta: { admin: true, titleKey: "nav.sidebar.admin.audit" },
        },
        {
          path: "admin/approvals",
          name: "admin-approvals",
          redirect: (to) => ({
            path: "/inbox",
            query: { ...to.query, category: "change_request" },
          }),
        },
        {
          path: "admin/telemetry",
          name: "admin-telemetry",
          component: () => import("./pages/admin/AdminTelemetryPage.vue"),
          meta: { admin: true, titleKey: "nav.sidebar.admin.telemetry" },
        },
        {
          path: "module-disabled/:module",
          name: "module-disabled",
          redirect: "/overview",
        },
      ],
    },
    {
      path: "/:pathMatch(.*)*",
      component: () => import("./pages/NotFoundPage.vue"),
      meta: { titleKey: "notFound.title" },
    },
  ];
}

export function syncDocumentTitle(to: RouteLocationNormalized): void {
  if (typeof document === "undefined") return;
  const brand = i18n.global.t("layout.brand");
  const titleKey = typeof to.meta.titleKey === "string" ? to.meta.titleKey : "";
  if (titleKey) {
    const label = i18n.global.t(titleKey);
    if (label && label !== titleKey) {
      document.title = `${label} · ${brand}`;
      return;
    }
  }
  const isEn = String(i18n.global.locale.value).startsWith("en");
  document.title = isEn
    ? `${brand} · Unified Search Quality Platform`
    : `${brand} · 一体化搜索质量平台`;
}

export function createRequireAuthGuard(): NavigationGuard {
  return async (to) => {
    if (to.meta.public) return true;
    const auth = useAuthStore();
    if (!auth.hasToken) {
      return { name: "login", query: { redirect: to.fullPath } };
    }
    if (!auth.loaded) {
      await auth.fetchMe();
    }
    if (!auth.hasToken) {
      return { name: "login", query: { redirect: to.fullPath } };
    }
    const tenant = useTenantStore();
    if (!tenant.loaded) {
      await tenant.load();
    }
    if (!auth.hasToken) {
      return { name: "login", query: { redirect: to.fullPath } };
    }
    return true;
  };
}

/** Core quality loop modules are always enabled; kept as a no-op export for compatibility. */
export function createModuleGuard(): NavigationGuard {
  return () => true;
}

export function createAdminGuard(): NavigationGuard {
  return (to) => {
    if (!to.meta.admin) return true;
    const auth = useAuthStore();
    if (canAccessAdmin(auth.role)) return true;
    return { name: "overview", replace: true };
  };
}

export function createArbitrationGuard(): NavigationGuard {
  return (to) => {
    if (!to.meta.requiresArbitration) return true;
    const auth = useAuthStore();
    const projectStore = useProjectStore();
    if (
      canAccessArbitration(auth.role, auth.projectRoles, projectStore.activeProjectId)
    ) {
      return true;
    }
    return { path: "/eval/tasks", replace: true };
  };
}

export function installGuards(router: Router): void {
  router.beforeEach(createRequireAuthGuard());
  router.beforeEach(createArbitrationGuard());
  router.beforeEach(createAdminGuard());
  router.afterEach((to) => {
    syncDocumentTitle(to);
  });
}

export function createVerquaRouter(history: RouterHistory = createWebHistory()): Router {
  const router = createRouter({
    history,
    routes: buildRoutes(),
    scrollBehavior: () => ({ top: 0 }),
  });
  installGuards(router);
  return router;
}

export interface LandingPathOptions {
  role: string;
  evalEnabled: boolean;
  redirect?: string | null;
  projectRoles?: readonly ProjectRoleAssignment[];
}

function isAnnotatorLandingRole(options: LandingPathOptions): boolean {
  if (options.role === "annotator") return true;
  if (options.role !== "viewer") return false;
  const projectRoles = options.projectRoles ?? [];
  if (!projectRoles.some((entry) => entry.role === "annotator")) return false;
  return !projectRoles.some(
    (entry) => entry.role === "project_admin" || entry.role === "editor",
  );
}

export function resolveLandingPath(options: LandingPathOptions): string {
  const redirect = typeof options.redirect === "string" ? options.redirect.trim() : "";
  if (redirect.startsWith("/") && !redirect.startsWith("//")) {
    return redirect;
  }
  if (isAnnotatorLandingRole(options) && options.evalEnabled) {
    return "/eval/tasks";
  }
  return "/assistant";
}

export function moduleLabelKey(module: string): string {
  return `modules.${module}.name`;
}

export function localizedModuleLabel(module: string): string {
  const key = moduleLabelKey(module);
  const translated = i18n.global.t(key);
  return translated === key ? module : translated;
}

export const router = createVerquaRouter();

watch(
  () => i18n.global.locale.value,
  () => {
    syncDocumentTitle(router.currentRoute.value);
  },
);
