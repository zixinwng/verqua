<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  rulesApi,
  type PipelineCatalogResponse,
  type PipelineStageDefinition,
  type RuleItem,
  type RuleSet,
  type RuleType,
} from "../../api/client";
import { useAsyncData } from "../../composables/useAsyncData";
import { useProjectStore } from "../../stores/project";
import ErrorState from "../../ui-kit/ErrorState.vue";
import PageHeader from "../../ui-kit/PageHeader.vue";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";

const { t } = useI18n();
const projectStore = useProjectStore();

const EMPTY_CATALOG: PipelineCatalogResponse = {
  source: "builtin",
  default_profile: "",
  profiles: [],
  stage_kinds: [],
  hooks: [],
  rule_hook_for_type: {} as Record<RuleType, string>,
  provider_slots: [],
  config_source: "gateway_yaml",
};

const catalogState = useAsyncData(() => rulesApi.getPipelineCatalog(), EMPTY_CATALOG);
const rulesetsState = useAsyncData(
  () =>
    rulesApi.listRulesets(
      projectStore.activeProjectId ? { project_id: projectStore.activeProjectId } : {},
    ),
  [] as RuleSet[],
);

const activeRuleset = ref<RuleSet | null>(null);
const rules = ref<RuleItem[]>([]);
const rulesLoading = ref(false);
const rulesError = ref("");

const catalog = computed(() => catalogState.data.value);
const profile = computed(() => catalog.value.profiles[0] ?? null);
const hookMap = computed<Record<string, string>>(
  () => catalog.value.rule_hook_for_type as Record<string, string>,
);

function hookForType(type: string): string {
  return hookMap.value[type] ?? (type === "filter" ? "post_recall" : "");
}

function ruleCountForHook(hook: string): number {
  return rules.value.filter((rule) => hookForType(rule.type) === hook).length;
}

async function loadRules(ruleset: RuleSet | null) {
  activeRuleset.value = ruleset;
  rules.value = [];
  rulesError.value = "";
  if (!ruleset) return;
  rulesLoading.value = true;
  try {
    rules.value = await rulesApi.listRules(ruleset.id);
  } catch {
    rulesError.value = t("rules.pipeline.rulesLoadFailed");
  } finally {
    rulesLoading.value = false;
  }
}

async function loadAll() {
  await Promise.all([catalogState.run(), rulesetsState.run()]);
  const sets = rulesetsState.data.value;
  const target = sets.find((entry) => entry.active_ruleset_version) ?? sets[0] ?? null;
  await loadRules(target);
}

watch(
  () => projectStore.activeProjectId,
  () => {
    void loadAll();
  },
);

function kindLabel(kind: string): string {
  const key = `rules.pipeline.kinds.${kind}`;
  const translated = t(key);
  return translated === key ? kind : translated;
}

function kindTone(kind: string): StatusTone {
  if (kind === "recall") return "info";
  if (kind === "rank" || kind === "rerank") return "accent";
  if (kind === "ad_mix") return "warning";
  return "neutral";
}

function hookLabel(hook: string): string {
  if (!hook) return "—";
  const key = `rules.hooks.${hook}`;
  const translated = t(key);
  return translated === key ? hook : translated;
}

function ruleTypeLabel(type: string): string {
  const key = `rules.ruleTypes.${type}`;
  const translated = t(key);
  return translated === key ? type : translated;
}

function providerLabel(name: string): string {
  const key = `rules.pipeline.providers.${name}`;
  const translated = t(key);
  return translated === key ? name : translated;
}

function failurePolicy(stage: PipelineStageDefinition): "required" | "fail_open" {
  if (stage.failure_policy) return stage.failure_policy;
  return stage.kind === "recall" || stage.kind === "rule_hook" ? "required" : "fail_open";
}

function failureLabel(stage: PipelineStageDefinition): string {
  return failurePolicy(stage) === "required"
    ? t("rules.pipeline.failureRequired")
    : t("rules.pipeline.failureFailOpen");
}

function stageHookTypes(stage: PipelineStageDefinition): string[] {
  if (!stage.hook) return [];
  return catalog.value.hooks.find((entry) => entry.hook === stage.hook)?.rule_types ?? [];
}

function tunableEntries(stage: PipelineStageDefinition): Array<[string, string]> {
  return Object.entries(stage.tunables ?? {}).map(([key, spec]) => [
    key,
    String(spec.default),
  ]);
}

onMounted(loadAll);
</script>

<template>
  <div class="sl-stack" data-test="rules-pipeline-page">
    <PageHeader
      :eyebrow="t('rules.pipeline.eyebrow')"
      :title="t('rules.pipeline.title')"
      :subtitle="t('rules.pipeline.subtitle')"
    >
      <template #actions>
        <StatusBadge :label="t('rules.pipeline.readOnly')" tone="info" />
      </template>
    </PageHeader>

    <ErrorState
      v-if="catalogState.error.value"
      :title="t('common.loadingFailed')"
      :description="t('rules.pipeline.loadFailed')"
      :retry-label="t('common.retry')"
      @retry="loadAll"
    />
    <template v-else>
      <section class="sl-card sl-stack" data-test="pipeline-summary">
        <div class="sl-grid" style="grid-template-columns: repeat(4, minmax(0, 1fr))">
          <div class="sl-field">
            <span class="sl-field__label">{{ t("rules.pipeline.summaryProfile") }}</span>
            <span data-test="pipeline-summary-profile">{{ profile?.pipeline_id ?? "—" }}</span>
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("rules.pipeline.summaryVersion") }}</span>
            <span data-test="pipeline-summary-version">{{ profile?.pipeline_version ?? "—" }}</span>
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("rules.pipeline.summaryStages") }}</span>
            <span>{{ profile?.stages.length ?? 0 }}</span>
          </div>
          <div class="sl-field">
            <span class="sl-field__label">{{ t("rules.pipeline.summaryActiveRuleset") }}</span>
            <span data-test="pipeline-summary-ruleset">
              {{ activeRuleset?.name ?? t("rules.pipeline.noRuleset") }}
            </span>
          </div>
        </div>
        <p class="sl-card__description">{{ t("rules.pipeline.sourceHint") }}</p>
      </section>

      <section class="sl-card sl-stack" data-test="pipeline-topology">
        <h2 class="sl-card__title">{{ t("rules.pipeline.topologyTitle") }}</h2>
        <p v-if="!profile || profile.stages.length === 0" class="sl-card__description">
          {{ t("rules.pipeline.topologyEmpty") }}
        </p>
        <div
          v-for="(stage, index) in profile?.stages ?? []"
          :key="stage.stage_id"
          class="sl-card sl-stack"
          style="gap: 6px"
          :data-test="`pipeline-stage-${stage.stage_id}`"
        >
          <div class="sl-inline" style="flex-wrap: wrap">
            <StatusBadge :label="String(index + 1)" tone="info" />
            <strong>{{ stage.stage_id }}</strong>
            <StatusBadge :label="kindLabel(stage.kind)" :tone="kindTone(stage.kind)" />
            <span v-if="stage.provider" class="sl-field__hint">
              {{ t("rules.pipeline.stageProvider") }}: {{ providerLabel(stage.provider) }}
            </span>
            <span v-if="stage.hook" class="sl-field__hint">
              {{ t("rules.pipeline.stageHook") }}: {{ hookLabel(stage.hook) }}
            </span>
          </div>
          <div class="sl-inline" style="flex-wrap: wrap; gap: 8px">
            <StatusBadge
              :label="failureLabel(stage)"
              :tone="failurePolicy(stage) === 'required' ? 'danger' : 'warning'"
            />
            <span v-if="stage.timeout_ms" class="sl-field__hint">
              {{ t("rules.pipeline.stageTimeout", { ms: stage.timeout_ms }) }}
            </span>
            <span v-if="stage.max_candidates" class="sl-field__hint">
              {{ t("rules.pipeline.stageMaxCandidates", { count: stage.max_candidates }) }}
            </span>
          </div>
          <div v-if="stage.hook" class="sl-inline" style="flex-wrap: wrap; gap: 6px">
            <span class="sl-field__hint">{{ t("rules.pipeline.stageRuleTypes") }}:</span>
            <StatusBadge
              v-for="type in stageHookTypes(stage)"
              :key="type"
              :label="ruleTypeLabel(type)"
              tone="info"
            />
          </div>
          <div v-if="tunableEntries(stage).length > 0" class="sl-inline" style="flex-wrap: wrap; gap: 6px">
            <span class="sl-field__hint">{{ t("rules.pipeline.tunablesTitle") }}:</span>
            <code v-for="[key, value] in tunableEntries(stage)" :key="key" style="font-size: 11.5px">
              {{ key }}={{ value }}
            </code>
          </div>
        </div>
      </section>

      <section class="sl-card sl-stack" data-test="pipeline-hooks">
        <h2 class="sl-card__title">{{ t("rules.pipeline.hooksTitle") }}</h2>
        <p class="sl-card__description">{{ t("rules.pipeline.hooksHint") }}</p>
        <p v-if="rulesError" class="sl-form-error" role="alert">{{ rulesError }}</p>
        <table class="sl-table" :aria-busy="rulesLoading ? 'true' : undefined">
          <thead>
            <tr>
              <th>{{ t("rules.pipeline.hook") }}</th>
              <th>{{ t("rules.pipeline.hookRuleTypes") }}</th>
              <th>{{ t("rules.pipeline.hookRuleCount") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="entry in catalog.hooks"
              :key="entry.hook"
              :data-test="`pipeline-hook-${entry.hook}`"
            >
              <td>{{ hookLabel(entry.hook) }}</td>
              <td>
                <div class="sl-inline" style="flex-wrap: wrap; gap: 4px">
                  <StatusBadge
                    v-for="type in entry.rule_types"
                    :key="type"
                    :label="ruleTypeLabel(type)"
                    tone="info"
                  />
                </div>
              </td>
              <td data-test="pipeline-hook-count">{{ ruleCountForHook(entry.hook) }}</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section class="sl-card sl-stack" data-test="pipeline-providers">
        <h2 class="sl-card__title">{{ t("rules.pipeline.providerTitle") }}</h2>
        <p class="sl-card__description">{{ t("rules.pipeline.providerHint") }}</p>
        <div class="sl-grid" style="grid-template-columns: repeat(2, minmax(0, 1fr))">
          <div
            v-for="slot in catalog.provider_slots"
            :key="slot.kind"
            class="sl-card sl-stack"
            style="gap: 6px"
            :data-test="`pipeline-provider-${slot.kind}`"
          >
            <div class="sl-inline">
              <strong>{{ kindLabel(slot.kind) }}</strong>
              <span class="sl-field__hint">{{ slot.kind }}</span>
            </div>
            <div class="sl-inline" style="flex-wrap: wrap; gap: 6px">
              <span class="sl-field__hint">{{ t("rules.pipeline.providerBuiltin") }}:</span>
              <StatusBadge
                v-for="name in slot.builtin"
                :key="`builtin-${name}`"
                :label="providerLabel(name)"
                tone="success"
              />
              <span v-if="slot.builtin.length === 0" class="sl-field__hint">—</span>
            </div>
            <div class="sl-inline" style="flex-wrap: wrap; gap: 6px">
              <span class="sl-field__hint">{{ t("rules.pipeline.providerExternal") }}:</span>
              <StatusBadge
                v-for="name in slot.external"
                :key="`external-${name}`"
                :label="providerLabel(name)"
                tone="accent"
              />
              <span v-if="slot.external.length === 0" class="sl-field__hint">—</span>
            </div>
          </div>
        </div>
        <p class="sl-card__description" data-test="pipeline-config-note">
          {{ t("rules.pipeline.configNoteBody") }}
        </p>
      </section>
    </template>
  </div>
</template>
