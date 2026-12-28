<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElInput,
  ElMessage,
  ElTable,
  ElTableColumn,
} from "element-plus";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import {
  rulesApi,
  type PipelineCatalogResponse,
  type PipelineProfile,
  type PipelineTemplate,
} from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import { useProjectStore } from "../../stores/project";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import { deriveSlugFromName, groupStagesIntoColumns } from "../../utils/pipelineSwimlane";

const { t } = useI18n();
const router = useRouter();
const projectStore = useProjectStore();

const EMPTY_CATALOG: PipelineCatalogResponse = {
  source: "builtin",
  default_profile: "default",
  profiles: [],
  templates: [],
  stage_kinds: [],
  hooks: [],
  rule_hook_for_type: {} as PipelineCatalogResponse["rule_hook_for_type"],
  provider_slots: [],
  config_source: "gateway_yaml",
};

const catalogState = useAsyncData(() => rulesApi.getPipelineCatalog(), EMPTY_CATALOG);
const profilesState = useAsyncData(
  () =>
    rulesApi.listPipelineProfiles(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    ),
  [] as PipelineProfile[],
);

watch(
  () => projectStore.activeProjectId,
  () => {
    void profilesState.run();
  },
);

const templates = computed<PipelineTemplate[]>(() => catalogState.data.value.templates ?? []);
const profiles = computed<PipelineProfile[]>(() => profilesState.data.value ?? []);

const createVisible = ref(false);
const creating = ref(false);
const createError = ref("");
const slugTouched = ref(false);
const form = reactive({
  templateId: "",
  name: "",
  slug: "",
  description: "",
});

function openCreate(template?: PipelineTemplate) {
  form.templateId = template?.id ?? "";
  form.name = template ? template.name : "";
  form.slug = template ? deriveSlugFromName(template.name, template.id) : "";
  form.description = template?.description ?? "";
  slugTouched.value = false;
  createError.value = "";
  createVisible.value = true;
}

watch(
  () => form.name,
  (nextName) => {
    if (!createVisible.value || slugTouched.value) return;
    const trimmed = nextName.trim();
    if (!trimmed && !form.templateId) {
      form.slug = "";
      return;
    }
    form.slug = deriveSlugFromName(trimmed, form.templateId || undefined);
  },
);

async function submitCreate() {
  createError.value = "";
  const slug = form.slug.trim();
  const name = form.name.trim();
  if (!name) {
    createError.value = t("ux.rules.pipelines.nameRequired");
    return;
  }
  if (!slug) {
    createError.value = t("ux.rules.pipelines.slugRequired");
    return;
  }
  creating.value = true;
  try {
    const created = await rulesApi.createPipelineProfile({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      slug,
      name,
      description: form.description.trim() || null,
      ...(form.templateId ? { template_id: form.templateId } : {}),
    });
    ElMessage.success(t("ux.rules.pipelines.createSuccess"));
    createVisible.value = false;
    await profilesState.run();
    if (created?.id) {
      await router.push(`/rules/pipelines/${created.id}`);
    }
  } catch {
    createError.value = t("ux.rules.pipelines.createFailed");
  } finally {
    creating.value = false;
  }
}

async function handleSetDefault(profile: PipelineProfile) {
  await rulesApi.setDefaultPipelineProfile(profile.id);
  ElMessage.success(t("ux.rules.pipelines.setDefaultDone", { name: profile.name }));
  await profilesState.run();
}

onMounted(() => {
  void catalogState.run();
  void profilesState.run();
});
</script>

<template>
  <div class="sl-stack" data-test="rules-pipelines-page">
    <PageHeader
      :eyebrow="t('nav.top.governance')"
      :title="t('ux.rules.pipelines.title')"
      :subtitle="t('ux.rules.pipelines.subtitle')"
    >
      <template #actions>
        <ElButton type="primary" data-test="pipeline-create-button" @click="openCreate()">
          {{ t("ux.rules.pipelines.createAction") }}
        </ElButton>
      </template>
    </PageHeader>

    <section class="sl-card sl-stack" data-test="pipeline-templates-section">
      <div>
        <h2 class="sl-card__title">{{ t("ux.rules.pipelines.templatesTitle") }}</h2>
        <p class="sl-field__hint">{{ t("ux.rules.pipelines.templatesHint") }}</p>
      </div>
      <div class="sl-grid pipeline-templates-grid">
        <article
          v-for="tpl in templates"
          :key="tpl.id"
          class="sl-surface-muted pipeline-template-card"
          :data-test="`pipeline-template-${tpl.id}`"
        >
          <div class="pipeline-template-card__head">
            <strong>{{ tpl.name }}</strong>
            <StatusBadge
              :label="t('ux.rules.pipelines.stageCount', { count: tpl.definition.stages.length })"
              tone="neutral"
            />
          </div>
          <p class="sl-field__hint">{{ tpl.description }}</p>
          <div class="pipeline-template-stages">
            <span
              v-for="col in groupStagesIntoColumns(tpl.definition.stages)"
              :key="col.key"
              class="sl-mono pipeline-stage-pill"
              :class="{ 'pipeline-stage-pill--parallel': Boolean(col.parallelGroup) }"
            >
              {{
                col.parallelGroup && col.stages.length > 1
                  ? `${col.stages[0]!.stage.kind} ×${col.stages.length} ∥`
                  : col.stages[0]!.stage.kind === "rule_hook"
                    ? col.stages[0]!.stage.hook
                    : col.stages[0]!.stage.kind
              }}
            </span>
          </div>
          <ElButton
            size="small"
            :data-test="`pipeline-template-clone-${tpl.id}`"
            @click="openCreate(tpl)"
          >
            {{ t("ux.rules.pipelines.cloneTemplate") }}
          </ElButton>
        </article>
      </div>
    </section>

    <section class="sl-card sl-stack" data-test="pipeline-directory-section">
      <h2 class="sl-card__title">{{ t("ux.rules.pipelines.directoryTitle") }}</h2>
      <ErrorState
        v-if="profilesState.error.value"
        :title="t('common.loadingFailed')"
        :description="t('common.loadingFailed')"
        :retry-label="t('common.retry')"
        @retry="profilesState.run"
      />
      <EmptyState
        v-else-if="profiles.length === 0"
        :title="t('common.empty')"
        description=""
      />
      <ElTable
        v-else
        :data="profiles"
        row-key="id"
        style="width: 100%"
        data-test="pipeline-directory-table"
      >
        <ElTableColumn :label="t('ux.rules.pipelines.fieldName')" min-width="200">
          <template #default="{ row }">
            <div class="sl-inline">
              <ElButton link @click="router.push(`/rules/pipelines/${row.id}`)">
                {{ row.name }}
              </ElButton>
              <StatusBadge
                v-if="row.is_default"
                :label="t('ux.rules.pipelines.defaultBadge')"
                tone="success"
              />
            </div>
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('ux.rules.pipelines.fieldSlug')" width="170">
          <template #default="{ row }">
            <span class="sl-mono">{{ row.slug }}</span>
          </template>
        </ElTableColumn>
        <ElTableColumn label="Active" width="180">
          <template #default="{ row }">
            <span class="sl-mono">{{ row.active_version ?? t("ux.rules.pipelines.noActiveVersion") }}</span>
          </template>
        </ElTableColumn>
        <ElTableColumn label="Stages" width="100">
          <template #default="{ row }">
            {{ (row.draft?.stages ?? []).length }}
          </template>
        </ElTableColumn>
        <ElTableColumn :label="t('common.actions')" width="220" fixed="right">
          <template #default="{ row }">
            <div class="sl-table-actions">
              <ElButton
                v-if="!row.is_default && row.active_version"
                size="small"
                link
                :data-test="`pipeline-set-default-${row.id}`"
                @click="handleSetDefault(row as PipelineProfile)"
              >
                {{ t("ux.rules.pipelines.setDefault") }}
              </ElButton>
              <ElButton
                size="small"
                link
                @click="router.push(`/rules/pipelines/${row.id}`)"
              >
                {{ t("ux.rules.pipelines.openDetail") }}
              </ElButton>
            </div>
          </template>
        </ElTableColumn>
      </ElTable>
    </section>

    <ElDialog
      v-model="createVisible"
      :title="t('ux.rules.pipelines.createDialogTitle')"
      width="520px"
      align-center
      data-test="pipeline-create-dialog"
    >
      <div class="sl-stack">
        <label v-if="form.templateId" class="sl-field">
          <span class="sl-field__label">{{ t("ux.rules.pipelines.fieldTemplate") }}</span>
          <span class="sl-mono">{{ form.templateId }}</span>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("ux.rules.pipelines.fieldName") }}</span>
          <ElInput v-model="form.name" data-test="pipeline-form-name" />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("ux.rules.pipelines.fieldSlug") }}</span>
          <ElInput
            v-model="form.slug"
            data-test="pipeline-form-slug"
            @input="slugTouched = true"
          />
          <span v-if="form.slug && !slugTouched" class="sl-field__hint">
            {{ t("ux.rules.swimlane.slugAutoHint") }}
          </span>
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("ux.rules.pipelines.fieldDescription") }}</span>
          <ElInput v-model="form.description" type="textarea" :rows="2" />
        </label>
        <p v-if="createError" class="sl-form-error" role="alert">{{ createError }}</p>
      </div>
      <template #footer>
        <ElButton @click="createVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="creating"
          data-test="pipeline-create-submit"
          @click="submitCreate"
        >
          {{ t("common.confirm") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.pipeline-templates-grid {
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
}

.pipeline-template-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
  padding: 14px 16px;
  border-radius: var(--radius-md);
}

.pipeline-template-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  gap: 8px;
}

.pipeline-template-stages {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.pipeline-stage-pill {
  font-size: 11px;
  padding: 2px 6px;
  border-radius: var(--radius-sm);
  background: var(--surface-canvas);
  color: var(--text-secondary);
}

.pipeline-stage-pill--parallel {
  background: var(--accent-soft);
  color: var(--accent-on-tint);
}
</style>
