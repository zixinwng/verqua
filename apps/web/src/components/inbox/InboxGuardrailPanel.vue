<script setup lang="ts">
import { ElButton, ElDialog, ElInput, ElMessage } from "element-plus";
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink } from "vue-router";
import { ApiError, experimentsApi } from "../../api/client";
import type { InboxItem } from "../../api/ux/inbox";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import {
  formatAlertTypeLabel,
  formatDecisionLabel,
  formatSeverityLabel,
  formatStatusLabel,
} from "../../utils/labels";

const props = defineProps<{
  item: InboxItem;
}>();

const emit = defineEmits<{
  acted: [id: string];
}>();

const { t } = useI18n();

const submitting = ref(false);
const actionError = ref("");
const pauseVisible = ref(false);
const pauseReason = ref("");
const pauseError = ref("");

const alertId = computed(() =>
  String(props.item.meta.alert_id ?? props.item.id.replace(/^guardrail:/u, "")),
);
const experimentId = computed(() => String(props.item.meta.experiment_id ?? ""));
const experimentName = computed(() =>
  String(props.item.meta.experiment_name ?? experimentId.value),
);
const alertType = computed(() => String(props.item.meta.alert_type ?? ""));
const severity = computed(() => String(props.item.meta.severity ?? "warning"));
const variantKey = computed(() =>
  typeof props.item.meta.variant_key === "string" ? props.item.meta.variant_key : "—",
);
const suggested = computed(() =>
  typeof props.item.meta.suggested_conclusion === "string"
    ? props.item.meta.suggested_conclusion
    : "",
);
const detailsObj = computed(() =>
  props.item.meta.details && typeof props.item.meta.details === "object"
    ? (props.item.meta.details as Record<string, unknown>)
    : {},
);
const autoPaused = computed(() => Boolean(detailsObj.value.auto_paused));

const severityTone = computed<StatusTone>(() => {
  if (severity.value === "critical" || severity.value === "high") return "danger";
  if (severity.value === "warning" || severity.value === "medium") return "warning";
  return "info";
});

async function handleAcknowledge() {
  submitting.value = true;
  actionError.value = "";
  try {
    await experimentsApi.updateAlert(alertId.value, { status: "acknowledged" });
    ElMessage.success(t("ux.inbox.guardrail.ackSuccess"));
    emit("acted", props.item.id);
  } catch (error) {
    actionError.value = error instanceof ApiError ? error.message : t("ux.inbox.guardrail.actionFailed");
  } finally {
    submitting.value = false;
  }
}

async function handleResolve() {
  submitting.value = true;
  actionError.value = "";
  try {
    await experimentsApi.updateAlert(alertId.value, { status: "resolved" });
    ElMessage.success(t("ux.inbox.guardrail.resolveSuccess"));
    emit("acted", props.item.id);
  } catch (error) {
    actionError.value = error instanceof ApiError ? error.message : t("ux.inbox.guardrail.actionFailed");
  } finally {
    submitting.value = false;
  }
}

function openPauseDialog() {
  pauseReason.value = "";
  pauseError.value = "";
  pauseVisible.value = true;
}

async function confirmPause() {
  const reason = pauseReason.value.trim();
  if (!reason) {
    pauseError.value = t("ux.inbox.guardrail.pauseReasonRequired");
    return;
  }
  submitting.value = true;
  pauseError.value = "";
  try {
    await experimentsApi.pauseExperimentFromAlert(alertId.value, { reason });
    pauseVisible.value = false;
    ElMessage.success(t("ux.inbox.guardrail.pauseSuccess"));
    emit("acted", props.item.id);
  } catch (error) {
    pauseError.value = error instanceof ApiError ? error.message : t("ux.inbox.guardrail.actionFailed");
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <section class="inbox-panel" data-test="inbox-guardrail-panel">
    <header class="inbox-panel__header">
      <div class="sl-stack sl-stack--tight">
        <div class="sl-inline sl-wrap">
          <StatusBadge label="P0" tone="danger" />
          <StatusBadge :label="formatSeverityLabel(severity)" :tone="severityTone" />
          <StatusBadge :label="formatStatusLabel(props.item.status)" :tone="props.item.status === 'open' ? 'danger' : 'success'" />
          <span v-if="props.item.project_name" class="sl-chip">
            {{ props.item.project_name }}
          </span>
        </div>
        <h2 class="inbox-panel__title">{{ experimentName }}</h2>
        <p class="sl-field__hint">{{ t("ux.inbox.guardrail.title") }}</p>
      </div>
      <RouterLink
        v-if="experimentId"
        :to="`/experiments/${experimentId}`"
        data-test="inbox-guardrail-open-experiment"
      >
        {{ t("ux.inbox.actions.openExperiment") }}
      </RouterLink>
    </header>

    <div class="inbox-meta-grid">
      <div class="inbox-meta-item">
        <span class="sl-field__label">{{ t("ux.inbox.guardrail.experiment") }}</span>
        <span>{{ experimentName }}</span>
      </div>
      <div class="inbox-meta-item">
        <span class="sl-field__label">{{ t("ux.inbox.guardrail.alertType") }}</span>
        <span>{{ formatAlertTypeLabel(alertType) }}</span>
      </div>
      <div class="inbox-meta-item">
        <span class="sl-field__label">{{ t("ux.inbox.guardrail.variant") }}</span>
        <span>{{ variantKey }}</span>
      </div>
      <div class="inbox-meta-item">
        <span class="sl-field__label">{{ t("ux.inbox.guardrail.suggested") }}</span>
        <span>{{ suggested ? formatDecisionLabel(suggested) : "—" }}</span>
      </div>
      <div class="inbox-meta-item">
        <span class="sl-field__label">{{ t("ux.inbox.guardrail.autoPauseStatus") }}</span>
        <span>
          {{ autoPaused ? t("ux.inbox.guardrail.autoPaused") : t("ux.inbox.guardrail.notAutoPaused") }}
        </span>
      </div>
    </div>

    <div class="inbox-section">
      <h3 class="inbox-section__title">{{ t("ux.inbox.guardrail.message") }}</h3>
      <p class="inbox-body-text">{{ props.item.summary }}</p>
    </div>

    <p v-if="actionError" class="sl-form-error" role="alert">{{ actionError }}</p>

    <div v-if="props.item.status === 'open'" class="sl-inline sl-wrap">
      <ElButton
        type="primary"
        :loading="submitting"
        data-test="inbox-guardrail-ack"
        @click="handleAcknowledge"
      >
        {{ t("ux.inbox.actions.acknowledge") }}
      </ElButton>
      <ElButton
        type="danger"
        plain
        :disabled="submitting"
        data-test="inbox-guardrail-pause"
        @click="openPauseDialog"
      >
        {{ t("ux.inbox.actions.pauseExperiment") }}
      </ElButton>
      <ElButton
        plain
        :loading="submitting"
        data-test="inbox-guardrail-resolve"
        @click="handleResolve"
      >
        {{ t("ux.inbox.actions.resolve") }}
      </ElButton>
    </div>

    <ElDialog
      v-model="pauseVisible"
      :title="t('ux.inbox.guardrail.pauseDialogTitle')"
      width="460px"
      data-test="inbox-guardrail-pause-dialog"
    >
      <div class="sl-stack">
        <p class="sl-field__hint">{{ t("ux.inbox.guardrail.pauseDialogHint") }}</p>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("ux.inbox.guardrail.pauseReasonLabel") }}</span>
          <ElInput
            v-model="pauseReason"
            type="textarea"
            :rows="3"
            :placeholder="t('ux.inbox.guardrail.pauseReasonPlaceholder')"
            data-test="inbox-guardrail-pause-reason"
          />
        </label>
        <p v-if="pauseError" class="sl-form-error" role="alert">{{ pauseError }}</p>
      </div>
      <template #footer>
        <ElButton @click="pauseVisible = false">{{ t("ux.inbox.actions.cancel") }}</ElButton>
        <ElButton
          type="danger"
          :loading="submitting"
          data-test="inbox-guardrail-pause-confirm"
          @click="confirmPause"
        >
          {{ t("ux.inbox.actions.confirm") }}
        </ElButton>
      </template>
    </ElDialog>
  </section>
</template>
