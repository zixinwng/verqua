<script setup lang="ts">
import {
  Aim,
  Bell,
  Moon,
  Odometer,
  SetUp,
  Setting,
  Sunny,
  SwitchButton,
} from "@element-plus/icons-vue";
import { ElButton, ElDialog, ElIcon, ElMessage, ElTag } from "element-plus";
import { computed, onMounted, ref, watch, type Component } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { ApiError, evalApi, experimentsApi } from "../api/client";
import { uxCasesApi } from "../api/ux/cases";
import LocaleToggle from "../components/LocaleToggle.vue";
import AppShell from "../ui-kit/AppShell.vue";
import { useAuthStore } from "../stores/auth";
import { useInboxStore } from "../stores/inbox";
import { ALL_PROJECTS_VALUE, useProjectStore } from "../stores/project";
import { useTenantStore } from "../stores/tenant";
import {
  TOP_NAV,
  buildSidebarSections,
  canAccessAdmin,
  canAccessArbitration,
  getLoopGuidance,
  isTopNavActive,
  isTopNavVisible,
  resolveArea,
  resolveTopNavTo,
} from "../navigation";

const TOP_NAV_ICONS: Record<string, Component> = {
  overview: Odometer,
  evaluation: Aim,
  governance: SetUp,
  admin: Setting,
};

const route = useRoute();
const router = useRouter();
const { t } = useI18n();
const auth = useAuthStore();
const inboxStore = useInboxStore();
const tenant = useTenantStore();
const projectStore = useProjectStore();
const themeDark = ref(false);
const accountDialogOpen = ref(false);
const accountLoading = ref(false);
const accountLoadError = ref("");
const passwordCurrent = ref("");
const passwordNew = ref("");
const passwordConfirm = ref("");
const passwordError = ref("");
const passwordSuccess = ref("");
const passwordSubmitting = ref(false);

const visibleTopNav = computed(() =>
  TOP_NAV.filter((item) =>
    isTopNavVisible(item, (module) => tenant.isModuleEnabled(module), auth.role),
  ).map((item) => ({
    ...item,
    target: resolveTopNavTo(item, (module) => tenant.isModuleEnabled(module)),
  })),
);

const isInboxRoute = computed(
  () => route.path === "/inbox" || route.path.startsWith("/inbox/"),
);
const isOverviewRoute = computed(() => route.path === "/overview");
const activeArea = computed(() => resolveArea(route.path));

const workbenchBadge = ref(0);
const pendingTasksBadge = ref(0);
const pendingArbitrationsBadge = ref(0);
const expGuardrailsBadge = ref(0);
const govPendingAttributionBadge = ref(0);
const govPendingBadcasesBadge = ref(0);
const workbenchCanArbitrate = ref<boolean | null>(null);
const canArbitrate = computed(
  () =>
    canAccessArbitration(
      auth.role,
      auth.projectRoles,
      projectStore.activeProjectId || undefined,
    ) || workbenchCanArbitrate.value === true,
);
const navSections = computed(() =>
  buildSidebarSections(
    activeArea.value,
    (key) => t(key),
    {
      evalWorkbench: workbenchBadge.value,
      evalTasks: pendingTasksBadge.value,
      evalArbitration: pendingArbitrationsBadge.value,
      expGuardrails: expGuardrailsBadge.value,
      govAutopilot: tenant.isModuleEnabled("rules") ? inboxStore.counts.autopilot : 0,
      govPendingReleases: tenant.isModuleEnabled("rules") ? inboxStore.counts.release : 0,
      govPendingAttribution: tenant.isModuleEnabled("cases")
        ? govPendingAttributionBadge.value
        : 0,
      govPendingBadcases: tenant.isModuleEnabled("cases")
        ? govPendingBadcasesBadge.value
        : 0,
    },
    {
      canArbitrate: canArbitrate.value,
      isModuleEnabled: (module) => tenant.isModuleEnabled(module),
    },
  ),
);

async function refreshExpGuardrailsBadge() {
  if (
    activeArea.value !== "evaluation" ||
    !tenant.isModuleEnabled("experiments")
  ) {
    expGuardrailsBadge.value = 0;
    return;
  }
  try {
    const items = await experimentsApi.listAlerts({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      status: "open",
    });
    expGuardrailsBadge.value = Array.isArray(items) ? items.length : 0;
  } catch {
    expGuardrailsBadge.value = 0;
  }
}

function refreshInboxBadge() {
  if (!auth.hasToken) {
    inboxStore.reset();
    return;
  }
  void inboxStore.refresh(
    projectStore.isAllProjects && canAccessAdmin(auth.role)
      ? { scope: "all" }
      : { projectId: projectStore.activeProjectId || null, scope: "project" },
  );
}

async function refreshWorkbenchBadge() {
  if (
    activeArea.value !== "evaluation" ||
    !projectStore.activeProjectId ||
    !tenant.isModuleEnabled("eval")
  ) {
    workbenchBadge.value = 0;
    pendingTasksBadge.value = 0;
    pendingArbitrationsBadge.value = 0;
    workbenchCanArbitrate.value = null;
    return;
  }
  try {
    const summary = await evalApi.getWorkbenchSummary(projectStore.activeProjectId);
    const total = Number(summary?.total_pending ?? 0);
    workbenchBadge.value = Number.isFinite(total) ? total : 0;
    const tasks = Number(summary?.pending_tasks ?? 0);
    const arbitrations = Number(summary?.pending_arbitrations ?? 0);
    pendingTasksBadge.value = Number.isFinite(tasks) ? tasks : 0;
    pendingArbitrationsBadge.value = Number.isFinite(arbitrations) ? arbitrations : 0;
    workbenchCanArbitrate.value =
      typeof summary?.can_arbitrate === "boolean" ? summary.can_arbitrate : null;
  } catch {
    workbenchBadge.value = 0;
    pendingTasksBadge.value = 0;
    pendingArbitrationsBadge.value = 0;
  }
}

async function refreshGovernanceCasesBadges() {
  if (activeArea.value !== "governance" || !tenant.isModuleEnabled("cases")) {
    govPendingAttributionBadge.value = 0;
    govPendingBadcasesBadge.value = 0;
    return;
  }
  const allProjects = projectStore.isAllProjects && canAccessAdmin(auth.role);
  const projectId = allProjects ? "" : projectStore.activeProjectId;
  if (!allProjects && !projectId) {
    govPendingAttributionBadge.value = 0;
    govPendingBadcasesBadge.value = 0;
    return;
  }
  const projectQuery = projectId ? { project_id: projectId } : {};
  const [clustersResult, badcasesResult] = await Promise.allSettled([
    uxCasesApi.listClusters({ ...projectQuery, limit: 1 }),
    uxCasesApi.listCases({
      ...projectQuery,
      status: "new,triaged,attributed,fixing,verified,reopened",
      limit: 1,
    }),
  ]);
  if (clustersResult.status === "fulfilled") {
    const pendingAttribution = Number(
      clustersResult.value?.queue_counts?.pending_attribution ?? 0,
    );
    govPendingAttributionBadge.value = Number.isFinite(pendingAttribution)
      ? pendingAttribution
      : 0;
  } else {
    govPendingAttributionBadge.value = 0;
  }
  if (badcasesResult.status === "fulfilled") {
    const pendingBadcases = Number(badcasesResult.value?.total ?? 0);
    govPendingBadcasesBadge.value = Number.isFinite(pendingBadcases)
      ? pendingBadcases
      : 0;
  } else {
    govPendingBadcasesBadge.value = 0;
  }
}

watch(
  [
    activeArea,
    () => projectStore.activeProjectId,
    () => projectStore.isAllProjects,
    () => tenant.enabledModules.join(","),
    () => route.fullPath,
  ],
  () => {
    void refreshWorkbenchBadge();
    void refreshExpGuardrailsBadge();
    void refreshGovernanceCasesBadges();
  },
);

watch(
  () => route.fullPath,
  () => {
    if (activeArea.value === "governance") {
      refreshInboxBadge();
    }
  },
);

watch(
  [
    () => auth.hasToken,
    () => projectStore.activeProjectId,
    () => projectStore.isAllProjects,
    isInboxRoute,
  ],
  () => {
    refreshInboxBadge();
  },
);

const inboxBellAriaLabel = computed(() =>
  inboxStore.totalPending > 0
    ? t("ux.inbox.bell.ariaLabel", { count: inboxStore.totalPending })
    : t("ux.inbox.bell.ariaLabelEmpty"),
);
const inboxBadgeText = computed(() =>
  inboxStore.totalPending > 99 ? "99+" : String(inboxStore.totalPending),
);
const loopGuidance = computed(() =>
  getLoopGuidance(activeArea.value, (module) => tenant.isModuleEnabled(module)),
);

const canViewAllProjects = computed(() => canAccessAdmin(auth.role));
const projectSwitcherValue = computed(() =>
  projectStore.isAllProjects && canViewAllProjects.value
    ? ALL_PROJECTS_VALUE
    : projectStore.activeProjectId,
);

function handleProjectSwitcherChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  if (value === ALL_PROJECTS_VALUE) {
    projectStore.setAllProjects();
    return;
  }
  projectStore.setActiveProject(value);
}

watch(
  [() => auth.role, () => projectStore.isAllProjects],
  ([role, allProjects]) => {
    if (!allProjects || !role || canAccessAdmin(role)) return;
    const fallback =
      projectStore.projects.find((project) => project.is_default) ??
      projectStore.projects[0] ??
      null;
    projectStore.setActiveProject(projectStore.activeProjectId || fallback?.id || "");
  },
  { immediate: true },
);

const displayUser = computed(() => auth.user?.name || auth.user?.email || "");
const userInitial = computed(() => displayUser.value.trim().slice(0, 1) || "V");
const themeLabel = computed(() =>
  themeDark.value ? t("layout.themeToLight") : t("layout.themeToDark"),
);

function topNavIcon(id: string): Component | undefined {
  return TOP_NAV_ICONS[id];
}

function navigate(to: string) {
  void router.push(to);
}

function handleLogout() {
  auth.logout();
  inboxStore.reset();
  tenant.reset();
  projectStore.reset();
  void router.push({ name: "login" });
}

function toggleTheme() {
  const root = document.documentElement;
  const nextDark = !root.classList.contains("dark");
  root.classList.toggle("dark", nextDark);
  themeDark.value = nextDark;
  try {
    window.localStorage.setItem("verqua-theme", nextDark ? "dark" : "light");
  } catch {
    // storage unavailable
  }
}

function roleLabel(role: string | undefined): string {
  if (!role) return "—";
  const key = `account.roles.${role}`;
  const translated = t(key);
  return translated === key ? role : translated;
}

async function openAccountDialog() {
  accountDialogOpen.value = true;
  accountLoadError.value = "";
  passwordError.value = "";
  passwordSuccess.value = "";
  accountLoading.value = true;
  try {
    const ok = await auth.fetchMe();
    if (!ok) accountLoadError.value = t("account.projectRolesLoadFailed");
  } finally {
    accountLoading.value = false;
  }
}

function resetPasswordForm() {
  passwordCurrent.value = "";
  passwordNew.value = "";
  passwordConfirm.value = "";
  passwordError.value = "";
  passwordSuccess.value = "";
}

async function submitPasswordChange() {
  passwordError.value = "";
  passwordSuccess.value = "";
  if (!passwordCurrent.value) {
    passwordError.value = t("account.currentRequired");
    return;
  }
  if (!passwordNew.value) {
    passwordError.value = t("account.newRequired");
    return;
  }
  if (!passwordConfirm.value) {
    passwordError.value = t("account.confirmRequired");
    return;
  }
  if (passwordNew.value !== passwordConfirm.value) {
    passwordError.value = t("account.passwordMismatch");
    return;
  }
  passwordSubmitting.value = true;
  try {
    await auth.changePassword(passwordCurrent.value, passwordNew.value);
    passwordCurrent.value = "";
    passwordNew.value = "";
    passwordConfirm.value = "";
    passwordSuccess.value = t("account.passwordChanged");
    ElMessage.success(t("account.passwordChanged"));
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.code === "invalid_current_password") {
        passwordError.value = t("account.invalidCurrentPassword");
      } else if (error.code === "weak_password") {
        passwordError.value = t("account.weakPassword");
      } else {
        passwordError.value = t("account.passwordChangeFailed");
      }
    } else {
      passwordError.value = t("account.passwordChangeFailed");
    }
  } finally {
    passwordSubmitting.value = false;
  }
}

watch(accountDialogOpen, (open) => {
  if (!open) resetPasswordForm();
});

const DETAIL_LIST_REDIRECTS: Record<string, string> = {
  "eval-round-detail": "/eval/rounds",
  "cases-cluster-detail": "/cases/clusters",
  "rules-pipeline-detail": "/rules/pipelines",
  "rules-ruleset-detail": "/rules/rulesets",
  "experiments-detail": "/experiments/list",
};

watch(
  () => projectStore.activeProjectId,
  (nextId, prevId) => {
    if (!prevId || !nextId || prevId === nextId) return;
    const routeName = typeof route.name === "string" ? route.name : "";
    const targetList = DETAIL_LIST_REDIRECTS[routeName];
    if (targetList) {
      void router.push(targetList);
    }
  },
);

onMounted(() => {
  themeDark.value = document.documentElement.classList.contains("dark");
  if (auth.hasToken && !auth.user) {
    void auth.fetchMe();
  }
  if (auth.hasToken && !tenant.loaded) {
    void tenant.load();
  }
  if (auth.hasToken && !projectStore.loaded) {
    void projectStore.load();
  }
  if (auth.hasToken) {
    refreshInboxBadge();
  }
  void refreshExpGuardrailsBadge();
  void refreshGovernanceCasesBadges();
});
</script>

<template>
  <AppShell
    :nav-sections="navSections"
    :active-path="route.path"
    :hide-sidebar="isInboxRoute || isOverviewRoute"
    :menu-aria-label="t('nav.openMenu')"
    :close-menu-aria-label="t('nav.closeMenu')"
    :skip-to-content-label="t('nav.skipToContent')"
    :nav-aria-label="t('nav.sidebarNav')"
    :content-width="isInboxRoute || isOverviewRoute ? 'full' : 'wide'"
    @navigate="navigate"
  >
    <template #brand>
      <div class="sl-header__brand">
        <a class="sl-brand" href="/overview" data-test="brand-link" @click.prevent="navigate('/overview')">
          <span class="sl-brand__mark" aria-hidden="true">{{ t("layout.brandMark") }}</span>
          <span>{{ t("layout.brand") }}</span>
        </a>
        <span
          v-if="projectStore.projects.length > 0"
          class="sl-header__slash"
          aria-hidden="true"
        >/</span>
        <select
          v-if="projectStore.projects.length > 0"
          :value="projectSwitcherValue"
          class="sl-select sl-project-switcher"
          :aria-label="t('projectSwitcher.label')"
          data-test="project-switcher"
          @change="handleProjectSwitcherChange"
        >
          <option
            v-if="canViewAllProjects"
            :value="ALL_PROJECTS_VALUE"
            data-test="project-switcher-all-option"
          >
            {{ t("ux.overview.projectSwitcher.allProjects") }}
          </option>
          <option v-for="proj in projectStore.projects" :key="proj.id" :value="proj.id">
            {{ proj.name }} ({{ proj.slug }})
          </option>
        </select>
        <span
          v-if="activeArea === 'admin'"
          class="sl-chip"
          data-test="admin-org-badge"
        >
          {{ t("projectSwitcher.orgMode") }}
        </span>
      </div>
    </template>

    <template #header-center>
      <nav class="sl-topnav" :aria-label="t('nav.primaryNav')" data-test="top-nav">
        <a
          v-for="item in visibleTopNav"
          :key="item.id"
          class="sl-topnav__link"
          :class="{ 'is-active': isTopNavActive(item, route.path) }"
          :href="item.target"
          :aria-current="isTopNavActive(item, route.path) ? 'page' : undefined"
          :data-test="`topnav-${item.id}`"
          @click.prevent="navigate(item.target)"
        >
          <ElIcon v-if="topNavIcon(item.id)" class="sl-topnav__icon" aria-hidden="true">
            <component :is="topNavIcon(item.id)" />
          </ElIcon>
          <span>{{ t(item.labelKey) }}</span>
        </a>
      </nav>
    </template>

    <template #header-actions>
      <button
        type="button"
        class="sl-button sl-button--icon sl-inbox-trigger"
        :class="{ 'is-active': isInboxRoute }"
        :aria-label="inboxBellAriaLabel"
        :title="t('ux.inbox.bell.label')"
        :aria-current="isInboxRoute ? 'page' : undefined"
        data-test="topnav-inbox-trigger"
        @click="navigate('/inbox')"
      >
        <ElIcon :size="17" aria-hidden="true">
          <Bell />
        </ElIcon>
        <span
          v-if="inboxStore.totalPending > 0"
          class="sl-inbox-badge"
          :class="inboxStore.urgentCount > 0 ? 'sl-inbox-badge--danger' : 'sl-inbox-badge--accent'"
          data-test="topnav-inbox-badge"
        >
          {{ inboxBadgeText }}
        </span>
      </button>
      <span class="sl-header__divider" aria-hidden="true" />
      <span
        v-if="tenant.tenantName"
        class="sl-header__user length-chip sl-header__tenant"
        data-test="tenant-name"
      >
        {{ tenant.tenantName }}
      </span>
      <span class="sl-header__divider" aria-hidden="true" />
      <LocaleToggle />
      <button
        type="button"
        class="sl-button sl-button--icon"
        :aria-label="themeLabel"
        :title="themeLabel"
        data-test="theme-toggle"
        @click="toggleTheme"
      >
        <ElIcon :size="17" aria-hidden="true">
          <Sunny v-if="themeDark" />
          <Moon v-else />
        </ElIcon>
      </button>
    </template>

    <template #header-user>
      <button
        v-if="displayUser"
        type="button"
        class="sl-header__id sl-user-trigger length-chip"
        :title="t('layout.openAccount')"
        :aria-label="t('layout.openAccount')"
        aria-haspopup="dialog"
        data-test="user-name"
        @click="openAccountDialog"
      >
        <span class="sl-avatar" aria-hidden="true">{{ userInitial }}</span>
        <span class="length-chip">{{ displayUser }}</span>
      </button>
      <button
        type="button"
        class="sl-button sl-button--ghost sl-button--sm"
        :title="t('layout.logout')"
        data-test="logout-button"
        @click="handleLogout"
      >
        <ElIcon :size="15" aria-hidden="true"><SwitchButton /></ElIcon>
        <span class="sl-header__logout-label">{{ t("layout.logout") }}</span>
      </button>
    </template>

    <template #sidebar-footer>
      <div class="sl-loop-footer" data-test="sidebar-loop-guidance">
        <p class="sl-loop-footer__stage">{{ t(loopGuidance.stageLabelKey) }}</p>
        <a
          v-if="loopGuidance.next"
          class="sl-loop-footer__next"
          :href="loopGuidance.next.to"
          data-test="sidebar-next-step"
          @click.prevent="navigate(loopGuidance.next.to)"
        >
          {{ t(loopGuidance.next.labelKey) }} →
        </a>
      </div>
    </template>

    <router-view />

    <ElDialog
      v-model="accountDialogOpen"
      :title="t('account.title')"
      width="620px"
      data-test="account-dialog"
    >
      <div class="sl-stack" data-test="account-dialog-body">
        <p class="account-dialog__subtitle">{{ t("account.subtitle") }}</p>

        <section class="account-dialog__section" data-test="account-profile">
          <h3 class="sl-card__title">{{ t("account.profileSection") }}</h3>
          <dl class="account-meta">
            <div class="account-meta__row">
              <dt>{{ t("account.name") }}</dt>
              <dd data-test="account-name">{{ auth.user?.name || "—" }}</dd>
            </div>
            <div class="account-meta__row">
              <dt>{{ t("account.email") }}</dt>
              <dd data-test="account-email">{{ auth.user?.email || "—" }}</dd>
            </div>
            <div class="account-meta__row">
              <dt>{{ t("account.tenantRole") }}</dt>
              <dd>
                <ElTag size="small" type="info" data-test="account-tenant-role">
                  {{ roleLabel(auth.role) }}
                </ElTag>
              </dd>
            </div>
          </dl>
        </section>

        <section class="account-dialog__section" data-test="account-projects">
          <h3 class="sl-card__title">{{ t("account.projectSection") }}</h3>
          <p v-if="accountLoading" class="sl-field__hint">{{ t("common.loading") }}</p>
          <p
            v-if="accountLoadError"
            class="sl-form-error"
            role="alert"
            data-test="account-load-error"
          >
            {{ accountLoadError }}
          </p>
          <p
            v-if="!accountLoading && auth.projectRoles.length === 0"
            class="sl-field__hint"
            data-test="account-project-roles-empty"
          >
            {{ t("account.projectRolesEmpty") }}
          </p>
          <div v-else class="account-project-list" data-test="account-project-roles">
            <div class="account-project-list__head">
              <span>{{ t("account.projectColumn") }}</span>
              <span>{{ t("account.roleColumn") }}</span>
            </div>
            <div
              v-for="item in auth.projectRoles"
              :key="item.project_id"
              class="account-project-list__row"
              :data-test="`account-project-${item.project_id}`"
            >
              <div class="account-project-list__project">
                <strong>{{ item.project_name }}</strong>
                <span class="sl-field__hint">{{ item.project_slug }}</span>
              </div>
              <ElTag size="small" type="info">{{ roleLabel(item.role) }}</ElTag>
            </div>
          </div>
        </section>

        <section class="account-dialog__section" data-test="account-password">
          <h3 class="sl-card__title">{{ t("account.passwordSection") }}</h3>
          <p class="sl-field__hint">{{ t("account.passwordHint") }}</p>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("account.currentPassword") }}</span>
            <input
              v-model="passwordCurrent"
              class="sl-input"
              type="password"
              name="current_password"
              autocomplete="current-password"
              :placeholder="t('account.currentPasswordPlaceholder')"
              data-test="account-current-password"
            />
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("account.newPassword") }}</span>
            <input
              v-model="passwordNew"
              class="sl-input"
              type="password"
              name="new_password"
              autocomplete="new-password"
              :placeholder="t('account.newPasswordPlaceholder')"
              data-test="account-new-password"
            />
          </label>
          <label class="sl-field">
            <span class="sl-field__label">{{ t("account.confirmPassword") }}</span>
            <input
              v-model="passwordConfirm"
              class="sl-input"
              type="password"
              name="confirm_password"
              autocomplete="new-password"
              :placeholder="t('account.confirmPasswordPlaceholder')"
              data-test="account-confirm-password"
            />
          </label>
          <p
            v-if="passwordError"
            class="sl-form-error"
            role="alert"
            data-test="account-password-error"
          >
            {{ passwordError }}
          </p>
          <p
            v-if="passwordSuccess"
            class="sl-form-success"
            role="status"
            data-test="account-password-success"
          >
            {{ passwordSuccess }}
          </p>
          <div class="sl-inline">
            <ElButton
              type="primary"
              :loading="passwordSubmitting"
              data-test="account-password-submit"
              @click="submitPasswordChange"
            >
              {{
                passwordSubmitting
                  ? t("account.changingPassword")
                  : t("account.changePassword")
              }}
            </ElButton>
            <ElButton data-test="account-close" @click="accountDialogOpen = false">
              {{ t("account.close") }}
            </ElButton>
          </div>
        </section>
      </div>
    </ElDialog>
  </AppShell>
</template>

<style scoped>
.sl-user-trigger {
  border: 0;
  background: transparent;
  padding: 0;
  font: inherit;
  color: inherit;
  cursor: pointer;
}

.sl-user-trigger:hover {
  color: var(--text);
}

.account-dialog__subtitle {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-muted);
}

.account-dialog__section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 14px;
  border-top: 1px solid var(--line);
}

.account-meta {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
}

.account-meta__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  font-size: 13px;
}

.account-meta__row dt {
  color: var(--text-muted);
}

.account-meta__row dd {
  margin: 0;
  color: var(--text);
  font-weight: 500;
}

.account-project-list {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  overflow: hidden;
}

.account-project-list__head,
.account-project-list__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 9px 12px;
}

.account-project-list__head {
  background: var(--surface-raised);
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
}

.account-project-list__row {
  border-top: 1px solid var(--line);
  font-size: 13px;
}

.account-project-list__project {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.sl-form-success {
  margin: 0;
  font-size: 12px;
  color: var(--success-on-tint);
}

.sl-inbox-trigger {
  position: relative;
}

.sl-inbox-trigger.is-active {
  background: var(--surface-raised);
  color: var(--text);
  border-color: var(--line-strong);
}

.sl-inbox-badge {
  position: absolute;
  top: -4px;
  right: -5px;
  min-width: 17px;
  height: 17px;
  padding: 0 5px;
  border-radius: 999px;
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 600;
  line-height: 17px;
  text-align: center;
  border: 1.5px solid var(--surface);
  pointer-events: none;
}

.sl-inbox-badge--danger {
  background: var(--danger-fill, #dc2626);
  color: #ffffff;
}

.sl-inbox-badge--accent {
  background: var(--accent-fill, #171717);
  color: var(--on-accent, #ffffff);
}
</style>
