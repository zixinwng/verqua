<script setup lang="ts">
import { computed, onMounted } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import AppShell from "../ui-kit/AppShell.vue";
import { useAuthStore } from "../stores/auth";
import { useTenantStore } from "../stores/tenant";
import {
  TOP_NAV,
  buildSidebarSections,
  canAccessAdmin,
  isTopNavActive,
  resolveArea,
} from "../navigation";

const route = useRoute();
const router = useRouter();
const { t } = useI18n();
const auth = useAuthStore();
const tenant = useTenantStore();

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

const displayUser = computed(() => auth.user?.name || auth.user?.email || "");

function navigate(to: string) {
  void router.push(to);
}

function handleLogout() {
  auth.logout();
  tenant.reset();
  void router.push({ name: "login" });
}

function toggleTheme() {
  const root = document.documentElement;
  const nextDark = !root.classList.contains("dark");
  root.classList.toggle("dark", nextDark);
  try {
    window.localStorage.setItem("verqua-theme", nextDark ? "dark" : "light");
  } catch {
    // storage unavailable
  }
}

onMounted(() => {
  if (auth.hasToken && !auth.user) {
    void auth.fetchMe();
  }
  if (auth.hasToken && !tenant.loaded) {
    void tenant.load();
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
      <a class="sl-brand" href="/overview" data-test="brand-link" @click.prevent="navigate('/overview')">
        <span class="sl-brand__mark" aria-hidden="true">{{ t("layout.brandMark") }}</span>
        <span>{{ t("layout.brand") }}</span>
      </a>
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
          {{ t(item.labelKey) }}
        </a>
      </nav>
    </template>

    <template #header-actions>
      <span v-if="tenant.tenantName" class="sl-header__user length-chip" data-test="tenant-name">
        {{ tenant.tenantName }}
      </span>
      <button
        type="button"
        class="sl-button sl-button--ghost sl-button--sm"
        data-test="theme-toggle"
        @click="toggleTheme"
      >
        {{ t("layout.themeToDark") }}
      </button>
    </template>

    <template #header-user>
      <span v-if="displayUser" class="sl-header__user length-chip" data-test="user-name">
        {{ displayUser }}
      </span>
      <button
        type="button"
        class="sl-button sl-button--ghost sl-button--sm"
        data-test="logout-button"
        @click="handleLogout"
      >
        {{ t("layout.logout") }}
      </button>
    </template>

    <router-view />
  </AppShell>
</template>
