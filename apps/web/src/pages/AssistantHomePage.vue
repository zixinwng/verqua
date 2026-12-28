<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRoute, useRouter } from "vue-router";
import { useChat } from "@ai-sdk/vue";
import {
  DefaultChatTransport,
  lastAssistantMessageIsCompleteWithApprovalResponses,
  type UIMessage,
} from "ai";
import { Plus, Position, RefreshRight, VideoPause } from "@element-plus/icons-vue";
import { ElAlert, ElButton, ElMessage, ElTag } from "element-plus";
import { getStoredToken, platformApi } from "../api/client";
import { assistantApi, type AssistantConversation } from "../api/assistant";
import { uxOverviewApi } from "../api/ux/overview";
import AssistantHistoryPopover from "../components/assistant/AssistantHistoryPopover.vue";
import AssistantMessageList from "../components/assistant/AssistantMessageList.vue";
import { canAccessAdmin } from "../navigation";
import { useAuthStore } from "../stores/auth";
import { useProjectStore } from "../stores/project";
import PageHeader from "../ui-kit/PageHeader.vue";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const projectStore = useProjectStore();

const draft = ref("");
const conversationId = ref<string | null>(
  typeof route.params.conversationId === "string" ? route.params.conversationId : null,
);
const conversations = ref<AssistantConversation[]>([]);
const historyLoading = ref(false);
const llmConfigured = ref<boolean | null>(null);
const contextSwitched = ref(false);
const initialProjectId = ref<string | null>(null);
const pulseLoading = ref(false);
const pulse = ref<{
  ctr: string;
  zeroResult: string;
  alerts: number;
  approvals: number;
} | null>(null);

const isAdmin = computed(() => canAccessAdmin(auth.role));
const masterAiDisabled = computed(
  () => !projectStore.isAllProjects && !projectStore.activeProjectAiCapabilities.enabled,
);
const llmUnavailable = computed(() => llmConfigured.value === false);
const composerDisabled = computed(() => masterAiDisabled.value || llmUnavailable.value);

const scopeBadgeText = computed(() => {
  if (projectStore.isAllProjects) return t("assistant.allProjects");
  const proj = projectStore.activeProject;
  return proj ? `${t("assistant.scopeLabel")}: ${proj.name}` : t("assistant.allProjects");
});

const transport = new DefaultChatTransport({
  api: "/api/platform/assistant/chat",
  headers: () => {
    const token = getStoredToken();
    return token ? { Authorization: `Bearer ${token}` } : ({} as Record<string, string>);
  },
  body: () => ({
    ...(conversationId.value ? { conversation_id: conversationId.value } : {}),
    project_id: projectStore.isAllProjects ? null : projectStore.activeProjectId || null,
  }),
  fetch: async (input, init) => {
    const response = await fetch(input, init);
    const nextConvId = response.headers.get("x-verqua-conversation-id");
    if (nextConvId && nextConvId !== conversationId.value) {
      conversationId.value = nextConvId;
      void router.replace({
        name: "assistant-conversation",
        params: { conversationId: nextConvId },
      });
    }
    if (response.status === 503) {
      llmConfigured.value = false;
    }
    return response;
  },
});

const chat = useChat({
  transport,
  sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
});

const hasMessages = computed(() => chat.messages.value.length > 0);
const isStreaming = computed(
  () => chat.status.value === "streaming" || chat.status.value === "submitted",
);
const errorBannerText = computed(() => {
  const err = chat.error.value;
  if (!err) return "";
  const msg = err.message ?? "";
  if (msg.includes("llm_not_configured")) return t("assistant.errors.llmNotConfigured");
  if (msg.includes("ai_capability_disabled")) return t("assistant.errors.aiDisabled");
  if (msg.includes("upstream_timeout")) return t("assistant.errors.timeout");
  if (msg.includes("upstream_rate_limited")) return t("assistant.errors.rateLimited");
  if (msg.includes("upstream_auth_error")) return t("assistant.errors.upstreamAuth");
  if (msg.includes("upstream_http_5xx")) return t("assistant.errors.upstreamError");
  if (msg.includes("empty_model_response")) return t("assistant.errors.emptyResponse");
  return t("assistant.errors.streamFailed");
});

const quickPrompts = computed(() => [
  {
    id: "urgent",
    title: t("assistant.prompts.urgentTitle"),
    desc: t("assistant.prompts.urgentDesc"),
    prompt: t("assistant.prompts.urgentPrompt"),
  },
  {
    id: "eval",
    title: t("assistant.prompts.evalTitle"),
    desc: t("assistant.prompts.evalDesc"),
    prompt: t("assistant.prompts.evalPrompt"),
  },
  {
    id: "report",
    title: t("assistant.prompts.reportTitle"),
    desc: t("assistant.prompts.reportDesc"),
    prompt: t("assistant.prompts.reportPrompt"),
  },
  {
    id: "zero",
    title: t("assistant.prompts.zeroTitle"),
    desc: t("assistant.prompts.zeroDesc"),
    prompt: t("assistant.prompts.zeroPrompt"),
  },
]);

function formatPercent(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `${(value * 100).toFixed(1)}%`;
}

async function loadPulse() {
  pulseLoading.value = true;
  try {
    const query = projectStore.isAllProjects
      ? { scope: "all" as const, days: 7 }
      : { project_id: projectStore.activeProjectId || undefined, days: 7 };
    const overview = await uxOverviewApi.getOverview(query);
    const health = overview?.health as
      | {
          ctr?: { value?: number | null } | number | null;
          zero_result_rate?: { value?: number | null } | number | null;
          guardrail_alerts?: unknown[];
        }
      | undefined;
    const ctrVal =
      typeof health?.ctr === "number" ? health.ctr : health?.ctr?.value ?? null;
    const zeroVal =
      typeof health?.zero_result_rate === "number"
        ? health.zero_result_rate
        : health?.zero_result_rate?.value ?? null;
    const alertsCount = Array.isArray(health?.guardrail_alerts)
      ? health.guardrail_alerts.length
      : 0;
    const approvalsCount = Number(overview?.inbox?.total ?? 0);
    pulse.value = {
      ctr: formatPercent(ctrVal),
      zeroResult: formatPercent(zeroVal),
      alerts: Number.isFinite(alertsCount) ? alertsCount : 0,
      approvals: Number.isFinite(approvalsCount) ? approvalsCount : 0,
    };
  } catch {
    pulse.value = null;
  } finally {
    pulseLoading.value = false;
  }
}

async function checkLlmAvailability() {
  try {
    const providers = await platformApi.listLlmProviders();
    llmConfigured.value = providers.some((p) => p.kind === "openai_compatible");
  } catch {
    // Non-admins may not have list access; defer to backend response on submit.
    llmConfigured.value = null;
  }
}

async function loadHistory() {
  historyLoading.value = true;
  try {
    const res = await assistantApi.listConversations({
      ...(projectStore.isAllProjects || !projectStore.activeProjectId
        ? {}
        : { project_id: projectStore.activeProjectId }),
      limit: 30,
    });
    conversations.value = res.items ?? [];
  } catch {
    conversations.value = [];
  } finally {
    historyLoading.value = false;
  }
}

async function loadConversation(id: string) {
  try {
    const detail = await assistantApi.getConversation(id);
    conversationId.value = detail.conversation.id;
    chat.messages.value = detail.messages.map((m) => ({
      id: m.id,
      role: m.role,
      parts: m.parts as UIMessage["parts"],
    })) as UIMessage[];
    contextSwitched.value = false;
  } catch {
    ElMessage.error(t("common.loadingFailed"));
  }
}

async function sendText(text: string) {
  const trimmed = text.trim();
  if (!trimmed || composerDisabled.value || isStreaming.value) return;
  draft.value = "";
  contextSwitched.value = false;
  initialProjectId.value = projectStore.activeProjectId || null;
  await chat.sendMessage({ text: trimmed });
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === "Enter" && !event.shiftKey) {
    if (event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    void sendText(draft.value);
  }
}

function startNewChat() {
  conversationId.value = null;
  chat.messages.value = [];
  chat.clearError();
  contextSwitched.value = false;
  draft.value = "";
  if (route.name !== "assistant") {
    void router.push({ name: "assistant" });
  }
}

async function selectConversation(id: string) {
  await loadConversation(id);
  void router.push({ name: "assistant-conversation", params: { conversationId: id } });
}

async function removeConversation(id: string) {
  try {
    await assistantApi.deleteConversation(id);
    conversations.value = conversations.value.filter((item) => item.id !== id);
    if (conversationId.value === id) startNewChat();
  } catch {
    ElMessage.error(t("common.operationFailed"));
  }
}

function handleApprove(approvalId: string) {
  void chat.addToolApprovalResponse({ id: approvalId, approved: true });
}

function handleDeny(approvalId: string) {
  void chat.addToolApprovalResponse({ id: approvalId, approved: false });
}

watch(
  () => [projectStore.activeProjectId, projectStore.isAllProjects] as const,
  ([nextId], [prevId]) => {
    void loadPulse();
    if (hasMessages.value && prevId && nextId !== prevId && initialProjectId.value !== nextId) {
      contextSwitched.value = true;
    }
  },
);

watch(
  () => route.params.conversationId,
  (nextId) => {
    if (typeof nextId === "string" && nextId !== conversationId.value) {
      void loadConversation(nextId);
    } else if (!nextId && conversationId.value && !isStreaming.value) {
      conversationId.value = null;
      chat.messages.value = [];
    }
  },
);

onMounted(() => {
  void loadPulse();
  void checkLlmAvailability();
  if (typeof route.params.conversationId === "string" && route.params.conversationId) {
    void loadConversation(route.params.conversationId);
  }
});
</script>

<template>
  <div class="assistant-page" data-test="assistant-home-page">
    <PageHeader
      :eyebrow="t('nav.top.overview')"
      :title="t('assistant.title')"
      :subtitle="t('assistant.subtitle')"
    >
      <template #actions>
        <ElButton
          v-if="hasMessages"
          size="small"
          :icon="Plus"
          data-test="assistant-new-chat"
          @click="startNewChat"
        >
          {{ t("assistant.newChat") }}
        </ElButton>
        <AssistantHistoryPopover
          :conversations="conversations"
          :active-id="conversationId"
          :loading="historyLoading"
          @open="loadHistory"
          @select="selectConversation"
          @remove="removeConversation"
          @new-chat="startNewChat"
        />
      </template>
    </PageHeader>

    <ElAlert
      v-if="masterAiDisabled"
      type="warning"
      :closable="false"
      show-icon
      class="assistant-degraded"
      data-test="assistant-ai-disabled-banner"
    >
      <template #title>
        <span>{{ t("assistant.errors.aiDisabled") }}</span>
        <RouterLink v-if="isAdmin" to="/admin/projects" class="assistant-inline-link">
          {{ t("aiCapability.goProjectSettings") }}
        </RouterLink>
        <RouterLink to="/overview" class="assistant-inline-link">
          {{ t("assistant.pulse.viewFullOverview") }}
        </RouterLink>
      </template>
    </ElAlert>
    <ElAlert
      v-else-if="llmUnavailable"
      type="info"
      :closable="false"
      show-icon
      class="assistant-degraded"
      data-test="assistant-llm-missing-banner"
    >
      <template #title>
        <span>{{ t("assistant.errors.llmNotConfigured") }}</span>
        <RouterLink v-if="isAdmin" to="/admin/llm" class="assistant-inline-link">
          {{ t("nav.sidebar.admin.llm") }}
        </RouterLink>
        <RouterLink to="/overview" class="assistant-inline-link">
          {{ t("assistant.pulse.viewFullOverview") }}
        </RouterLink>
      </template>
    </ElAlert>

    <div v-if="!hasMessages" class="assistant-empty" data-test="assistant-empty-state">
      <div class="assistant-composer-card">
        <div class="assistant-composer-card__meta">
          <ElTag size="small" type="info" data-test="assistant-scope-badge">
            {{ scopeBadgeText }}
          </ElTag>
        </div>
        <textarea
          v-model="draft"
          class="assistant-textarea"
          rows="3"
          :disabled="composerDisabled"
          :aria-label="t('assistant.placeholder')"
          :placeholder="t('assistant.placeholder')"
          data-test="assistant-input"
          @keydown="handleKeydown"
        />
        <div class="assistant-composer-card__foot">
          <span class="assistant-hint">{{ t("assistant.sendHint") }}</span>
          <ElButton
            type="primary"
            :icon="Position"
            :disabled="composerDisabled || !draft.trim()"
            data-test="assistant-send"
            @click="sendText(draft)"
          >
            {{ t("assistant.send") }}
          </ElButton>
        </div>
      </div>

      <div class="assistant-pulse-bar" data-test="assistant-pulse-bar">
        <button
          type="button"
          class="assistant-pulse-pill"
          :disabled="composerDisabled"
          @click="sendText(t('assistant.prompts.reportPrompt'))"
        >
          <span class="assistant-pulse-pill__label">{{ t("assistant.pulse.ctr") }}</span>
          <span class="assistant-pulse-pill__value">{{ pulse?.ctr ?? "—" }}</span>
        </button>
        <button
          type="button"
          class="assistant-pulse-pill"
          :disabled="composerDisabled"
          @click="sendText(t('assistant.prompts.zeroPrompt'))"
        >
          <span class="assistant-pulse-pill__label">{{ t("assistant.pulse.zeroResult") }}</span>
          <span class="assistant-pulse-pill__value">{{ pulse?.zeroResult ?? "—" }}</span>
        </button>
        <button
          type="button"
          class="assistant-pulse-pill"
          :disabled="composerDisabled"
          @click="sendText(t('assistant.prompts.urgentPrompt'))"
        >
          <span class="assistant-pulse-pill__label">{{ t("assistant.pulse.alerts") }}</span>
          <span class="assistant-pulse-pill__value">{{ pulse?.alerts ?? (pulseLoading ? "…" : 0) }}</span>
        </button>
        <button
          type="button"
          class="assistant-pulse-pill"
          :disabled="composerDisabled"
          @click="sendText(t('assistant.prompts.urgentPrompt'))"
        >
          <span class="assistant-pulse-pill__label">{{ t("assistant.pulse.approvals") }}</span>
          <span class="assistant-pulse-pill__value">{{ pulse?.approvals ?? (pulseLoading ? "…" : 0) }}</span>
        </button>
        <RouterLink to="/overview" class="assistant-pulse-link" data-test="assistant-view-overview">
          {{ t("assistant.pulse.viewFullOverview") }} →
        </RouterLink>
      </div>

      <div class="assistant-quick-grid">
        <button
          v-for="item in quickPrompts"
          :key="item.id"
          type="button"
          class="assistant-quick-card"
          :disabled="composerDisabled"
          :data-test="`assistant-quick-prompt-${item.id}`"
          @click="sendText(item.prompt)"
        >
          <div class="assistant-quick-card__title">{{ item.title }}</div>
          <div class="assistant-quick-card__desc">{{ item.desc }}</div>
        </button>
      </div>
    </div>

    <div v-else class="assistant-thread">
      <div class="assistant-thread__scroll">
        <AssistantMessageList
          :messages="chat.messages.value"
          :project-name="projectStore.activeProject?.name"
          :streaming="isStreaming"
          :has-error="Boolean(errorBannerText)"
          @approve="handleApprove"
          @deny="handleDeny"
          @regenerate="chat.regenerate()"
        />
        <ElAlert
          v-if="errorBannerText"
          type="error"
          :closable="false"
          show-icon
          class="assistant-error"
          data-test="assistant-error-banner"
        >
          <template #title>
            <span>{{ errorBannerText }}</span>
            <ElButton
              size="small"
              link
              type="primary"
              data-test="assistant-regenerate"
              @click="chat.regenerate()"
            >
              {{ t("assistant.regenerate") }}
            </ElButton>
          </template>
        </ElAlert>
      </div>

      <div class="assistant-thread__composer">
        <p v-if="contextSwitched" class="assistant-switch-hint" data-test="assistant-project-switched">
          {{ t("assistant.projectSwitchedHint") }}
        </p>
        <div class="assistant-composer-card">
          <div class="assistant-composer-card__meta">
            <ElTag size="small" type="info">{{ scopeBadgeText }}</ElTag>
          </div>
          <textarea
            v-model="draft"
            class="assistant-textarea"
            rows="2"
            :disabled="composerDisabled"
            :aria-label="t('assistant.placeholder')"
            :placeholder="t('assistant.placeholder')"
            data-test="assistant-input"
            @keydown="handleKeydown"
          />
          <div class="assistant-composer-card__foot">
            <span class="assistant-hint">{{ t("assistant.sendHint") }}</span>
            <div class="assistant-composer-actions">
              <ElButton
                v-if="isStreaming"
                :icon="VideoPause"
                data-test="assistant-stop"
                @click="chat.stop()"
              >
                {{ t("assistant.stop") }}
              </ElButton>
              <ElButton
                v-else-if="hasMessages"
                :icon="RefreshRight"
                text
                data-test="assistant-regenerate-btn"
                @click="chat.regenerate()"
              >
                {{ t("assistant.regenerate") }}
              </ElButton>
              <ElButton
                type="primary"
                :icon="Position"
                :disabled="composerDisabled || isStreaming || !draft.trim()"
                data-test="assistant-send"
                @click="sendText(draft)"
              >
                {{ t("assistant.send") }}
              </ElButton>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.assistant-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-height: calc(100vh - 120px);
}

.assistant-degraded {
  max-width: 820px;
  width: 100%;
  margin-inline: auto;
}

.assistant-inline-link {
  margin-left: 10px;
  color: var(--accent);
  text-decoration: underline;
  font-weight: 500;
}

.assistant-empty {
  max-width: 820px;
  width: 100%;
  margin: 28px auto 0;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.assistant-composer-card {
  border: 1px solid var(--line);
  border-radius: var(--radius-lg, 12px);
  background: var(--surface);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  transition: border-color var(--motion), box-shadow var(--motion);
}

.assistant-composer-card:focus-within {
  border-color: var(--accent);
  box-shadow: var(--focus-ring);
}

.assistant-composer-card__meta,
.assistant-composer-card__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.assistant-textarea {
  width: 100%;
  resize: vertical;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text);
  font-size: 14px;
  line-height: 1.5;
  font-family: inherit;
}

.assistant-hint {
  font-size: 12px;
  color: var(--text-secondary);
}

.assistant-pulse-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-muted);
}

.assistant-pulse-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--line);
  background: var(--surface);
  border-radius: 999px;
  padding: 4px 10px;
  font-size: 12px;
  cursor: pointer;
  color: var(--text);
}

.assistant-pulse-pill:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.assistant-pulse-pill__label {
  color: var(--text-secondary);
}

.assistant-pulse-pill__value {
  font-weight: 600;
  font-family: var(--font-mono);
}

.assistant-pulse-link {
  margin-left: auto;
  font-size: 12px;
  color: var(--accent);
  text-decoration: none;
  white-space: nowrap;
}

.assistant-quick-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

@media (max-width: 720px) {
  .assistant-quick-grid {
    grid-template-columns: 1fr;
  }
}

.assistant-quick-card {
  text-align: left;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface);
  padding: 14px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 4px;
  transition: border-color 0.15s ease;
}

.assistant-quick-card:hover:not(:disabled) {
  border-color: var(--accent);
}

.assistant-quick-card:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.assistant-quick-card__title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.assistant-quick-card__desc {
  font-size: 12px;
  color: var(--text-secondary);
}

.assistant-thread {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  gap: 12px;
}

.assistant-thread__scroll {
  flex: 1;
  overflow-y: auto;
  padding: 4px 2px;
}

.assistant-thread__composer {
  position: sticky;
  bottom: 0;
  background: var(--bg);
  padding-top: 8px;
  max-width: 820px;
  width: 100%;
  margin-inline: auto;
}

.assistant-switch-hint {
  font-size: 12px;
  color: var(--text-secondary);
  margin: 0 0 6px;
}

.assistant-composer-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.assistant-error {
  max-width: 820px;
  width: 100%;
  margin: 8px auto 0;
}
</style>
