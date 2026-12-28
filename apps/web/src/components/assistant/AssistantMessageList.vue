<script setup lang="ts">
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";
import { ElAlert, ElButton, ElMessage } from "element-plus";
import type { UIMessage } from "ai";
import { isReportContent, renderSafeMarkdown } from "../../utils/markdown";
import { copyTextToClipboard } from "../../utils/clipboard";
import AssistantProcessGroup, { type ProcessGroupItem } from "./AssistantProcessGroup.vue";
import AssistantToolStepCard, { type ToolPartLike } from "./AssistantToolStepCard.vue";

const props = defineProps<{
  messages: UIMessage[];
  projectName?: string;
  streaming?: boolean;
  hasError?: boolean;
}>();

const emit = defineEmits<{
  approve: [approvalId: string];
  deny: [approvalId: string];
  regenerate: [];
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

function isReasoningPart(part: unknown): part is { type: "reasoning"; text: string; state?: string } {
  return (
    Boolean(part) &&
    typeof part === "object" &&
    (part as { type?: unknown }).type === "reasoning" &&
    typeof (part as { text?: unknown }).text === "string"
  );
}

function isStepStartPart(part: unknown): boolean {
  return (
    Boolean(part) &&
    typeof part === "object" &&
    (part as { type?: unknown }).type === "step-start"
  );
}

function isApprovalRequestedTool(part: ToolPartLike): boolean {
  return part.state === "approval-requested" && Boolean(part.approval?.id);
}

type DisplayBlock =
  | { kind: "text"; text: string }
  | { kind: "approval"; part: ToolPartLike }
  | { kind: "process"; items: ProcessGroupItem[]; streaming: boolean };

function buildAssistantBlocks(message: UIMessage, isLastStreaming: boolean): DisplayBlock[] {
  const parts = message.parts ?? [];
  const blocks: DisplayBlock[] = [];
  let currentProcess: ProcessGroupItem[] = [];

  const flushProcess = () => {
    if (currentProcess.length > 0) {
      const hasRunningItem = currentProcess.some(
        (item) =>
          (item.kind === "reasoning" && item.streaming) ||
          (item.kind === "tool" &&
            (item.part.state === "input-streaming" || item.part.state === "input-available")),
      );
      blocks.push({
        kind: "process",
        items: currentProcess,
        streaming: hasRunningItem || isLastStreaming,
      });
      currentProcess = [];
    }
  };

  for (const part of parts) {
    if (isStepStartPart(part)) {
      continue;
    }
    if (isReasoningPart(part)) {
      if (part.text.trim().length > 0) {
        currentProcess.push({
          kind: "reasoning",
          text: part.text,
          streaming: part.state === "streaming",
        });
      }
      continue;
    }
    if (isToolPart(part)) {
      if (isApprovalRequestedTool(part)) {
        flushProcess();
        blocks.push({ kind: "approval", part });
      } else {
        currentProcess.push({ kind: "tool", part });
      }
      continue;
    }
    if (isTextPart(part)) {
      if (part.text.trim().length === 0) {
        continue;
      }
      flushProcess();
      blocks.push({ kind: "text", text: part.text });
    }
  }
  flushProcess();

  // Only the trailing process block should inherit the message-level streaming flag.
  if (isLastStreaming) {
    for (let i = 0; i < blocks.length - 1; i += 1) {
      const block = blocks[i];
      if (block && block.kind === "process") {
        const hasOwnRunning = block.items.some(
          (item) =>
            (item.kind === "reasoning" && item.streaming) ||
            (item.kind === "tool" &&
              (item.part.state === "input-streaming" || item.part.state === "input-available")),
        );
        if (!hasOwnRunning) block.streaming = false;
      }
    }
  }
  return blocks;
}

function isIncompleteReply(message: UIMessage, index: number): boolean {
  if (message.role !== "assistant") return false;
  const isLatest = index === props.messages.length - 1;
  if (isLatest && (props.streaming || props.hasError)) return false;

  const parts = message.parts ?? [];
  let lastToolIndex = -1;
  let lastTextIndex = -1;
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (isToolPart(part)) {
      if (isApprovalRequestedTool(part)) return false;
      lastToolIndex = i;
    } else if (isTextPart(part) && part.text.trim().length > 0) {
      lastTextIndex = i;
    }
  }
  return lastToolIndex >= 0 && lastTextIndex < lastToolIndex;
}

function showWaitingIndicator(): boolean {
  if (!props.streaming) return false;
  const last = props.messages[props.messages.length - 1];
  if (!last || last.role === "user") return true;
  const parts = last.parts ?? [];
  const hasVisibleTextAfterTool = (() => {
    let lastToolIndex = -1;
    let lastTextIndex = -1;
    for (let i = 0; i < parts.length; i += 1) {
      const p = parts[i];
      if (isToolPart(p)) lastToolIndex = i;
      else if (isTextPart(p) && p.text.trim().length > 0) lastTextIndex = i;
    }
    return lastToolIndex >= 0 && lastTextIndex > lastToolIndex;
  })();
  const hasAnyTool = parts.some(isToolPart);
  return hasAnyTool && !hasVisibleTextAfterTool;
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
  const ok = await copyTextToClipboard(text);
  if (ok) {
    ElMessage.success(t("common.copied"));
  } else {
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
      v-for="(message, msgIndex) in messages"
      :key="message.id"
      class="assistant-message"
      :class="`assistant-message--${message.role}`"
      :data-test="`assistant-msg-${message.role}`"
    >
      <div class="assistant-message__role">
        {{ message.role === "user" ? t("assistant.roleUser") : t("assistant.roleAssistant") }}
      </div>
      <div class="assistant-message__body">
        <template v-if="message.role === 'user'">
          <template v-for="(part, idx) in message.parts" :key="`${message.id}-${idx}`">
            <div v-if="isTextPart(part)" class="assistant-message__user-text">
              {{ part.text }}
            </div>
          </template>
        </template>
        <template v-else>
          <template
            v-for="(block, idx) in buildAssistantBlocks(
              message,
              Boolean(streaming && msgIndex === messages.length - 1),
            )"
            :key="`${message.id}-blk-${idx}`"
          >
            <!-- eslint-disable-next-line vue/no-v-html -->
            <div
              v-if="block.kind === 'text'"
              class="assistant-markdown"
              v-html="renderSafeMarkdown(block.text)"
            />
            <AssistantProcessGroup
              v-else-if="block.kind === 'process'"
              :items="block.items"
              :project-name="projectName"
              :streaming="block.streaming"
              @approve="emit('approve', $event)"
              @deny="emit('deny', $event)"
            />
            <AssistantToolStepCard
              v-else-if="block.kind === 'approval'"
              :part="block.part"
              :project-name="projectName"
              @approve="emit('approve', $event)"
              @deny="emit('deny', $event)"
            />
          </template>
          <ElAlert
            v-if="isIncompleteReply(message, msgIndex)"
            type="warning"
            :closable="false"
            show-icon
            class="assistant-incomplete-alert"
            data-test="assistant-incomplete-notice"
          >
            <template #title>
              <span>{{ t("assistant.incomplete.noFinalText") }}</span>
              <ElButton
                size="small"
                link
                type="primary"
                data-test="assistant-incomplete-regenerate"
                @click="emit('regenerate')"
              >
                {{ t("assistant.incomplete.retry") }}
              </ElButton>
            </template>
          </ElAlert>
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
    <div
      v-if="showWaitingIndicator()"
      class="assistant-streaming-indicator"
      data-test="assistant-streaming-indicator"
    >
      <span class="assistant-streaming-indicator__dot" aria-hidden="true" />
      <span>{{ t("assistant.process.streamingSynthesizing") }}</span>
    </div>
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
  border: 1px solid var(--line);
  color: var(--text);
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
  color: var(--text);
}

.assistant-markdown :deep(table) {
  width: 100%;
  border-collapse: collapse;
  margin: 12px 0;
  font-size: 13px;
}

.assistant-markdown :deep(th),
.assistant-markdown :deep(td) {
  border: 1px solid var(--line);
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
  border: 1px solid var(--line);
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

.assistant-incomplete-alert {
  margin-top: 2px;
}

.assistant-streaming-indicator {
  max-width: 820px;
  width: 100%;
  margin-inline: auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--text-secondary);
}

.assistant-streaming-indicator__dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--accent);
}

@media (prefers-reduced-motion: no-preference) {
  .assistant-streaming-indicator__dot {
    animation: assistant-wait-pulse 1.4s ease-in-out infinite;
  }
}

@keyframes assistant-wait-pulse {
  0%,
  100% {
    opacity: 0.4;
  }
  50% {
    opacity: 1;
  }
}
</style>
