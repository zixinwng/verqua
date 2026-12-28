<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { ArrowRight } from "@element-plus/icons-vue";
import { ElIcon } from "element-plus";
import AssistantToolStepCard, { type ToolPartLike } from "./AssistantToolStepCard.vue";

export type ProcessGroupItem =
  | { kind: "reasoning"; text: string; streaming?: boolean }
  | { kind: "tool"; part: ToolPartLike };

const props = defineProps<{
  items: ProcessGroupItem[];
  projectName?: string;
  streaming?: boolean;
}>();

const emit = defineEmits<{
  approve: [approvalId: string];
  deny: [approvalId: string];
}>();

const { t } = useI18n();
const isOpen = ref(false);

function resolveToolName(part: ToolPartLike): string {
  if (part.toolName) return part.toolName;
  if (part.type.startsWith("tool-")) return part.type.slice("tool-".length);
  return part.type;
}

function getToolLabel(part: ToolPartLike): string {
  const name = resolveToolName(part);
  const key = `assistant.tools.${name}`;
  const translated = t(key);
  return translated === key ? name : translated;
}

function isToolError(part: ToolPartLike): boolean {
  return (
    part.state === "output-error" ||
    (part.output !== null &&
      typeof part.output === "object" &&
      (part.output as { ok?: unknown }).ok === false)
  );
}

function isToolRunning(part: ToolPartLike): boolean {
  return part.state === "input-streaming" || part.state === "input-available";
}

const toolItems = computed(() =>
  props.items.filter(
    (item): item is { kind: "tool"; part: ToolPartLike } => item.kind === "tool",
  ),
);

const hasReasoning = computed(() =>
  props.items.some((item) => item.kind === "reasoning" && item.text.trim().length > 0),
);

const failedCount = computed(
  () => toolItems.value.filter((item) => isToolError(item.part)).length,
);

const runningToolItem = computed(() =>
  toolItems.value.findLast((item) => isToolRunning(item.part)),
);

const isActive = computed(
  () =>
    Boolean(props.streaming) ||
    Boolean(runningToolItem.value) ||
    props.items.some((item) => item.kind === "reasoning" && item.streaming),
);

const statusClass = computed(() => {
  if (isActive.value) return "is-running";
  if (failedCount.value > 0) return "is-error";
  return "is-done";
});

const uniqueToolLabels = computed(() => {
  const labels: string[] = [];
  for (const item of toolItems.value) {
    const label = getToolLabel(item.part);
    if (!labels.includes(label)) labels.push(label);
    if (labels.length >= 3) break;
  }
  return labels;
});

const summaryText = computed(() => {
  if (runningToolItem.value) {
    return t("assistant.process.runningTool", {
      tool: getToolLabel(runningToolItem.value.part),
    });
  }
  if (isActive.value && toolItems.value.length === 0) {
    return t("assistant.process.thinking");
  }
  const segments: string[] = [];
  if (toolItems.value.length > 0) {
    segments.push(t("assistant.process.toolCount", { count: toolItems.value.length }));
  }
  if (hasReasoning.value) {
    segments.push(t("assistant.process.withReasoning"));
  }
  if (failedCount.value > 0) {
    segments.push(t("assistant.process.failedCount", { count: failedCount.value }));
  }
  return segments.join(" · ") || t("assistant.process.thinking");
});

const previewLabelsText = computed(() => {
  if (isActive.value || uniqueToolLabels.value.length === 0) return "";
  const extra =
    toolItems.value.length > uniqueToolLabels.value.length
      ? ` +${toolItems.value.length - uniqueToolLabels.value.length}`
      : "";
  return `${uniqueToolLabels.value.join("、")}${extra}`;
});

function handleToggle(event: Event) {
  const target = event.target as HTMLDetailsElement | null;
  if (target) {
    isOpen.value = target.open;
  }
}
</script>

<template>
  <details
    class="assistant-process-group"
    :open="isOpen ? true : undefined"
    data-test="assistant-process-group"
    @toggle="handleToggle"
  >
    <summary class="assistant-process-group__summary" data-test="assistant-process-summary">
      <span class="assistant-process-group__dot" :class="statusClass" aria-hidden="true" />
      <span class="assistant-process-group__title">{{ summaryText }}</span>
      <span v-if="previewLabelsText" class="assistant-process-group__preview">
        {{ previewLabelsText }}
      </span>
      <ElIcon class="assistant-process-group__chevron" :class="{ 'is-open': isOpen }">
        <ArrowRight />
      </ElIcon>
    </summary>

    <div class="assistant-process-group__body">
      <template v-for="(item, idx) in items" :key="idx">
        <div
          v-if="item.kind === 'reasoning' && item.text.trim().length > 0"
          class="assistant-reasoning-block"
          data-test="assistant-reasoning-block"
        >
          <div class="assistant-reasoning-block__label">
            {{ t("assistant.process.reasoningTitle") }}
          </div>
          <div class="assistant-reasoning-block__text">{{ item.text }}</div>
        </div>
        <AssistantToolStepCard
          v-else-if="item.kind === 'tool'"
          :part="item.part"
          :project-name="projectName"
          @approve="emit('approve', $event)"
          @deny="emit('deny', $event)"
        />
      </template>
    </div>
  </details>
</template>

<style scoped>
.assistant-process-group {
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-muted);
  overflow: hidden;
}

.assistant-process-group__summary {
  list-style: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 12px;
  cursor: pointer;
  user-select: none;
  font-size: 12px;
  color: var(--text-secondary);
  transition: background-color 0.12s ease;
}

.assistant-process-group__summary::-webkit-details-marker {
  display: none;
}

.assistant-process-group__summary:hover {
  background: var(--surface);
}

.assistant-process-group__dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex-shrink: 0;
  background: var(--text-secondary);
}

.assistant-process-group__dot.is-done {
  background: #10b981;
}

.assistant-process-group__dot.is-error {
  background: #ef4444;
}

.assistant-process-group__dot.is-running {
  background: var(--accent);
}

@media (prefers-reduced-motion: no-preference) {
  .assistant-process-group__dot.is-running {
    animation: assistant-pulse 1.4s ease-in-out infinite;
  }
}

@keyframes assistant-pulse {
  0%,
  100% {
    opacity: 0.45;
  }
  50% {
    opacity: 1;
  }
}

.assistant-process-group__title {
  font-weight: 500;
  color: var(--text);
  white-space: nowrap;
}

.assistant-process-group__preview {
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
  flex: 1;
}

.assistant-process-group__chevron {
  margin-left: auto;
  flex-shrink: 0;
  font-size: 12px;
  color: var(--text-secondary);
  transition: transform 0.15s ease;
}

.assistant-process-group__chevron.is-open {
  transform: rotate(90deg);
}

.assistant-process-group__body {
  border-top: 1px solid var(--line);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  background: var(--surface);
}

.assistant-reasoning-block {
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-muted);
  padding: 8px 10px;
}

.assistant-reasoning-block__label {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-secondary);
  margin-bottom: 4px;
}

.assistant-reasoning-block__text {
  max-height: 240px;
  overflow-y: auto;
  white-space: pre-wrap;
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-secondary);
  font-family: var(--font-mono);
}
</style>
