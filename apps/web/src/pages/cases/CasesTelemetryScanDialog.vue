<script setup lang="ts">
import { ElButton, ElDialog, ElInput, ElMessage, ElTable, ElTableColumn } from "element-plus";
import { computed, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { casesApi, type TelemetryScanCandidate, type TelemetryScanResult } from "../../api/client";

const props = defineProps<{
  modelValue: boolean;
  projectId?: string;
}>();

const emit = defineEmits<{
  (e: "update:modelValue", value: boolean): void;
  (e: "completed", result: TelemetryScanResult): void;
}>();

const { t } = useI18n();

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value),
});

const form = reactive({
  days: 7,
  zeroRatePercent: 30,
  lowCtrRatioPercent: 50,
  rewriteRatePercent: 20,
  minPv: 100,
});

const loadingPreview = ref(false);
const importing = ref(false);
const error = ref("");
const result = ref<TelemetryScanResult | null>(null);

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      error.value = "";
      result.value = null;
    }
  },
);

function buildBody(dryRun: boolean) {
  return {
    ...(props.projectId ? { project_id: props.projectId } : {}),
    days: Number(form.days),
    thresholds: {
      zero_result_rate: Number(form.zeroRatePercent) / 100,
      low_ctr_ratio: Number(form.lowCtrRatioPercent) / 100,
      high_rewrite_rate: Number(form.rewriteRatePercent) / 100,
    },
    min_pv: Number(form.minPv),
    dry_run: dryRun,
  };
}

async function runPreview() {
  error.value = "";
  loadingPreview.value = true;
  try {
    result.value = await casesApi.scanTelemetry(buildBody(true));
  } catch {
    error.value = t("cases.governance.scan.failed");
    result.value = null;
  } finally {
    loadingPreview.value = false;
  }
}

async function confirmImport() {
  error.value = "";
  importing.value = true;
  try {
    const imported = await casesApi.scanTelemetry(buildBody(false));
    result.value = imported;
    ElMessage.success(
      t("cases.governance.scan.importDone", {
        ingested: imported.ingested,
        clusters: imported.cluster_ids.length,
      }),
    );
    emit("completed", imported);
  } catch {
    error.value = t("cases.governance.scan.failed");
  } finally {
    importing.value = false;
  }
}

function percent(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `${(value * 100).toFixed(1)}%`;
}

function formatPv(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("en-US").format(Math.round(value));
}

function signalLabel(value: TelemetryScanCandidate["signal_type"]): string {
  if (!value) return "—";
  const key = `cases.items.signals.${value}`;
  const translated = t(key);
  return translated === key ? value : translated;
}

function flagLabel(code: string): string {
  const key = `cases.governance.scan.flags.${code}`;
  const translated = t(key);
  return translated === key ? code : translated;
}

const resultReason = computed(() => result.value?.scan.reason ?? "");
const noMetrics = computed(() => Boolean(resultReason.value));
const candidates = computed(() => result.value?.candidates ?? []);
</script>

<template>
  <ElDialog
    v-model="visible"
    :title="t('cases.governance.scan.title')"
    width="860px"
    align-center
    :close-on-click-modal="false"
    data-test="telemetry-scan-dialog"
  >
    <div class="sl-stack">
      <p class="sl-card__description">{{ t("cases.governance.scan.hint") }}</p>
      <div class="sl-form-grid">
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.governance.scan.days") }}</span>
          <ElInput
            v-model.number="form.days"
            type="number"
            data-test="telemetry-scan-days"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.governance.scan.minPv") }}</span>
          <ElInput
            v-model.number="form.minPv"
            type="number"
            data-test="telemetry-scan-min-pv"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.governance.scan.zeroRate") }}</span>
          <ElInput
            v-model.number="form.zeroRatePercent"
            type="number"
            data-test="telemetry-scan-zero-rate"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.governance.scan.ctrRatio") }}</span>
          <ElInput
            v-model.number="form.lowCtrRatioPercent"
            type="number"
            data-test="telemetry-scan-ctr-ratio"
          />
        </label>
        <label class="sl-field">
          <span class="sl-field__label">{{ t("cases.governance.scan.rewriteRate") }}</span>
          <ElInput
            v-model.number="form.rewriteRatePercent"
            type="number"
            data-test="telemetry-scan-rewrite-rate"
          />
        </label>
      </div>
      <p v-if="error" class="sl-form-error" role="alert" data-test="telemetry-scan-error">
        {{ error }}
      </p>
      <div v-if="result" class="sl-stack" data-test="telemetry-scan-result">
        <div class="sl-inline sl-wrap">
          <strong>{{ t("cases.governance.scan.resultTitle") }}</strong>
          <span class="sl-field__hint">
            {{
              t("cases.governance.scan.counts", {
                scanned: result.scan.scanned,
                known: result.scan.known,
                unknown: result.scan.unknown,
                duplicates: result.scan.skipped_duplicates,
              })
            }}
          </span>
          <span class="sl-field__hint">
            {{ t("cases.governance.scan.baseline", { value: percent(result.baseline_ctr) }) }}
          </span>
        </div>
        <p
          v-if="noMetrics"
          class="sl-banner sl-banner--warning"
          data-test="telemetry-scan-no-data"
        >
          {{
            resultReason === "no_metrics_reader"
              ? t("cases.governance.scan.noMetricsReader")
              : resultReason === "metrics_unavailable"
                ? t("cases.governance.scan.metricsUnavailable")
                : t("cases.governance.scan.noMetrics")
          }}
        </p>
        <template v-else>
          <p v-if="candidates.length === 0" class="sl-card__description" data-test="telemetry-scan-empty">
            {{ t("cases.governance.scan.empty") }}
          </p>
          <ElTable
            v-else
            :data="candidates"
            row-key="query_hash"
            style="width: 100%"
            data-test="telemetry-scan-candidates"
          >
            <ElTableColumn :label="t('cases.governance.scan.colQuery')" min-width="150">
              <template #default="{ row }">
                <strong>{{ row.query }}</strong>
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('cases.governance.scan.colSignal')" width="100">
              <template #default="{ row }">{{ signalLabel(row.signal_type) }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('cases.governance.scan.colPv')" width="90">
              <template #default="{ row }">{{ formatPv(row.pv) }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('cases.governance.scan.colZeroRate')" width="100">
              <template #default="{ row }">{{ percent(row.zero_result_rate) }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('cases.governance.scan.colCtr')" width="90">
              <template #default="{ row }">{{ percent(row.ctr) }}</template>
            </ElTableColumn>
            <ElTableColumn :label="t('cases.governance.scan.colRewriteRate')" width="100">
              <template #default="{ row }">
                {{ typeof row.rewrite_rate === "number" ? percent(row.rewrite_rate) : "—" }}
              </template>
            </ElTableColumn>
            <ElTableColumn :label="t('cases.governance.scan.colFlags')" min-width="180">
              <template #default="{ row }">
                <div class="sl-inline sl-wrap">
                  <span
                    v-for="flag in row.anomaly_flags"
                    :key="flag.code"
                    class="sl-field__hint"
                  >
                    {{ flagLabel(flag.code) }}
                  </span>
                  <span
                    v-if="row.duplicate"
                    class="sl-field__hint"
                    data-test="telemetry-scan-duplicate"
                  >
                    {{ t("cases.governance.scan.duplicateYes") }}
                  </span>
                </div>
              </template>
            </ElTableColumn>
          </ElTable>
          <p v-if="result.ingested > 0 || result.deduplicated > 0" class="sl-field__hint">
            {{
              t("cases.governance.scan.ingestion", {
                ingested: result.ingested,
                deduplicated: result.deduplicated,
                unknown: result.skipped_unknown,
                skipped: result.skipped_duplicates,
              })
            }}
          </p>
        </template>
      </div>
    </div>
    <template #footer>
      <ElButton @click="visible = false">{{ t("common.cancel") }}</ElButton>
      <ElButton
        :loading="loadingPreview"
        :disabled="importing"
        data-test="telemetry-scan-dry-run"
        @click="runPreview"
      >
        {{
          loadingPreview
            ? t("cases.governance.scan.previewing")
            : t("cases.governance.scan.preview")
        }}
      </ElButton>
      <ElButton
        type="primary"
        :loading="importing"
        :disabled="loadingPreview"
        data-test="telemetry-scan-confirm"
        @click="confirmImport"
      >
        {{
          importing
            ? t("cases.governance.scan.importing")
            : t("cases.governance.scan.confirmImport")
        }}
      </ElButton>
    </template>
  </ElDialog>
</template>
