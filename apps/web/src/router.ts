import {
  createRouter,
  createWebHistory,
  type NavigationGuard,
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
import LandingPage from "./pages/LandingPage.vue";
import LoginPage from "./pages/LoginPage.vue";
import AssistantHomePage from "./pages/AssistantHomePage.vue";
import OverviewPage from "./pages/OverviewPage.vue";
import OverviewWorkbenchPage from "./pages/OverviewWorkbenchPage.vue";
import AutopilotPage from "./pages/AutopilotPage.vue";
import InboxPage from "./pages/InboxPage.vue";
import EvalSettingsPage from "./pages/eval/EvalSettingsPage.vue";
import EvalRoundsPage from "./pages/eval/EvalRoundsPage.vue";
import EvalRoundDetailPage from "./pages/eval/EvalRoundDetailPage.vue";
import EvalTasksPage from "./pages/eval/EvalTasksPage.vue";
import EvalArbitrationPage from "./pages/eval/EvalArbitrationPage.vue";
import EvalExamPage from "./pages/eval/EvalExamPage.vue";
import EvalGatesPage from "./pages/eval/EvalGatesPage.vue";
import EvalGateDetailPage from "./pages/eval/EvalGateDetailPage.vue";
import EvalQuerySetsPage from "./pages/eval/EvalQuerySetsPage.vue";
import EvalCalibrationPage from "./pages/eval/EvalCalibrationPage.vue";
import CasesOverviewPage from "./pages/cases/CasesOverviewPage.vue";
import CasesClustersPage from "./pages/cases/CasesClustersPage.vue";
import CasesClusterDetailPage from "./pages/cases/CasesClusterDetailPage.vue";
import CasesItemsPage from "./pages/cases/CasesItemsPage.vue";
import RulesRulesetsPage from "./pages/rules/RulesRulesetsPage.vue";
import RulesRulesetDetailPage from "./pages/rules/RulesRulesetDetailPage.vue";
import RulesRankingModelsPage from "./pages/rules/RulesRankingModelsPage.vue";
import RulesRankingModelDetailPage from "./pages/rules/RulesRankingModelDetailPage.vue";
import RulesSuggestPage from "./pages/rules/RulesSuggestPage.vue";
import RulesQueryUnderstandingPage from "./pages/rules/RulesQueryUnderstandingPage.vue";
import RulesAiAnswersPage from "./pages/rules/RulesAiAnswersPage.vue";
import RulesStrategyOverviewPage from "./pages/rules/RulesStrategyOverviewPage.vue";
import RulesPipelinesPage from "./pages/rules/RulesPipelinesPage.vue";
import RulesPipelineDetailPage from "./pages/rules/RulesPipelineDetailPage.vue";
import RulesSandboxPage from "./pages/rules/RulesSandboxPage.vue";
import RulesBlocklistPage from "./pages/rules/RulesBlocklistPage.vue";
import RulesReleasesPage from "./pages/rules/RulesReleasesPage.vue";
import ExperimentsListPage from "./pages/experiments/ExperimentsListPage.vue";
import ExperimentsLayersPage from "./pages/experiments/ExperimentsLayersPage.vue";
import ExperimentsDetailPage from "./pages/experiments/ExperimentsDetailPage.vue";
import ExperimentsGuardrailsPage from "./pages/experiments/ExperimentsGuardrailsPage.vue";
import ExperimentsMetricsPage from "./pages/experiments/ExperimentsMetricsPage.vue";
import AdminOrganizationPage from "./pages/admin/AdminOrganizationPage.vue";
import AdminProjectsPage from "./pages/admin/AdminProjectsPage.vue";
import AdminConnectorsPage from "./pages/admin/AdminConnectorsPage.vue";
import AdminLlmPage from "./pages/admin/AdminLlmPage.vue";
import AdminTokensPage from "./pages/admin/AdminTokensPage.vue";
import AdminWebhooksPage from "./pages/admin/AdminWebhooksPage.vue";
import AdminAuditPage from "./pages/admin/AdminAuditPage.vue";
import AdminTelemetryPage from "./pages/admin/AdminTelemetryPage.vue";
import AdminMembersPage from "./pages/admin/AdminMembersPage.vue";
import AdminGatewaysPage from "./pages/admin/AdminGatewaysPage.vue";
import NotFoundPage from "./pages/NotFoundPage.vue";

declare module "vue-router" {
  interface RouteMeta {
    module?: EnabledModule;
    public?: boolean;
    layout?: boolean;
    admin?: boolean;
    requiresArbitration?: boolean;
  }
}

export function buildRoutes(): RouteRecordRaw[] {
  return [
    { path: "/", name: "landing", component: LandingPage, meta: { public: true } },
    { path: "/login", name: "login", component: LoginPage, meta: { public: true } },
    {
      path: "/",
      component: AppLayout,
      children: [
        { path: "assistant", name: "assistant", component: AssistantHomePage },
        {
          path: "assistant/:conversationId",
          name: "assistant-conversation",
          component: AssistantHomePage,
        },
        { path: "overview", name: "overview", component: OverviewPage },
        { path: "inbox", name: "inbox", component: InboxPage },
        {
          path: "overview/workbench",
          name: "overview-workbench",
          component: OverviewWorkbenchPage,
        },
        {
          path: "overview/autopilot",
          name: "overview-autopilot",
          component: AutopilotPage,
          meta: { module: "rules" },
        },
        {
          path: "eval/settings",
          name: "eval-settings",
          component: EvalSettingsPage,
          meta: { module: "eval" },
        },
        {
          path: "eval/rounds",
          name: "eval-rounds",
          component: EvalRoundsPage,
          meta: { module: "eval" },
        },
        {
          path: "eval/rounds/:id",
          name: "eval-round-detail",
          component: EvalRoundDetailPage,
          meta: { module: "eval" },
        },
        {
          path: "eval/tasks",
          name: "eval-tasks",
          component: EvalTasksPage,
          meta: { module: "eval" },
        },
        {
          path: "eval/arbitration",
          name: "eval-arbitration",
          component: EvalArbitrationPage,
          meta: { module: "eval", requiresArbitration: true },
        },
        {
          path: "eval/exam",
          name: "eval-exam",
          component: EvalExamPage,
          meta: { module: "eval" },
        },
        {
          path: "eval/query-sets",
          name: "eval-query-sets",
          component: EvalQuerySetsPage,
          meta: { module: "eval" },
        },
        {
          path: "eval/calibration",
          name: "eval-calibration",
          component: EvalCalibrationPage,
          meta: { module: "eval" },
        },
        {
          path: "eval/gates",
          name: "eval-gates",
          component: EvalGatesPage,
          meta: { module: "eval" },
        },
        {
          path: "eval/gates/:id",
          name: "eval-gate-detail",
          component: EvalGateDetailPage,
          meta: { module: "eval" },
        },
        {
          path: "cases/overview",
          name: "cases-overview",
          component: CasesOverviewPage,
          meta: { module: "cases" },
        },
        {
          path: "cases/clusters",
          name: "cases-clusters",
          component: CasesClustersPage,
          meta: { module: "cases" },
        },
        {
          path: "cases/clusters/:id",
          name: "cases-cluster-detail",
          component: CasesClusterDetailPage,
          meta: { module: "cases" },
        },
        {
          path: "cases/items",
          name: "cases-items",
          component: CasesItemsPage,
          meta: { module: "cases" },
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
          component: RulesRulesetsPage,
          meta: { module: "rules" },
        },
        {
          path: "rules/rulesets/:id",
          name: "rules-ruleset-detail",
          component: RulesRulesetDetailPage,
          meta: { module: "rules" },
        },
        {
          path: "rules/models",
          name: "rules-models",
          component: RulesRankingModelsPage,
          meta: { module: "rules" },
        },
        {
          path: "rules/models/:id",
          name: "rules-model-detail",
          component: RulesRankingModelDetailPage,
          meta: { module: "rules" },
        },
        {
          path: "rules/suggest",
          name: "rules-suggest",
          component: RulesSuggestPage,
          meta: { module: "rules" },
        },
        {
          path: "rules/query-understanding",
          name: "rules-query-understanding",
          component: RulesQueryUnderstandingPage,
          meta: { module: "rules" },
        },
        {
          path: "rules/ai-answers",
          name: "rules-ai-answers",
          component: RulesAiAnswersPage,
          meta: { module: "rules" },
        },
        {
          path: "rules/overview",
          name: "rules-overview",
          component: RulesStrategyOverviewPage,
          meta: { module: "rules" },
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
          component: RulesPipelinesPage,
          meta: { module: "rules" },
        },
        {
          path: "rules/pipelines/:id",
          name: "rules-pipeline-detail",
          component: RulesPipelineDetailPage,
          meta: { module: "rules" },
        },
        {
          path: "rules/sandbox",
          name: "rules-sandbox",
          component: RulesSandboxPage,
          meta: { module: "rules" },
        },
        {
          path: "rules/blocklist",
          name: "rules-blocklist",
          component: RulesBlocklistPage,
          meta: { module: "rules" },
        },
        {
          path: "rules/releases",
          name: "rules-releases",
          component: RulesReleasesPage,
          meta: { module: "rules" },
        },
        {
          path: "experiments/list",
          name: "experiments-list",
          component: ExperimentsListPage,
          meta: { module: "experiments" },
        },
        {
          path: "experiments/metrics",
          name: "experiments-metrics",
          component: ExperimentsMetricsPage,
          meta: { module: "experiments" },
        },
        {
          path: "experiments/layers",
          name: "experiments-layers",
          component: ExperimentsLayersPage,
          meta: { module: "experiments" },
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
          component: ExperimentsGuardrailsPage,
          meta: { module: "experiments" },
        },
        {
          path: "experiments/:id",
          name: "experiments-detail",
          component: ExperimentsDetailPage,
          meta: { module: "experiments" },
        },
        {
          path: "admin/organization",
          name: "admin-organization",
          component: AdminOrganizationPage,
          meta: { admin: true },
        },
        {
          path: "admin/modules",
          name: "admin-modules",
          redirect: "/admin/organization",
        },
        {
          path: "admin/projects",
          name: "admin-projects",
          component: AdminProjectsPage,
          meta: { admin: true },
        },
        {
          path: "admin/members",
          name: "admin-members",
          component: AdminMembersPage,
          meta: { admin: true },
        },
        {
          path: "admin/connectors",
          name: "admin-connectors",
          component: AdminConnectorsPage,
          meta: { admin: true },
        },
        {
          path: "admin/gateways",
          name: "admin-gateways",
          component: AdminGatewaysPage,
          meta: { admin: true },
        },
        {
          path: "admin/llm",
          name: "admin-llm",
          component: AdminLlmPage,
          meta: { admin: true },
        },
        {
          path: "admin/tokens",
          name: "admin-tokens",
          component: AdminTokensPage,
          meta: { admin: true },
        },
        {
          path: "admin/webhooks",
          name: "admin-webhooks",
          component: AdminWebhooksPage,
          meta: { admin: true },
        },
        {
          path: "admin/audit",
          name: "admin-audit",
          component: AdminAuditPage,
          meta: { admin: true },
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
          component: AdminTelemetryPage,
          meta: { admin: true },
        },
        {
          path: "module-disabled/:module",
          name: "module-disabled",
          redirect: "/overview",
        },
      ],
    },
    { path: "/:pathMatch(.*)*", component: NotFoundPage },
  ];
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
