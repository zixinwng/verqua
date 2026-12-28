<script setup lang="ts">
import { ElButton, ElDialog, ElInput, ElMessage, ElTabPane, ElTabs, ElTable, ElTableColumn, ElSelect, ElOption } from "element-plus";;
import { computed, onMounted, reactive, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import { useI18n } from "vue-i18n";
import {
  rulesApi,
  type BlocklistImpactResult,
  type RuleBlocklistEntryDetail,
  type RuleBlocklistEnvelope,
} from "../../api/client";
import { canAccessAdmin } from "../../navigation";
import { useAuthStore } from "../../stores/auth";
import { useProjectStore } from "../../stores/project";
import { useAsyncData } from "../../composables/useAsyncData";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import MetricTile from "../../ui-kit/MetricTile.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const auth = useAuthStore();
const projectStore = useProjectStore();
const blocklistScope = ref<"project" | "org">("project");

const DIMENSIONS = [
  "blocked_query",
  "blocked_item",
  "blocked_shop",
  "blocked_category",
] as const;
type Dimension = (typeof DIMENSIONS)[number];

const state = useAsyncData(
  () =>
    rulesApi.getActiveBlocklist({
      project_id: blocklistScope.value === "project" ? projectStore.activeProjectId || null : null,
    }),
  {} as RuleBlocklistEnvelope,
);

const detailEntries = ref<RuleBlocklistEntryDetail[]>([]);

async function loadEntries() {
  try {
    const res = await rulesApi.listBlocklistEntries({
      scope: blocklistScope.value,
      project_id: blocklistScope.value === "project" ? projectStore.activeProjectId || undefined : null,
    });
    detailEntries.value = Array.isArray(res.entries) ? res.entries : [];
  } catch {
    detailEntries.value = [];
  }
}

async function reloadAll() {
  await Promise.all([state.run(), loadEntries()]);
}

const isAdmin = computed(() => canAccessAdmin(auth.role));
const canMutateCurrentScope = computed(() =>
  blocklistScope.value === "org" ? isAdmin.value : true,
);

const activeTab = ref<Dimension>("blocked_query");
const addVisible = ref(false);
const submitting = ref(false);
const formError = ref("");
const impactLoading = ref(false);
const impactError = ref("");
const impactResult = ref<BlocklistImpactResult | null>(null);
const form = reactive({
  dimension: "blocked_item" as Dimension,
  value: "",
  match_mode: "exact" as "exact" | "contains",
  reason: "",
});

const removeVisible = ref(false);
const removeTarget = ref<BlocklistRow | null>(null);
const removing = ref(false);

watch(
  () => form.dimension,
  (dim) => {
    if (dim !== "blocked_query") form.match_mode = "exact";
  },
);

interface BlocklistRow {
  id: string;
  dimension: Dimension;
  value: string;
  match_mode: string;
  reason: string;
  scope: "org" | "project";
  removable: boolean;
}

const rowsByDimension = computed<Record<Dimension, BlocklistRow[]>>(() => {
  if (detailEntries.value.length > 0) {
    const grouped: Record<Dimension, BlocklistRow[]> = {
      blocked_query: [],
      blocked_item: [],
      blocked_shop: [],
      blocked_category: [],
    };
    for (const entry of detailEntries.value) {
      const dim = DIMENSIONS.includes(entry.dimension as Dimension)
        ? (entry.dimension as Dimension)
        : "blocked_item";
      grouped[dim].push({
        id: entry.id,
        dimension: dim,
        value: entry.value,
        match_mode: entry.match_mode,
        reason: entry.reason || "",
        scope: entry.scope === "org" ? "org" : "project",
        removable:
          blocklistScope.value === "org"
            ? isAdmin.value && entry.scope === "org"
            : entry.scope === "project",
      });
    }
    return grouped;
  }

  const data = state.data.value;
  return {
    blocked_query: (data.blocked_queries ?? []).map((entry) => ({
      id: entry.entry_id ?? entry.pattern,
      dimension: "blocked_query",
      value: entry.pattern,
      match_mode: entry.mode,
      reason: "",
      scope: blocklistScope.value,
      removable: false,
    })),
    blocked_item: (data.blocked_items ?? []).map((value) => ({
      id: `item:${value}`,
      dimension: "blocked_item",
      value,
      match_mode: "exact",
      reason: "",
      scope: blocklistScope.value,
      removable: false,
    })),
    blocked_shop: (data.blocked_shops ?? []).map((value) => ({
      id: `shop:${value}`,
      dimension: "blocked_shop",
      value,
      match_mode: "exact",
      reason: "",
      scope: blocklistScope.value,
      removable: false,
    })),
    blocked_category: (data.blocked_categories ?? []).map((value) => ({
      id: `category:${value}`,
      dimension: "blocked_category",
      value,
      match_mode: "exact",
      reason: "",
      scope: blocklistScope.value,
      removable: false,
    })),
  };
});

const activeRows = computed<BlocklistRow[]>(() => rowsByDimension.value[activeTab.value]);

const totalEntries = computed(() =>
  DIMENSIONS.reduce((sum, dimension) => sum + rowsByDimension.value[dimension].length, 0),
);
const orgEntriesCount = computed(() =>
  DIMENSIONS.reduce(
    (sum, dimension) =>
      sum + rowsByDimension.value[dimension].filter((row) => row.scope === "org").length,
    0,
  ),
);
const projectEntriesCount = computed(() =>
  DIMENSIONS.reduce(
    (sum, dimension) =>
      sum + rowsByDimension.value[dimension].filter((row) => row.scope === "project").length,
    0,
  ),
);

const version = computed(() => state.data.value.blocklist_version ?? "—");
const compiledAt = computed(() => state.data.value.compiled_at ?? "");

function dimensionLabel(dimension: unknown): string {
  if (typeof dimension !== "string") return "—";
  const key = `rules.blocklist.tabs.${dimension}`;
  const translated = t(key);
  return translated === key ? dimension : translated;
}

function matchModeLabel(mode: unknown): string {
  if (mode === "contains") return t("rules.blocklist.matchContains");
  if (mode === "exact") return t("rules.blocklist.matchExact");
  return typeof mode === "string" && mode ? mode : "—";
}

function openAdd() {
  form.dimension = activeTab.value;
  form.value = "";
  form.match_mode = "exact";
  form.reason = "";
  formError.value = "";
  impactError.value = "";
  impactResult.value = null;
  addVisible.value = true;
}

async function previewImpact() {
  impactError.value = "";
  if (!form.value.trim()) {
    impactError.value = t("rules.blocklist.valueRequired");
    return;
  }
  impactLoading.value = true;
  try {
    impactResult.value = await rulesApi.estimateBlocklistImpact({
      project_id:
        blocklistScope.value === "org" ? null : projectStore.activeProjectId || undefined,
      dimension: form.dimension,
      value: form.value.trim(),
      match_mode: form.match_mode,
    });
  } catch {
    impactError.value = t("p2.blocklist.impactFailed");
    impactResult.value = null;
  } finally {
    impactLoading.value = false;
  }
}

async function submitEntry() {
  formError.value = "";
  if (!form.dimension) {
    formError.value = t("rules.blocklist.dimensionRequired");
    return;
  }
  if (!form.value.trim()) {
    formError.value = t("rules.blocklist.valueRequired");
    return;
  }
  submitting.value = true;
  try {
    await rulesApi.addBlocklistEntries(
      [
        {
          dimension: form.dimension,
          value: form.value.trim(),
          match_mode: form.dimension === "blocked_query" ? form.match_mode : "exact",
          reason: form.reason.trim() || undefined,
        },
      ],
      {
        project_id:
          blocklistScope.value === "org" ? null : projectStore.activeProjectId || undefined,
      },
    );
    ElMessage.success(t("rules.blocklist.added"));
    addVisible.value = false;
    activeTab.value = form.dimension;
    await reloadAll();
  } catch {
    formError.value = t("rules.blocklist.addFailed");
  } finally {
    submitting.value = false;
  }
}

function openRemove(row: BlocklistRow) {
  removeTarget.value = row;
  removeVisible.value = true;
}

async function confirmRemove() {
  if (!removeTarget.value) return;
  removing.value = true;
  try {
    await rulesApi.removeBlocklistEntry(removeTarget.value.id, {
      scope: removeTarget.value.scope,
      project_id:
        removeTarget.value.scope === "org" ? null : projectStore.activeProjectId || undefined,
    });
    removeVisible.value = false;
    removeTarget.value = null;
    ElMessage.success(t("rules.blocklist.removed"));
    await reloadAll();
  } catch {
    ElMessage.error(t("rules.blocklist.removeFailed"));
  } finally {
    removing.value = false;
  }
}

onMounted(async () => {
  if (!projectStore.loaded) await projectStore.load();
  await reloadAll();
});
watch([() => projectStore.activeProjectId, blocklistScope], () => {
  void reloadAll();
});
</script>

<template>
  <div class="sl-stack" data-test="rules-blocklist-page">
    <PageHeader
      :eyebrow="t('nav.top.governance')"
      :title="t('rules.blocklist.title')"
      :subtitle="t('rules.ia.blocklistSubtitleCompact')"
    >
      <template #actions>
        <div class="sl-toolbar">
          <ElSelect
            class="sl-w-md"
            v-model="blocklistScope"
            data-test="blocklist-scope-toggle"
            size="small"
            :placeholder="t('common.ph.scope')"
          >
            <ElOption value="project" :label="t('projectScope.blocklistProject')" />
            <ElOption value="org" :label="t('projectScope.blocklistOrg')" />
          </ElSelect>
          <ElButton
            type="primary"
            :disabled="!canMutateCurrentScope"
            :title="!canMutateCurrentScope ? t('rules.ia.blocklistOrgAdminOnly') : undefined"
            data-test="blocklist-add"
            @click="openAdd"
          >
            {{ t("rules.blocklist.addAction") }}
          </ElButton>
        </div>
      </template>
    </PageHeader>

    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('rules.blocklist.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="reloadAll"
    />
    <template v-else>
      <section class="sl-grid blocklist-kpis" data-test="blocklist-active">
        <MetricTile
          :label="t('ux.rules.blocklist.activeTotalLabel')"
          :value="totalEntries"
          :hint="t('ux.rules.blocklist.breakdownHint', { org: orgEntriesCount, project: projectEntriesCount })"
          tone="warning"
          data-test="blocklist-active-total"
        />
        <MetricTile
          :label="t('ux.rules.blocklist.updatedAtLabel')"
          :value="formatTime(compiledAt)"
          :hint="t('ux.rules.blocklist.instantHint')"
          tone="info"
          data-test="blocklist-compiled-at"
        />
      </section>
      <div class="sl-inline sl-wrap blocklist-audit-hint">
        <span class="sl-field__hint">{{ t("ux.rules.blocklist.instantHint") }}</span>
        <RouterLink class="sl-field__hint" to="/admin/audit">
          {{ t("ux.rules.blocklist.auditLink") }} →
        </RouterLink>
      </div>

      <section class="sl-card sl-stack">
        <ElTabs v-model="activeTab" data-test="blocklist-tabs">
          <ElTabPane
            v-for="dimension in DIMENSIONS"
            :key="dimension"
            :label="dimensionLabel(dimension)"
            :name="dimension"
            :data-test="`blocklist-tab-${dimension}`"
          />
        </ElTabs>
        <ElTable
          v-if="activeRows.length > 0"
          :data="activeRows"
          row-key="id"
          style="width: 100%"
          data-test="blocklist-table"
        >
          <ElTableColumn :label="t('rules.blocklist.colValue')" min-width="200">
            <template #default="{ row }">
              <span style="font-family: var(--font-mono); font-size: 12px">{{ row.value }}</span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.blocklist.colScope')" width="110">
            <template #default="{ row }">
              <StatusBadge
                :label="row.scope === 'org' ? t('rules.blocklist.scopeOrg') : t('rules.blocklist.scopeProject')"
                :tone="row.scope === 'org' ? 'warning' : 'info'"
              />
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.blocklist.colMode')" width="110">
            <template #default="{ row }">{{ matchModeLabel(row.match_mode) }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.blocklist.colReason')" min-width="180">
            <template #default="{ row }">{{ row.reason || "—" }}</template>
          </ElTableColumn>
          <ElTableColumn :label="t('common.actions')" width="110">
            <template #default="{ row }">
              <ElButton
                v-if="row.removable"
                size="small"
                type="danger"
                plain
                :data-test="`blocklist-remove-${row.id}`"
                @click="openRemove(row as BlocklistRow)"
              >
                {{ t("rules.blocklist.removeAction") }}
              </ElButton>
              <span v-else class="sl-field__hint">—</span>
            </template>
          </ElTableColumn>
        </ElTable>
        <EmptyState
          v-else
          :title="t('rules.blocklist.tabEmpty')"
          :description="t('rules.blocklist.empty')"
        />
      </section>

      <details class="sl-surface-muted blocklist-debug" data-test="blocklist-fingerprint-disclosure">
        <summary class="sl-field__hint">{{ t("ux.rules.blocklist.debugDisclosureTitle") }}</summary>
        <div class="sl-inline" style="margin-top: 8px">
          <span class="sl-field__hint">{{ t("ux.rules.blocklist.fingerprintLabel") }}:</span>
          <span class="sl-mono" data-test="blocklist-version">{{ version }}</span>
        </div>
      </details>
    </template>

    <ElDialog
      v-model="addVisible"
      :title="t('rules.blocklist.addTitle')"
      width="520px"
      :close-on-click-modal="false"
      data-test="blocklist-add-dialog"
    >
      <div class="sl-stack">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rules.blocklist.formDimension") }}</span>
          <ElSelect
            v-model="form.dimension"
            data-test="blocklist-form-dimension"
            :placeholder="t('rules.blocklist.formDimension')"
          >
            <ElOption v-for="dimension in DIMENSIONS" :key="dimension" :value="dimension" :label="dimensionLabel(dimension)" />
          </ElSelect>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rules.blocklist.formValue") }}</span>
          <ElInput
            v-model="form.value"
            :placeholder="t('rules.blocklist.formValuePlaceholder')"
            data-test="blocklist-form-value"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rules.blocklist.formMatchMode") }}</span>
          <ElSelect
            v-model="form.match_mode"
            :disabled="form.dimension !== 'blocked_query'"
            data-test="blocklist-form-mode"
            :placeholder="t('rules.blocklist.formMatchMode')"
          >
            <ElOption value="exact" :label="t('rules.blocklist.matchExact')" />
            <ElOption v-if="form.dimension === 'blocked_query'" value="contains" :label="t('rules.blocklist.matchContains')" />
          </ElSelect>
          <span v-if="form.dimension !== 'blocked_query'" class="sl-field__hint">
            {{ t("rules.blocklist.nonQueryModeHint") }}
          </span>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rules.blocklist.formReason") }}</span>
          <ElInput
            v-model="form.reason"
            :placeholder="t('rules.blocklist.formReasonPlaceholder')"
            data-test="blocklist-form-reason"
          />
        </label>
        <div class="sl-inline">
          <ElButton
            :loading="impactLoading"
            data-test="blocklist-impact-button"
            @click="previewImpact"
          >
            {{
              impactLoading
                ? t("p2.blocklist.impactLoading")
                : t("p2.blocklist.impactAction")
            }}
          </ElButton>
        </div>
        <p v-if="impactError" class="sl-form-error" role="alert">{{ impactError }}</p>
        <section
          v-if="impactResult"
          class="sl-card sl-stack"
          data-test="blocklist-impact-result"
        >
          <h3 class="sl-card__title">{{ t("p2.blocklist.impactTitle") }}</h3>
          <div class="sl-inline" style="flex-wrap: wrap">
            <span>{{ t("p2.blocklist.impactMatched") }}: {{ impactResult.matched_queries }}</span>
            <span>{{ t("p2.blocklist.impactDailyPv") }}: {{ impactResult.estimated_daily_pv }}</span>
          </div>
          <div class="sl-stack">
            <span class="sl-field__label">{{ t("p2.blocklist.impactSamples") }}</span>
            <span v-if="impactResult.sample_queries.length === 0" class="sl-field__hint">
              {{ t("p2.blocklist.impactEmpty") }}
            </span>
            <ul v-else class="sl-stack" style="margin: 0; padding-left: 18px">
              <li v-for="query in impactResult.sample_queries" :key="query">{{ query }}</li>
            </ul>
          </div>
        </section>
        <p v-if="formError" class="sl-form-error" role="alert">{{ formError }}</p>
      </div>
      <template #footer>
        <ElButton @click="addVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="submitting"
          data-test="blocklist-form-submit"
          @click="submitEntry"
        >
          {{ submitting ? t("rules.blocklist.adding") : t("rules.blocklist.addEntryAction") }}
        </ElButton>
      </template>
    </ElDialog>

    <ElDialog
      v-model="removeVisible"
      :title="t('rules.blocklist.removeTitle')"
      width="440px"
      :close-on-click-modal="false"
      data-test="blocklist-remove-dialog"
    >
      <p class="sl-card__description">
        {{ t("rules.blocklist.removeDesc", { value: removeTarget?.value ?? "" }) }}
      </p>
      <template #footer>
        <ElButton @click="removeVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="danger"
          :loading="removing"
          data-test="blocklist-remove-confirm"
          @click="confirmRemove"
        >
          {{ t("rules.blocklist.removeConfirm") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.blocklist-kpis {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}
.blocklist-audit-hint {
  justify-content: space-between;
}
.blocklist-debug {
  padding: 10px 14px;
  border-radius: var(--radius-md);
}
@media (max-width: 720px) {
  .blocklist-kpis {
    grid-template-columns: 1fr;
  }
}
</style>
