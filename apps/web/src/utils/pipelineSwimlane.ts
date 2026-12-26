import type { PipelineStageDefinition, PipelineStageKind } from "../api/types";

export interface SwimlaneColumn {
  key: string;
  parallelGroup: string | null;
  stages: Array<{ stage: PipelineStageDefinition; index: number }>;
}

export type DiffStatus = "added" | "modified" | "removed" | "unchanged";

export interface SwimlaneDiffItem {
  stage_id: string;
  kind: PipelineStageKind | string;
  status: DiffStatus;
  stage: PipelineStageDefinition;
  baselineStage?: PipelineStageDefinition;
  changedFields: string[];
}

export interface SwimlaneDiffColumn {
  key: string;
  parallelGroup: string | null;
  items: SwimlaneDiffItem[];
}

export interface PipelineWarning {
  code:
    | "misplaced_pre_recall"
    | "missing_required_hook"
    | "parallel_recall_without_fusion"
    | "duplicate_stage_id";
  stageId?: string;
  hook?: string;
  group?: string;
}

export const SWIMLANE_GEOMETRY = {
  cardWidth: 196,
  cardWidthCompact: 158,
  rowHeight: 108,
  rowHeightCompact: 78,
  rowGap: 14,
  rowGapCompact: 10,
  connectorWidth: 36,
  connectorWidthCompact: 26,
  headerHeight: 28,
} as const;

export function groupStagesIntoColumns(stages: PipelineStageDefinition[]): SwimlaneColumn[] {
  const columns: SwimlaneColumn[] = [];
  let i = 0;
  while (i < stages.length) {
    const stage = stages[i]!;
    const group = stage.kind === "recall" && stage.parallel_group ? stage.parallel_group : null;
    if (group) {
      const grouped: SwimlaneColumn["stages"] = [];
      let j = i;
      while (
        j < stages.length &&
        stages[j]!.kind === "recall" &&
        stages[j]!.parallel_group === group
      ) {
        grouped.push({ stage: stages[j]!, index: j });
        j += 1;
      }
      columns.push({
        key: `group:${group}:${i}`,
        parallelGroup: group,
        stages: grouped,
      });
      i = j;
      continue;
    }
    columns.push({
      key: `stage:${stage.stage_id || i}:${i}`,
      parallelGroup: null,
      stages: [{ stage, index: i }],
    });
    i += 1;
  }
  return columns;
}

export function columnHeight(rowCount: number, compact = false): number {
  const count = Math.max(1, rowCount);
  const rh = compact ? SWIMLANE_GEOMETRY.rowHeightCompact : SWIMLANE_GEOMETRY.rowHeight;
  const rg = compact ? SWIMLANE_GEOMETRY.rowGapCompact : SWIMLANE_GEOMETRY.rowGap;
  return count * rh + (count - 1) * rg;
}

function slotCenterY(
  rowIndex: number,
  rowCount: number,
  maxHeight: number,
  compact: boolean,
): number {
  const rh = compact ? SWIMLANE_GEOMETRY.rowHeightCompact : SWIMLANE_GEOMETRY.rowHeight;
  const rg = compact ? SWIMLANE_GEOMETRY.rowGapCompact : SWIMLANE_GEOMETRY.rowGap;
  const selfH = columnHeight(rowCount, compact);
  const topOffset = (maxHeight - selfH) / 2;
  return topOffset + rowIndex * (rh + rg) + rh / 2;
}

export function computeConnectorPaths(
  prevCount: number,
  nextCount: number,
  maxHeight: number,
  compact = false,
): { width: number; height: number; paths: string[] } {
  const width = compact
    ? SWIMLANE_GEOMETRY.connectorWidthCompact
    : SWIMLANE_GEOMETRY.connectorWidth;
  const safePrev = Math.max(1, prevCount);
  const safeNext = Math.max(1, nextCount);
  const midX = width / 2;
  const paths: string[] = [];

  const addCurve = (y1: number, y2: number) => {
    paths.push(`M 0 ${y1.toFixed(1)} C ${midX.toFixed(1)} ${y1.toFixed(1)}, ${midX.toFixed(1)} ${y2.toFixed(1)}, ${width} ${y2.toFixed(1)}`);
  };

  if (safePrev === 1 && safeNext === 1) {
    const y = maxHeight / 2;
    addCurve(y, y);
  } else if (safePrev === 1) {
    const y1 = maxHeight / 2;
    for (let j = 0; j < safeNext; j += 1) {
      addCurve(y1, slotCenterY(j, safeNext, maxHeight, compact));
    }
  } else if (safeNext === 1) {
    const y2 = maxHeight / 2;
    for (let i = 0; i < safePrev; i += 1) {
      addCurve(slotCenterY(i, safePrev, maxHeight, compact), y2);
    }
  } else {
    for (let i = 0; i < safePrev; i += 1) {
      const y1 = slotCenterY(i, safePrev, maxHeight, compact);
      const targetIdx = Math.min(i, safeNext - 1);
      addCurve(y1, slotCenterY(targetIdx, safeNext, maxHeight, compact));
    }
    if (safeNext > safePrev) {
      for (let j = safePrev; j < safeNext; j += 1) {
        addCurve(
          slotCenterY(safePrev - 1, safePrev, maxHeight, compact),
          slotCenterY(j, safeNext, maxHeight, compact),
        );
      }
    }
  }

  return { width, height: Math.max(1, maxHeight), paths };
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

function diffStageFields(
  base: PipelineStageDefinition,
  cand: PipelineStageDefinition,
): string[] {
  const fields: Array<keyof PipelineStageDefinition> = [
    "kind",
    "provider",
    "hook",
    "parallel_group",
    "failure_policy",
    "timeout_ms",
    "max_candidates",
    "tunables",
    "config",
  ];
  const changed: string[] = [];
  for (const field of fields) {
    if (stableStringify(base[field]) !== stableStringify(cand[field])) {
      changed.push(field);
    }
  }
  return changed;
}

export function buildSwimlaneDiffColumns(
  baselineStages: PipelineStageDefinition[],
  candidateStages: PipelineStageDefinition[],
): SwimlaneDiffColumn[] {
  const baseById = new Map(baselineStages.map((s) => [s.stage_id, s]));
  const candIds = new Set(candidateStages.map((s) => s.stage_id));

  // Build candidate items with status.
  const candItems: SwimlaneDiffItem[] = candidateStages.map((stage) => {
    const base = baseById.get(stage.stage_id);
    if (!base) {
      return {
        stage_id: stage.stage_id,
        kind: stage.kind,
        status: "added",
        stage,
        changedFields: [],
      };
    }
    const changedFields = diffStageFields(base, stage);
    return {
      stage_id: stage.stage_id,
      kind: stage.kind,
      status: changedFields.length > 0 ? "modified" : "unchanged",
      stage,
      baselineStage: base,
      changedFields,
    };
  });

  // Insert removed baseline stages near their original predecessor.
  const merged: SwimlaneDiffItem[] = [...candItems];
  baselineStages.forEach((base, baseIndex) => {
    if (candIds.has(base.stage_id)) return;
    const prevBase = baseIndex > 0 ? baselineStages[baseIndex - 1] : undefined;
    const insertAfter = prevBase
      ? merged.findIndex((item) => item.stage_id === prevBase.stage_id)
      : -1;
    const removedItem: SwimlaneDiffItem = {
      stage_id: base.stage_id,
      kind: base.kind,
      status: "removed",
      stage: base,
      baselineStage: base,
      changedFields: [],
    };
    if (insertAfter >= 0) {
      merged.splice(insertAfter + 1, 0, removedItem);
    } else {
      merged.splice(Math.min(baseIndex, merged.length), 0, removedItem);
    }
  });

  // Group contiguous same-parallel_group recall items into columns.
  const columns: SwimlaneDiffColumn[] = [];
  let i = 0;
  while (i < merged.length) {
    const item = merged[i]!;
    const group =
      item.stage.kind === "recall" && item.stage.parallel_group
        ? item.stage.parallel_group
        : null;
    if (group) {
      const items: SwimlaneDiffItem[] = [];
      let j = i;
      while (
        j < merged.length &&
        merged[j]!.stage.kind === "recall" &&
        merged[j]!.stage.parallel_group === group
      ) {
        items.push(merged[j]!);
        j += 1;
      }
      columns.push({ key: `diff-group:${group}:${i}`, parallelGroup: group, items });
      i = j;
      continue;
    }
    columns.push({ key: `diff-stage:${item.stage_id}:${i}`, parallelGroup: null, items: [item] });
    i += 1;
  }
  return columns;
}

export function generateUniqueStageId(
  kind: PipelineStageKind,
  existingIds: Iterable<string>,
  opts: { hook?: string; provider?: string } = {},
): string {
  const taken = new Set(existingIds);
  let base = "stage";
  if (kind === "rule_hook") {
    const hookMap: Record<string, string> = {
      pre_recall: "query_rules",
      post_recall: "recall_rules",
      score_adjust: "score_rules",
      finalize: "finalize_rules",
    };
    base = hookMap[opts.hook ?? "post_recall"] ?? "rule_hook";
  } else if (kind === "recall") {
    base = opts.provider === "adapter_broad" ? "broad_recall" : "primary_recall";
  } else if (kind === "fusion") {
    base = "recall_fusion";
  } else if (kind === "rank") {
    base = "baseline_rank";
  } else if (kind === "rerank") {
    base = "semantic_rerank";
  } else if (kind === "ad_mix") {
    base = "ad_mix";
  }
  if (!taken.has(base)) return base;
  let seq = 2;
  while (taken.has(`${base}_${seq}`)) seq += 1;
  return `${base}_${seq}`;
}

export function createSmartStageDefault(
  kind: PipelineStageKind,
  existingIds: Iterable<string>,
  opts: {
    hook?: string;
    provider?: string;
    parallelGroup?: string;
    firstExternalProvider?: string;
    isSecondaryRecall?: boolean;
  } = {},
): PipelineStageDefinition {
  if (kind === "rule_hook") {
    const hook = opts.hook ?? "post_recall";
    return {
      stage_id: generateUniqueStageId("rule_hook", existingIds, { hook }),
      kind: "rule_hook",
      hook,
    };
  }
  if (kind === "recall") {
    const provider =
      opts.provider ?? (opts.isSecondaryRecall ? "adapter_broad" : "adapter");
    const isBroad = provider === "adapter_broad";
    return {
      stage_id: generateUniqueStageId("recall", existingIds, { provider }),
      kind: "recall",
      provider,
      ...(opts.parallelGroup ? { parallel_group: opts.parallelGroup } : {}),
      failure_policy: opts.isSecondaryRecall || isBroad ? "fail_open" : "required",
      timeout_ms: opts.isSecondaryRecall || isBroad ? 350 : 800,
      ...(isBroad ? { config: { score_scale: 0.85 } } : {}),
    };
  }
  if (kind === "fusion") {
    return {
      stage_id: generateUniqueStageId("fusion", existingIds),
      kind: "fusion",
      provider: opts.provider ?? "rrf",
      max_candidates: 80,
      config: { rrf_k: 60 },
      tunables: { rrf_k: { type: "number", default: 60, min: 10, max: 200 } },
    };
  }
  if (kind === "rank") {
    return {
      stage_id: generateUniqueStageId("rank", existingIds),
      kind: "rank",
      provider: opts.provider ?? "baseline",
      failure_policy: "fail_open",
    };
  }
  if (kind === "rerank") {
    return {
      stage_id: generateUniqueStageId("rerank", existingIds),
      kind: "rerank",
      provider: opts.provider ?? opts.firstExternalProvider ?? "rest_json",
      failure_policy: "fail_open",
      timeout_ms: 350,
      config: { top_n: 30 },
    };
  }
  // ad_mix
  return {
    stage_id: generateUniqueStageId("ad_mix", existingIds),
    kind: "ad_mix",
    provider: opts.provider ?? opts.firstExternalProvider ?? "rest_json",
    failure_policy: "fail_open",
    timeout_ms: 200,
    config: { slots: [2, 5], max_ads: 2 },
  };
}

export function analyzePipelineWarnings(
  stages: PipelineStageDefinition[],
  requiredHooks: Iterable<string> = [],
): PipelineWarning[] {
  const warnings: PipelineWarning[] = [];
  const seenIds = new Set<string>();
  const presentHooks = new Set<string>();
  let firstRecallIndex = -1;

  stages.forEach((stage, index) => {
    if (stage.stage_id) {
      if (seenIds.has(stage.stage_id)) {
        warnings.push({ code: "duplicate_stage_id", stageId: stage.stage_id });
      }
      seenIds.add(stage.stage_id);
    }
    if (stage.kind === "recall" && firstRecallIndex === -1) {
      firstRecallIndex = index;
    }
    if (stage.kind === "rule_hook" && stage.hook) {
      presentHooks.add(stage.hook);
      if (stage.hook === "pre_recall" && firstRecallIndex !== -1 && index > firstRecallIndex) {
        warnings.push({ code: "misplaced_pre_recall", stageId: stage.stage_id, hook: "pre_recall" });
      }
    }
  });

  for (const hook of requiredHooks) {
    if (!presentHooks.has(hook)) {
      warnings.push({ code: "missing_required_hook", hook });
    }
  }

  const columns = groupStagesIntoColumns(stages);
  columns.forEach((col, colIndex) => {
    if (col.parallelGroup && col.stages.length > 1) {
      const nextCol = columns[colIndex + 1];
      const hasFusionNext = Boolean(nextCol && nextCol.stages.some((s) => s.stage.kind === "fusion"));
      if (!hasFusionNext) {
        warnings.push({ code: "parallel_recall_without_fusion", group: col.parallelGroup });
      }
    }
  });

  return warnings;
}

export function deriveSlugFromName(name: string, templateId?: string): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-+/g, "-");
  if (ascii && /^[a-z0-9]/.test(ascii)) {
    return ascii.slice(0, 48).replace(/-+$/g, "");
  }
  if (templateId && templateId.trim() !== "") {
    return `${templateId.trim()}-custom`;
  }
  return "custom-pipeline";
}
