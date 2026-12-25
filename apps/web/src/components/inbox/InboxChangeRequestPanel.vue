<script setup lang="ts">
import { ElButton, ElInput, ElMessage } from "element-plus";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { ApiError, platformApi, type ChangeRequest } from "../../api/client";
import type { InboxItem } from "../../api/ux/inbox";
import AdvancedJsonDisclosure from "../../ui-kit/AdvancedJsonDisclosure.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import {
  CHANGE_REQUEST_KIND_KEYS,
  changeRequestStatusTone,
  displayValue,
  fieldDiffRows,
  targetResource,
} from "../../utils/changeRequestFormat";
import { formatTime } from "../../utils/format";

const props = defineProps<{
  item: InboxItem;
}>();

const emit = defineEmits<{
  acted: [id: string];
}>();

const { t, te } = useI18n();

const loading = ref(false);
const submitting = ref(false);
const loadError = ref("");
const actionError = ref("");
const note = ref("");
const detail = ref<ChangeRequest | null>(null);

const crId = computed(() =>
  String(props.item.meta.change_request_id ?? props.item.id.replace(/^cr:/u, "")),
);

function translateOr(key: string, fallback: string): string {
  return te(key) ? t(key) : fallback;
}

const kindLabel = computed(() => {
  const kind = detail.value?.kind ?? String(props.item.meta.kind ?? props.item.sub_type);
  const key = CHANGE_REQUEST_KIND_KEYS[kind];
  return key ? translateOr(key, kind) : kind;
});

const statusLabel = computed(() => {
  const st = detail.value?.status ?? props.item.status;
  return translateOr(`admin.approvals.status.${st}`, st);
});

const riskLabel = computed(() => {
  const risk = detail.value?.risk_level ?? String(props.item.meta.risk_level ?? "");
  return risk ? translateOr(`admin.approvals.risk.${risk}`, risk) : "—";
});

const proposerLabel = computed(() => {
  const p = detail.value?.proposer_type ?? String(props.item.meta.proposer_type ?? "");
  return p ? translateOr(`admin.approvals.proposer.${p}`, p) : "—";
});

const diffRows = computed(() => (detail.value ? fieldDiffRows(detail.value) : []));
const resourceLabel = computed(() => (detail.value ? targetResource(detail.value) : "—"));

const applySummary = computed(() => {
  const result = detail.value?.apply_result;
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
});

const debugPayload = computed(() =>
  detail.value
    ? {
        diff: detail.value.diff,
        payload: detail.value.payload,
        apply_result: detail.value.apply_result,
      }
    : {},
);

async function loadDetail() {
  loading.value = true;
  loadError.value = "";
  actionError.value = "";
  note.value = "";
  detail.value = null;
  try {
    detail.value = await platformApi.getChangeRequest(crId.value);
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      loadError.value = t("ux.inbox.changeRequest.noPermission");
    } else {
      loadError.value = t("ux.inbox.changeRequest.loadFailed");
    }
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.item.id,
  () => {
    void loadDetail();
  },
  { immediate: true },
);

async function handleApproveAndApply() {
  submitting.value = true;
  actionError.value = "";
  try {
    const trimmed = note.value.trim();
    await platformApi.approveChangeRequest(crId.value, trimmed ? { note: trimmed } : {});
    await platformApi.applyChangeRequest(crId.value);
    ElMessage.success(t("ux.inbox.changeRequest.approveAndApplySuccess"));
    emit("acted", props.item.id);
  } catch (error) {
    actionError.value = error instanceof ApiError ? error.message : t("ux.inbox.changeRequest.actionFailed");
  } finally {
    submitting.value = false;
  }
}

async function handleApproveOnly() {
  submitting.value = true;
  actionError.value = "";
  try {
    const trimmed = note.value.trim();
    await platformApi.approveChangeRequest(crId.value, trimmed ? { note: trimmed } : {});
    ElMessage.success(t("ux.inbox.changeRequest.approveSuccess"));
    emit("acted", props.item.id);
  } catch (error) {
    actionError.value = error instanceof ApiError ? error.message : t("ux.inbox.changeRequest.actionFailed");
  } finally {
    submitting.value = false;
  }
}

async function handleApply() {
  submitting.value = true;
  actionError.value = "";
  try {
    await platformApi.applyChangeRequest(crId.value);
    ElMessage.success(t("ux.inbox.changeRequest.applySuccess"));
    emit("acted", props.item.id);
  } catch (error) {
    actionError.value = error instanceof ApiError ? error.message : t("ux.inbox.changeRequest.actionFailed");
  } finally {
    submitting.value = false;
  }
}

async function handleReject() {
  submitting.value = true;
  actionError.value = "";
  try {
    const trimmed = note.value.trim();
    await platformApi.rejectChangeRequest(crId.value, trimmed ? { note: trimmed } : {});
    ElMessage.success(t("ux.inbox.changeRequest.rejectSuccess"));
    emit("acted", props.item.id);
  } catch (error) {
    actionError.value = error instanceof ApiError ? error.message : t("ux.inbox.changeRequest.actionFailed");
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <section class="inbox-panel" data-test="inbox-change-request-panel">
    <header class="inbox-panel__header">
      <div class="sl-stack sl-stack--tight">
        <div class="sl-inline sl-wrap">
          <StatusBadge label="P1" tone="warning" />
          <StatusBadge
            :label="statusLabel"
            :tone="changeRequestStatusTone(detail?.status ?? props.item.status)"
          />
          <span v-if="props.item.project_name" class="sl-chip">
            {{ props.item.project_name }}
          </span>
        </div>
        <h2 class="inbox-panel__title">{{ detail?.title ?? props.item.title }}</h2>
        <p class="sl-field__hint">{{ detail?.summary ?? props.item.summary }}</p>
      </div>
    </header>

    <p v-if="loadError" class="sl-form-error" role="alert">{{ loadError }}</p>
    <p v-else-if="loading" class="sl-field__hint">{{ t("common.loading") }}</p>

    <template v-if="detail">
      <div class="sl-stack" data-test="approval-readable-summary">
        <div class="inbox-meta-grid">
          <div class="inbox-meta-item">
            <span class="sl-field__label">{{ t("ux.inbox.changeRequest.kind") }}</span>
            <span>{{ kindLabel }}</span>
          </div>
          <div class="inbox-meta-item">
            <span class="sl-field__label">{{ t("ux.inbox.changeRequest.targetResource") }}</span>
            <span>{{ resourceLabel }}</span>
          </div>
          <div class="inbox-meta-item">
            <span class="sl-field__label">{{ t("ux.inbox.changeRequest.risk") }}</span>
            <span>{{ riskLabel }}</span>
          </div>
          <div class="inbox-meta-item">
            <span class="sl-field__label">{{ t("ux.inbox.changeRequest.proposer") }}</span>
            <span>{{ proposerLabel }}</span>
          </div>
          <div class="inbox-meta-item">
            <span class="sl-field__label">{{ t("ux.inbox.changeRequest.expiresAt") }}</span>
            <span>{{ detail.expires_at ? formatTime(detail.expires_at) : "—" }}</span>
          </div>
          <div class="inbox-meta-item">
            <span class="sl-field__label">{{ t("ux.inbox.changeRequest.status") }}</span>
            <span>{{ statusLabel }}</span>
          </div>
        </div>

        <div class="inbox-section">
          <h3 class="inbox-section__title">{{ t("ux.inbox.changeRequest.diffTitle") }}</h3>
          <table v-if="diffRows.length > 0" class="inbox-diff-table">
            <thead>
              <tr>
                <th>{{ t("ux.inbox.changeRequest.fieldCol") }}</th>
                <th>{{ t("ux.inbox.changeRequest.beforeCol") }}</th>
                <th>{{ t("ux.inbox.changeRequest.afterCol") }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in diffRows" :key="row.field">
                <td><code class="sl-mono">{{ row.field }}</code></td>
                <td class="sl-field__hint">{{ row.before }}</td>
                <td>{{ row.after }}</td>
              </tr>
            </tbody>
          </table>
          <p v-else class="sl-field__hint">{{ t("ux.inbox.changeRequest.emptyDiff") }}</p>
        </div>

        <div v-if="detail.decision_note" class="inbox-meta-item">
          <span class="sl-field__label">{{ t("ux.inbox.changeRequest.decisionNote") }}</span>
          <span>{{ detail.decision_note }}</span>
        </div>
        <div v-if="applySummary" class="inbox-meta-item">
          <span class="sl-field__label">{{ t("ux.inbox.changeRequest.applyResult") }}</span>
          <span>{{ applySummary }}</span>
        </div>
        <p v-if="detail.apply_error" class="sl-form-error" role="status">
          {{ t("ux.inbox.changeRequest.applyError") }}: {{ detail.apply_error }}
        </p>
      </div>

      <AdvancedJsonDisclosure
        :title="t('ux.inbox.changeRequest.debugJsonTitle')"
        :value="debugPayload"
        test-id="approval-debug-json"
      />

      <p v-if="actionError" class="sl-form-error" role="alert">
        {{ actionError }}
      </p>

      <div v-if="detail.status === 'pending'" class="inbox-actions">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("ux.inbox.changeRequest.noteLabel") }}</span>
          <ElInput
            v-model="note"
            type="textarea"
            :rows="2"
            :placeholder="t('ux.inbox.changeRequest.notePlaceholder')"
            data-test="approval-note-input"
          />
        </label>
        <div class="sl-inline sl-wrap">
          <ElButton
            type="primary"
            :loading="submitting"
            :data-test="`approval-approve-apply-${detail.id}`"
            @click="handleApproveAndApply"
          >
            {{ t("ux.inbox.actions.approveAndApply") }}
          </ElButton>
          <ElButton
            :loading="submitting"
            :data-test="`approval-approve-${detail.id}`"
            @click="handleApproveOnly"
          >
            {{ t("ux.inbox.actions.approveOnly") }}
          </ElButton>
          <ElButton
            type="danger"
            plain
            :loading="submitting"
            :data-test="`approval-reject-${detail.id}`"
            @click="handleReject"
          >
            {{ t("ux.inbox.actions.reject") }}
          </ElButton>
        </div>
      </div>
      <div v-else-if="detail.status === 'approved'" class="inbox-actions">
        <div class="sl-inline sl-wrap">
          <ElButton
            type="primary"
            :loading="submitting"
            :data-test="`approval-apply-${detail.id}`"
            @click="handleApply"
          >
            {{ t("ux.inbox.actions.apply") }}
          </ElButton>
        </div>
      </div>
    </template>
  </section>
</template>
