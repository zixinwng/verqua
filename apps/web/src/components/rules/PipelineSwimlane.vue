<script setup lang="ts">
import { ElButton, ElPopover } from "element-plus";
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import type {
  PipelineStageDefinition,
  PipelineStageKind,
  SandboxStageTrace,
} from "../../api/types";
import StatusBadge from "../../ui-kit/StatusBadge.vue";
import type { StatusTone } from "../../ui-kit/types";
import {
  SWIMLANE_GEOMETRY,
  buildSwimlaneDiffColumns,
  columnHeight,
  computeConnectorPaths,
  groupStagesIntoColumns,
  type DiffStatus,
  type PipelineWarning,
  type SwimlaneColumn,
  type SwimlaneDiffColumn,
  type SwimlaneDiffItem,
} from "../../utils/pipelineSwimlane";

export interface HookRuleCountSummary {
  main: number;
  overlay: number;
  total: number;
}

const props = withDefaults(
  defineProps<{
    stages: PipelineStageDefinition[];
    mode?: "edit" | "trace" | "diff" | "readonly";
    selectedStageId?: string | null;
    traces?: SandboxStageTrace[];
    baselineStages?: PipelineStageDefinition[];
    hookRuleCounts?: Record<string, HookRuleCountSummary>;
    warnings?: PipelineWarning[];
    compact?: boolean;
  }>(),
  {
    mode: "readonly",
    selectedStageId: null,
    traces: () => [],
    baselineStages: () => [],
    hookRuleCounts: () => ({}),
    warnings: () => [],
    compact: false,
  },
);

const emit = defineEmits<{
  (e: "select", stageId: string): void;
  (e: "insert", payload: { afterIndex: number; kind: PipelineStageKind; hook?: string }): void;
  (e: "addParallelRecall", payload: { columnIndex: number; parallelGroup: string | null; lastStageIndex: number }): void;
  (e: "move", payload: { index: number; direction: "left" | "right" | "up" | "down" }): void;
  (e: "remove", index: number): void;
  (e: "drilldownHook", hook: string): void;
}>();

const { t, te } = useI18n();

const openInsertKey = ref<string | null>(null);

const INSERT_OPTIONS: Array<{ kind: PipelineStageKind; hook?: string; labelKey: string }> = [
  { kind: "rule_hook", hook: "pre_recall", labelKey: "rules.hooks.pre_recall" },
  { kind: "recall", labelKey: "rules.pipeline.kinds.recall" },
  { kind: "fusion", labelKey: "rules.pipeline.kinds.fusion" },
  { kind: "rule_hook", hook: "post_recall", labelKey: "rules.hooks.post_recall" },
  { kind: "rule_hook", hook: "score_adjust", labelKey: "rules.hooks.score_adjust" },
  { kind: "rank", labelKey: "rules.pipeline.kinds.rank" },
  { kind: "rerank", labelKey: "rules.pipeline.kinds.rerank" },
  { kind: "ad_mix", labelKey: "rules.pipeline.kinds.ad_mix" },
  { kind: "rule_hook", hook: "finalize", labelKey: "rules.hooks.finalize" },
];

const traceByStageId = computed(() => {
  const map = new Map<string, SandboxStageTrace>();
  for (const trace of props.traces ?? []) {
    map.set(trace.stage_id, trace);
  }
  return map;
});

const regularColumns = computed<SwimlaneColumn[]>(() => groupStagesIntoColumns(props.stages));

const diffColumns = computed<SwimlaneDiffColumn[]>(() =>
  props.mode === "diff"
    ? buildSwimlaneDiffColumns(props.baselineStages ?? [], props.stages)
    : [],
);

const columnCounts = computed<number[]>(() => {
  if (props.mode === "diff") {
    return diffColumns.value.map((col) => col.items.length);
  }
  return regularColumns.value.map((col) => col.stages.length);
});

const laneMaxRows = computed(() => Math.max(1, ...columnCounts.value));
const laneHeight = computed(() => columnHeight(laneMaxRows.value, props.compact));

const cardWidthPx = computed(() =>
  props.compact ? SWIMLANE_GEOMETRY.cardWidthCompact : SWIMLANE_GEOMETRY.cardWidth,
);
const rowHeightPx = computed(() =>
  props.compact ? SWIMLANE_GEOMETRY.rowHeightCompact : SWIMLANE_GEOMETRY.rowHeight,
);
const rowGapPx = computed(() =>
  props.compact ? SWIMLANE_GEOMETRY.rowGapCompact : SWIMLANE_GEOMETRY.rowGap,
);

function connectorFor(prevCount: number, nextCount: number) {
  return computeConnectorPaths(prevCount, nextCount, laneHeight.value, props.compact);
}

function kindLabel(kind: string): string {
  const key = `rules.pipeline.kinds.${kind}`;
  return te(key) ? t(key) : kind;
}

function hookLabel(hook: string): string {
  const key = `rules.hooks.${hook}`;
  return te(key) ? t(key) : hook;
}

function providerLabel(provider?: string): string {
  if (!provider) return "";
  const key = `rules.pipeline.providers.${provider}`;
  return te(key) ? t(key) : provider;
}

function stageSubtitle(stage: PipelineStageDefinition): string {
  if (stage.kind === "rule_hook") {
    return stage.hook ? hookLabel(stage.hook) : "";
  }
  return providerLabel(stage.provider);
}

function stageMeta(stage: PipelineStageDefinition): string {
  const parts: string[] = [];
  if (stage.kind === "recall") {
    const policy = stage.failure_policy ?? "required";
    parts.push(policy === "fail_open" ? t("rules.pipeline.failureFailOpen") : t("rules.pipeline.failureRequired"));
  } else if (stage.kind === "rank" || stage.kind === "rerank" || stage.kind === "ad_mix") {
    const policy = stage.failure_policy ?? "fail_open";
    parts.push(policy === "required" ? t("rules.pipeline.failureRequired") : t("rules.pipeline.failureFailOpen"));
  } else if (stage.kind === "fusion") {
    const rrfK = stage.config?.rrf_k;
    if ((stage.provider ?? "rrf") === "rrf" && rrfK !== undefined) {
      parts.push(`k=${String(rrfK)}`);
    }
  }
  if (stage.timeout_ms !== undefined && stage.kind !== "rule_hook") {
    parts.push(`${stage.timeout_ms}ms`);
  }
  if (stage.max_candidates !== undefined && stage.kind !== "rule_hook") {
    parts.push(`≤${stage.max_candidates}`);
  }
  return parts.join(" · ");
}

function traceStatusLabel(status: string): string {
  const key = `rules.sandbox.stageStatuses.${status}`;
  return te(key) ? t(key) : status;
}

function traceStatusTone(status: string): StatusTone {
  if (status === "ok") return "success";
  if (status === "failed_open") return "warning";
  return "neutral";
}

function warningCodeLabel(code: string): string {
  const key = `rules.sandbox.warningCodes.${code}`;
  return te(key) ? t(key) : code;
}

function diffStatusLabel(status: DiffStatus): string {
  const map: Record<DiffStatus, string> = {
    added: t("ux.rules.swimlane.diffAdded"),
    modified: t("ux.rules.swimlane.diffModified"),
    removed: t("ux.rules.swimlane.diffRemoved"),
    unchanged: t("ux.rules.swimlane.diffUnchanged"),
  };
  return map[status];
}

function diffStatusTone(status: DiffStatus): StatusTone {
  if (status === "added") return "success";
  if (status === "modified") return "warning";
  if (status === "removed") return "danger";
  return "neutral";
}

function kindAccentClass(kind: string): string {
  if (kind === "recall") return "sw-node--recall";
  if (kind === "fusion") return "sw-node--fusion";
  if (kind === "rule_hook") return "sw-node--hook";
  if (kind === "rank" || kind === "rerank") return "sw-node--rank";
  if (kind === "ad_mix") return "sw-node--ad";
  return "";
}

function kindBadgeTone(kind: string): StatusTone {
  if (kind === "recall") return "accent";
  if (kind === "fusion") return "info";
  if (kind === "rule_hook") return "warning";
  if (kind === "ad_mix") return "neutral";
  return "success";
}

function warningMessage(warning: PipelineWarning): string {
  if (warning.code === "misplaced_pre_recall") {
    return t("ux.rules.swimlane.warnMisplacedPreRecall", { stage: warning.stageId ?? "" });
  }
  if (warning.code === "missing_required_hook") {
    return t("ux.rules.swimlane.warnMissingHook", { hook: hookLabel(warning.hook ?? "") });
  }
  if (warning.code === "parallel_recall_without_fusion") {
    return t("ux.rules.swimlane.warnParallelNoFusion", { group: warning.group ?? "" });
  }
  return t("ux.rules.swimlane.warnDuplicateId", { stage: warning.stageId ?? "" });
}

function handleNodeClick(stage: PipelineStageDefinition) {
  if (props.mode === "readonly" && stage.kind === "rule_hook" && stage.hook) {
    emit("drilldownHook", stage.hook);
  }
  emit("select", stage.stage_id);
}

function triggerInsert(
  popoverKey: string,
  afterIndex: number,
  kind: PipelineStageKind,
  hook?: string,
) {
  openInsertKey.value = null;
  emit("insert", { afterIndex, kind, ...(hook ? { hook } : {}) });
}

function afterIndexForColumn(colIndex: number): number {
  const col = regularColumns.value[colIndex];
  if (!col || col.stages.length === 0) return -1;
  return col.stages[col.stages.length - 1]!.index;
}

function canAddParallelRecall(col: SwimlaneColumn): boolean {
  return props.mode === "edit" && col.stages.every((entry) => entry.stage.kind === "recall");
}

function isFirstColumn(colIndex: number): boolean {
  return colIndex === 0;
}

function isLastColumn(colIndex: number): boolean {
  return colIndex === regularColumns.value.length - 1;
}

function hookSummary(hook?: string): HookRuleCountSummary | null {
  if (!hook) return null;
  return props.hookRuleCounts?.[hook] ?? null;
}

function traceFor(stageId: string): SandboxStageTrace | null {
  return traceByStageId.value.get(stageId) ?? null;
}

function isDiffRemoved(item: SwimlaneDiffItem): boolean {
  return item.status === "removed";
}
</script>

<template>
  <div
    class="sw-root"
    :class="{ 'sw-root--compact': compact }"
    :data-test="`pipeline-swimlane-${mode}`"
  >
    <!-- Semantic warnings strip (edit mode) -->
    <div
      v-if="mode === 'edit' && warnings.length > 0"
      class="sw-warnings"
      data-test="pipeline-swimlane-warnings"
    >
      <div v-for="(warn, wIdx) in warnings" :key="`${warn.code}-${wIdx}`" class="sw-warning-item">
        <StatusBadge :label="t('ux.rules.swimlane.warningsTitle')" tone="warning" />
        <span>{{ warningMessage(warn) }}</span>
      </div>
    </div>

    <div class="sw-scroll">
      <div
        class="sw-track"
        :style="{ minHeight: `${laneHeight + (mode === 'edit' ? 36 : 0)}px` }"
      >
        <!-- Start anchor: Query -->
        <div class="sw-anchor-wrap" :style="{ height: `${laneHeight}px` }">
          <div class="sw-anchor sw-anchor--start">
            <span class="sw-anchor__dot" />
            <span class="sl-mono">{{ t("ux.rules.swimlane.queryNode") }}</span>
          </div>
        </div>

        <!-- Empty state in edit mode -->
        <template v-if="columnCounts.length === 0">
          <div class="sw-connector-wrap" :style="{ height: `${laneHeight}px` }">
            <svg
              class="sw-connector"
              :width="connectorFor(1, 1).width"
              :height="connectorFor(1, 1).height"
            >
              <path
                v-for="(d, pIdx) in connectorFor(1, 1).paths"
                :key="pIdx"
                :d="d"
                class="sw-edge"
              />
            </svg>
            <ElPopover
              v-if="mode === 'edit'"
              placement="bottom"
              :width="220"
              trigger="click"
              :visible="openInsertKey === 'empty'"
              @update:visible="(val: boolean) => (openInsertKey = val ? 'empty' : null)"
            >
              <template #reference>
                <button
                  type="button"
                  class="sw-insert-btn"
                  data-test="swimlane-insert-start"
                  :title="t('ux.rules.swimlane.insertStageTitle')"
                >
                  +
                </button>
              </template>
              <div class="sw-insert-menu">
                <div class="sw-insert-menu__title">{{ t("ux.rules.swimlane.insertStageTitle") }}</div>
                <button
                  v-for="opt in INSERT_OPTIONS"
                  :key="`${opt.kind}-${opt.hook ?? ''}`"
                  type="button"
                  class="sw-insert-menu__item"
                  @click="triggerInsert('empty', -1, opt.kind, opt.hook)"
                >
                  {{ t(opt.labelKey) }}
                </button>
              </div>
            </ElPopover>
          </div>
        </template>

        <!-- DIFF MODE COLUMNS -->
        <template v-else-if="mode === 'diff'">
          <template v-for="(col, colIndex) in diffColumns" :key="col.key">
            <div class="sw-connector-wrap" :style="{ height: `${laneHeight}px` }">
              <svg
                class="sw-connector"
                :width="connectorFor(colIndex === 0 ? 1 : diffColumns[colIndex - 1]!.items.length, col.items.length).width"
                :height="connectorFor(colIndex === 0 ? 1 : diffColumns[colIndex - 1]!.items.length, col.items.length).height"
              >
                <path
                  v-for="(d, pIdx) in connectorFor(colIndex === 0 ? 1 : diffColumns[colIndex - 1]!.items.length, col.items.length).paths"
                  :key="pIdx"
                  :d="d"
                  class="sw-edge"
                />
              </svg>
            </div>

            <div
              class="sw-col"
              :class="{ 'sw-col--parallel': Boolean(col.parallelGroup) }"
              :style="{ width: `${cardWidthPx}px`, minHeight: `${laneHeight}px` }"
            >
              <div
                v-if="col.parallelGroup"
                class="sw-parallel-label sl-mono"
              >
                {{ t("ux.rules.swimlane.parallelBadge", { count: col.items.length }) }}
              </div>
              <div
                class="sw-col__stack"
                :style="{ gap: `${rowGapPx}px`, height: `${laneHeight}px` }"
              >
                <div
                  v-for="item in col.items"
                  :key="`diff-${item.stage_id}-${item.status}`"
                  class="sw-node"
                  :class="[
                    kindAccentClass(item.stage.kind),
                    `sw-node--diff-${item.status}`,
                    { 'sw-node--removed': isDiffRemoved(item) },
                  ]"
                  :style="{ width: `${cardWidthPx}px`, height: `${rowHeightPx}px` }"
                  :data-test="`swimlane-diff-node-${item.stage_id}`"
                >
                  <span class="sw-port sw-port--in" />
                  <span class="sw-port sw-port--out" />
                  <div class="sw-node__head">
                    <span class="sw-node__title sl-mono">{{ item.stage_id }}</span>
                    <StatusBadge
                      v-if="item.status !== 'unchanged'"
                      :label="diffStatusLabel(item.status)"
                      :tone="diffStatusTone(item.status)"
                    />
                  </div>
                  <div class="sw-node__sub">
                    <StatusBadge :label="kindLabel(item.stage.kind)" :tone="kindBadgeTone(item.stage.kind)" />
                    <span v-if="stageSubtitle(item.stage)" class="sw-node__provider">
                      {{ stageSubtitle(item.stage) }}
                    </span>
                  </div>
                  <div v-if="item.changedFields.length > 0" class="sw-node__meta sl-mono">
                    {{ item.changedFields.join(", ") }}
                  </div>
                  <div v-else class="sw-node__meta">{{ stageMeta(item.stage) }}</div>
                </div>
              </div>
            </div>
          </template>
        </template>

        <!-- EDIT / TRACE / READONLY COLUMNS -->
        <template v-else>
          <template v-for="(col, colIndex) in regularColumns" :key="col.key">
            <!-- Connector + optional insert anchor BEFORE this column -->
            <div class="sw-connector-wrap" :style="{ height: `${laneHeight}px` }">
              <svg
                class="sw-connector"
                :width="connectorFor(colIndex === 0 ? 1 : regularColumns[colIndex - 1]!.stages.length, col.stages.length).width"
                :height="connectorFor(colIndex === 0 ? 1 : regularColumns[colIndex - 1]!.stages.length, col.stages.length).height"
              >
                <path
                  v-for="(d, pIdx) in connectorFor(colIndex === 0 ? 1 : regularColumns[colIndex - 1]!.stages.length, col.stages.length).paths"
                  :key="pIdx"
                  :d="d"
                  class="sw-edge"
                />
              </svg>
              <ElPopover
                v-if="mode === 'edit'"
                placement="bottom"
                :width="210"
                trigger="click"
                :visible="openInsertKey === `before-${colIndex}`"
                @update:visible="(val: boolean) => (openInsertKey = val ? `before-${colIndex}` : null)"
              >
                <template #reference>
                  <button
                    type="button"
                    class="sw-insert-btn"
                    :data-test="`swimlane-insert-${colIndex}`"
                    :title="
                      colIndex === 0
                        ? t('ux.rules.swimlane.insertBefore')
                        : t('ux.rules.swimlane.insertAfter', {
                            stage: regularColumns[colIndex - 1]!.stages[0]?.stage.stage_id ?? '',
                          })
                    "
                  >
                    +
                  </button>
                </template>
                <div class="sw-insert-menu">
                  <div class="sw-insert-menu__title">{{ t("ux.rules.swimlane.insertStageTitle") }}</div>
                  <button
                    v-for="opt in INSERT_OPTIONS"
                    :key="`${opt.kind}-${opt.hook ?? ''}`"
                    type="button"
                    class="sw-insert-menu__item"
                    :data-test="`swimlane-insert-option-${opt.kind}${opt.hook ? '-' + opt.hook : ''}`"
                    @click="
                      triggerInsert(
                        `before-${colIndex}`,
                        colIndex === 0 ? -1 : afterIndexForColumn(colIndex - 1),
                        opt.kind,
                        opt.hook,
                      )
                    "
                  >
                    {{ t(opt.labelKey) }}
                  </button>
                </div>
              </ElPopover>
            </div>

            <!-- Column stack -->
            <div
              class="sw-col"
              :class="{ 'sw-col--parallel': Boolean(col.parallelGroup) }"
              :style="{ width: `${cardWidthPx}px`, minHeight: `${laneHeight}px` }"
              :data-test="col.parallelGroup ? `swimlane-parallel-${col.parallelGroup}` : `swimlane-col-${colIndex}`"
            >
              <div
                v-if="col.parallelGroup"
                class="sw-parallel-label sl-mono"
              >
                {{ t("ux.rules.swimlane.parallelBadge", { count: col.stages.length }) }}
              </div>
              <div
                class="sw-col__stack"
                :style="{ gap: `${rowGapPx}px`, height: `${laneHeight}px` }"
              >
                <div
                  v-for="(entry, rowIdx) in col.stages"
                  :key="`${entry.stage.stage_id}-${entry.index}`"
                  class="sw-node"
                  :class="[
                    kindAccentClass(entry.stage.kind),
                    {
                      'sw-node--selected': selectedStageId === entry.stage.stage_id,
                      'sw-node--clickable': mode === 'edit' || mode === 'readonly',
                      'sw-node--compact': compact,
                      'sw-node--failed-open': mode === 'trace' && traceFor(entry.stage.stage_id)?.status === 'failed_open',
                    },
                  ]"
                  :style="{ width: `${cardWidthPx}px`, height: `${rowHeightPx}px` }"
                  :data-test="
                    mode === 'trace'
                      ? `sandbox-stage-trace-${entry.stage.stage_id}`
                      : `pipeline-editor-stage-${entry.index}`
                  "
                  @click="handleNodeClick(entry.stage)"
                >
                  <span class="sw-port sw-port--in" />
                  <span class="sw-port sw-port--out" />

                  <div class="sw-node__head">
                    <button
                      type="button"
                      class="sw-node__title sl-mono"
                      @click.stop="handleNodeClick(entry.stage)"
                    >
                      {{ entry.stage.stage_id }}
                    </button>
                    <div v-if="mode === 'edit'" class="sw-node__actions" @click.stop>
                      <button
                        v-if="col.parallelGroup"
                        type="button"
                        class="sw-icon-btn"
                        :disabled="rowIdx === 0"
                        :title="t('ux.rules.swimlane.moveUp')"
                        :data-test="`pipeline-stage-up-${entry.index}`"
                        @click="emit('move', { index: entry.index, direction: 'up' })"
                      >
                        ↑
                      </button>
                      <button
                        v-else
                        type="button"
                        class="sw-icon-btn"
                        :disabled="isFirstColumn(colIndex)"
                        :title="t('ux.rules.swimlane.moveLeft')"
                        :data-test="`pipeline-stage-up-${entry.index}`"
                        @click="emit('move', { index: entry.index, direction: 'left' })"
                      >
                        ←
                      </button>
                      <button
                        v-if="col.parallelGroup"
                        type="button"
                        class="sw-icon-btn"
                        :disabled="rowIdx === col.stages.length - 1"
                        :title="t('ux.rules.swimlane.moveDown')"
                        :data-test="`pipeline-stage-down-${entry.index}`"
                        @click="emit('move', { index: entry.index, direction: 'down' })"
                      >
                        ↓
                      </button>
                      <button
                        v-else
                        type="button"
                        class="sw-icon-btn"
                        :disabled="isLastColumn(colIndex)"
                        :title="t('ux.rules.swimlane.moveRight')"
                        :data-test="`pipeline-stage-down-${entry.index}`"
                        @click="emit('move', { index: entry.index, direction: 'right' })"
                      >
                        →
                      </button>
                      <button
                        type="button"
                        class="sw-icon-btn sw-icon-btn--danger"
                        :title="t('ux.rules.swimlane.removeStage')"
                        :data-test="`pipeline-stage-remove-${entry.index}`"
                        @click="emit('remove', entry.index)"
                      >
                        ×
                      </button>
                    </div>
                    <StatusBadge
                      v-else-if="mode === 'trace' && traceFor(entry.stage.stage_id)"
                      :label="traceStatusLabel(traceFor(entry.stage.stage_id)!.status)"
                      :tone="traceStatusTone(traceFor(entry.stage.stage_id)!.status)"
                    />
                  </div>

                  <div class="sw-node__sub">
                    <StatusBadge :label="kindLabel(entry.stage.kind)" :tone="kindBadgeTone(entry.stage.kind)" />
                    <span v-if="stageSubtitle(entry.stage)" class="sw-node__provider">
                      {{ stageSubtitle(entry.stage) }}
                    </span>
                  </div>

                  <!-- Bottom line depends on mode -->
                  <div v-if="mode === 'trace' && traceFor(entry.stage.stage_id)" class="sw-node__meta">
                    <span class="sl-mono">
                      {{ t("ux.rules.swimlane.traceDuration", { ms: traceFor(entry.stage.stage_id)!.duration_ms }) }}
                    </span>
                    <span class="sl-mono">
                      {{
                        t("ux.rules.swimlane.traceFunnel", {
                          input: traceFor(entry.stage.stage_id)!.input_count,
                          output: traceFor(entry.stage.stage_id)!.output_count,
                        })
                      }}
                    </span>
                    <span
                      v-if="entry.stage.kind === 'rule_hook' && (hookSummary(entry.stage.hook)?.total ?? 0) > 0"
                      class="sl-mono"
                    >
                      {{ t("ux.rules.swimlane.hookCountSingle", { count: hookSummary(entry.stage.hook)!.total }) }}
                    </span>
                    <span
                      v-if="traceFor(entry.stage.stage_id)!.warning_code"
                      class="sw-node__warn"
                      :title="traceFor(entry.stage.stage_id)!.warning_code"
                    >
                      {{ warningCodeLabel(traceFor(entry.stage.stage_id)!.warning_code!) }}
                    </span>
                  </div>
                  <div
                    v-else-if="entry.stage.kind === 'rule_hook' && hookSummary(entry.stage.hook)"
                    class="sw-node__meta"
                  >
                    <span class="sl-mono">
                      {{
                        hookSummary(entry.stage.hook)!.overlay > 0
                          ? t("ux.rules.swimlane.hookRuleSummary", {
                              main: hookSummary(entry.stage.hook)!.main,
                              overlay: hookSummary(entry.stage.hook)!.overlay,
                            })
                          : t("ux.rules.swimlane.hookCountSingle", {
                              count: hookSummary(entry.stage.hook)!.total,
                            })
                      }}
                    </span>
                  </div>
                  <div v-else class="sw-node__meta">
                    {{ stageMeta(entry.stage) || " " }}
                  </div>
                </div>
              </div>

              <!-- Recall column: Add parallel recall branch -->
              <ElButton
                v-if="canAddParallelRecall(col)"
                size="small"
                text
                class="sw-add-parallel-btn"
                data-test="swimlane-add-parallel-recall"
                @click="
                  emit('addParallelRecall', {
                    columnIndex: colIndex,
                    parallelGroup: col.parallelGroup,
                    lastStageIndex: col.stages[col.stages.length - 1]!.index,
                  })
                "
              >
                + {{ t("ux.rules.swimlane.addParallelRecall") }}
              </ElButton>
            </div>
          </template>
        </template>

        <!-- Final connector to SERP + optional insert-at-end button -->
        <div
          v-if="columnCounts.length > 0"
          class="sw-connector-wrap"
          :style="{ height: `${laneHeight}px` }"
        >
          <svg
            class="sw-connector"
            :width="connectorFor(columnCounts[columnCounts.length - 1]!, 1).width"
            :height="connectorFor(columnCounts[columnCounts.length - 1]!, 1).height"
          >
            <path
              v-for="(d, pIdx) in connectorFor(columnCounts[columnCounts.length - 1]!, 1).paths"
              :key="pIdx"
              :d="d"
              class="sw-edge"
            />
          </svg>
          <ElPopover
            v-if="mode === 'edit'"
            placement="bottom"
            :width="210"
            trigger="click"
            :visible="openInsertKey === 'end'"
            @update:visible="(val: boolean) => (openInsertKey = val ? 'end' : null)"
          >
            <template #reference>
              <button
                type="button"
                class="sw-insert-btn"
                data-test="swimlane-insert-end"
                :title="t('ux.rules.swimlane.insertStageTitle')"
              >
                +
              </button>
            </template>
            <div class="sw-insert-menu">
              <div class="sw-insert-menu__title">{{ t("ux.rules.swimlane.insertStageTitle") }}</div>
              <button
                v-for="opt in INSERT_OPTIONS"
                :key="`${opt.kind}-${opt.hook ?? ''}`"
                type="button"
                class="sw-insert-menu__item"
                @click="triggerInsert('end', stages.length - 1, opt.kind, opt.hook)"
              >
                {{ t(opt.labelKey) }}
              </button>
            </div>
          </ElPopover>
        </div>

        <!-- End anchor: SERP -->
        <div class="sw-anchor-wrap" :style="{ height: `${laneHeight}px` }">
          <div class="sw-anchor sw-anchor--end">
            <span class="sl-mono">{{ t("ux.rules.swimlane.serpNode") }}</span>
            <span class="sw-anchor__dot" />
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sw-root {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 100%;
}

.sw-warnings {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border-radius: var(--radius-md, 8px);
  background: var(--warning-soft);
  border: 1px solid var(--warning);
  font-size: 12px;
  color: var(--text);
}

.sw-warning-item {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.sw-scroll {
  overflow-x: auto;
  padding: 20px 12px 14px;
  border: 1px solid var(--line);
  border-radius: var(--radius-md, 8px);
  background: var(--surface-raised);
}

.sw-root--compact .sw-scroll {
  padding: 18px 10px 10px;
  background: var(--surface-muted);
}

.sw-track {
  display: inline-flex;
  align-items: flex-start;
  min-width: 100%;
}

.sw-anchor-wrap {
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

.sw-anchor {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  background: var(--surface);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.sw-anchor__dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--accent);
}

.sw-connector-wrap {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.sw-connector {
  display: block;
  overflow: visible;
}

.sw-edge {
  fill: none;
  stroke: var(--line-strong);
  stroke-width: 1.5;
}

.sw-insert-btn {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 20px;
  height: 20px;
  border-radius: 999px;
  border: 1px solid var(--line-strong);
  background: var(--surface);
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: border-color 0.15s ease, color 0.15s ease, background 0.15s ease;
}

.sw-insert-btn:hover {
  border-color: var(--accent);
  color: var(--accent);
  background: var(--accent-soft);
}

.sw-insert-menu {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.sw-insert-menu__title {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  padding: 4px 8px;
}

.sw-insert-menu__item {
  text-align: left;
  border: none;
  background: transparent;
  color: var(--text);
  font-size: 13px;
  padding: 6px 8px;
  border-radius: 6px;
  cursor: pointer;
}

.sw-insert-menu__item:hover {
  background: var(--surface-hover);
}

.sw-col {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  flex-shrink: 0;
}

.sw-col__stack {
  display: flex;
  flex-direction: column;
  justify-content: center;
}

.sw-parallel-label {
  position: absolute;
  top: -12px;
  left: 4px;
  font-size: 10px;
  line-height: 1;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--accent-soft);
  color: var(--accent-on-tint);
  z-index: 2;
  white-space: nowrap;
}

.sw-add-parallel-btn {
  margin-top: 6px;
  justify-content: center;
  font-size: 11px;
}

.sw-node {
  position: relative;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 4px;
  padding: 10px 11px;
  border: 1px solid var(--line);
  border-left-width: 3px;
  border-radius: var(--radius-md, 8px);
  background: var(--surface);
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.sw-node--compact {
  padding: 8px 9px;
}

.sw-node--clickable {
  cursor: pointer;
}

.sw-node--clickable:hover {
  border-color: var(--line-strong);
}

.sw-node--selected {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.sw-node--recall {
  border-left-color: var(--accent);
}

.sw-node--fusion {
  border-left-color: var(--violet);
}

.sw-node--hook {
  border-left-color: var(--warning);
}

.sw-node--rank {
  border-left-color: var(--success);
}

.sw-node--ad {
  border-left-color: var(--line-tertiary);
}

.sw-node--failed-open {
  border-color: var(--warning);
  background: var(--warning-soft);
}

.sw-node--diff-added {
  border-color: var(--success);
  background: var(--success-soft);
}

.sw-node--diff-modified {
  border-color: var(--warning);
  background: var(--warning-soft);
}

.sw-node--diff-removed {
  border-color: var(--danger);
  background: var(--danger-soft);
  opacity: 0.85;
}

.sw-node--removed .sw-node__title {
  text-decoration: line-through;
}

.sw-port {
  position: absolute;
  top: 50%;
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--surface);
  border: 1.5px solid var(--line-strong);
  transform: translateY(-50%);
}

.sw-port--in {
  left: -4px;
}

.sw-port--out {
  right: -4px;
}

.sw-node__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  min-width: 0;
}

.sw-node__title {
  border: 0;
  background: transparent;
  padding: 0;
  text-align: left;
  cursor: pointer;
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sw-node__title:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
  border-radius: 2px;
}

.sw-node__actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.sw-icon-btn {
  border: none;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  padding: 0 3px;
  font-size: 12px;
  line-height: 1.2;
  border-radius: 4px;
}

.sw-icon-btn:hover:not(:disabled) {
  background: var(--surface-hover);
  color: var(--text);
}

.sw-icon-btn:disabled {
  opacity: 0.3;
  cursor: not-allowed;
}

.sw-icon-btn--danger:hover:not(:disabled) {
  color: var(--danger-on-tint);
  background: var(--danger-soft);
}

.sw-node__sub {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.sw-node__provider {
  font-size: 11px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sw-node__meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: var(--text-muted);
}

.sw-node__warn {
  color: var(--warning-on-tint);
  font-weight: 500;
}
</style>
