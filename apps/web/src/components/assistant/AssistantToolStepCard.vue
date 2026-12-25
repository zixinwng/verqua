<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { ElButton, ElTag } from "element-plus";
import AdvancedJsonDisclosure from "../../ui-kit/AdvancedJsonDisclosure.vue";

export interface ToolPartLike {
  type: string;
  toolCallId: string;
  toolName?: string;
  state?: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
  approval?: {
    id: string;
    approved?: boolean;
    reason?: string;
  };
}

const props = defineProps<{
  part: ToolPartLike;
  projectName?: string;
}>();

const emit = defineEmits<{
  approve: [approvalId: string];
  deny: [approvalId: string];
}>();

const { t } = useI18n();

const resolvedToolName = computed(() => {
  if (props.part.toolName) return props.part.toolName;
  if (props.part.type.startsWith("tool-")) {
    return props.part.type.slice("tool-".length);
  }
  return props.part.type;
});

const toolLabel = computed(() => {
  const key = `assistant.tools.${resolvedToolName.value}`;
  const translated = t(key);
  return translated === key ? resolvedToolName.value : translated;
});

const isAwaitingApproval = computed(
  () => props.part.state === "approval-requested" && Boolean(props.part.approval?.id),
);

const isApproved = computed(
  () =>
    props.part.state === "approval-responded" && props.part.approval?.approved === true,
);

const isDenied = computed(
  () =>
    props.part.state === "output-denied" ||
    (props.part.state === "approval-responded" && props.part.approval?.approved === false),
);

const isError = computed(
  () =>
    props.part.state === "output-error" ||
    (props.part.output !== null &&
      typeof props.part.output === "object" &&
      (props.part.output as { ok?: unknown }).ok === false),
);

const isRunning = computed(
  () => props.part.state === "input-streaming" || props.part.state === "input-available",
);

const statusTag = computed<{ type: "success" | "warning" | "danger" | "info"; text: string }>(() => {
  if (isAwaitingApproval.value) {
    return { type: "warning", text: t("assistant.toolApproval.pending") };
  }
  if (isDenied.value) {
    return { type: "info", text: t("assistant.toolApproval.cancelled") };
  }
  if (isError.value) {
    return { type: "danger", text: t("assistant.toolStep.failed") };
  }
  if (isRunning.value) {
    return { type: "info", text: t("assistant.toolStep.running") };
  }
  if (isApproved.value || props.part.state === "output-available") {
    return { type: "success", text: t("assistant.toolApproval.executed") };
  }
  return { type: "info", text: props.part.state ?? "" };
});

const paramSummaryEntries = computed<Array<{ key: string; value: string }>>(() => {
  if (!props.part.input || typeof props.part.input !== "object" || Array.isArray(props.part.input)) {
    return [];
  }
  return Object.entries(props.part.input as Record<string, unknown>)
    .slice(0, 8)
    .map(([key, value]) => ({
      key,
      value: typeof value === "string" ? value : JSON.stringify(value),
    }));
});
</script>

<template>
  <div
    v-if="isAwaitingApproval"
    class="assistant-approval-card"
    data-test="assistant-tool-approval-card"
  >
    <div class="assistant-approval-card__head">
      <div class="assistant-approval-card__title">
        {{ t("assistant.toolApproval.title") }} · {{ toolLabel }}
      </div>
      <ElTag type="warning" size="small">{{ statusTag.text }}</ElTag>
    </div>
    <p v-if="projectName" class="assistant-approval-card__meta">
      {{ t("assistant.scopeLabel") }}: <strong>{{ projectName }}</strong>
    </p>
    <dl v-if="paramSummaryEntries.length > 0" class="assistant-approval-card__params">
      <template v-for="entry in paramSummaryEntries" :key="entry.key">
        <dt>{{ entry.key }}</dt>
        <dd>{{ entry.value }}</dd>
      </template>
    </dl>
    <p class="assistant-approval-card__risk">{{ t("assistant.toolApproval.riskHint") }}</p>
    <div class="assistant-approval-card__actions">
      <ElButton
        type="primary"
        size="small"
        data-test="assistant-tool-approve"
        @click="emit('approve', part.approval!.id)"
      >
        {{ t("assistant.toolApproval.confirm") }}
      </ElButton>
      <ElButton
        size="small"
        data-test="assistant-tool-deny"
        @click="emit('deny', part.approval!.id)"
      >
        {{ t("assistant.toolApproval.cancel") }}
      </ElButton>
    </div>
  </div>

  <div v-else class="assistant-tool-step" data-test="assistant-tool-step">
    <div class="assistant-tool-step__row">
      <span class="assistant-tool-step__name">{{ toolLabel }}</span>
      <ElTag :type="statusTag.type" size="small">{{ statusTag.text }}</ElTag>
    </div>
    <AdvancedJsonDisclosure
      v-if="part.input !== undefined || part.output !== undefined || part.errorText"
      :title="t('assistant.toolStep.inspectJson')"
      :value="{
        input: part.input,
        ...(part.output !== undefined ? { output: part.output } : {}),
        ...(part.errorText ? { error: part.errorText } : {}),
      }"
    />
  </div>
</template>

<style scoped>
.assistant-approval-card {
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--surface-muted);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.assistant-approval-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.assistant-approval-card__title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}

.assistant-approval-card__meta,
.assistant-approval-card__risk {
  font-size: 12px;
  color: var(--text-secondary);
  margin: 0;
}

.assistant-approval-card__params {
  margin: 0;
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 4px 12px;
  font-size: 12px;
}

.assistant-approval-card__params dt {
  color: var(--text-secondary);
  font-family: var(--font-mono);
}

.assistant-approval-card__params dd {
  margin: 0;
  color: var(--text-primary);
  word-break: break-word;
}

.assistant-approval-card__actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.assistant-tool-step {
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 8px 10px;
  background: var(--surface);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.assistant-tool-step__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
}

.assistant-tool-step__name {
  font-weight: 500;
  color: var(--text-primary);
}
</style>
