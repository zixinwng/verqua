<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElInput,
  ElMessage,
  ElOption,
  ElSelect,
  ElTable,
  ElTableColumn,
} from "element-plus";
import { onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { platformApi, type ChangeRequest } from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import { formatTime, prettyJson } from "../../utils/format";

const { t } = useI18n();

const STATUSES = [
  "pending",
  "approved",
  "rejected",
  "expired",
  "applied",
  "failed",
] as const;
const RISKS = ["low", "medium", "high"] as const;
const PROPOSERS = ["user", "ai", "automation"] as const;
const KIND_KEYS: Record<string, string> = {
  "telemetry.source.activate": "admin.approvals.kinds.activate",
  "telemetry.source.update": "admin.approvals.kinds.update",
  "telemetry.source.disable": "admin.approvals.kinds.disable",
  "telemetry.source.sync": "admin.approvals.kinds.sync",
};

const statusFilter = ref("");

const state = useAsyncData(
  () =>
    platformApi.listChangeRequests({
      ...(statusFilter.value ? { status: statusFilter.value } : {}),
      limit: 100,
    }),
  [] as ChangeRequest[],
);

const decisionVisible = ref(false);
const decisionAction = ref<"approve" | "reject">("approve");
const decisionTarget = ref<ChangeRequest | null>(null);
const decisionNote = ref("");
const deciding = ref(false);
const applyingId = ref("");

function translateOr(key: string, fallback: string): string {
  const value = t(key);
  return value === key ? fallback : value;
}

function statusLabel(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  return translateOr(`admin.approvals.status.${value}`, value);
}

function statusTone(value: unknown): StatusTone {
  if (value === "pending") return "warning";
  if (value === "approved") return "info";
  if (value === "applied") return "success";
  if (value === "rejected" || value === "failed") return "danger";
  return "neutral";
}

function riskLabel(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  return translateOr(`admin.approvals.risk.${value}`, value);
}

function proposerLabel(value: unknown): string {
  if (typeof value !== "string" || !value) return "—";
  return translateOr(`admin.approvals.proposer.${value}`, value);
}

function kindLabel(kind: unknown): string {
  if (typeof kind !== "string" || !kind) return "—";
  const key = KIND_KEYS[kind];
  return key ? translateOr(key, kind) : kind;
}

interface FieldDiffRow {
  field: string;
  before: string;
  after: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function displayValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value.trim() === "" ? "—" : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function fieldDiffRows(value: unknown): FieldDiffRow[] {
  const row = value as ChangeRequest;
  const rows: FieldDiffRow[] = [];
  const diff = asRecord(row.diff);
  for (const [field, value] of Object.entries(diff)) {
    const entry = asRecord(value);
    if ("before" in entry || "after" in entry) {
      rows.push({
        field,
        before: displayValue(entry.before),
        after: displayValue(entry.after),
      });
      continue;
    }
    rows.push({ field, before: "—", after: displayValue(value) });
  }
  if (rows.length === 0) {
    for (const [field, value] of Object.entries(asRecord(row.payload))) {
      rows.push({ field, before: "—", after: displayValue(value) });
    }
  }
  return rows;
}

function targetResource(value: unknown): string {
  const row = value as ChangeRequest;
  const payload = asRecord(row.payload);
  const diff = asRecord(row.diff);
  const parts: string[] = [];
  const add = (value: unknown) => {
    if (typeof value === "string" && value.trim() !== "") {
      const trimmed = value.trim();
      if (!parts.includes(trimmed)) parts.push(trimmed);
    } else if (typeof value === "number" && Number.isFinite(value)) {
      const text = String(value);
      if (!parts.includes(text)) parts.push(text);
    }
  };
  add(payload.source_name);
  add(payload.resource_name);
  add(payload.name);
  add(payload.title);
  add(payload.source_id);
  add(payload.resource_id);
  add(payload.id);
  if (parts.length === 0) {
    add(diff.source_id);
    add(diff.resource_id);
    add(diff.name);
  }
  add(row.project_id);
  return parts.length > 0 ? parts.join(" · ") : "—";
}

function applyStatusLabel(value: unknown): string {
  const row = value as ChangeRequest;
  if (row.status === "failed" || row.apply_error) return t("admin.approvals.applyStatusFailed");
  if (row.status === "applied" || row.apply_result) return t("admin.approvals.applyStatusApplied");
  if (row.status === "approved") return t("admin.approvals.applyStatusPending");
  return statusLabel(row.status);
}

function applyStatusTone(value: unknown): StatusTone {
  const row = value as ChangeRequest;
  if (row.status === "failed" || row.apply_error) return "danger";
  if (row.status === "applied" || row.apply_result) return "success";
  if (row.status === "approved") return "warning";
  return "neutral";
}

function applyResultSummary(value: unknown): string {
  const row = value as ChangeRequest;
  const result = row.apply_result;
  if (result === null || result === undefined) return "";
  if (typeof result !== "object" || Array.isArray(result)) return displayValue(result);
  const parts: string[] = [];
  for (const [key, value] of Object.entries(result as Record<string, unknown>)) {
    if (value !== null && typeof value === "object") continue;
    if (key === "run_id") {
      parts.push(`${t("admin.approvals.executionRunId")}: ${displayValue(value)}`);
    } else if (key === "rows_upserted") {
      parts.push(`${t("admin.approvals.rowsUpserted")}: ${displayValue(value)}`);
    } else {
      parts.push(`${key}: ${displayValue(value)}`);
    }
    if (parts.length >= 4) break;
  }
  return parts.length > 0 ? parts.join(" · ") : displayValue(result);
}

function load() {
  void state.run();
}

function openDecision(row: unknown, action: "approve" | "reject") {
  decisionTarget.value = row as ChangeRequest;
  decisionAction.value = action;
  decisionNote.value = "";
  decisionVisible.value = true;
}

async function submitDecision() {
  const target = decisionTarget.value;
  if (!target) return;
  deciding.value = true;
  try {
    const note = decisionNote.value.trim();
    if (decisionAction.value === "approve") {
      await platformApi.approveChangeRequest(target.id, note ? { note } : {});
      ElMessage.success(t("admin.approvals.approveSucceeded"));
    } else {
      await platformApi.rejectChangeRequest(target.id, note ? { note } : {});
      ElMessage.success(t("admin.approvals.rejectSucceeded"));
    }
    decisionVisible.value = false;
    await state.run();
  } catch {
    ElMessage.error(t("admin.approvals.actionFailed"));
  } finally {
    deciding.value = false;
  }
}

async function applyRequest(row: unknown) {
  const target = row as ChangeRequest;
  applyingId.value = target.id;
  try {
    await platformApi.applyChangeRequest(target.id);
    ElMessage.success(t("admin.approvals.applySucceeded"));
    await state.run();
  } catch {
    ElMessage.error(t("admin.approvals.actionFailed"));
    await state.run();
  } finally {
    applyingId.value = "";
  }
}

onMounted(() => {
  void state.run();
});
</script>

<template>
  <div class="sl-stack" data-test="admin-approvals-page">
    <PageHeader
      :eyebrow="t('admin.approvals.eyebrow')"
      :title="t('admin.approvals.title')"
      :subtitle="t('admin.approvals.subtitle')"
    />

    <section class="sl-card sl-inline" style="align-items: flex-end; flex-wrap: wrap">
      <label class="sl-field">
        <span class="sl-field__label">{{ t("admin.approvals.filterStatus") }}</span>
        <ElSelect
          :placeholder="t('admin.approvals.allStatuses')"
          v-model="statusFilter"
          style="width: 220px"
          data-test="approvals-filter-status"
          @change="load"
        >
          <ElOption :label="t('admin.approvals.allStatuses')" value="" />
          <ElOption
            v-for="status in STATUSES"
            :key="status"
            :label="statusLabel(status)"
            :value="status"
          />
        </ElSelect>
      </label>
      <ElButton data-test="approvals-refresh" @click="load">
        {{ t("common.refresh") }}
      </ElButton>
    </section>

    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('admin.approvals.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <ElTable
      v-else
      :data="state.data.value"
      v-loading="state.loading.value"
      row-key="id"
      :empty-text="t('admin.approvals.empty')"
      data-test="approvals-table"
      style="width: 100%"
    >
      <ElTableColumn type="expand" :label="t('admin.approvals.colDetail')" width="70">
        <template #default="{ row }">
          <div class="sl-stack sl-card" data-test="approval-detail">
            <div class="sl-stack" data-test="approval-readable-summary">
              <span class="sl-field__label">{{ t("admin.approvals.readableSummary") }}</span>
              <span>{{ row.summary || t("admin.approvals.notAvailable") }}</span>
              <div class="sl-form-grid">
                <span>
                  <strong>{{ t("admin.approvals.changeKind") }}：</strong>
                  {{ kindLabel(row.kind) }}
                </span>
                <span data-test="approval-target-resource">
                  <strong>{{ t("admin.approvals.targetResource") }}：</strong>
                  {{ targetResource(row) }}
                </span>
                <span>
                  <strong>{{ t("admin.approvals.colRisk") }}：</strong>
                  {{ riskLabel(row.risk_level) }}
                </span>
                <span>
                  <strong>{{ t("admin.approvals.colProposer") }}：</strong>
                  {{ proposerLabel(row.proposer_type) }}
                </span>
              </div>
              <div class="sl-stack">
                <span class="sl-field__label">{{ t("admin.approvals.detailDiff") }}</span>
                <div v-if="fieldDiffRows(row).length > 0" class="sl-stack" data-test="approval-field-diff">
                  <div
                    v-for="item in fieldDiffRows(row)"
                    :key="item.field"
                    class="sl-inline"
                    style="align-items: baseline; flex-wrap: wrap"
                  >
                    <code class="length-chip" style="font-family: var(--font-mono); font-size: 12px">
                      {{ item.field }}
                    </code>
                    <span>{{ item.before }}</span>
                    <span aria-hidden="true">→</span>
                    <strong>{{ item.after }}</strong>
                  </div>
                </div>
                <span v-else class="sl-field__hint">{{ t("admin.approvals.noFieldChanges") }}</span>
              </div>
              <div class="sl-form-grid">
                <span>
                  <strong>{{ t("admin.approvals.executionStatus") }}：</strong>
                  <StatusBadge :label="applyStatusLabel(row)" :tone="applyStatusTone(row)" />
                </span>
                <span v-if="applyResultSummary(row)" data-test="approval-apply-result-summary">
                  <strong>{{ t("admin.approvals.executionResult") }}：</strong>
                  {{ applyResultSummary(row) }}
                </span>
                <span v-if="row.apply_error" data-test="approval-apply-error">
                  <strong>{{ t("admin.approvals.failureReason") }}：</strong>
                  <span class="sl-form-error">{{ row.apply_error }}</span>
                </span>
              </div>
              <div class="sl-form-grid">
                <span>
                  <strong>{{ t("admin.approvals.decisionBy") }}:</strong>
                  {{ row.decided_by || t("admin.approvals.notAvailable") }}
                </span>
                <span>
                  <strong>{{ t("admin.approvals.decisionAt") }}:</strong>
                  {{ row.decided_at ? formatTime(row.decided_at) : t("admin.approvals.notAvailable") }}
                </span>
                <span>
                  <strong>{{ t("admin.approvals.appliedBy") }}:</strong>
                  {{ row.applied_by || t("admin.approvals.notAvailable") }}
                </span>
                <span>
                  <strong>{{ t("admin.approvals.appliedAt") }}:</strong>
                  {{ row.applied_at ? formatTime(row.applied_at) : t("admin.approvals.notAvailable") }}
                </span>
              </div>
              <div v-if="row.decision_note" class="sl-stack">
                <span class="sl-field__label">{{ t("admin.approvals.decisionNote") }}</span>
                <span>{{ row.decision_note }}</span>
              </div>
            </div>

            <details class="sl-stack" data-test="approval-debug-json">
              <summary>{{ t("admin.approvals.debugJson") }}</summary>
              <span class="sl-field__hint">{{ t("admin.approvals.debugHint") }}</span>
              <div class="sl-stack">
                <span class="sl-field__label">{{ t("admin.approvals.detailDiff") }}</span>
                <pre class="sl-textarea" style="overflow: auto">{{ prettyJson(row.diff ?? {}) }}</pre>
              </div>
              <div class="sl-stack">
                <span class="sl-field__label">{{ t("admin.approvals.detailPayload") }}</span>
                <pre class="sl-textarea" style="overflow: auto">{{ prettyJson(row.payload ?? {}) }}</pre>
              </div>
              <div v-if="row.apply_result" class="sl-stack">
                <span class="sl-field__label">{{ t("admin.approvals.applyResult") }}</span>
                <pre class="sl-textarea" style="overflow: auto">{{ prettyJson(row.apply_result) }}</pre>
              </div>
            </details>
          </div>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('admin.approvals.colKind')" min-width="150">
        <template #default="{ row }">{{ kindLabel(row.kind) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('admin.approvals.colRisk')" width="100">
        <template #default="{ row }">{{ riskLabel(row.risk_level) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('admin.approvals.colProposer')" width="100">
        <template #default="{ row }">{{ proposerLabel(row.proposer_type) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('admin.approvals.colTitle')" min-width="220">
        <template #default="{ row }">
          <div class="sl-stack">
            <strong>{{ row.title }}</strong>
            <span class="sl-field__hint">{{ row.summary || "—" }}</span>
          </div>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('admin.approvals.colStatus')" width="120">
        <template #default="{ row }">
          <StatusBadge :label="statusLabel(row.status)" :tone="statusTone(row.status)" />
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('admin.approvals.colExpiresAt')" width="180">
        <template #default="{ row }">
          {{ row.expires_at ? formatTime(row.expires_at) : t("admin.approvals.notAvailable") }}
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('admin.approvals.colActions')" width="210">
        <template #default="{ row }">
          <div class="sl-inline" style="flex-wrap: wrap">
            <template v-if="row.status === 'pending'">
              <ElButton
                size="small"
                type="primary"
                :data-test="`approval-approve-${row.id}`"
                @click="openDecision(row, 'approve')"
              >
                {{ t("admin.approvals.approveAction") }}
              </ElButton>
              <ElButton
                size="small"
                :data-test="`approval-reject-${row.id}`"
                @click="openDecision(row, 'reject')"
              >
                {{ t("admin.approvals.rejectAction") }}
              </ElButton>
            </template>
            <ElButton
              v-else-if="row.status === 'approved'"
              size="small"
              type="primary"
              :loading="applyingId === row.id"
              :data-test="`approval-apply-${row.id}`"
              @click="applyRequest(row)"
            >
              {{ applyingId === row.id ? t("admin.approvals.applying") : t("admin.approvals.applyAction") }}
            </ElButton>
          </div>
        </template>
      </ElTableColumn>
      <template #empty>
        <div class="sl-stack" data-test="approvals-empty">
          <strong>{{ t("admin.approvals.empty") }}</strong>
          <span class="sl-field__hint">{{ t("admin.approvals.emptyHint") }}</span>
        </div>
      </template>
    </ElTable>

    <ElDialog
      v-model="decisionVisible"
      :title="
        decisionAction === 'approve'
          ? t('admin.approvals.approveTitle')
          : t('admin.approvals.rejectTitle')
      "
      width="520px"
      :close-on-click-modal="false"
      data-test="approval-decision-dialog"
    >
      <div class="sl-stack">
        <span v-if="decisionTarget" class="sl-field__hint">{{ decisionTarget.title }}</span>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("admin.approvals.noteLabel") }}</span>
          <ElInput
            v-model="decisionNote"
            type="textarea"
            :rows="3"
            :placeholder="t('admin.approvals.notePlaceholder')"
            data-test="approval-note-input"
          />
        </label>
      </div>
      <template #footer>
        <ElButton @click="decisionVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="deciding"
          data-test="approval-confirm-submit"
          @click="submitDecision"
        >
          {{ t("admin.approvals.confirmAction") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>
