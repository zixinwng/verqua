<script setup lang="ts">
import {
  ElButton,
  ElDialog,
  ElInput,
  ElMessage,
  ElTable,
  ElTableColumn,
} from "element-plus";
import { onMounted, reactive, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { rulesApi, type RuleSet } from "../../api/client";
import { useProjectStore } from "../../stores/project";
import { useAsyncData } from "../../composables/useAsyncData";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import { formatTime } from "../../utils/format";

const { t } = useI18n();
const router = useRouter();
const projectStore = useProjectStore();

const state = useAsyncData(
  () =>
    rulesApi.listRulesets(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    ),
  [] as RuleSet[],
);

watch(
  () => projectStore.activeProjectId,
  () => {
    void state.run();
  },
);

const CREATE_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;

const createVisible = ref(false);
const creating = ref(false);
const createError = ref("");
const createForm = reactive({ name: "", slug: "" });

function openCreate() {
  createForm.name = "";
  createForm.slug = "";
  createError.value = "";
  createVisible.value = true;
}

async function submitCreate() {
  createError.value = "";
  const name = createForm.name.trim();
  const slug = createForm.slug.trim().toLowerCase();
  if (!name) {
    createError.value = t("rules.rulesets.nameRequired");
    return;
  }
  if (slug && !CREATE_SLUG_PATTERN.test(slug)) {
    createError.value = t("rules.rulesets.slugInvalid");
    return;
  }
  creating.value = true;
  try {
    const created = await rulesApi.createRuleset({
      ...(projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {}),
      name,
      ...(slug ? { slug } : {}),
    });
    ElMessage.success(t("rules.rulesets.createSucceeded"));
    createVisible.value = false;
    await state.run();
    if (created?.id) {
      await router.push(`/rules/rulesets/${created.id}`);
    }
  } catch {
    createError.value = t("rules.rulesets.createFailed");
  } finally {
    creating.value = false;
  }
}

function openDetail(row: RuleSet) {
  void router.push(`/rules/rulesets/${row.id}`);
}

onMounted(state.run);
</script>

<template>
  <div class="sl-stack" data-test="rules-rulesets-page">
    <PageHeader
      :eyebrow="t('rules.rulesets.eyebrow')"
      :title="t('rules.rulesets.title')"
      :subtitle="t('rules.rulesets.subtitle')"
    >
      <template #actions>
        <ElButton data-test="rulesets-view-pipeline" @click="router.push('/rules/pipeline')">
          {{ t("rules.rulesets.viewPipeline") }}
        </ElButton>
        <ElButton type="primary" data-test="ruleset-create-button" @click="openCreate">
          {{ t("rules.rulesets.createAction") }}
        </ElButton>
      </template>
    </PageHeader>

    <ErrorState
      v-if="state.error.value"
      :title="t('common.loadingFailed')"
      :description="t('rules.rulesets.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="state.run"
    />
    <ElTable
      v-else
      :data="state.data.value"
      v-loading="state.loading.value"
      :empty-text="t('common.empty')"
      row-key="id"
      style="width: 100%"
      data-test="rules-rulesets-table"
    >
      <ElTableColumn :label="t('rules.rulesets.colName')" prop="name" min-width="180">
        <template #default="{ row }">
          <ElButton link @click="openDetail(row as RuleSet)">{{ row.name }}</ElButton>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('rules.rulesets.colSlug')" width="150">
        <template #default="{ row }">
          <span class="sl-mono">{{ row.slug }}</span>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('rules.rulesets.colActiveVersion')" width="190">
        <template #default="{ row }">
          <span class="sl-mono">{{ row.active_ruleset_version ?? "—" }}</span>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('rules.rulesets.colRuleCount')" width="90">
        <template #default="{ row }">{{ row.rule_count ?? 0 }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('rules.ia.boundPipelinesCol')" min-width="200">
        <template #default="{ row }">
          <div
            v-if="(row.referencing_pipelines ?? []).length > 0"
            class="sl-inline sl-wrap"
          >
            <ElButton
              v-for="pl in row.referencing_pipelines"
              :key="pl.profile_id"
              size="small"
              link
              @click="router.push(`/rules/pipelines/${pl.profile_id}`)"
            >
              {{ pl.name }} ({{ pl.slug }})
            </ElButton>
          </div>
          <span v-else class="sl-field__hint">—</span>
        </template>
      </ElTableColumn>
      <ElTableColumn :label="t('rules.rulesets.colCreatedAt')" width="170">
        <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
      </ElTableColumn>
      <ElTableColumn :label="t('rules.rulesets.colActions')" width="130">
        <template #default="{ row }">
          <ElButton
            size="small"
            :data-test="`ruleset-detail-${row.id}`"
            @click="openDetail(row as RuleSet)"
          >
            {{ t("rules.rulesets.openDetail") }}
          </ElButton>
        </template>
      </ElTableColumn>
      <template #empty>
        <EmptyState
          :title="t('rules.rulesets.empty')"
          :description="t('rules.rulesets.emptyHint')"
        />
      </template>
    </ElTable>

    <ElDialog
      v-model="createVisible"
      :title="t('rules.rulesets.createTitle')"
      width="520px"
      :close-on-click-modal="false"
      data-test="ruleset-create-dialog"
    >
      <div class="sl-stack">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rules.rulesets.formName") }}</span>
          <ElInput
            v-model="createForm.name"
            :placeholder="t('rules.rulesets.formNamePlaceholder')"
            data-test="ruleset-name-input"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rules.rulesets.formSlug") }}</span>
          <ElInput
            v-model="createForm.slug"
            :placeholder="t('rules.rulesets.formSlugPlaceholder')"
            data-test="ruleset-slug-input"
          />
        </label>
        <p v-if="createError" class="sl-form-error" role="alert" data-test="ruleset-create-error">
          {{ createError }}
        </p>
      </div>
      <template #footer>
        <ElButton @click="createVisible = false">{{ t("common.cancel") }}</ElButton>
        <ElButton
          type="primary"
          :loading="creating"
          data-test="ruleset-create-submit"
          @click="submitCreate"
        >
          {{ creating ? t("common.creating") : t("rules.rulesets.createAction") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.sl-mono {
  font-family: var(--font-mono);
  font-size: 12px;
}

.sl-wrap {
  flex-wrap: wrap;
  gap: 6px;
}
</style>
