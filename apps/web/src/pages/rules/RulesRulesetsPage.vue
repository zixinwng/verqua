<script setup lang="ts">
import {
  ElButton,
  ElDatePicker,
  ElDialog,
  ElInput,
  ElMessage,
  ElSwitch,
  ElTabPane,
  ElTable,
  ElTableColumn,
  ElTabs,
} from "element-plus";
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { rulesApi, type RuleSet } from "../../api/client";
import { useProjectStore } from "../../stores/project";
import { useAsyncData } from "../../composables/useAsyncData";
import EmptyState from "../../ui-kit/EmptyState.vue";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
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

const activeOverlayTab = ref<"active" | "absorbed" | "archived">("active");

const mainRuleset = computed(
  () => state.data.value.find((rs) => rs.kind === "main") ?? null,
);
const overlayRulesets = computed(() =>
  state.data.value.filter((rs) => (rs.kind ?? "overlay") !== "main"),
);
const activeOverlays = computed(() =>
  overlayRulesets.value.filter((rs) => (rs.lifecycle_status ?? "active") === "active"),
);
const absorbedOverlays = computed(() =>
  overlayRulesets.value.filter((rs) => rs.lifecycle_status === "absorbed"),
);
const archivedOverlays = computed(() =>
  overlayRulesets.value.filter((rs) => rs.lifecycle_status === "archived"),
);

const visibleOverlays = computed(() => {
  if (activeOverlayTab.value === "absorbed") return absorbedOverlays.value;
  if (activeOverlayTab.value === "archived") return archivedOverlays.value;
  return activeOverlays.value;
});

const CREATE_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;

const createVisible = ref(false);
const createKind = ref<"main" | "overlay">("overlay");
const creating = ref(false);
const createError = ref("");
const createForm = reactive({
  name: "",
  slug: "",
  isEphemeral: false,
  expiresAt: null as string | null,
});

function openCreate(kind: "main" | "overlay" = "overlay") {
  createKind.value = kind;
  createForm.name = kind === "main" ? t("ux.rules.rulesets.mainBadge") : "";
  createForm.slug = kind === "main" ? "main" : "";
  createForm.isEphemeral = false;
  createForm.expiresAt = null;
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
      kind: createKind.value,
      ...(createKind.value === "overlay"
        ? {
            is_ephemeral: createForm.isEphemeral,
            expires_at: createForm.isEphemeral && createForm.expiresAt ? createForm.expiresAt : null,
          }
        : {}),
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
      :eyebrow="t('nav.top.governance')"
      :title="t('rules.rulesets.title')"
      :subtitle="t('rules.rulesets.subtitle')"
    >
      <template #actions>
        <ElButton data-test="rulesets-view-overview" @click="router.push('/rules/overview')">
          {{ t("ux.rules.nav.overview") }}
        </ElButton>
        <ElButton type="primary" data-test="ruleset-create-button" @click="openCreate('overlay')">
          {{ t("ux.rules.rulesets.createOverlayAction") }}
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

    <template v-else>
      <!-- Pinned Unique Main Ruleset Hero Card -->
      <section class="sl-card sl-stack" data-test="rulesets-main-card">
        <div class="rulesets-main-head">
          <div class="sl-stack" style="gap: 4px">
            <div class="sl-inline sl-wrap">
              <h2 class="sl-card__title">{{ mainRuleset?.name ?? t("ux.rules.rulesets.mainHeroTitle") }}</h2>
              <StatusBadge :label="t('ux.rules.rulesets.mainBadge')" tone="accent" />
            </div>
            <p class="sl-field__hint">{{ t("ux.rules.rulesets.mainHeroDesc") }}</p>
          </div>
          <div v-if="mainRuleset" class="sl-inline sl-wrap">
            <ElButton data-test="ruleset-main-history" @click="router.push(`/rules/rulesets/${mainRuleset.id}?tab=history`)">
              {{ t("ux.rules.rulesets.mainHistoryAction") }}
            </ElButton>
            <ElButton type="primary" data-test="ruleset-main-edit" @click="openDetail(mainRuleset)">
              {{ t("ux.rules.rulesets.mainEditAction") }}
            </ElButton>
          </div>
          <ElButton
            v-else
            type="primary"
            data-test="ruleset-create-main"
            @click="openCreate('main')"
          >
            {{ t("ux.rules.rulesets.createMainAction") }}
          </ElButton>
        </div>

        <div v-if="mainRuleset" class="sl-inline sl-wrap rulesets-main-meta">
          <span class="sl-mono" data-test="ruleset-main-active-version">
            {{ mainRuleset.active_ruleset_version ?? "—" }}
          </span>
          <span class="sl-field__hint">
            {{ t("ux.rules.overview.activeRuleCount", { count: mainRuleset.rule_count ?? 0 }) }}
          </span>
          <span class="sl-field__hint">{{ formatTime(mainRuleset.updated_at) }}</span>
        </div>
        <p v-else class="sl-field__hint">{{ t("ux.rules.rulesets.mainMissing") }}</p>
      </section>

      <!-- Overlay Rulesets List with Lifecycle Tabs -->
      <section class="sl-card sl-stack" data-test="rulesets-overlays-section">
        <div class="rulesets-main-head">
          <h2 class="sl-card__title">{{ t("ux.rules.rulesets.overlaysTitle") }}</h2>
        </div>

        <ElTabs v-model="activeOverlayTab" data-test="rulesets-overlay-tabs">
          <ElTabPane
            :label="t('ux.rules.rulesets.tabActive', { count: activeOverlays.length })"
            name="active"
          />
          <ElTabPane
            :label="t('ux.rules.rulesets.tabAbsorbed', { count: absorbedOverlays.length })"
            name="absorbed"
          />
          <ElTabPane
            :label="t('ux.rules.rulesets.tabArchived', { count: archivedOverlays.length })"
            name="archived"
          />
        </ElTabs>

        <EmptyState
          v-if="visibleOverlays.length === 0"
          :title="t('common.empty')"
          description=""
        />
        <ElTable
          v-else
          :data="visibleOverlays"
          v-loading="state.loading.value"
          row-key="id"
          style="width: 100%"
          data-test="rules-rulesets-table"
        >
          <ElTableColumn :label="t('rules.rulesets.colName')" prop="name" min-width="200">
            <template #default="{ row }">
              <div class="sl-inline sl-wrap">
                <ElButton link @click="openDetail(row as RuleSet)">{{ row.name }}</ElButton>
                <StatusBadge
                  v-if="row.is_ephemeral"
                  :label="t('ux.rules.rulesets.ephemeralBadge')"
                  tone="warning"
                />
              </div>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.rulesets.colSlug')" width="150">
            <template #default="{ row }">
              <span class="sl-mono">{{ row.slug }}</span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.rules.rulesets.colBaseMain')" width="190">
            <template #default="{ row }">
              <span class="sl-mono">{{ row.base_main_version ?? "—" }}</span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('rules.rulesets.colRuleCount')" width="90">
            <template #default="{ row }">{{ row.rule_count ?? 0 }}</template>
          </ElTableColumn>
          <ElTableColumn
            v-if="activeOverlayTab === 'absorbed'"
            :label="t('ux.rules.rulesets.colAbsorbedInto')"
            width="200"
          >
            <template #default="{ row }">
              <span class="sl-mono">{{ row.absorbed_into_version ?? "—" }}</span>
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('ux.rules.rulesets.colLifecycle')" width="140">
            <template #default="{ row }">
              <StatusBadge
                :label="
                  row.lifecycle_status === 'absorbed'
                    ? t('ux.rules.rulesets.statusAbsorbed')
                    : row.lifecycle_status === 'archived'
                      ? t('ux.rules.rulesets.statusArchived')
                      : t('ux.rules.rulesets.statusActive')
                "
                :tone="
                  row.lifecycle_status === 'absorbed'
                    ? 'success'
                    : row.lifecycle_status === 'archived'
                      ? 'neutral'
                      : 'info'
                "
              />
            </template>
          </ElTableColumn>
          <ElTableColumn :label="t('common.actions')" width="120" fixed="right">
            <template #default="{ row }">
              <ElButton
                size="small"
                link
                :data-test="`ruleset-detail-${row.id}`"
                @click="openDetail(row as RuleSet)"
              >
                {{ t("common.detail") }}
              </ElButton>
            </template>
          </ElTableColumn>
        </ElTable>
      </section>
    </template>

    <ElDialog
      v-model="createVisible"
      :title="
        createKind === 'main'
          ? t('ux.rules.rulesets.createMainAction')
          : t('ux.rules.rulesets.createOverlayAction')
      "
      width="500px"
      align-center
      data-test="ruleset-create-dialog"
    >
      <div class="sl-stack">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rules.rulesets.colName") }}</span>
          <ElInput v-model="createForm.name" data-test="ruleset-name-input" />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("rules.rulesets.colSlug") }}</span>
          <ElInput
            v-model="createForm.slug"
            :disabled="createKind === 'main'"
            data-test="ruleset-slug-input"
          />
        </label>
        <template v-if="createKind === 'overlay'">
          <div class="sl-inline rulesets-ephemeral-row">
            <div>
              <div class="sl-field__label">{{ t("ux.rules.rulesets.fieldIsEphemeral") }}</div>
              <p class="sl-field__hint">{{ t("ux.rules.rulesets.fieldIsEphemeralHint") }}</p>
            </div>
            <ElSwitch v-model="createForm.isEphemeral" data-test="ruleset-ephemeral-switch" />
          </div>
          <label v-if="createForm.isEphemeral" class="sl-field">
            <span class="sl-field__label">{{ t("ux.rules.rulesets.fieldExpiresAt") }}</span>
            <ElDatePicker
              v-model="createForm.expiresAt"
              type="datetime"
              value-format="YYYY-MM-DDTHH:mm:ss.SSSZ"
              style="width: 100%"
              data-test="ruleset-expires-input"
            />
          </label>
        </template>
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
          {{ t("common.confirm") }}
        </ElButton>
      </template>
    </ElDialog>
  </div>
</template>

<style scoped>
.rulesets-main-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.rulesets-main-meta {
  gap: 16px;
}

.rulesets-ephemeral-row {
  justify-content: space-between;
  gap: 12px;
}
</style>
