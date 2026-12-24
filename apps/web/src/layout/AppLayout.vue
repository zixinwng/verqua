<script setup lang="ts">
import {
  Aim,
  Collection,
  Moon,
  Odometer,
  SetUp,
  Setting,
  Sunny,
  SwitchButton,
  TrendCharts,
} from "@element-plus/icons-vue";
import { ElIcon } from "element-plus";
import { computed, onMounted, ref, watch, type Component } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import AppShell from "../ui-kit/AppShell.vue";
import { useAuthStore } from "../stores/auth";
import { useProjectStore } from "../stores/project";
import { useTenantStore } from "../stores/tenant";
import {
  TOP_NAV,
  buildSidebarSections,
  canAccessAdmin,
  getLoopGuidance,
  isTopNavActive,
  resolveArea,
} from "../navigation";

const TOP_NAV_ICONS: Record<string, Component> = {
  overview: Odometer,
  eval: Aim,
  cases: Collection,
  rules: SetUp,
  experiments: TrendCharts,
  admin: Setting,
};

const route = useRoute();
const router = useRouter();
const { t } = useI18n();
const auth = useAuthStore();
const tenant = useTenantStore();
const projectStore = useProjectStore();
const themeDark = ref(false);

const visibleTopNav = computed(() =>
  TOP_NAV.filter(
    (item) =>
      (!item.module || tenant.isModuleEnabled(item.module)) &&
      (!item.adminOnly || canAccessAdmin(auth.role)),
  ),
);

const activeArea = computed(() => {
  if (route.meta.module) return route.meta.module;
  return resolveArea(route.path);
});

const navSections = computed(() => buildSidebarSections(activeArea.value, (key) => t(key)));
const loopGuidance = computed(() =>
  getLoopGuidance(activeArea.value, (module) => tenant.isModuleEnabled(module)),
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

const DETAIL_LIST_REDIRECTS: Record<string, string> = {
  "eval-round-detail": "/eval/rounds",
  "cases-cluster-detail": "/cases/clusters",
  "rules-pipeline-detail": "/rules/pipeline",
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
});
</script>

<template>
  <AppShell
    :nav-sections="navSections"
    :active-path="route.path"
    :menu-aria-label="t('nav.openMenu')"
    :close-menu-aria-label="t('nav.closeMenu')"
    :skip-to-content-label="t('nav.skipToContent')"
    :nav-aria-label="t('nav.sidebarNav')"
    content-width="wide"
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
          :value="projectStore.activeProjectId"
          class="sl-select sl-project-switcher"
          :aria-label="t('projectSwitcher.label')"
          data-test="project-switcher"
          @change="projectStore.setActiveProject(($event.target as HTMLSelectElement).value)"
        >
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
          :href="item.to"
          :aria-current="isTopNavActive(item, route.path) ? 'page' : undefined"
          :data-test="`topnav-${item.id}`"
          @click.prevent="navigate(item.to)"
        >
          <ElIcon v-if="topNavIcon(item.id)" class="sl-topnav__icon" aria-hidden="true">
            <component :is="topNavIcon(item.id)" />
          </ElIcon>
          <span>{{ t(item.labelKey) }}</span>
        </a>
      </nav>
    </template>

    <template #header-actions>
      <span
        v-if="tenant.tenantName"
        class="sl-header__user length-chip sl-header__tenant"
        data-test="tenant-name"
      >
        {{ tenant.tenantName }}
      </span>
      <span class="sl-header__divider" aria-hidden="true" />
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
      <span v-if="displayUser" class="sl-header__id length-chip" data-test="user-name">
        <span class="sl-avatar" aria-hidden="true">{{ userInitial }}</span>
        <span class="length-chip">{{ displayUser }}</span>
      </span>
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
  </AppShell>
</template>
