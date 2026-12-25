<script setup lang="ts">
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import { ElButton, ElMessage } from "element-plus";
import type { UIMessage } from "ai";
import { isReportContent, renderSafeMarkdown } from "../../utils/markdown";
import AssistantToolStepCard, { type ToolPartLike } from "./AssistantToolStepCard.vue";

defineProps<{
  messages: UIMessage[];
  projectName?: string;
}>();

const emit = defineEmits<{
  approve: [approvalId: string];
  deny: [approvalId: string];
}>();

const { t } = useI18n();
const router = useRouter();

function isToolPart(part: unknown): part is ToolPartLike {
  if (!part || typeof part !== "object") return false;
  const type = (part as { type?: unknown }).type;
  return typeof type === "string" && (type.startsWith("tool-") || type === "dynamic-tool");
}

function isTextPart(part: unknown): part is { type: "text"; text: string } {
  return (
    Boolean(part) &&
    typeof part === "object" &&
    (part as { type?: unknown }).type === "text" &&
    typeof (part as { text?: unknown }).text === "string"
  );
}

function fullAssistantText(message: UIMessage): string {
  return (message.parts ?? [])
    .filter(isTextPart)
    .map((p) => p.text)
    .join("\n\n");
}

function handleMarkdownClick(event: MouseEvent) {
  const target = event.target as HTMLElement | null;
  const anchor = target?.closest("a");
  if (!anchor) return;
  const href = anchor.getAttribute("href") ?? "";
  if (href.startsWith("/") && !href.startsWith("//")) {
    event.preventDefault();
    void router.push(href);
  }
}

async function copyMarkdown(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    ElMessage.success(t("common.copied"));
  } catch {
    ElMessage.error(t("common.operationFailed"));
  }
}

function exportMarkdown(text: string, messageId: string) {
  const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `verqua-report-${messageId.slice(0, 8)}.md`;
  link.click();
  URL.revokeObjectURL(url);
}
</script>

<template>
  <div class="assistant-messages" data-test="assistant-message-list" @click="handleMarkdownClick">
    <article
      v-for="message in messages"
      :key="message.id"
      class="assistant-message"
      :class="`assistant-message--${message.role}`"
      :data-test="`assistant-msg-${message.role}`"
    >
      <div class="assistant-message__role">
        {{ message.role === "user" ? t("assistant.roleUser") : t("assistant.roleAssistant") }}
      </div>
      <div class="assistant-message__body">
        <template v-for="(part, idx) in message.parts" :key="`${message.id}-${idx}`">
          <div
            v-if="isTextPart(part) && message.role === 'user'"
            class="assistant-message__user-text"
          >
            {{ part.text }}
          </div>
          <!-- eslint-disable-next-line vue/no-v-html -->
          <div
            v-else-if="isTextPart(part)"
            class="assistant-markdown"
            v-html="renderSafeMarkdown(part.text)"
          />
          <AssistantToolStepCard
            v-else-if="isToolPart(part)"
            :part="part"
            :project-name="projectName"
            @approve="emit('approve', $event)"
            @deny="emit('deny', $event)"
          />
        </template>
      </div>
      <div
        v-if="message.role === 'assistant' && isReportContent(fullAssistantText(message))"
        class="assistant-message__actions"
      >
        <ElButton
          size="small"
          text
          data-test="assistant-copy-markdown"
          @click="copyMarkdown(fullAssistantText(message))"
        >
          {{ t("assistant.copyMarkdown") }}
        </ElButton>
        <ElButton
          size="small"
          text
          data-test="assistant-export-markdown"
          @click="exportMarkdown(fullAssistantText(message), message.id)"
        >
          {{ t("assistant.exportReport") }}
        </ElButton>
      </div>
    </article>
  </div>
</template>

<style scoped>
.assistant-messages {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding-bottom: 16px;
}

.assistant-message {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: 820px;
  width: 100%;
  margin-inline: auto;
}

.assistant-message--user {
  align-items: flex-end;
}

.assistant-message__role {
  font-size: 11px;
  font-weight: 500;
  color: var(--text-secondary);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.assistant-message__body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 100%;
}

.assistant-message--user .assistant-message__body {
  align-items: flex-end;
}

.assistant-message__user-text {
  background: var(--surface-muted);
  border: 1px solid var(--border);
  color: var(--text-primary);
  padding: 10px 14px;
  border-radius: var(--radius-md);
  white-space: pre-wrap;
  max-width: 80%;
  font-size: 14px;
  line-height: 1.5;
}

.assistant-markdown {
  font-size: 14px;
  line-height: 1.65;
  color: var(--text-primary);
}

.assistant-markdown :deep(table) {
  width: 100%;
  border-collapse: collapse;
  margin: 12px 0;
  font-size: 13px;
}

.assistant-markdown :deep(th),
.assistant-markdown :deep(td) {
  border: 1px solid var(--border);
  padding: 6px 10px;
  text-align: left;
}

.assistant-markdown :deep(th) {
  background: var(--surface-muted);
  font-weight: 600;
}

.assistant-markdown :deep(a) {
  color: var(--accent);
  text-decoration: underline;
}

.assistant-markdown :deep(pre) {
  background: var(--surface-muted);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 10px 12px;
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: 12px;
}

.assistant-markdown :deep(code) {
  font-family: var(--font-mono);
  font-size: 12.5px;
}

.assistant-message__actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
</style>
