<script setup lang="ts">
import {
  Aim,
  Brush,
  CircleCheck,
  Collection,
  Connection,
  Cpu,
  DataAnalysis,
  Document,
  EditPen,
  FolderOpened,
  Key,
  Link,
  List,
  MagicStick,
  Monitor,
  Odometer,
  Operation,
  ScaleToOriginal,
  Search,
  SetUp,
  Setting,
  Stamp,
  TrendCharts,
  Upload,
  User,
  Warning,
} from "@element-plus/icons-vue";
import { ElIcon } from "element-plus";
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch, type Component } from "vue";
import DemoStatusChip from "./DemoStatusChip.vue";
import { COMMON_UI_COPY, DEMO_NOTICE_COPY } from "./copy";
import type { NavItem, NavSection } from "./types";

const NAV_ICONS: Record<string, Component> = {
  Aim,
  Brush,
  CircleCheck,
  Collection,
  Connection,
  Cpu,
  DataAnalysis,
  Document,
  EditPen,
  FolderOpened,
  Key,
  Link,
  List,
  MagicStick,
  Monitor,
  Odometer,
  Operation,
  ScaleToOriginal,
  Search,
  SetUp,
  Setting,
  Stamp,
  TrendCharts,
  Upload,
  User,
  Warning,
};

function navIcon(name?: string): Component | undefined {
  return name ? NAV_ICONS[name] : undefined;
}

const props = withDefaults(
  defineProps<{
    navSections: NavSection[];
    activePath: string;
    isItemActive?: (item: NavItem) => boolean;
    demoMode?: boolean;
    demoTitle?: string;
    demoShortLabel?: string;
    demoBody?: string;
    demoExitLabel?: string;
    demoExitHref?: string;
    contentWidth?: "default" | "narrow" | "wide" | "full";
    hideSidebar?: boolean;
    menuAriaLabel?: string;
    closeMenuAriaLabel?: string;
    skipToContentLabel?: string;
    navAriaLabel?: string;
  }>(),
  {
    demoMode: false,
    demoTitle: DEMO_NOTICE_COPY.title,
    demoShortLabel: DEMO_NOTICE_COPY.shortLabel,
    demoBody: DEMO_NOTICE_COPY.body,
    demoExitLabel: DEMO_NOTICE_COPY.exitLabel,
    demoExitHref: "/",
    contentWidth: "default",
    hideSidebar: false,
    menuAriaLabel: COMMON_UI_COPY.openMenu,
    closeMenuAriaLabel: COMMON_UI_COPY.closeMenu,
    skipToContentLabel: COMMON_UI_COPY.skipToContent,
    navAriaLabel: COMMON_UI_COPY.primaryNav,
  },
);

const emit = defineEmits<{
  navigate: [to: string];
  "demo-exit": [];
}>();

const drawerOpen = ref(false);
const sectionOverrides = reactive<Record<string, boolean>>({});

const mainInnerClass = computed(() => [
  "sl-main__inner",
  props.contentWidth !== "default" ? `sl-main__inner--${props.contentWidth}` : "",
]);

function pathMatches(path: string): boolean {
  return (
    props.activePath === path ||
    props.activePath.startsWith(`${path}/`) ||
    props.activePath.startsWith(`${path}?`)
  );
}

function checkActive(item: NavItem): boolean {
  if (props.isItemActive) {
    return props.isItemActive(item);
  }
  if (item.exact) {
    return props.activePath === item.to;
  }
  if (pathMatches(item.to)) return true;
  return (item.aliases ?? []).some((alias) => pathMatches(alias));
}

function sectionContainsActive(section: NavSection): boolean {
  return section.items.some((item) => checkActive(item));
}

function isSectionCollapsed(section: NavSection): boolean {
  const override = sectionOverrides[section.id];
  if (override !== undefined) return override;
  if (sectionContainsActive(section)) return false;
  return Boolean(section.defaultCollapsed);
}

function toggleSection(section: NavSection): void {
  sectionOverrides[section.id] = !isSectionCollapsed(section);
}

function handleNavigate(to: string) {
  drawerOpen.value = false;
  emit("navigate", to);
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && drawerOpen.value) {
    drawerOpen.value = false;
  }
}

watch(
  () => props.activePath,
  () => {
    drawerOpen.value = false;
  },
);

onMounted(() => {
  document.addEventListener("keydown", onKeydown);
});

onBeforeUnmount(() => {
  document.removeEventListener("keydown", onKeydown);
});
</script>

<template>
  <div class="sl-shell">
    <a class="sl-skip-link" href="#sl-main-content">
      {{ props.skipToContentLabel }}
    </a>

    <header class="sl-header">
      <div class="sl-header__left">
        <button
          v-if="!props.hideSidebar"
          type="button"
          class="sl-menu-toggle"
          :aria-label="props.menuAriaLabel"
          :aria-expanded="drawerOpen"
          aria-controls="sl-nav-drawer"
          data-test="nav-drawer-toggle"
          @click="drawerOpen = true"
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 18 18"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M2.5 4.5H15.5M2.5 9H15.5M2.5 13.5H15.5"
              stroke="currentColor"
              stroke-width="1.6"
              stroke-linecap="round"
            />
          </svg>
        </button>
        <slot name="brand" />
      </div>

      <div v-if="$slots['header-center']" class="sl-header__center">
        <slot name="header-center" />
      </div>

      <div class="sl-header__right">
        <slot name="header-actions" />
        <DemoStatusChip
          v-if="props.demoMode"
          :title="props.demoTitle"
          :short-label="props.demoShortLabel"
          :body="props.demoBody"
          :exit-label="props.demoExitLabel"
          :exit-href="props.demoExitHref"
          @exit="emit('demo-exit')"
        />
        <slot name="header-user" />
      </div>
    </header>

    <div class="sl-body" :class="{ 'sl-body--full': props.hideSidebar }">
      <aside v-if="!props.hideSidebar" class="sl-aside" :aria-label="props.navAriaLabel">
        <nav class="sl-nav">
          <div
            v-for="section in props.navSections"
            :key="section.id"
            class="sl-nav__group"
            :data-test="`nav-section-${section.id}`"
          >
            <button
              v-if="section.collapsible"
              type="button"
              class="sl-nav__heading sl-nav__heading--toggle"
              :aria-expanded="!isSectionCollapsed(section)"
              :data-test="`nav-section-toggle-${section.id}`"
              @click="toggleSection(section)"
            >
              <span>{{ section.label }}</span>
              <span class="sl-nav__chevron" aria-hidden="true">
                {{ isSectionCollapsed(section) ? "▸" : "▾" }}
              </span>
            </button>
            <p v-else class="sl-nav__heading">{{ section.label }}</p>
            <ul v-if="!isSectionCollapsed(section)" class="sl-nav__list">
              <li v-for="item in section.items" :key="item.id">
                <a
                  class="sl-nav__link"
                  :class="{ 'is-active': checkActive(item) }"
                  :href="item.to"
                  :aria-current="checkActive(item) ? 'page' : undefined"
                  :data-test="`nav-item-${item.id}`"
                  @click.prevent="handleNavigate(item.to)"
                >
                  <ElIcon v-if="navIcon(item.icon)" class="sl-nav__icon" aria-hidden="true">
                    <component :is="navIcon(item.icon)" />
                  </ElIcon>
                  <span class="sl-nav__label">{{ item.label }}</span>
                  <span
                    v-if="item.badge !== undefined && item.badge !== null && item.badge !== 0"
                    class="sl-nav__badge"
                    :data-test="`nav-badge-${item.id}`"
                  >
                    {{ item.badge }}
                  </span>
                </a>
              </li>
            </ul>
          </div>
        </nav>

        <div v-if="$slots['sidebar-footer']" class="sl-aside__footer">
          <slot name="sidebar-footer" />
        </div>
      </aside>

      <main id="sl-main-content" class="sl-main">
        <div :class="mainInnerClass">
          <slot />
        </div>
      </main>
    </div>

    <div
      v-if="drawerOpen && !props.hideSidebar"
      id="sl-nav-drawer"
      class="sl-drawer-backdrop"
      role="dialog"
      aria-modal="true"
      :aria-label="props.navAriaLabel"
      @click.self="drawerOpen = false"
    >
      <div class="sl-drawer">
        <div class="sl-drawer__header">
          <slot name="brand" />
          <button
            type="button"
            class="sl-drawer__close"
            :aria-label="props.closeMenuAriaLabel"
            @click="drawerOpen = false"
          >
            ✕
          </button>
        </div>

        <div class="sl-drawer__body">
          <nav class="sl-nav" :aria-label="props.navAriaLabel">
            <div
              v-for="section in props.navSections"
              :key="section.id"
              class="sl-nav__group"
            >
              <button
                v-if="section.collapsible"
                type="button"
                class="sl-nav__heading sl-nav__heading--toggle"
                :aria-expanded="!isSectionCollapsed(section)"
                :data-test="`nav-drawer-section-toggle-${section.id}`"
                @click="toggleSection(section)"
              >
                <span>{{ section.label }}</span>
                <span class="sl-nav__chevron" aria-hidden="true">
                  {{ isSectionCollapsed(section) ? "▸" : "▾" }}
                </span>
              </button>
              <p v-else class="sl-nav__heading">{{ section.label }}</p>
              <ul v-if="!isSectionCollapsed(section)" class="sl-nav__list">
                <li v-for="item in section.items" :key="item.id">
                  <a
                    class="sl-nav__link"
                    :class="{ 'is-active': checkActive(item) }"
                    :href="item.to"
                    :aria-current="checkActive(item) ? 'page' : undefined"
                    :data-test="`nav-drawer-item-${item.id}`"
                    @click.prevent="handleNavigate(item.to)"
                  >
                    <ElIcon v-if="navIcon(item.icon)" class="sl-nav__icon" aria-hidden="true">
                      <component :is="navIcon(item.icon)" />
                    </ElIcon>
                    <span class="sl-nav__label">{{ item.label }}</span>
                    <span
                      v-if="item.badge !== undefined && item.badge !== null && item.badge !== 0"
                      class="sl-nav__badge"
                    >
                      {{ item.badge }}
                    </span>
                  </a>
                </li>
              </ul>
            </div>
          </nav>
        </div>

        <div v-if="$slots['drawer-footer'] || $slots['sidebar-footer']" class="sl-drawer__footer">
          <slot name="drawer-footer">
            <slot name="sidebar-footer" />
          </slot>
        </div>
      </div>
    </div>
  </div>
</template>
