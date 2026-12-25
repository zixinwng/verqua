<script setup lang="ts">
import { ElButton } from "element-plus";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRoute, useRouter } from "vue-router";
import {
  inboxApi,
  type InboxCategory,
  type InboxCounts,
  type InboxItem,
  type InboxState,
} from "../api/ux/inbox";
import InboxAutopilotPanel from "../components/inbox/InboxAutopilotPanel.vue";
import InboxChangeRequestPanel from "../components/inbox/InboxChangeRequestPanel.vue";
import InboxGuardrailPanel from "../components/inbox/InboxGuardrailPanel.vue";
import InboxReleasePanel from "../components/inbox/InboxReleasePanel.vue";
import { canAccessAdmin, effectiveProjectRole } from "../navigation";
import { useAuthStore } from "../stores/auth";
import { useInboxStore } from "../stores/inbox";
import { useProjectStore } from "../stores/project";
import { useTenantStore } from "../stores/tenant";
import EmptyState from "../ui-kit/EmptyState.vue";
import ErrorState from "../ui-kit/ErrorState.vue";
import StatusBadge from "../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../ui-kit/types";

type TabKey = "all" | InboxCategory;

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const tenant = useTenantStore();
const projectStore = useProjectStore();
const inboxStore = useInboxStore();

const loading = ref(false);
const loadError = ref(false);
const items = ref<InboxItem[]>([]);
const counts = ref<InboxCounts>({
  guardrail: 0,
  release: 0,
  change_request: 0,
  autopilot: 0,
});
const degradedCategories = ref<string[]>([]);
const mobileShowDetail = ref(false);

const canSeeChangeRequests = computed(() => {
  if (canAccessAdmin(auth.role)) return true;
  if (projectStore.isAllProjects) {
    return auth.projectRoles.some((entry) => entry.role === "project_admin");
  }
  return (
    effectiveProjectRole(
      auth.role,
      auth.projectRoles,
      projectStore.activeProjectId || undefined,
    ) === "project_admin"
  );
});

const eligibleTabs = computed<Array<{ key: TabKey; count: number }>>(() => {
  const tabs: Array<{ key: TabKey; count: number }> = [];
  const total =
    (tenant.isModuleEnabled("experiments") ? counts.value.guardrail : 0) +
    (tenant.isModuleEnabled("rules") ? counts.value.release + counts.value.autopilot : 0) +
    (canSeeChangeRequests.value ? counts.value.change_request : 0);
  tabs.push({ key: "all", count: total });
  if (tenant.isModuleEnabled("experiments")) {
    tabs.push({ key: "guardrail", count: counts.value.guardrail });
  }
  if (tenant.isModuleEnabled("rules")) {
    tabs.push({ key: "release", count: counts.value.release });
  }
  if (canSeeChangeRequests.value) {
    tabs.push({ key: "change_request", count: counts.value.change_request });
  }
  if (tenant.isModuleEnabled("rules")) {
    tabs.push({ key: "autopilot", count: counts.value.autopilot });
  }
  return tabs;
});

function parseCategory(raw: unknown): TabKey {
  const value = typeof raw === "string" ? raw : "all";
  if (
    value === "guardrail" ||
    value === "release" ||
    value === "change_request" ||
    value === "autopilot"
  ) {
    return value;
  }
  return "all";
}

function parseState(raw: unknown): InboxState {
  return raw === "handled" ? "handled" : "pending";
}

const activeCategory = ref<TabKey>(parseCategory(route.query.category));
const activeState = ref<InboxState>(parseState(route.query.state));
const selectedId = ref<string>(
  typeof route.query.item_id === "string" ? route.query.item_id : "",
);

const effectiveCategory = computed<TabKey>(() => {
  if (eligibleTabs.value.some((tab) => tab.key === activeCategory.value)) {
    return activeCategory.value;
  }
  return "all";
});

const selectedItem = computed<InboxItem | null>(
  () => items.value.find((entry) => entry.id === selectedId.value) ?? null,
);

const degradedLabel = computed(() =>
  degradedCategories.value
    .map((cat) => t(`ux.inbox.tabs.${cat}`))
    .join(" / "),
);

function priorityTone(priority: string): StatusTone {
  if (priority === "P0") return "danger";
  if (priority === "P1") return "warning";
  return "info";
}

function relativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (diffMin < 1) return t("ux.inbox.queue.justNow");
  if (diffMin < 60) return t("ux.inbox.queue.minutesAgo", { count: diffMin });
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return t("ux.inbox.queue.hoursAgo", { count: diffHr });
  const diffDay = Math.floor(diffHr / 24);
  return t("ux.inbox.queue.daysAgo", { count: diffDay });
}

function syncQuery() {
  const nextQuery: Record<string, string> = {};
  if (effectiveCategory.value !== "all") {
    nextQuery.category = effectiveCategory.value;
  }
  if (activeState.value !== "pending") {
    nextQuery.state = activeState.value;
  }
  if (selectedId.value) {
    nextQuery.item_id = selectedId.value;
  }
  void router.replace({ path: "/inbox", query: nextQuery });
}

async function loadItems(preferredId?: string) {
  loading.value = true;
  loadError.value = false;
  try {
    const query =
      projectStore.isAllProjects && canAccessAdmin(auth.role)
        ? { scope: "all" as const }
        : projectStore.activeProjectId
          ? { project_id: projectStore.activeProjectId, scope: "project" as const }
          : { scope: "project" as const };
    const response = await inboxApi.listItems({
      ...query,
      category: effectiveCategory.value,
      state: activeState.value,
      limit: 50,
      offset: 0,
    });
    items.value = Array.isArray(response?.items) ? response.items : [];
    counts.value = {
      guardrail: Number(response?.counts?.guardrail ?? 0),
      release: Number(response?.counts?.release ?? 0),
      change_request: Number(response?.counts?.change_request ?? 0),
      autopilot: Number(response?.counts?.autopilot ?? 0),
    };
    degradedCategories.value = Array.isArray(response?.degraded_categories)
      ? response.degraded_categories
      : [];

    const wantId = preferredId ?? selectedId.value;
    if (wantId && items.value.some((item) => item.id === wantId)) {
      selectedId.value = wantId;
    } else {
      selectedId.value = items.value[0]?.id ?? "";
    }
  } catch {
    loadError.value = true;
    items.value = [];
  } finally {
    loading.value = false;
  }
}

function selectCategory(key: TabKey) {
  activeCategory.value = key;
  selectedId.value = "";
  mobileShowDetail.value = false;
  syncQuery();
  void loadItems("");
}

function selectState(next: InboxState) {
  activeState.value = next;
  selectedId.value = "";
  mobileShowDetail.value = false;
  syncQuery();
  void loadItems("");
}

function selectItem(id: string) {
  selectedId.value = id;
  mobileShowDetail.value = true;
  syncQuery();
}

async function handleActed(actedId: string) {
  const idx = items.value.findIndex((item) => item.id === actedId);
  const nextItems = items.value.filter((item) => item.id !== actedId);
  const fallbackNext = nextItems[idx] ?? nextItems[idx - 1] ?? null;
  items.value = nextItems;
  selectedId.value = fallbackNext?.id ?? "";
  syncQuery();

  await inboxStore.refresh(
    projectStore.isAllProjects && canAccessAdmin(auth.role)
      ? { scope: "all" }
      : { projectId: projectStore.activeProjectId || null, scope: "project" },
  );
  await loadItems(fallbackNext?.id ?? "");
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const tag = (document.activeElement?.tagName ?? "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  if (items.value.length === 0) return;

  event.preventDefault();
  const currentIdx = items.value.findIndex((entry) => entry.id === selectedId.value);
  let nextIdx = 0;
  if (event.key === "ArrowDown") {
    nextIdx = currentIdx < 0 ? 0 : Math.min(items.value.length - 1, currentIdx + 1);
  } else {
    nextIdx = currentIdx <= 0 ? 0 : currentIdx - 1;
  }
  const next = items.value[nextIdx];
  if (next) selectItem(next.id);
}

watch(
  [() => projectStore.activeProjectId, () => projectStore.isAllProjects],
  () => {
    void loadItems();
  },
);

watch(
  () => route.query,
  (q) => {
    const nextCat = parseCategory(q.category);
    const nextState = parseState(q.state);
    const nextId = typeof q.item_id === "string" ? q.item_id : "";
    const changed = nextCat !== activeCategory.value || nextState !== activeState.value;
    activeCategory.value = nextCat;
    activeState.value = nextState;
    if (changed) {
      void loadItems(nextId);
    } else if (nextId && nextId !== selectedId.value) {
      selectedId.value = nextId;
    }
  },
);

onMounted(() => {
  window.addEventListener("keydown", handleKeydown);
  void loadItems(selectedId.value);
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", handleKeydown);
});
</script>

<template>
  <div class="inbox-page" :class="{ 'is-detail-mobile': mobileShowDetail }" data-test="inbox-page">
    <aside class="inbox-rail" data-test="inbox-rail">
      <div class="inbox-rail__head">
        <div class="sl-inline sl-between">
          <div>
            <h1 class="inbox-rail__title">{{ t("ux.inbox.title") }}</h1>
            <p class="sl-field__hint">{{ t("ux.inbox.queue.keyboardHint") }}</p>
          </div>
          <ElButton
            size="small"
            data-test="inbox-refresh"
            @click="loadItems(selectedId)"
          >
            {{ t("ux.inbox.refresh") }}
          </ElButton>
        </div>

        <div class="inbox-state-switch" role="tablist" data-test="inbox-state-switch">
          <button
            type="button"
            class="inbox-state-btn"
            :class="{ 'is-active': activeState === 'pending' }"
            data-test="inbox-state-pending"
            @click="selectState('pending')"
          >
            {{ t("ux.inbox.states.pending") }}
          </button>
          <button
            type="button"
            class="inbox-state-btn"
            :class="{ 'is-active': activeState === 'handled' }"
            data-test="inbox-state-handled"
            @click="selectState('handled')"
          >
            {{ t("ux.inbox.states.handled") }}
          </button>
        </div>

        <div class="inbox-tabs" role="tablist" data-test="inbox-category-tabs">
          <button
            v-for="tab in eligibleTabs"
            :key="tab.key"
            type="button"
            role="tab"
            class="inbox-tab"
            :class="{ 'is-active': effectiveCategory === tab.key }"
            :aria-selected="effectiveCategory === tab.key"
            :data-test="`inbox-tab-${tab.key}`"
            @click="selectCategory(tab.key)"
          >
            <span>{{ t(`ux.inbox.tabs.${tab.key}`) }}</span>
            <span v-if="activeState === 'pending' && tab.count > 0" class="inbox-tab__count">
              {{ tab.count }}
            </span>
          </button>
        </div>
      </div>

      <p
        v-if="degradedCategories.length > 0"
        class="inbox-degraded"
        role="status"
        data-test="inbox-degraded-banner"
      >
        {{ t("ux.inbox.queue.degradedWarning", { categories: degradedLabel }) }}
      </p>

      <div class="inbox-list" data-test="inbox-queue-list">
        <ErrorState
          v-if="loadError"
          :title="t('ux.inbox.loadFailed')"
          :retry-label="t('ux.inbox.retry')"
          @retry="loadItems(selectedId)"
        />
        <p v-else-if="loading && items.length === 0" class="sl-field__hint inbox-list__pad">
          {{ t("common.loading") }}
        </p>
        <div v-else-if="items.length === 0" class="inbox-list__pad" data-test="inbox-empty-queue">
          <EmptyState
            :title="
              activeState === 'handled'
                ? t('ux.inbox.queue.emptyHandled')
                : effectiveCategory === 'all'
                  ? t('ux.inbox.queue.emptyPending')
                  : t('ux.inbox.queue.emptyCategory')
            "
            :description="activeState === 'pending' && effectiveCategory === 'all' ? t('ux.inbox.queue.emptyPendingHint') : ''"
          />
        </div>
        <button
          v-for="entry in items"
          :key="entry.id"
          type="button"
          class="inbox-item"
          :class="{ 'is-selected': entry.id === selectedId }"
          :data-test="`inbox-item-${entry.id}`"
          @click="selectItem(entry.id)"
        >
          <div class="inbox-item__top">
            <StatusBadge
              :label="t(`ux.inbox.priorities.${entry.priority}`)"
              :tone="priorityTone(entry.priority)"
            />
            <span class="sl-chip">{{ t(`ux.inbox.tabs.${entry.category}`) }}</span>
            <span class="inbox-item__time">{{ relativeTime(entry.created_at) }}</span>
          </div>
          <div class="inbox-item__title">{{ entry.title }}</div>
          <div class="inbox-item__meta">
            <span v-if="projectStore.isAllProjects && entry.project_name" class="inbox-item__project">
              {{ t("ux.inbox.queue.allProjectsTag", { name: entry.project_name }) }}
            </span>
            <span v-if="entry.submitted_by" class="sl-field__hint">
              {{ t("ux.inbox.queue.submittedBy", { actor: entry.submitted_by }) }}
            </span>
          </div>
        </button>
      </div>
    </aside>

    <main class="inbox-detail" data-test="inbox-detail">
      <div class="inbox-detail__mobile-back">
        <ElButton size="small" @click="mobileShowDetail = false">
          {{ t("ux.inbox.queue.backToList") }}
        </ElButton>
      </div>

      <div v-if="!selectedItem" class="inbox-empty-main" data-test="inbox-empty-main">
        <EmptyState
          :title="
            activeState === 'pending' && items.length === 0
              ? t('ux.inbox.queue.emptyPending')
              : t('ux.inbox.queue.selectPrompt')
          "
          :description="activeState === 'pending' && items.length === 0 ? t('ux.inbox.queue.emptyPendingHint') : ''"
        >
          <div class="sl-inline sl-wrap" style="justify-content: center; margin-top: 12px">
            <RouterLink to="/overview">{{ t("ux.inbox.queue.goOverview") }}</RouterLink>
            <RouterLink v-if="tenant.isModuleEnabled('eval') || tenant.isModuleEnabled('experiments')" :to="tenant.isModuleEnabled('eval') ? '/eval/rounds' : '/experiments/list'">
              {{ t("ux.inbox.queue.goEval") }}
            </RouterLink>
            <RouterLink v-if="tenant.isModuleEnabled('cases')" to="/cases/overview">
              {{ t("ux.inbox.queue.goCases") }}
            </RouterLink>
            <RouterLink v-if="tenant.isModuleEnabled('rules')" to="/rules/overview">
              {{ t("ux.inbox.queue.goRules") }}
            </RouterLink>
          </div>
        </EmptyState>
      </div>

      <InboxGuardrailPanel
        v-else-if="selectedItem.category === 'guardrail'"
        :item="selectedItem"
        @acted="handleActed"
      />
      <InboxReleasePanel
        v-else-if="selectedItem.category === 'release'"
        :item="selectedItem"
        @acted="handleActed"
      />
      <InboxChangeRequestPanel
        v-else-if="selectedItem.category === 'change_request'"
        :item="selectedItem"
        @acted="handleActed"
      />
      <InboxAutopilotPanel
        v-else-if="selectedItem.category === 'autopilot'"
        :item="selectedItem"
        @acted="handleActed"
      />
    </main>
  </div>
</template>

<style>
.inbox-page {
  display: grid;
  grid-template-columns: 360px minmax(0, 1fr);
  min-height: calc(100vh - var(--shell-header, 56px) - 32px);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface);
  overflow: hidden;
}

.inbox-rail {
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--line);
  background: var(--surface);
  min-width: 0;
}

.inbox-rail__head {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--line);
}

.inbox-rail__title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--text);
}

.inbox-state-switch {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  padding: 3px;
  border-radius: var(--radius-sm);
  background: var(--surface-raised);
}

.inbox-state-btn {
  border: 0;
  border-radius: calc(var(--radius-sm) - 2px);
  padding: 5px 8px;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  cursor: pointer;
}

.inbox-state-btn.is-active {
  background: var(--surface);
  color: var(--text);
  font-weight: 600;
}

.inbox-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.inbox-tab {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  cursor: pointer;
}

.inbox-tab.is-active {
  border-color: var(--line-strong);
  background: var(--surface-raised);
  color: var(--text);
  font-weight: 600;
}

.inbox-tab__count {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
}

.inbox-degraded {
  margin: 0;
  padding: 8px 16px;
  font-size: 12px;
  color: var(--warning-on-tint, #92400e);
  background: var(--surface-raised);
  border-bottom: 1px solid var(--line);
}

.inbox-list {
  flex: 1 1 auto;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}

.inbox-list__pad {
  padding: 20px 16px;
}

.inbox-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  padding: 12px 16px;
  text-align: left;
  border: 0;
  border-bottom: 1px solid var(--line);
  background: transparent;
  cursor: pointer;
  color: inherit;
}

.inbox-item:hover {
  background: var(--surface-raised);
}

.inbox-item.is-selected {
  background: var(--surface-muted);
  box-shadow: inset 3px 0 0 var(--accent, #0070f3);
}

.inbox-item__top {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.inbox-item__time {
  margin-left: auto;
  font-size: 11px;
  color: var(--text-faint);
}

.inbox-item__title {
  font-size: 13px;
  font-weight: 500;
  color: var(--text);
  word-break: break-word;
}

.inbox-item__meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 11px;
}

.inbox-item__project {
  color: var(--text-muted);
  font-weight: 500;
}

.inbox-detail {
  padding: 20px 24px;
  overflow-y: auto;
  min-width: 0;
}

.inbox-detail__mobile-back {
  display: none;
  margin-bottom: 12px;
}

.inbox-empty-main {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 360px;
}

.inbox-panel {
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.inbox-panel__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--line);
}

.inbox-panel__title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: var(--text);
}

.inbox-meta-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 12px;
  padding: 12px 14px;
  border-radius: var(--radius-sm);
  background: var(--surface-muted);
}

.inbox-meta-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 13px;
}

.inbox-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.inbox-section__title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.inbox-body-text {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text);
}

.inbox-stage-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.inbox-stage-list__item {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--surface-muted);
  font-size: 13px;
}

.inbox-diff-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.inbox-diff-table th,
.inbox-diff-table td {
  text-align: left;
  padding: 8px 10px;
  border-bottom: 1px solid var(--line);
  vertical-align: top;
}

.inbox-diff-table th {
  font-size: 12px;
  color: var(--text-muted);
  font-weight: 500;
}

.inbox-actions {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}

@media (max-width: 860px) {
  .inbox-page {
    grid-template-columns: 1fr;
  }

  .inbox-rail {
    border-right: 0;
  }

  .inbox-page:not(.is-detail-mobile) .inbox-detail {
    display: none;
  }

  .inbox-page.is-detail-mobile .inbox-rail {
    display: none;
  }

  .inbox-detail__mobile-back {
    display: block;
  }
}
</style>
