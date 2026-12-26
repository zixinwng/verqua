<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  ElButton,
  ElDrawer,
  ElInput,
  ElOption,
  ElPagination,
  ElSelect,
  ElTable,
  ElTableColumn,
} from "element-plus";
import { platformApi, type AuditLog } from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import { formatTime, prettyJson } from "../../utils/format";

const { t } = useI18n();
const LIMIT_OPTIONS = [10, 20, 50, 100];

const filters = reactive({
  action: "",
  resource_type: "",
  limit: 20,
});
const page = ref(1);
const detailVisible = ref(false);
const selected = ref<AuditLog | null>(null);

const state = useAsyncData(
  () =>
    platformApi.listAuditLogs({
      action: filters.action.trim() || undefined,
      resource_type: filters.resource_type.trim() || undefined,
      limit: filters.limit,
      offset: (page.value - 1) * filters.limit,
    }),
  [] as AuditLog[],
);

const hasNext = computed(() => state.data.value.length >= filters.limit);
const paginationTotal = computed(() => {
  const offset = (page.value - 1) * filters.limit;
  return offset + state.data.value.length + (hasNext.value ? filters.limit : 0);
});

function applyFilters() {
  page.value = 1;
  void state.run();
}

function resetFilters() {
  filters.action = "";
  filters.resource_type = "";
  filters.limit = 20;
  page.value = 1;
  void state.run();
}

function changePage(next: number) {
  page.value = next;
  void state.run();
}

function changeLimit(value: number) {
  filters.limit = value;
  page.value = 1;
  void state.run();
}

function openDetail(value: unknown) {
  selected.value = value as AuditLog;
  detailVisible.value = true;
}

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="admin-audit-page">
    <PageHeader
      :eyebrow="t('nav.top.admin')"
      :title="t('admin.audit.title')"
      :subtitle="t('admin.audit.subtitle')"
    />

    <section class="sl-card sl-stack" data-test="audit-filter-bar">
      <h2 class="sl-card__title">{{ t("admin.audit.filterTitle") }}</h2>
      <div class="sl-form-grid">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("admin.audit.filterAction") }}</span>
          <ElInput
            v-model="filters.action"
            :placeholder="t('admin.audit.filterActionPlaceholder')"
            clearable
            data-test="audit-filter-action"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("admin.audit.filterResourceType") }}</span>
          <ElInput
            v-model="filters.resource_type"
            :placeholder="t('admin.audit.filterResourceTypePlaceholder')"
            clearable
            data-test="audit-filter-resource-type"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("admin.audit.filterLimit") }}</span>
          <ElSelect
            :placeholder="t('common.ph.limit')"
            v-model="filters.limit"
            style="width: 100%"
            data-test="audit-filter-limit"
            @change="(value) => changeLimit(Number(value))"
          >
            <ElOption
              v-for="limit in LIMIT_OPTIONS"
              :key="limit"
              :label="String(limit)"
              :value="limit"
            />
          </ElSelect>
        </label>
      </div>
      <div class="sl-inline">
        <ElButton type="primary" data-test="audit-filter-submit" @click="applyFilters">
          {{ t("admin.audit.filterApply") }}
        </ElButton>
        <ElButton data-test="audit-filter-reset" @click="resetFilters">
          {{ t("common.reset") }}
        </ElButton>
      </div>
    </section>

    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('admin.audit.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <template v-else>
      <ElTable
        :data="state.data.value"
        :empty-text="t('common.empty')"
        data-test="admin-audit-table"
        style="width: 100%"
      >
        <ElTableColumn :label="t('admin.audit.colTime')" width="190">
          <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
        </ElTableColumn>
        <ElTableColumn :label="t('admin.audit.colActor')" min-width="150">
          <template #default="{ row }">
            <span style="font-family: var(--font-mono); font-size: 12px">
              {{ row.actor_id || "—" }}
            </span>
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('admin.audit.colAction')" prop="action" min-width="170" />
        <ElTableColumn :label="t('admin.audit.colResource')" min-width="180">
          <template #default="{ row }">
            {{ row.resource_type }}{{ row.resource_id ? `:${row.resource_id}` : "" }}
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('admin.audit.colDetail')" min-width="200">
          <template #default="{ row }">
            <span class="length-chip" style="font-family: var(--font-mono); font-size: 12px">
              {{ row.detail ? JSON.stringify(row.detail) : "—" }}
            </span>
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('common.actions')" width="130">
          <template #default="{ row }">
            <ElButton
              size="small"
              :data-test="`audit-detail-${row.id}`"
              @click="openDetail(row)"
            >
              {{ t("admin.audit.openDetail") }}
            </ElButton>
          </template>
        </ElTableColumn>
        <template #empty>
          <EmptyState :title="t('admin.audit.empty')" :description="t('admin.audit.emptyHint')" />
        </template>
      </ElTable>

      <div class="sl-inline" style="justify-content: flex-end">
        <span class="sl-card__description">
          {{ t("admin.audit.pageTotal", { page }) }}
        </span>
        <ElPagination
          :current-page="page"
          :page-size="filters.limit"
          :total="paginationTotal"
          layout="prev, pager, next"
          data-test="audit-pagination"
          @current-change="changePage"
        />
      </div>
    </template>

    <ElDrawer
      v-model="detailVisible"
      :title="t('admin.audit.detailTitle')"
      size="520px"
    >
      <div v-if="selected" class="sl-stack" data-test="audit-detail-drawer">
        <section class="sl-card sl-stack">
          <h2 class="sl-card__title">{{ t("admin.audit.detailActor") }}</h2>
          <dl class="sl-stack" style="margin: 0; gap: 8px">
            <div class="sl-inline" style="justify-content: space-between">
              <dt class="sl-card__description">{{ t("admin.audit.detailActorId") }}</dt>
              <dd style="margin: 0; font-family: var(--font-mono); font-size: 12px">
                {{ selected.actor_id || "—" }}
              </dd>
            </div>
            <div class="sl-inline" style="justify-content: space-between">
              <dt class="sl-card__description">{{ t("admin.audit.detailActorType") }}</dt>
              <dd style="margin: 0; font-family: var(--font-mono); font-size: 12px">
                {{ selected.actor_type }}
              </dd>
            </div>
            <div class="sl-inline" style="justify-content: space-between">
              <dt class="sl-card__description">{{ t("admin.audit.detailAction") }}</dt>
              <dd style="margin: 0; font-family: var(--font-mono); font-size: 12px">
                {{ selected.action }}
              </dd>
            </div>
            <div class="sl-inline" style="justify-content: space-between">
              <dt class="sl-card__description">{{ t("admin.audit.detailResource") }}</dt>
              <dd style="margin: 0; font-family: var(--font-mono); font-size: 12px">
                {{ selected.resource_type }}{{ selected.resource_id ? `:${selected.resource_id}` : "" }}
              </dd>
            </div>
            <div class="sl-inline" style="justify-content: space-between">
              <dt class="sl-card__description">{{ t("admin.audit.colTime") }}</dt>
              <dd style="margin: 0; font-size: 12px">{{ formatTime(selected.created_at) }}</dd>
            </div>
          </dl>
        </section>
        <section class="sl-card sl-stack">
          <h2 class="sl-card__title">{{ t("admin.audit.detailDetail") }}</h2>
          <pre
            data-test="audit-detail-json"
            style="
              margin: 0;
              overflow: auto;
              padding: 12px;
              border-radius: var(--radius-sm);
              background: var(--surface-raised);
              font-family: var(--font-mono);
              font-size: 12px;
              white-space: pre-wrap;
              word-break: break-word;
            "
            >{{ prettyJson(selected.detail) }}</pre
          >
        </section>
      </div>
    </ElDrawer>
  </div>
</template>
