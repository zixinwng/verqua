<script setup lang="ts">
import { ElMessage } from "element-plus";
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { RouterLink } from "vue-router";
import {
  archiveWorkbenchBadcase,
  generateWorkbenchRuleSuggestion,
  runWorkbenchAiDiagnosis,
  type WorkbenchAiDiagnosisResult,
  type WorkbenchDiagnosis,
  type WorkbenchDiagnosisParams,
} from "../../api/ux/workbench";
import type { RuleSuggestion } from "../../api/types";
import { canAccessAdmin } from "../../navigation";
import { useAuthStore } from "../../stores/auth";
import { useProjectStore } from "../../stores/project";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import { formatRulePayload } from "../../utils/ruleFormat";
import {
  workbenchInclinationToRuleCategory,
  workbenchRuleTypeLabel,
} from "../../utils/workbenchRules";

const props = defineProps<{
  diagnosis: WorkbenchDiagnosis;
  params: WorkbenchDiagnosisParams;
}>();

const { t, te } = useI18n();
const auth = useAuthStore();
const projectStore = useProjectStore();
const diagnosisAiEnabled = computed(() => projectStore.isAiCapabilityEnabled("diagnosis"));
const autopilotAiEnabled = computed(() => projectStore.isAiCapabilityEnabled("autopilot"));

const running = ref(false);
const errorText = ref("");
const result = ref<WorkbenchAiDiagnosisResult | null>(null);
const archiving = ref(false);
const archiveError = ref("");
const archiveResult = ref<{ clusterIds: string[]; ingested: number } | null>(null);
const generatingRule = ref(false);
const suggestionError = ref("");
const suggestion = ref<RuleSuggestion | null>(null);

const isAdmin = computed(() => canAccessAdmin(auth.role));
const canDiagnose = computed(() => !props.diagnosis.engine.error);

const rootCauseLabel = computed(() => {
  const current = result.value;
  if (!current) return "";
  const key = `ux.workbench.rootCauses.${current.diagnosis.root_cause}`;
  return te(key) ? t(key) : current.diagnosis.root_cause;
});

const inclinationLabel = computed(() => {
  const current = result.value;
  if (!current) return "";
  const key = `ux.workbench.inclinations.${current.diagnosis.root_cause_inclination}`;
  return te(key) ? t(key) : current.diagnosis.root_cause_inclination;
});

const rootCauseTone = computed<StatusTone>(() => {
  const rootCause = result.value?.diagnosis.root_cause;
  if (rootCause === "healthy") return "success";
  if (rootCause === "zero_result" || rootCause === "rule_false_positive") return "danger";
  return "warning";
});

const sourceLabel = computed(() => {
  const current = result.value;
  if (!current) return "";
  return current.source === "llm"
    ? t("ux.workbench.ai.sourceLlm")
    : t("ux.workbench.ai.sourceHeuristic");
});

const suggestedRuleText = computed(() => {
  const current = result.value;
  if (!current) return "";
  const rule = current.diagnosis.suggested_rule;
  const typeLabel = workbenchRuleTypeLabel(rule.type, t, te);
  return `${typeLabel} · ${rule.match.mode} ${rule.match.pattern} · ${formatRulePayload(rule, t)} · ${rule.reason}`;
});

const sandboxLink = computed(() => {
  const current = result.value;
  const selection = current?.selection ?? current?.engine.selection ?? props.diagnosis.engine.selection;
  const rulesetId = current?.engine.selection?.ruleset?.ruleset_id ?? selection?.ruleset?.ruleset_id;
  const query: Record<string, string> = { query: props.diagnosis.query };
  if (rulesetId) query.ruleset_id = rulesetId;
  if (selection?.pipeline.source === "version" || selection?.pipeline.source === "online") {
    query.pipeline_version = selection.pipeline.version;
  } else if (selection?.pipeline.profile_id) {
    query.pipeline_profile_id = selection.pipeline.profile_id;
    query.pipeline_mode =
      selection.pipeline.source === "profile_active" ? "active" : "draft";
  }
  return { path: "/rules/sandbox", query };
});

function issueLabel(issue: string): string {
  const key = `ux.workbench.issues.${issue}`;
  return te(key) ? t(key) : issue;
}

function ruleTypeLabel(type: string): string {
  return workbenchRuleTypeLabel(type, t, te);
}

async function runAi() {
  if (!canDiagnose.value || running.value) return;
  errorText.value = "";
  archiveError.value = "";
  suggestionError.value = "";
  archiveResult.value = null;
  suggestion.value = null;
  running.value = true;
  try {
    result.value = await runWorkbenchAiDiagnosis({
      ...props.params,
      query: props.diagnosis.query,
      project_id: props.diagnosis.project_id,
      env: props.diagnosis.env,
    });
  } catch (error) {
    errorText.value =
      error instanceof Error && error.message
        ? `${t("ux.workbench.ai.failed")} (${error.message})`
        : t("ux.workbench.ai.failed");
  } finally {
    running.value = false;
  }
}

function buildTags(current: WorkbenchAiDiagnosisResult): string[] {
  const tags = [
    ...current.diagnosis.suggested_tags,
    ...current.diagnosis.issues,
    "ai_diagnosed",
  ]
    .map((tag) => tag.trim())
    .filter(Boolean);
  return [...new Set(tags)].slice(0, 20);
}

async function archiveBadcase() {
  const current = result.value;
  if (!current || archiving.value) return;
  archiveError.value = "";
  archiving.value = true;
  try {
    const ai = current.diagnosis;
    const engine = current.engine ?? props.diagnosis.engine;
    const tags = buildTags(current);
    const snapshot = (engine.after_items ?? props.diagnosis.engine.after_items ?? []).map(
      (item) => ({ ...item }),
    );
    const response = await archiveWorkbenchBadcase({
      project_id: props.diagnosis.project_id,
      items: [
        {
          query: props.diagnosis.query,
          source: "manual",
          signal_type: ai.suggested_signal_type,
          severity: ai.suggested_severity,
          title: `${props.diagnosis.query} · ${rootCauseLabel.value}`.slice(0, 200),
          description: [ai.summary, ...ai.evidence].join("\n").slice(0, 4000),
          symptom_tags: tags,
          reasons: [ai.summary, ...ai.evidence].slice(0, 8),
          snapshot_items: snapshot,
          metadata: {
            ai_workbench_diagnosis: {
              summary: ai.summary,
              root_cause: ai.root_cause,
              root_cause_inclination: ai.root_cause_inclination,
              issues: ai.issues,
              evidence: ai.evidence,
              suggested_rule: ai.suggested_rule,
              source: current.source,
              fallback: current.fallback,
              env: props.diagnosis.env,
              selection: current.selection ?? engine.selection ?? null,
            },
          },
        },
      ],
    });
    archiveResult.value = {
      clusterIds: Array.isArray(response.cluster_ids) ? response.cluster_ids : [],
      ingested: response.ingested ?? 1,
    };
    ElMessage.success(t("ux.workbench.ai.archiveSucceededToast"));
  } catch (error) {
    archiveError.value =
      error instanceof Error && error.message
        ? `${t("ux.workbench.ai.archiveFailed")} (${error.message})`
        : t("ux.workbench.ai.archiveFailed");
  } finally {
    archiving.value = false;
  }
}

async function generateRule() {
  const current = result.value;
  if (!current || generatingRule.value) return;
  suggestionError.value = "";
  generatingRule.value = true;
  try {
    const ai = current.diagnosis;
    const engine = current.engine ?? props.diagnosis.engine;
    const selection = current.selection ?? engine.selection ?? props.diagnosis.engine.selection;
    const rulesetId = selection?.ruleset?.ruleset_id;
    const category = workbenchInclinationToRuleCategory(ai);
    suggestion.value = await generateWorkbenchRuleSuggestion({
      project_id: props.diagnosis.project_id,
      query: props.diagnosis.query,
      ...(rulesetId ? { ruleset_id: rulesetId } : {}),
      anomalies: ai.issues.length > 0 ? ai.issues : [ai.root_cause],
      cluster_context: {
        query: props.diagnosis.query,
        title: `${props.diagnosis.query} · ${ai.root_cause}`,
        root_cause_category: category,
        root_cause_summary: ai.summary,
        recommendation: ai.suggested_rule.reason,
        representative_queries: [{ query: props.diagnosis.query }],
      },
      idempotency_key: `workbench:${props.diagnosis.query_hash}:${ai.root_cause}:${rulesetId ?? "none"}`,
    });
    ElMessage.success(t("ux.workbench.ai.ruleGeneratedToast"));
  } catch (error) {
    suggestionError.value =
      error instanceof Error && error.message
        ? `${t("ux.workbench.ai.generateRuleFailed")} (${error.message})`
        : t("ux.workbench.ai.generateRuleFailed");
  } finally {
    generatingRule.value = false;
  }
}
</script>

<template>
  <section class="sl-card sl-stack workbench-ai" data-test="workbench-ai-section">
    <header class="workbench-ai__head">
      <div class="workbench-ai__heading">
        <h2 class="sl-card__title">{{ t("ux.workbench.ai.title") }}</h2>
        <p class="sl-card__description">{{ t("ux.workbench.ai.description") }}</p>
      </div>
      <button
        type="button"
        class="sl-button sl-button--primary"
        :disabled="running || !canDiagnose || !diagnosisAiEnabled"
        :title="
          !diagnosisAiEnabled
            ? t('aiCapability.disabledNotice', { capability: t('admin.projects.form.aiDiagnosis') })
            : undefined
        "
        data-test="workbench-ai-diagnose"
        @click="runAi"
      >
        {{ running ? t("ux.workbench.ai.running") : t("ux.workbench.ai.action") }}
      </button>
    </header>

    <p
      v-if="!canDiagnose"
      class="sl-field__hint"
      data-test="workbench-ai-engine-unavailable"
    >
      {{ t("ux.workbench.ai.engineUnavailable") }}
    </p>
    <p v-if="errorText" class="sl-form-error" role="alert" data-test="workbench-ai-error">
      {{ errorText }}
    </p>

    <template v-if="result">
      <div class="sl-surface-muted sl-stack" data-test="workbench-ai-result">
        <p class="workbench-ai__summary" data-test="workbench-ai-summary">
          {{ result.diagnosis.summary }}
        </p>
        <div class="sl-inline workbench-ai__badges">
          <StatusBadge :label="rootCauseLabel" :tone="rootCauseTone" />
          <StatusBadge
            :label="t('ux.workbench.ai.inclinationBadge', { inclination: inclinationLabel })"
            tone="info"
          />
          <StatusBadge
            v-for="issue in result.diagnosis.issues"
            :key="issue"
            :label="issueLabel(issue)"
            tone="warning"
          />
          <StatusBadge
            :label="sourceLabel"
            :tone="result.source === 'llm' ? 'accent' : 'neutral'"
          />
        </div>

        <div
          v-if="result.fallback"
          class="sl-banner sl-banner--warning workbench-ai__fallback"
          data-test="workbench-ai-fallback"
        >
          <span>{{ t("ux.workbench.ai.fallbackNote") }}</span>
          <RouterLink
            v-if="isAdmin"
            class="sl-button sl-button--secondary sl-button--sm"
            to="/admin/llm"
            data-test="workbench-ai-llm-link"
          >
            {{ t("ux.workbench.ai.configureLlm") }}
          </RouterLink>
        </div>

        <div v-if="result.diagnosis.evidence.length > 0" class="workbench-ai__evidence">
          <span class="sl-field__label">{{ t("ux.workbench.ai.evidenceLabel") }}</span>
          <ul>
            <li v-for="(line, index) in result.diagnosis.evidence" :key="index">
              {{ line }}
            </li>
          </ul>
        </div>

        <div class="workbench-ai__suggested">
          <span class="sl-field__label">{{ t("ux.workbench.ai.suggestedRuleLabel") }}</span>
          <span data-test="workbench-ai-suggested-rule">{{ suggestedRuleText }}</span>
        </div>

        <div class="sl-inline workbench-ai__actions">
          <button
            type="button"
            class="sl-button sl-button--primary"
            :disabled="archiving"
            data-test="workbench-ai-archive-badcase"
            @click="archiveBadcase"
          >
            {{
              archiving
                ? t("ux.workbench.ai.archiving")
                : t("ux.workbench.ai.archiveBadcase")
            }}
          </button>
          <button
            type="button"
            class="sl-button sl-button--secondary"
            :disabled="generatingRule || !autopilotAiEnabled"
            :title="
              !autopilotAiEnabled
                ? t('aiCapability.disabledNotice', { capability: t('admin.projects.form.aiAutopilot') })
                : undefined
            "
            data-test="workbench-ai-generate-rule"
            @click="generateRule"
          >
            {{
              generatingRule
                ? t("ux.workbench.ai.generatingRule")
                : t("ux.workbench.ai.generateRule")
            }}
          </button>
        </div>

        <p
          v-if="archiveError"
          class="sl-form-error"
          role="alert"
          data-test="workbench-ai-archive-error"
        >
          {{ archiveError }}
        </p>
        <div
          v-if="archiveResult"
          class="sl-banner sl-banner--success workbench-ai__result"
          data-test="workbench-ai-archive-result"
        >
          <span>{{ t("ux.workbench.ai.archiveSuccess", { count: archiveResult.ingested }) }}</span>
          <span class="sl-inline">
            <RouterLink to="/cases/items" data-test="workbench-ai-cases-link">
              {{ t("ux.workbench.ai.viewCases") }}
            </RouterLink>
            <RouterLink
              v-if="archiveResult.clusterIds[0]"
              :to="`/cases/clusters/${archiveResult.clusterIds[0]}`"
              data-test="workbench-ai-cluster-link"
            >
              {{ t("ux.workbench.ai.viewCluster") }}
            </RouterLink>
            <RouterLink
              v-else
              to="/cases/clusters"
              data-test="workbench-ai-clusters-link"
            >
              {{ t("ux.workbench.ai.viewClusters") }}
            </RouterLink>
          </span>
        </div>

        <p
          v-if="suggestionError"
          class="sl-form-error"
          role="alert"
          data-test="workbench-ai-rule-error"
        >
          {{ suggestionError }}
        </p>
        <div
          v-if="suggestion"
          class="sl-surface-muted sl-stack"
          data-test="workbench-ai-suggestion-result"
        >
          <div class="sl-inline workbench-ai__badges">
            <strong>{{ t("ux.workbench.ai.suggestionReady", { count: suggestion.rules.length }) }}</strong>
            <StatusBadge
              :label="
                suggestion.provider === 'rule-fallback'
                  ? t('ux.workbench.ai.sourceHeuristic')
                  : suggestion.model || suggestion.provider
              "
              :tone="suggestion.provider === 'rule-fallback' ? 'neutral' : 'accent'"
            />
          </div>
          <ul class="workbench-ai__rules">
            <li
              v-for="rule in suggestion.rules"
              :key="rule.index"
              :data-test="`workbench-ai-rule-${rule.index}`"
            >
              <strong>{{ ruleTypeLabel(rule.type) }}</strong>
              <span class="sl-field__hint">{{ rule.match.mode }} {{ rule.match.pattern }}</span>
              <span>{{ formatRulePayload(rule, t) }}</span>
              <span class="sl-field__hint">{{ rule.reason }}</span>
            </li>
          </ul>
          <div class="sl-inline workbench-ai__links">
            <RouterLink
              class="sl-button sl-button--secondary sl-button--sm"
              :to="sandboxLink"
              data-test="workbench-ai-go-sandbox"
            >
              {{ t("ux.workbench.ai.openSandbox") }}
            </RouterLink>
            <RouterLink
              v-if="suggestion.ruleset_id"
              class="sl-button sl-button--secondary sl-button--sm"
              :to="`/rules/rulesets/${suggestion.ruleset_id}`"
              data-test="workbench-ai-go-ruleset"
            >
              {{ t("ux.workbench.ai.openRuleset") }}
            </RouterLink>
            <RouterLink
              class="sl-button sl-button--secondary sl-button--sm"
              to="/overview/autopilot"
              data-test="workbench-ai-go-autopilot"
            >
              {{ t("ux.workbench.ai.openAutopilot") }}
            </RouterLink>
          </div>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.workbench-ai__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
  flex-wrap: wrap;
}

.workbench-ai__heading {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1 1 280px;
}

.workbench-ai__summary {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.6;
  color: var(--text);
}

.workbench-ai__badges {
  gap: 6px;
}

.workbench-ai__fallback,
.workbench-ai__result {
  align-items: center;
  flex-wrap: wrap;
}

.workbench-ai__evidence,
.workbench-ai__suggested {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12.5px;
  color: var(--text-secondary);
}

.workbench-ai__evidence ul {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.workbench-ai__actions,
.workbench-ai__links {
  gap: 8px;
  flex-wrap: wrap;
}

.workbench-ai__rules {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.workbench-ai__rules li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-radius: var(--radius-sm);
  background: var(--surface);
  border: 1px solid var(--line);
  font-size: 12.5px;
}
</style>
