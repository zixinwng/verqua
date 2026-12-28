<script setup lang="ts">
import { ElButton, ElDialog, ElInput, ElMessage } from "element-plus";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink } from "vue-router";
import {
  ApiError,
  rulesApi,
  type AutopilotRun,
  type RuleSuggestion,
} from "../../api/client";
import type { InboxItem } from "../../api/ux/inbox";
import SerpDiffPanel from "../rules/SerpDiffPanel.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import { autopilotStatusLabel, autopilotStatusTone } from "../../utils/autopilot";
import { formatRulePayload } from "../../utils/ruleFormat";
import { serpQueriesFromSnapshot } from "../../utils/serpDiff";

const props = defineProps<{
  item: InboxItem;
}>();

const emit = defineEmits<{
  acted: [id: string];
}>();

const { t } = useI18n();

const loading = ref(false);
const submitting = ref(false);
const actionError = ref("");
const runDetail = ref<AutopilotRun | null>(null);
const suggestionDetail = ref<RuleSuggestion | null>(null);
const dismissVisible = ref(false);
const dismissReason = ref("");
const dismissError = ref("");

const isSuggestion = computed(() => props.item.sub_type === "ai_suggestion");
const runId = computed(() =>
  props.item.meta.run_id ? String(props.item.meta.run_id) : props.item.id.replace(/^autopilot:/u, ""),
);
const suggestionId = computed(() =>
  props.item.meta.suggestion_id
    ? String(props.item.meta.suggestion_id)
    : props.item.id.replace(/^autopilot_suggestion:/u, ""),
);

const clusterId = computed(() =>
  typeof props.item.meta.source_cluster_id === "string"
    ? props.item.meta.source_cluster_id
    : null,
);

const diagnosisText = computed(() => {
  const ctx = runDetail.value?.cluster_context;
  if (ctx && typeof ctx.root_cause_summary === "string" && ctx.root_cause_summary) {
    return ctx.root_cause_summary;
  }
  if (suggestionDetail.value?.rules?.[0]?.reason) {
    return suggestionDetail.value.rules[0].reason;
  }
  return props.item.summary;
});

const proposedRules = computed(() => {
  if (suggestionDetail.value?.rules?.length) {
    return suggestionDetail.value.rules.map((rule, idx) => ({
      key: `${idx}-${rule.type}`,
      type: rule.type,
      text: formatRulePayload({ type: rule.type, payload: rule.payload }, t),
    }));
  }
  const runRules = runDetail.value?.suggestion?.rules;
  if (Array.isArray(runRules)) {
    return runRules.map((rule, idx) => ({
      key: `${idx}-${rule.type}`,
      type: rule.type,
      text: formatRulePayload({ type: rule.type, payload: rule.payload }, t),
    }));
  }
  return [];
});

const serpQueries = computed(() =>
  runDetail.value?.preview_snapshot
    ? serpQueriesFromSnapshot(runDetail.value.preview_snapshot)
    : [],
);

const primaryLabel = computed(() => {
  if (isSuggestion.value) return t("ux.inbox.actions.adopt");
  if (props.item.status === "gate_passed") return t("ux.inbox.actions.submitApproval");
  if (props.item.status === "model_track_recommended") return t("ux.inbox.actions.createModelTicket");
  return t("ux.inbox.actions.adopt");
});

const statusLabel = computed(() =>
  isSuggestion.value
    ? props.item.status
    : autopilotStatusLabel(props.item.status, t),
);

const statusTone = computed(() =>
  isSuggestion.value ? "info" : autopilotStatusTone(props.item.status),
);

async function loadDetail() {
  loading.value = true;
  actionError.value = "";
  runDetail.value = null;
  suggestionDetail.value = null;
  try {
    if (isSuggestion.value) {
      suggestionDetail.value = await rulesApi.getAiSuggestion(suggestionId.value);
    } else {
      runDetail.value = await rulesApi.getAutopilotRun(runId.value);
    }
  } catch {
    // Keep lightweight summary visible when detail request fails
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

async function handlePrimaryAction() {
  submitting.value = true;
  actionError.value = "";
  try {
    if (isSuggestion.value) {
      const rulesetId =
        suggestionDetail.value?.ruleset_id ??
        (props.item.meta.ruleset_id as string | undefined) ??
        "";
      await rulesApi.acceptAiSuggestion(suggestionId.value, rulesetId ? { ruleset_id: rulesetId } : {});
      ElMessage.success(t("ux.inbox.autopilot.adoptSuccess"));
    } else if (props.item.status === "gate_passed") {
      await rulesApi.submitAutopilotApproval(runId.value);
      ElMessage.success(t("ux.inbox.autopilot.submitApprovalSuccess"));
    } else if (props.item.status === "model_track_recommended") {
      await rulesApi.triageAutopilotRun(runId.value, { action: "generate_brief" });
      ElMessage.success(t("ux.inbox.autopilot.triageSuccess"));
    } else {
      await rulesApi.adoptAutopilotRun(runId.value, {});
      ElMessage.success(t("ux.inbox.autopilot.adoptSuccess"));
    }
    emit("acted", props.item.id);
  } catch (error) {
    actionError.value = error instanceof ApiError ? error.message : t("ux.inbox.autopilot.actionFailed");
  } finally {
    submitting.value = false;
  }
}

function openDismissDialog() {
  dismissReason.value = "";
  dismissError.value = "";
  dismissVisible.value = true;
}

async function confirmDismiss() {
  const reason = dismissReason.value.trim();
  if (!reason) {
    dismissError.value = t("ux.inbox.autopilot.dismissReasonRequired");
    return;
  }
  submitting.value = true;
  dismissError.value = "";
  try {
    if (isSuggestion.value) {
      await rulesApi.dismissAiSuggestion(suggestionId.value);
    } else {
      await rulesApi.dismissAutopilotRun(runId.value, { reason });
    }
    dismissVisible.value = false;
    ElMessage.success(t("ux.inbox.autopilot.dismissSuccess"));
    emit("acted", props.item.id);
  } catch (error) {
    dismissError.value = error instanceof ApiError ? error.message : t("ux.inbox.autopilot.actionFailed");
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <section class="inbox-panel" data-test="inbox-autopilot-panel">
    <header class="inbox-panel__header">
      <div class="sl-stack sl-stack--tight">
        <div class="sl-inline sl-wrap">
          <StatusBadge label="P2" tone="info" />
          <StatusBadge :label="statusLabel" :tone="statusTone" />
          <span v-if="props.item.project_name" class="sl-chip">
            {{ props.item.project_name }}
          </span>
        </div>
        <h2 class="inbox-panel__title">{{ props.item.title }}</h2>
        <p class="sl-field__hint">{{ t("ux.inbox.autopilot.title") }}</p>
      </div>
      <div class="sl-inline sl-wrap">
        <RouterLink
          v-if="clusterId"
          :to="`/cases/clusters/${clusterId}`"
          data-test="inbox-autopilot-open-cluster"
        >
          {{ t("ux.inbox.autopilot.openCluster") }}
        </RouterLink>
        <RouterLink
          :to="clusterId ? `/rules/sandbox?tab=replay&cluster_id=${encodeURIComponent(clusterId)}` : '/rules/sandbox?tab=replay'"
          data-test="inbox-autopilot-open-sandbox"
        >
          {{ t("ux.inbox.actions.openSandbox") }}
        </RouterLink>
        <RouterLink :to="props.item.target_route" data-test="inbox-autopilot-open-cockpit">
          {{ t("ux.inbox.actions.openAutopilot") }}
        </RouterLink>
      </div>
    </header>

    <p v-if="loading" class="sl-field__hint">{{ t("common.loading") }}</p>

    <div class="inbox-section">
      <h3 class="inbox-section__title">{{ t("ux.inbox.autopilot.diagnosis") }}</h3>
      <p class="inbox-body-text">{{ diagnosisText }}</p>
    </div>

    <div v-if="proposedRules.length > 0" class="inbox-section">
      <h3 class="inbox-section__title">{{ t("ux.inbox.autopilot.proposedRule") }}</h3>
      <ul class="inbox-stage-list">
        <li v-for="rule in proposedRules" :key="rule.key" class="inbox-stage-list__item">
          <StatusBadge :label="rule.type" tone="neutral" />
          <span>{{ rule.text }}</span>
        </li>
      </ul>
    </div>

    <div class="inbox-section">
      <h3 class="inbox-section__title">{{ t("ux.inbox.autopilot.serpDiff") }}</h3>
      <SerpDiffPanel v-if="serpQueries.length > 0" :queries="serpQueries" compact />
      <p v-else class="sl-field__hint">{{ t("ux.inbox.autopilot.noPreview") }}</p>
    </div>

    <p v-if="actionError" class="sl-form-error" role="alert">{{ actionError }}</p>

    <div v-if="props.item.can_act" class="sl-inline sl-wrap">
      <ElButton
        type="primary"
        :loading="submitting"
        data-test="inbox-autopilot-primary"
        @click="handlePrimaryAction"
      >
        {{ primaryLabel }}
      </ElButton>
      <ElButton
        plain
        :disabled="submitting"
        data-test="inbox-autopilot-dismiss"
        @click="openDismissDialog"
      >
        {{ t("ux.inbox.actions.dismiss") }}
      </ElButton>
    </div>

    <ElDialog
      v-model="dismissVisible"
      :title="t('ux.inbox.autopilot.dismissDialogTitle')"
      width="460px"
      data-test="inbox-autopilot-dismiss-dialog"
    >
      <div class="sl-stack">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("ux.inbox.autopilot.dismissReasonLabel") }}</span>
          <ElInput
            v-model="dismissReason"
            type="textarea"
            :rows="3"
            :placeholder="t('ux.inbox.autopilot.dismissReasonPlaceholder')"
            data-test="inbox-autopilot-dismiss-reason"
          />
        </label>
        <p v-if="dismissError" class="sl-form-error" role="alert">{{ dismissError }}</p>
      </div>
      <template #footer>
        <ElButton @click="dismissVisible = false">{{ t("ux.inbox.actions.cancel") }}</ElButton>
        <ElButton
          type="danger"
          :loading="submitting"
          data-test="inbox-autopilot-dismiss-confirm"
          @click="confirmDismiss"
        >
          {{ t("ux.inbox.actions.confirm") }}
        </ElButton>
      </template>
    </ElDialog>
  </section>
</template>
