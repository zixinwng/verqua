<script setup lang="ts">
import { ElButton, ElInput } from "element-plus";
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  uxCasesApi,
  type UxDiscoverSimilarResult,
  type UxExpandedBadcasesResult,
  type UxSimilarCandidate,
} from "../../api/ux/cases";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import { formatPv, originLabel, riskFlagLabel } from "../../utils/casesUx";

const props = withDefaults(
  defineProps<{
    clusterId?: string | null;
    caseId?: string | null;
    projectId?: string | null;
    days?: number;
    testId?: string;
  }>(),
  {
    clusterId: null,
    caseId: null,
    projectId: null,
    days: 7,
    testId: "similar-discovery",
  },
);

const emit = defineEmits<{
  (e: "created", result: UxExpandedBadcasesResult): void;
}>();

const { t } = useI18n();

const loading = ref(false);
const error = ref("");
const result = ref<UxDiscoverSimilarResult | null>(null);
const selectedQueries = ref<string[]>([]);
const addToQuerySet = ref(false);
const querySetName = ref("");
const submitting = ref(false);
const submitError = ref("");
const successMessage = ref("");

const candidates = computed<UxSimilarCandidate[]>(() => result.value?.candidates ?? []);
const elevatedTarget = computed(() => props.clusterId || null);
const canImport = computed(
  () => Boolean(elevatedTarget.value) && selectedQueries.value.length > 0 && !submitting.value,
);
const highRiskQueries = computed(() =>
  candidates.value
    .filter((candidate) => candidate.high_risk && !candidate.exists_as_case)
    .map((candidate) => candidate.query),
);

function isSelected(candidate: UxSimilarCandidate): boolean {
  return selectedQueries.value.includes(candidate.query);
}

function toggleCandidate(candidate: UxSimilarCandidate, checked: boolean) {
  if (candidate.exists_as_case) return;
  if (checked) {
    if (!selectedQueries.value.includes(candidate.query)) {
      selectedQueries.value = [...selectedQueries.value, candidate.query];
    }
  } else {
    selectedQueries.value = selectedQueries.value.filter((query) => query !== candidate.query);
  }
}

function selectAllHighRisk() {
  const merged = new Set([...selectedQueries.value, ...highRiskQueries.value]);
  selectedQueries.value = [...merged];
}

function clearSelection() {
  selectedQueries.value = [];
}

function pvText(candidate: UxSimilarCandidate): string {
  if (candidate.real_pv === null || candidate.real_pv === undefined) {
    return t("ux.cases.similar.realPvUnknown");
  }
  return candidate.real_pv_source === "live"
    ? t("ux.cases.similar.realPvLive", { pv: formatPv(candidate.real_pv) })
    : t("ux.cases.similar.realPvSnapshot", { pv: formatPv(candidate.real_pv) });
}

function candidateIndex(candidate: UxSimilarCandidate): number {
  return candidates.value.findIndex((entry) => entry.query_hash === candidate.query_hash);
}

async function runDiscovery() {
  if (!props.clusterId && !props.caseId) return;
  loading.value = true;
  error.value = "";
  submitError.value = "";
  successMessage.value = "";
  try {
    const body = {
      ...(props.days ? { days: props.days } : {}),
    };
    const discovered = props.caseId
      ? await uxCasesApi.discoverSimilarForCase(props.caseId, body)
      : await uxCasesApi.discoverSimilarForCluster(props.clusterId ?? "", body);
    result.value = discovered;
    selectedQueries.value = discovered.candidates
      .filter((candidate) => candidate.high_risk && !candidate.exists_as_case)
      .map((candidate) => candidate.query);
  } catch {
    error.value = t("ux.cases.similar.failed");
    result.value = null;
  } finally {
    loading.value = false;
  }
}

async function importSelected() {
  if (!elevatedTarget.value) return;
  const selected = candidates.value.filter((candidate) => isSelected(candidate));
  if (selected.length === 0) return;
  submitting.value = true;
  submitError.value = "";
  successMessage.value = "";
  try {
    const response = await uxCasesApi.createExpandedBadcases(elevatedTarget.value, {
      ...(props.projectId ? { project_id: props.projectId } : {}),
      queries: selected.map((candidate) => ({
        query: candidate.query,
        signal_type: candidate.suggested_signal_type,
        severity: candidate.suggested_severity,
        affected_pv: candidate.real_pv ?? 0,
        reasons:
          candidate.reasons.length > 0
            ? [...candidate.reasons, "AI 拓词发现同类 Badcase"]
            : ["AI 拓词发现同类 Badcase"],
        ...(candidate.top3.length > 0
          ? {
              snapshot_items: candidate.top3.map((item) => ({
                rank: item.rank,
                item_id: item.item_id,
                title: item.title,
                score: item.score,
                category: item.category,
                price: item.price,
              })),
            }
          : {}),
      })),
      add_to_query_set: addToQuerySet.value,
      ...(querySetName.value.trim() ? { query_set_name: querySetName.value.trim() } : {}),
    });
    const messages = [
      t("ux.cases.similar.importDone", {
        created: response.created,
        assigned: response.assigned,
      }),
    ];
    if (response.query_set) {
      messages.push(
        t("ux.cases.similar.querySetCreated", {
          name: response.query_set.name,
          count: response.query_set.item_count,
        }),
      );
    }
    successMessage.value = messages.join(" · ");
    const imported = new Set(selected.map((candidate) => candidate.query));
    if (result.value) {
      result.value = {
        ...result.value,
        candidates: result.value.candidates.map((candidate) =>
          imported.has(candidate.query)
            ? { ...candidate, exists_as_case: true }
            : candidate,
        ),
      };
    }
    selectedQueries.value = selectedQueries.value.filter((query) => !imported.has(query));
    emit("created", response);
  } catch {
    submitError.value = t("ux.cases.similar.importFailed");
  } finally {
    submitting.value = false;
  }
}

watch(
  () => [props.clusterId, props.caseId],
  () => {
    result.value = null;
    selectedQueries.value = [];
    error.value = "";
    submitError.value = "";
    successMessage.value = "";
  },
);
</script>

<template>
  <section
    class="similar-discovery sl-stack"
    :data-test="props.testId"
  >
    <div class="similar-discovery__head">
      <div class="sl-stack" style="gap: 4px">
        <h3 class="similar-discovery__title">{{ t("ux.cases.similar.title") }}</h3>
        <p class="sl-card__description">{{ t("ux.cases.similar.hint") }}</p>
      </div>
      <div class="similar-discovery__actions">
        <ElButton
          type="primary"
          :loading="loading"
          :disabled="!clusterId && !caseId"
          data-test="similar-run-button"
          @click="runDiscovery"
        >
          {{
            loading
              ? t("ux.cases.similar.running")
              : result
                ? t("ux.cases.similar.rerun")
                : t("ux.cases.similar.run")
          }}
        </ElButton>
      </div>
    </div>

    <p v-if="!clusterId" class="sl-field__hint" data-test="similar-no-cluster">
      {{ t("ux.cases.similar.noCluster") }}
    </p>
    <p v-if="error" class="sl-form-error" role="alert" data-test="similar-error">
      {{ error }}
    </p>

    <template v-if="result">
      <div class="similar-discovery__summary" data-test="similar-summary">
        <div class="sl-inline sl-wrap" style="gap: 8px; align-items: center">
          <StatusBadge
            :label="
              result.expansion_source === 'llm'
                ? t('ux.cases.similar.sourceLlm')
                : t('ux.cases.similar.sourceHeuristic')
            "
            :tone="result.expansion_source === 'llm' ? 'accent' : 'info'"
          />
          <span class="sl-field__hint">
            {{
              t("ux.cases.similar.summary", {
                total: result.candidates.length,
                highRisk: result.candidates.filter((candidate) => candidate.high_risk).length,
              })
            }}
          </span>
          <span class="sl-field__hint">
            {{ t("ux.cases.similar.seedQueries", { queries: result.seed_queries.join(" · ") }) }}
          </span>
        </div>
        <p v-if="result.fallback" class="sl-field__hint" data-test="similar-fallback">
          {{ t("ux.cases.similar.fallback") }}
        </p>
        <p v-if="result.probe_errors > 0" class="sl-field__hint" data-test="similar-probe-unavailable">
          {{ t("ux.cases.similar.probeUnavailable") }}
        </p>
      </div>

      <p
        v-if="result.candidates.length === 0"
        class="sl-field__hint"
        data-test="similar-empty"
      >
        {{ t("ux.cases.similar.empty") }}
      </p>

      <template v-else>
        <div class="similar-discovery__toolbar sl-inline sl-wrap">
          <ElButton
            size="small"
            :disabled="highRiskQueries.length === 0"
            data-test="similar-select-high-risk"
            @click="selectAllHighRisk"
          >
            {{ t("ux.cases.similar.selectAllHighRisk") }}
          </ElButton>
          <ElButton size="small" :disabled="selectedQueries.length === 0" @click="clearSelection">
            {{ t("ux.cases.similar.clearSelection") }}
          </ElButton>
          <span class="sl-field__hint">
            {{ t("ux.cases.similar.selectedCount", { count: selectedQueries.length }) }}
          </span>
        </div>

        <div class="similar-discovery__list">
          <article
            v-for="candidate in result.candidates"
            :key="candidate.query_hash"
            class="similar-candidate"
            :class="{ 'similar-candidate--risk': candidate.high_risk, 'similar-candidate--existing': candidate.exists_as_case }"
            :data-test="`similar-candidate-${candidateIndex(candidate)}`"
          >
            <label class="similar-candidate__check">
              <input
                type="checkbox"
                :checked="isSelected(candidate)"
                :disabled="candidate.exists_as_case || !clusterId"
                :data-test="`similar-candidate-select-${candidateIndex(candidate)}`"
                @change="toggleCandidate(candidate, ($event.target as HTMLInputElement).checked)"
              />
            </label>
            <div class="similar-candidate__body">
              <div class="sl-inline sl-wrap" style="gap: 6px; align-items: center">
                <strong>{{ candidate.query }}</strong>
                <StatusBadge
                  :label="candidate.high_risk ? t('ux.cases.similar.highRisk') : t('ux.cases.similar.lowRisk')"
                  :tone="candidate.high_risk ? 'danger' : 'neutral'"
                />
                <StatusBadge
                  v-for="flag in candidate.risk_flags"
                  :key="flag"
                  :label="riskFlagLabel(t, flag)"
                  tone="danger"
                />
                <StatusBadge
                  v-if="candidate.exists_as_case"
                  :label="t('ux.cases.similar.existsCase')"
                  tone="info"
                />
                <span class="sl-field__hint">{{ pvText(candidate) }}</span>
              </div>
              <div class="sl-inline sl-wrap" style="gap: 6px; align-items: center">
                <span
                  v-for="origin in candidate.origins"
                  :key="origin"
                  class="sl-window-badge"
                >
                  {{ originLabel(t, origin) }}
                </span>
                <span v-for="(reason, reasonIndex) in candidate.reasons" :key="reasonIndex" class="sl-field__hint">
                  {{ reason }}
                </span>
              </div>
              <div v-if="candidate.top3.length > 0" class="similar-candidate__preview">
                <span class="sl-field__label">{{ t("ux.cases.similar.top3Title") }}</span>
                <span
                  v-for="(item, itemIndex) in candidate.top3"
                  :key="`${candidate.query_hash}-top-${itemIndex}`"
                  class="sl-field__hint"
                >
                  {{ t("ux.cases.similar.itemRank", { rank: item.rank ?? itemIndex + 1 }) }}
                  {{ item.title ?? item.item_id ?? "—" }}
                  <template v-if="item.score !== null">
                    · {{ t("ux.cases.similar.score", { score: item.score.toFixed(2) }) }}
                  </template>
                </span>
              </div>
              <p
                v-else-if="candidate.probe && !candidate.probe.available"
                class="sl-field__hint"
              >
                {{ t("ux.cases.similar.probeUnavailable") }}
              </p>
              <p v-else-if="candidate.top3.length === 0" class="sl-field__hint">
                {{ t("ux.cases.similar.top3Empty") }}
              </p>
            </div>
          </article>
        </div>

        <div class="similar-discovery__import sl-stack">
          <label class="sl-inline" style="align-items: center; gap: 8px">
            <input
              v-model="addToQuerySet"
              type="checkbox"
              data-test="similar-add-queryset"
            />
            <span class="sl-field__label">{{ t("ux.cases.similar.addToQuerySet") }}</span>
          </label>
          <ElInput
            v-if="addToQuerySet"
            v-model="querySetName"
            :placeholder="t('ux.cases.similar.querySetNamePlaceholder')"
            data-test="similar-queryset-name"
          />
          <div class="sl-inline sl-wrap" style="align-items: center; gap: 8px">
            <ElButton
              type="primary"
              :loading="submitting"
              :disabled="!canImport"
              data-test="similar-import-button"
              @click="importSelected"
            >
              {{
                submitting
                  ? t("ux.cases.similar.importing")
                  : t("ux.cases.similar.importSelected")
              }}
            </ElButton>
            <span class="sl-field__hint">
              {{ t("ux.cases.similar.selectedCount", { count: selectedQueries.length }) }}
            </span>
          </div>
          <p v-if="submitError" class="sl-form-error" role="alert" data-test="similar-submit-error">
            {{ submitError }}
          </p>
          <p v-if="successMessage" class="sl-banner sl-banner--success" data-test="similar-success">
            {{ successMessage }}
          </p>
        </div>
      </template>
    </template>
  </section>
</template>

<style scoped>
.similar-discovery {
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface-muted);
}
.similar-discovery__head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  flex-wrap: wrap;
}
.similar-discovery__title {
  margin: 0;
  font-size: 14px;
  font-weight: 650;
  color: var(--text);
}
.similar-discovery__summary {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.similar-discovery__list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 360px;
  overflow: auto;
}
.similar-candidate {
  display: flex;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface);
}
.similar-candidate--risk {
  border-color: color-mix(in srgb, var(--danger) 38%, var(--line));
}
.similar-candidate--existing {
  opacity: 0.72;
}
.similar-candidate__check {
  flex: 0 0 auto;
  padding-top: 2px;
}
.similar-candidate__body {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1;
}
.similar-candidate__preview {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  align-items: baseline;
}
.similar-discovery__toolbar,
.similar-discovery__import {
  gap: 8px;
}
</style>
