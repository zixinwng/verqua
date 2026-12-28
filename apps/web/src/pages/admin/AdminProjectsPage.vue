<script setup lang="ts">
import { ElAlert, ElButton, ElDialog, ElMessage, ElSwitch, ElTable, ElTableColumn, ElTag, ElTooltip, ElSelect, ElOption, ElInput } from "element-plus";;;
import { computed, onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink, useRouter } from "vue-router";
import {
  DEFAULT_PROJECT_AI_CAPABILITIES,
  PROJECT_AI_CAPABILITY_KEYS,
  platformApi,
  type ApprovalPolicyMode,
  type Connector,
  type LlmProvider,
  type ProjectAiCapabilities,
  type ProjectAiCapabilityKey,
  type SearchProject,
} from "../../api/client";
import { useProjectStore } from "../../stores/project";
import AppSkeleton from "../../ui-kit/AppSkeleton.vue";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import FormSection from "../../ui-kit/FormSection.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import { formatStatusLabel } from "../../utils/labels";

const { t } = useI18n();
const router = useRouter();
const projectStore = useProjectStore();

const loading = ref(false);
const loadError = ref("");
const projects = ref<SearchProject[]>([]);
const connectors = ref<Connector[]>([]);
const llmProviders = ref<LlmProvider[]>([]);

const dialogVisible = ref(false);
const editingId = ref<string | null>(null);
const saving = ref(false);
const formError = ref("");

const form = reactive({
  name: "",
  slug: "",
  description: "",
  primary_connector_id: "",
  staging_connector_id: "",
  status: "active" as "active" | "archived",
  is_default: false,
  approval_policy: "dual_review" as ApprovalPolicyMode,
  ai_capabilities: { ...DEFAULT_PROJECT_AI_CAPABILITIES } as ProjectAiCapabilities,
});

const hasLlmProvider = computed(() => llmProviders.value.length > 0);

function normalizeAiCaps(caps?: Partial<ProjectAiCapabilities>): ProjectAiCapabilities {
  return {
    ...DEFAULT_PROJECT_AI_CAPABILITIES,
    ...(caps ?? {}),
  };
}

function aiCapLabel(key: ProjectAiCapabilityKey): string {
  switch (key) {
    case "autopilot":
      return t("admin.projects.form.aiAutopilot");
    case "diagnosis":
      return t("admin.projects.form.aiDiagnosis");
    case "eval_assist":
      return t("admin.projects.form.aiEvalAssist");
    case "experiment_assist":
      return t("admin.projects.form.aiExperimentAssist");
    case "search_ai_answer":
      return t("admin.projects.form.aiSearchAiAnswer");
  }
}

function aiCapHint(key: ProjectAiCapabilityKey): string {
  switch (key) {
    case "autopilot":
      return t("admin.projects.form.aiAutopilotHint");
    case "diagnosis":
      return t("admin.projects.form.aiDiagnosisHint");
    case "eval_assist":
      return t("admin.projects.form.aiEvalAssistHint");
    case "experiment_assist":
      return t("admin.projects.form.aiExperimentAssistHint");
    case "search_ai_answer":
      return t("admin.projects.form.aiSearchAiAnswerHint");
  }
}

function aiStatusMeta(row: SearchProject): {
  type: "success" | "warning" | "info";
  label: string;
  tooltip: string;
} {
  const caps = normalizeAiCaps(row.ai_capabilities);
  const total = PROJECT_AI_CAPABILITY_KEYS.length;
  if (!caps.enabled) {
    return {
      type: "info",
      label: t("admin.projects.aiStatus.disabled"),
      tooltip: t("aiCapability.disabledMasterNotice"),
    };
  }
  const enabledKeys = PROJECT_AI_CAPABILITY_KEYS.filter((k) => caps[k]);
  const disabledKeys = PROJECT_AI_CAPABILITY_KEYS.filter((k) => !caps[k]);
  const count = enabledKeys.length;
  if (count === total) {
    return {
      type: "success",
      label: t("admin.projects.aiStatus.allEnabled", { enabled: count, total }),
      tooltip: enabledKeys.map(aiCapLabel).join(" · "),
    };
  }
  if (count === 0) {
    return {
      type: "info",
      label: t("admin.projects.aiStatus.disabled"),
      tooltip: disabledKeys.map(aiCapLabel).join(" · "),
    };
  }
  return {
    type: "warning",
    label: t("admin.projects.aiStatus.partial", { enabled: count, total }),
    tooltip: `${t("common.enabled")}: ${enabledKeys.map(aiCapLabel).join(", ")} | ${t("common.disabled")}: ${disabledKeys.map(aiCapLabel).join(", ")}`,
  };
}

const POLICY_MODES: ApprovalPolicyMode[] = ["dual_review", "self_review", "gate_auto_admit"];

function policyLabel(mode: ApprovalPolicyMode | undefined): string {
  const resolved = mode ?? "dual_review";
  if (resolved === "self_review") return t("admin.projects.policySelfReview");
  if (resolved === "gate_auto_admit") return t("admin.projects.policyGateAutoAdmit");
  return t("admin.projects.policyDualReview");
}

function policyDescription(mode: ApprovalPolicyMode): string {
  if (mode === "self_review") return t("admin.projects.policySelfReviewDesc");
  if (mode === "gate_auto_admit") return t("admin.projects.policyGateAutoAdmitDesc");
  return t("admin.projects.policyDualReviewDesc");
}

const connectorMap = computed(() => new Map(connectors.value.map((c) => [c.id, c])));

function connectorName(id: string | null): string {
  if (!id) return "—";
  const found = connectorMap.value.get(id);
  return found ? `${found.name} (${found.type})` : id;
}

async function loadAll() {
  loading.value = true;
  loadError.value = "";
  try {
    const [projList, connList, providerList] = await Promise.all([
      platformApi.listProjects(),
      platformApi.listConnectors(),
      platformApi.listLlmProviders().catch(() => [] as LlmProvider[]),
    ]);
    projects.value = projList;
    connectors.value = connList;
    llmProviders.value = providerList;
  } catch {
    loadError.value = t("admin.projects.loadFailed");
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  editingId.value = null;
  form.name = "";
  form.slug = "";
  form.description = "";
  form.primary_connector_id = connectors.value[0]?.id ?? "";
  form.staging_connector_id = "";
  form.status = "active";
  form.is_default = projects.value.length === 0;
  form.approval_policy = "dual_review";
  form.ai_capabilities = { ...DEFAULT_PROJECT_AI_CAPABILITIES };
  formError.value = "";
  dialogVisible.value = true;
}

function openEdit(row: SearchProject) {
  editingId.value = row.id;
  form.name = row.name;
  form.slug = row.slug;
  form.description = row.description ?? "";
  form.primary_connector_id = row.primary_connector_id ?? "";
  form.staging_connector_id = row.staging_connector_id ?? "";
  form.status = row.status;
  form.is_default = row.is_default;
  form.approval_policy = row.approval_policy?.mode ?? "dual_review";
  form.ai_capabilities = normalizeAiCaps(row.ai_capabilities);
  formError.value = "";
  dialogVisible.value = true;
}

async function saveProject() {
  formError.value = "";
  if (!form.name.trim()) {
    formError.value = t("admin.projects.nameRequired");
    return;
  }
  if (!editingId.value && !/^[a-z0-9][a-z0-9-_]*$/u.test(form.slug.trim())) {
    formError.value = t("admin.projects.slugInvalid");
    return;
  }
  saving.value = true;
  try {
    if (editingId.value) {
      await projectStore.updateProject(editingId.value, {
        name: form.name.trim(),
        description: form.description.trim() || null,
        primary_connector_id: form.primary_connector_id || null,
        staging_connector_id: form.staging_connector_id || null,
        status: form.status,
        is_default: form.is_default,
        approval_policy: { mode: form.approval_policy },
        ai_capabilities: { ...form.ai_capabilities },
      });
      ElMessage.success(t("admin.projects.updated"));
    } else {
      await projectStore.createProject({
        slug: form.slug.trim(),
        name: form.name.trim(),
        description: form.description.trim() || null,
        primary_connector_id: form.primary_connector_id || null,
        staging_connector_id: form.staging_connector_id || null,
        status: form.status,
        is_default: form.is_default,
        approval_policy: { mode: form.approval_policy },
        ai_capabilities: { ...form.ai_capabilities },
      });
      ElMessage.success(t("admin.projects.created"));
    }
    dialogVisible.value = false;
    await loadAll();
  } catch {
    formError.value = t("admin.projects.saveFailed");
  } finally {
    saving.value = false;
  }
}

function openIntegration(row: SearchProject) {
  void router.push({
    path: "/admin/gateways",
    query: { tab: "integration", project: row.slug },
  });
}

onMounted(loadAll);
</script>

<template>
  <div class="sl-stack" data-test="admin-projects-page">
    <PageHeader
      :eyebrow="t('nav.top.admin')"
      :title="t('admin.projects.title')"
      :subtitle="t('admin.projects.subtitle')"
    >
      <template #actions>
        <ElButton type="primary" data-test="admin-project-create-open" @click="openCreate">
          {{ t("admin.projects.createAction") }}
        </ElButton>
      </template>
    </PageHeader>

    <AppSkeleton v-if="loading" variant="table" :rows="4" />
    <ErrorState
      v-else-if="loadError"
      :title="t('common.loadingFailed')"
      :description="loadError"
      :retry-label="t('common.retry')"
      @retry="loadAll"
    />
    <EmptyState
      v-else-if="projects.length === 0"
      :title="t('admin.projects.empty')"
      :description="t('admin.projects.emptyHint')"
    />
    <section v-else class="sl-card">
      <ElTable :data="projects" row-key="id" data-test="admin-projects-table" style="width: 100%">
        <ElTableColumn :label="t('admin.projects.colName')" min-width="150">
          <template #default="{ row }">
            <strong>{{ row.name }}</strong>
          </template>
        </ElTableColumn>
        <ElTableColumn prop="slug" :label="t('admin.projects.colSlug')" min-width="130" />
        <ElTableColumn :label="t('admin.projects.colPrimaryConnector')" min-width="170">
          <template #default="{ row }">
            {{ connectorName(row.primary_connector_id) }}
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('admin.projects.colStagingConnector')" min-width="170">
          <template #default="{ row }">
            {{ connectorName(row.staging_connector_id) }}
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('admin.projects.colStatus')" width="110">
          <template #default="{ row }">
            <StatusBadge
              :label="formatStatusLabel(row.status)"
              :tone="row.status === 'active' ? 'success' : 'neutral'"
            />
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('admin.projects.colDefault')" width="95">
          <template #default="{ row }">
            <StatusBadge v-if="row.is_default" :label="t('admin.projects.defaultBadge')" tone="accent" />
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('admin.projects.colApprovalPolicy')" min-width="190">
          <template #default="{ row }">
            <span :data-test="`admin-projects-policy-${row.slug}`">
              {{ policyLabel((row as SearchProject).approval_policy?.mode) }}
            </span>
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('admin.projects.columns.aiCapabilities')" min-width="150">
          <template #default="{ row }">
            <ElTooltip :content="aiStatusMeta(row as SearchProject).tooltip" placement="top">
              <ElTag
                :type="aiStatusMeta(row as SearchProject).type"
                size="small"
                :data-test="`admin-projects-ai-${row.slug}`"
              >
                {{ aiStatusMeta(row as SearchProject).label }}
              </ElTag>
            </ElTooltip>
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('admin.projects.colActions')" width="190">
          <template #default="{ row }">
            <div class="sl-table-actions">
              <ElButton
                size="small"
                :data-test="`admin-project-integration-${row.slug}`"
                @click="openIntegration(row as SearchProject)"
              >
                {{ t("admin.projects.integrationAction") }}
              </ElButton>
              <ElButton
                size="small"
                :data-test="`admin-project-edit-${row.slug}`"
                @click="openEdit(row as SearchProject)"
              >
                {{ t("admin.projects.editAction") }}
              </ElButton>
            </div>
          </template>
        </ElTableColumn>
      </ElTable>
    </section>

    <ElDialog
      v-model="dialogVisible"
      :title="editingId ? t('admin.projects.editTitle') : t('admin.projects.createTitle')"
      width="620px"
    >
      <div class="sl-stack" data-test="admin-project-dialog">
        <FormSection
          :title="t('uxStandards.admin.projectSections.basicTitle')"
          :description="t('uxStandards.admin.projectSections.basicDesc')"
          test-id="admin-project-section-basic"
        >
          <div class="sl-form-grid sl-form-grid--two">
            <label class="sl-field">
              <span class="sl-field__label">{{ t("admin.projects.formName") }}</span>
              <ElInput v-model="form.name" data-test="admin-project-name" />
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("admin.projects.formSlug") }}</span>
              <ElInput v-model="form.slug" :disabled="Boolean(editingId)" data-test="admin-project-slug" />
            </label>
            <label class="sl-field sl-form-field--full">
              <span class="sl-field__label">{{ t("admin.projects.formDescription") }}</span>
              <ElInput v-model="form.description" data-test="admin-project-description" />
            </label>
          </div>
        </FormSection>

        <FormSection
          :title="t('uxStandards.admin.projectSections.connectorsTitle')"
          :description="t('uxStandards.admin.projectSections.connectorsDesc')"
          test-id="admin-project-section-connectors"
        >
          <div class="sl-form-grid sl-form-grid--two">
            <label class="sl-field">
              <span class="sl-field__label">{{ t("admin.projects.formPrimaryConnector") }}</span>
              <ElSelect
                v-model="form.primary_connector_id"
                data-test="admin-project-primary-connector"
                :empty-values="[undefined, null]"
                :placeholder="t('admin.projects.connectorNone')"
              >
                <ElOption value="" :label="t('admin.projects.connectorNone')" />
                <ElOption v-for="c in connectors" :key="c.id" :value="c.id" :label="c.name + ' (' + c.type + ')'" />
              </ElSelect>
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("admin.projects.formStagingConnector") }}</span>
              <ElSelect
                v-model="form.staging_connector_id"
                data-test="admin-project-staging-connector"
                :empty-values="[undefined, null]"
                :placeholder="t('admin.projects.connectorNone')"
              >
                <ElOption value="" :label="t('admin.projects.connectorNone')" />
                <ElOption v-for="c in connectors" :key="c.id" :value="c.id" :label="c.name + ' (' + c.type + ')'" />
              </ElSelect>
            </label>
            <label class="sl-inline sl-form-field--full">
              <input v-model="form.is_default" type="checkbox" data-test="admin-project-default" />
              <span>{{ t("admin.projects.formDefault") }}</span>
            </label>
          </div>
        </FormSection>

        <FormSection
          :title="t('uxStandards.admin.projectSections.policyTitle')"
          :description="t('uxStandards.admin.projectSections.policyDesc')"
          test-id="admin-project-section-policy"
        >
          <label class="sl-field">
            <span class="sl-field__label">{{ t("admin.projects.formApprovalPolicy") }}</span>
            <ElSelect
              v-model="form.approval_policy"
              data-test="admin-project-approval-policy"
              :placeholder="t('admin.projects.formApprovalPolicy')"
            >
              <ElOption v-for="mode in POLICY_MODES" :key="mode" :value="mode" :label="policyLabel(mode)" />
            </ElSelect>
            <span class="sl-field__hint">{{ policyDescription(form.approval_policy) }}</span>
          </label>
        </FormSection>

        <FormSection
          :title="t('admin.projects.form.aiSection')"
          :description="t('admin.projects.form.aiEnabledHint')"
          test-id="admin-project-section-ai"
        >
          <div class="ai-cap-master-row">
            <div>
              <div class="ai-cap-row__title">{{ t("admin.projects.form.aiEnabled") }}</div>
              <div class="ai-cap-row__desc">{{ t("admin.projects.form.aiEnabledHint") }}</div>
            </div>
            <ElSwitch
              v-model="form.ai_capabilities.enabled"
              data-test="admin-project-ai-enabled"
            />
          </div>
          <div
            class="ai-cap-list"
            :class="{ 'is-disabled': !form.ai_capabilities.enabled }"
          >
            <div
              v-for="capKey in PROJECT_AI_CAPABILITY_KEYS"
              :key="capKey"
              class="ai-cap-row"
            >
              <div>
                <div class="ai-cap-row__title">{{ aiCapLabel(capKey) }}</div>
                <div class="ai-cap-row__desc">{{ aiCapHint(capKey) }}</div>
              </div>
              <ElSwitch
                v-model="form.ai_capabilities[capKey]"
                :disabled="!form.ai_capabilities.enabled"
                :data-test="`admin-project-ai-${capKey}`"
              />
            </div>
          </div>
          <ElAlert
            v-if="!hasLlmProvider"
            type="info"
            :closable="false"
            show-icon
            data-test="admin-project-ai-no-llm"
          >
            <template #title>
              <span>{{ t("admin.projects.form.aiNoLlmWarning") }}</span>
              <RouterLink to="/admin/llm" class="ai-cap-llm-link">
                {{ t("nav.sidebar.admin.llm") }}
              </RouterLink>
            </template>
          </ElAlert>
        </FormSection>

        <p v-if="formError" class="sl-form-error" role="alert">{{ formError }}</p>
        <div class="sl-toolbar">
          <ElButton
            type="primary"
            :loading="saving"
            data-test="admin-project-save"
            @click="saveProject"
          >
            {{ t("admin.projects.saveAction") }}
          </ElButton>
          <ElButton @click="dialogVisible = false">{{ t("common.cancel") }}</ElButton>
        </div>
      </div>
    </ElDialog>
  </div>
</template>

<style scoped>
.ai-cap-master-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  padding: 12px;
  border-radius: var(--radius-md);
  background: var(--surface-muted);
}

.ai-cap-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 10px;
}

.ai-cap-list.is-disabled {
  opacity: 0.55;
}

.ai-cap-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
}

.ai-cap-row:last-child {
  border-bottom: 0;
}

.ai-cap-row__title {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-primary);
}

.ai-cap-row__desc {
  font-size: 12px;
  color: var(--text-secondary);
  margin-top: 2px;
}

.ai-cap-llm-link {
  margin-left: 8px;
  color: var(--accent);
  text-decoration: underline;
}
</style>
