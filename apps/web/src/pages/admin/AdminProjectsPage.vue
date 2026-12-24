<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElMessage,
  ElTable,
  ElTableColumn,
} from "element-plus";
import { computed, onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  platformApi,
  type ApprovalPolicyMode,
  type Connector,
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
const projectStore = useProjectStore();

const loading = ref(false);
const loadError = ref("");
const projects = ref<SearchProject[]>([]);
const connectors = ref<Connector[]>([]);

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
});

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
    const [projList, connList] = await Promise.all([
      platformApi.listProjects(),
      platformApi.listConnectors(),
    ]);
    projects.value = projList;
    connectors.value = connList;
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

onMounted(loadAll);
</script>

<template>
  <div class="sl-stack" data-test="admin-projects-page">
    <PageHeader
      :eyebrow="t('admin.projects.eyebrow')"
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
        <ElTableColumn :label="t('admin.projects.colActions')" width="110">
          <template #default="{ row }">
            <ElButton
              size="small"
              :data-test="`admin-project-edit-${row.slug}`"
              @click="openEdit(row as SearchProject)"
            >
              {{ t("admin.projects.editAction") }}
            </ElButton>
          </template>
        </ElTableColumn>
      </ElTable>
    </section>

    <ElDialog
      v-model="dialogVisible"
      :title="editingId ? t('admin.projects.editTitle') : t('admin.projects.createTitle')"
      width="560px"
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
              <input v-model="form.name" class="sl-input" data-test="admin-project-name" />
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("admin.projects.formSlug") }}</span>
              <input
                v-model="form.slug"
                class="sl-input"
                :disabled="Boolean(editingId)"
                data-test="admin-project-slug"
              />
            </label>
            <label class="sl-field sl-form-field--full">
              <span class="sl-field__label">{{ t("admin.projects.formDescription") }}</span>
              <input
                v-model="form.description"
                class="sl-input"
                data-test="admin-project-description"
              />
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
              <select
                v-model="form.primary_connector_id"
                class="sl-select"
                data-test="admin-project-primary-connector"
              >
                <option value="">{{ t("admin.projects.connectorNone") }}</option>
                <option v-for="c in connectors" :key="c.id" :value="c.id">
                  {{ c.name }} ({{ c.type }})
                </option>
              </select>
            </label>
            <label class="sl-field">
              <span class="sl-field__label">{{ t("admin.projects.formStagingConnector") }}</span>
              <select
                v-model="form.staging_connector_id"
                class="sl-select"
                data-test="admin-project-staging-connector"
              >
                <option value="">{{ t("admin.projects.connectorNone") }}</option>
                <option v-for="c in connectors" :key="c.id" :value="c.id">
                  {{ c.name }} ({{ c.type }})
                </option>
              </select>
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
            <select
              v-model="form.approval_policy"
              class="sl-select"
              data-test="admin-project-approval-policy"
            >
              <option v-for="mode in POLICY_MODES" :key="mode" :value="mode">
                {{ policyLabel(mode) }}
              </option>
            </select>
            <span class="sl-field__hint">{{ policyDescription(form.approval_policy) }}</span>
          </label>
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
