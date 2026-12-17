<script setup lang="ts">
import { ElMessage } from "element-plus";
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink } from "vue-router";
import {
  casesApi,
  platformApi,
  type WorkbenchDiagnosis,
  type WorkbenchEngineItem,
} from "../api/client";
import { useProjectStore } from "../stores/project";
import DiffPanel from "../ui-kit/DiffPanel.vue";
import MetricTile from "../ui-kit/MetricTile.vue";
import PageHeader from "../ui-kit/PageHeader.vue";
import StatusBadge from "../ui-kit/StatusBadge.vue";
import { formatTime } from "../utils/format";

const { t } = useI18n();
const projectStore = useProjectStore();

const query = ref("");
const env = ref<"primary" | "staging">("primary");
const running = ref(false);
const errorText = ref("");
const diagnosis = ref<WorkbenchDiagnosis | null>(null);
const archiving = ref(false);

function formatSerp(items: WorkbenchEngineItem[] | undefined): string {
  if (!items || items.length === 0) return "—";
  return items
    .map((item) => `${item.rank}. ${item.title || item.item_id} (${item.item_id})`)
    .join("\n");
}

const beforeText = computed(() => formatSerp(diagnosis.value?.engine.before_items));
const afterText = computed(() => formatSerp(diagnosis.value?.engine.after_items));
const sandboxLink = computed(() => ({
  path: "/rules/sandbox",
  query: { query: diagnosis.value?.query ?? query.value },
}));

async function runDiagnosis() {
  errorText.value = "";
  if (!query.value.trim()) {
    errorText.value = t("workbench.queryRequired");
    return;
  }
  running.value = true;
  try {
    diagnosis.value = await platformApi.workbenchQuery(query.value.trim(), {
      ...(projectStore.activeProjectId
        ? { project_id: projectStore.activeProjectId }
        : {}),
      env: env.value,
    });
  } catch {
    errorText.value = t("workbench.runFailed");
  } finally {
    running.value = false;
  }
}

async function archiveAsBadcase() {
  const current = diagnosis.value;
  if (!current) return;
  archiving.value = true;
  try {
    await casesApi.ingestBadcases({
      project_id: current.project_id,
      items: [
        {
          query: current.query,
          source: "manual",
          signal_type: "low_relevance",
          snapshot_items: current.engine.after_items,
        },
      ],
    });
    ElMessage.success(t("workbench.archiveSucceeded"));
  } catch {
    ElMessage.error(t("workbench.archiveFailed"));
  } finally {
    archiving.value = false;
  }
}

onMounted(() => {
  if (!projectStore.loaded) void projectStore.load();
});
</script>

<template>
  <div class="sl-stack" data-test="workbench-page">
    <PageHeader
      :eyebrow="t('workbench.eyebrow')"
      :title="t('workbench.title')"
      :subtitle="t('workbench.subtitle')"
    />

    <section class="sl-card sl-stack">
      <div class="sl-form-grid">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("workbench.queryLabel") }}</span>
          <input
            v-model="query"
            class="sl-input"
            :placeholder="t('workbench.queryPlaceholder')"
            data-test="workbench-query"
            @keyup.enter="runDiagnosis"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("workbench.envLabel") }}</span>
          <select v-model="env" class="sl-select" data-test="workbench-env">
            <option value="primary">{{ t("workbench.envPrimary") }}</option>
            <option value="staging">{{ t("workbench.envStaging") }}</option>
          </select>
        </label>
      </div>
      <div class="sl-inline">
        <button
          type="button"
          class="sl-button sl-button--primary"
          :disabled="running"
          data-test="workbench-run"
          @click="runDiagnosis"
        >
          {{ running ? t("workbench.running") : t("workbench.runAction") }}
        </button>
      </div>
      <p v-if="errorText" class="sl-form-error" role="alert" data-test="workbench-error">
        {{ errorText }}
      </p>
    </section>

    <template v-if="diagnosis">
      <section class="sl-card sl-stack" data-test="workbench-engine">
        <div class="sl-inline" style="justify-content: space-between; align-items: center; flex-wrap: wrap">
          <h2 class="sl-card__title">{{ t("workbench.engineTitle") }}</h2>
          <div class="sl-inline" style="flex-wrap: wrap">
            <StatusBadge
              v-if="diagnosis.engine.connector"
              :label="`${diagnosis.engine.connector.name} · ${diagnosis.engine.connector.type}`"
              tone="info"
            />
            <StatusBadge v-else :label="t('workbench.noConnector')" tone="warning" />
            <StatusBadge
              :label="diagnosis.engine.blocklist_blocked ? t('workbench.blocklistBlocked') : t('workbench.blocklistClear')"
              :tone="diagnosis.engine.blocklist_blocked ? 'danger' : 'success'"
            />
          </div>
        </div>

        <div v-if="diagnosis.engine.error" class="sl-card sl-stack" data-test="workbench-engine-error">
          <span class="sl-form-error">{{ diagnosis.engine.error }}</span>
        </div>

        <div class="sl-grid" style="grid-template-columns: repeat(3, minmax(0, 1fr))">
          <MetricTile
            :label="t('workbench.rulesetVersion')"
            :value="diagnosis.engine.ruleset_version ?? '—'"
          />
          <MetricTile
            :label="t('workbench.blocklistVersion')"
            :value="diagnosis.engine.blocklist_version ?? '—'"
          />
          <MetricTile
            :label="t('workbench.matchedRules')"
            :value="diagnosis.engine.matched_rules.length"
          />
        </div>

        <div class="sl-stack" data-test="workbench-effective-query">
          <span class="sl-field__label">{{ t("workbench.effectiveQuery") }}</span>
          <span>{{ diagnosis.engine.effective_query }}</span>
          <div v-if="diagnosis.engine.expanded_queries.length > 0" class="sl-inline" style="flex-wrap: wrap">
            <span class="sl-field__label">{{ t("workbench.expandedQueries") }}:</span>
            <StatusBadge
              v-for="term in diagnosis.engine.expanded_queries"
              :key="term"
              :label="term"
              tone="accent"
            />
          </div>
        </div>

        <div class="sl-stack" data-test="workbench-matched-rules">
          <span class="sl-field__label">{{ t("workbench.matchedRules") }}</span>
          <div v-if="diagnosis.engine.matched_rules.length > 0" class="sl-inline" style="flex-wrap: wrap">
            <StatusBadge
              v-for="rule in diagnosis.engine.matched_rules"
              :key="rule.id"
              :label="`${rule.type} · ${rule.match_mode} · ${rule.match_pattern}`"
              tone="accent"
            />
          </div>
          <span v-else class="sl-field__hint">{{ t("workbench.noMatchedRules") }}</span>
        </div>

        <DiffPanel
          :title="t('workbench.diffTitle')"
          :before-label="t('workbench.beforeSerp')"
          :after-label="t('workbench.afterSerp')"
          :before="beforeText"
          :after="afterText"
        />

        <div class="sl-inline" style="flex-wrap: wrap">
          <button
            type="button"
            class="sl-button sl-button--primary"
            :disabled="archiving"
            data-test="workbench-archive-badcase"
            @click="archiveAsBadcase"
          >
            {{ archiving ? t("workbench.archiving") : t("workbench.archiveBadcase") }}
          </button>
          <RouterLink
            class="sl-button sl-button--secondary"
            :to="sandboxLink"
            data-test="workbench-go-sandbox"
          >
            {{ t("workbench.goSandbox") }}
          </RouterLink>
        </div>
      </section>

      <div class="sl-grid" style="grid-template-columns: repeat(3, minmax(0, 1fr))">
        <section class="sl-card sl-stack" data-test="workbench-cases">
          <h2 class="sl-card__title">{{ t("workbench.casesTitle") }}</h2>
          <template v-if="diagnosis.cases.enabled && diagnosis.cases.items.length > 0">
            <div
              v-for="item in diagnosis.cases.items"
              :key="item.id"
              class="sl-stack"
              data-test="workbench-case-item"
            >
              <div class="sl-inline" style="justify-content: space-between">
                <strong>{{ item.query }}</strong>
                <StatusBadge :label="item.status ?? 'new'" tone="warning" />
              </div>
              <span class="sl-field__hint">
                {{ item.cluster_id ? `Cluster: ${item.cluster_id}` : t("workbench.noCases") }}
                · PV {{ item.affected_pv ?? 0 }}
              </span>
            </div>
          </template>
          <span v-else class="sl-field__hint">{{ t("workbench.noCases") }}</span>
        </section>

        <section class="sl-card sl-stack" data-test="workbench-experiments">
          <h2 class="sl-card__title">{{ t("workbench.experimentsTitle") }}</h2>
          <template v-if="diagnosis.experiments.enabled && diagnosis.experiments.items.length > 0">
            <div
              v-for="item in diagnosis.experiments.items"
              :key="item.id"
              class="sl-stack"
              data-test="workbench-experiment-item"
            >
              <div class="sl-inline" style="justify-content: space-between">
                <strong>{{ item.name }}</strong>
                <StatusBadge :label="item.status" tone="success" />
              </div>
              <span class="sl-field__hint">
                {{ item.variants?.map((variant) => variant.variant_key).join(" / ") || "—" }}
              </span>
            </div>
          </template>
          <span v-else class="sl-field__hint">{{ t("workbench.noExperiments") }}</span>
        </section>

        <section class="sl-card sl-stack" data-test="workbench-eval">
          <h2 class="sl-card__title">{{ t("workbench.evalTitle") }}</h2>
          <template v-if="diagnosis.eval.enabled && diagnosis.eval.judgments.length > 0">
            <div
              v-for="judgment in diagnosis.eval.judgments"
              :key="judgment.id"
              class="sl-stack"
              data-test="workbench-eval-judgment"
            >
              <div class="sl-inline" style="justify-content: space-between">
                <strong>{{ judgment.source }} · {{ judgment.grade }}</strong>
                <span class="sl-field__hint">{{ formatTime(judgment.created_at) }}</span>
              </div>
              <span class="sl-field__hint">{{ judgment.reason ?? "—" }}</span>
            </div>
          </template>
          <span v-else class="sl-field__hint">{{ t("workbench.noEval") }}</span>
        </section>
      </div>
    </template>
  </div>
</template>
