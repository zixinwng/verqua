import { randomHex, randomId, resolveTenantProject, type PlatformDatabase, type ProjectRow } from "@verqua/platform";
import { bucketFor, resolveUnitId } from "@verqua/runtime";
import { queryHash, type AssignmentUnit, type UserContext } from "@verqua/shared";
import { ExperimentError } from "./errors.js";
import {
  defaultPrimaryMetricForProfile,
  normalizeGuardrailConfigs,
  validateExperimentMetricBindings,
  type ExperimentGuardrailRule,
  type ExperimentProfile,
} from "./metrics.js";
import {
  matchesTargeting,
  validateTargetingInput,
  type TargetingContext,
} from "./targeting.js";

export type ExperimentStatus = "draft" | "running" | "paused" | "concluded" | "archived";
export type UnallocatedMode = "control" | "none";

export interface ExperimentLayerRow {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  description: string | null;
  salt: string;
  allocation_version: number;
  created_at: string;
  updated_at: string;
}

export interface ExperimentVariantRow {
  id: string;
  experiment_id: string;
  variant_key: string;
  name: string;
  sub_start: number;
  sub_end: number;
  is_control: boolean;
  ruleset_version: string | null;
  payload: string;
  algorithm_params_json?: string;
  created_at: string;
}

export interface ExperimentRow {
  id: string;
  tenant_id: string;
  project_id: string;
  layer_id: string;
  name: string;
  description: string | null;
  status: ExperimentStatus;
  range_start: number;
  range_end: number;
  unallocated: UnallocatedMode;
  assignment_unit: AssignmentUnit;
  targeting: string;
  trigger: string;
  query_set: string | null;
  config_version: number;
  guardrail_zero_result_max: number | null;
  guardrail_p95_latency_max_ms: number | null;
  guardrail_ctr_drop_max_rel: number | null;
  guardrail_error_rate_max: number | null;
  guardrail_auto_pause: number | boolean;
  analysis_params_json: string | null;
  experiment_profile: ExperimentProfile;
  primary_metric_id: string | null;
  secondary_metric_ids_json: string;
  guardrail_configs_json: string;
  query_set_id: string | null;
  linked_cluster_ids_json: string;
  decision: string | null;
  created_by: string | null;
  started_at: string | null;
  concluded_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ExperimentVariant {
  id: string;
  experiment_id: string;
  variant_key: string;
  name: string;
  sub_start: number;
  sub_end: number;
  is_control: boolean;
  ruleset_version: string | null;
  payload: unknown;
  algorithm_params: unknown;
  created_at: string;
}

export interface ExperimentDetail
  extends Omit<
    ExperimentRow,
    | "targeting"
    | "trigger"
    | "query_set"
    | "guardrail_auto_pause"
    | "analysis_params_json"
    | "secondary_metric_ids_json"
    | "guardrail_configs_json"
    | "linked_cluster_ids_json"
  > {
  targeting: unknown;
  trigger: unknown;
  query_set: unknown;
  guardrail_auto_pause: boolean;
  analysis_params: unknown;
  secondary_metric_ids: string[];
  guardrail_configs: ExperimentGuardrailRule[];
  linked_cluster_ids: string[];
  variants: ExperimentVariant[];
}

export const EXPERIMENT_COLUMNS =
  "id, tenant_id, project_id, layer_id, name, description, status, range_start, range_end, unallocated, assignment_unit, targeting, trigger, query_set, config_version, guardrail_zero_result_max, guardrail_p95_latency_max_ms, guardrail_ctr_drop_max_rel, guardrail_error_rate_max, guardrail_auto_pause, analysis_params_json, experiment_profile, primary_metric_id, secondary_metric_ids_json, guardrail_configs_json, query_set_id, linked_cluster_ids_json, decision, created_by, started_at, concluded_at, created_at, updated_at";

interface RawVariantRow extends Omit<ExperimentVariantRow, "is_control"> {
  is_control: number | boolean;
}

function safeParse(raw: string | null, fallback: unknown = null): unknown {
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function serializeVariant(row: RawVariantRow): ExperimentVariant {
  return {
    id: row.id,
    experiment_id: row.experiment_id,
    variant_key: row.variant_key,
    name: row.name,
    sub_start: row.sub_start,
    sub_end: row.sub_end,
    is_control: Boolean(row.is_control),
    ruleset_version: row.ruleset_version,
    payload: safeParse(row.payload, {}),
    algorithm_params: safeParse(row.algorithm_params_json ?? "{}", {}),
    created_at: row.created_at,
  };
}

export async function resolveExpProject(
  db: PlatformDatabase,
  tenantId: string,
  projectIdOrSlug?: string | null,
): Promise<ProjectRow> {
  const project = await resolveTenantProject(db, tenantId, projectIdOrSlug);
  if (!project) {
    throw new ExperimentError(404, "project_not_found", "project not found");
  }
  return project;
}

export async function createLayer(
  db: PlatformDatabase,
  input: {
    tenantId: string;
    projectId?: string;
    name: string;
    description?: string | null;
    salt?: string;
    now?: Date;
  },
): Promise<ExperimentLayerRow> {
  if (typeof input.name !== "string" || input.name.trim() === "") {
    throw new ExperimentError(400, "invalid_request", "name is required");
  }
  if (input.salt !== undefined && !/^[0-9a-f]{16}$/u.test(input.salt)) {
    throw new ExperimentError(400, "invalid_request", "salt must be 16 lowercase hex chars");
  }
  const project = await resolveExpProject(db, input.tenantId, input.projectId);
  const now = (input.now ?? new Date()).toISOString();
  const row: ExperimentLayerRow = {
    id: randomId("exp_layer"),
    tenant_id: input.tenantId,
    project_id: project.id,
    name: input.name.trim(),
    description: input.description ?? null,
    salt: input.salt ?? randomHex(8),
    allocation_version: 0,
    created_at: now,
    updated_at: now,
  };
  await db.run(
    `INSERT INTO exp_layers
      (id, tenant_id, project_id, name, description, salt, allocation_version, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.tenant_id,
      row.project_id,
      row.name,
      row.description,
      row.salt,
      row.allocation_version,
      row.created_at,
      row.updated_at,
    ],
  );
  return row;
}

export async function listLayers(
  db: PlatformDatabase,
  tenantId: string,
  projectId?: string,
): Promise<ExperimentLayerRow[]> {
  if (projectId) {
    return db.all<ExperimentLayerRow>(
      `SELECT id, tenant_id, project_id, name, description, salt, allocation_version, created_at, updated_at
       FROM exp_layers WHERE tenant_id = ? AND project_id = ? ORDER BY created_at ASC, id ASC`,
      [tenantId, projectId],
    );
  }
  return db.all<ExperimentLayerRow>(
    `SELECT id, tenant_id, project_id, name, description, salt, allocation_version, created_at, updated_at
     FROM exp_layers WHERE tenant_id = ? ORDER BY created_at ASC, id ASC`,
    [tenantId],
  );
}

async function loadVariants(
  db: PlatformDatabase,
  experimentId: string,
): Promise<ExperimentVariant[]> {
  const rows = await db.all<RawVariantRow>(
    `SELECT id, experiment_id, variant_key, name, sub_start, sub_end, is_control, ruleset_version, payload, algorithm_params_json, created_at
     FROM exp_variants WHERE experiment_id = ? ORDER BY sub_start ASC, id ASC`,
    [experimentId],
  );
  return rows.map(serializeVariant);
}

function parseStringList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is string => typeof entry === "string" && entry.trim() !== "",
    );
  } catch {
    return [];
  }
}

function parseGuardrailRules(raw: string | null | undefined): ExperimentGuardrailRule[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    try {
      return normalizeGuardrailConfigs(parsed);
    } catch {
      return [];
    }
  } catch {
    return [];
  }
}

function serializeExperiment(
  row: ExperimentRow,
  variants: ExperimentVariant[],
): ExperimentDetail {
  const {
    targeting,
    trigger,
    query_set,
    guardrail_auto_pause,
    analysis_params_json,
    secondary_metric_ids_json,
    guardrail_configs_json,
    linked_cluster_ids_json,
    ...rest
  } = row;
  return {
    ...rest,
    experiment_profile: (row.experiment_profile ?? "pure_search") as ExperimentProfile,
    primary_metric_id: row.primary_metric_id ?? null,
    guardrail_auto_pause: Boolean(guardrail_auto_pause),
    analysis_params: analysis_params_json === null ? null : safeParse(analysis_params_json, null),
    secondary_metric_ids: parseStringList(secondary_metric_ids_json),
    guardrail_configs: parseGuardrailRules(guardrail_configs_json),
    linked_cluster_ids: parseStringList(linked_cluster_ids_json),
    targeting: safeParse(targeting, {}),
    trigger: safeParse(trigger, { type: "always" }),
    query_set: query_set === null ? null : safeParse(query_set, null),
    variants,
  } as ExperimentDetail;
}

export async function getExperiment(
  db: PlatformDatabase,
  tenantId: string,
  experimentId: string,
): Promise<ExperimentDetail | null> {
  const row = await db.get<ExperimentRow>(
    `SELECT ${EXPERIMENT_COLUMNS}
     FROM exp_experiments WHERE id = ? AND tenant_id = ?`,
    [experimentId, tenantId],
  );
  if (!row) return null;
  return serializeExperiment(row, await loadVariants(db, experimentId));
}

export async function listExperiments(
  db: PlatformDatabase,
  tenantId: string,
  layerId?: string,
  projectId?: string,
): Promise<ExperimentDetail[]> {
  const clauses = ["tenant_id = ?"];
  const params: unknown[] = [tenantId];
  if (projectId) {
    clauses.push("project_id = ?");
    params.push(projectId);
  }
  if (layerId) {
    clauses.push("layer_id = ?");
    params.push(layerId);
  }
  const rows = await db.all<ExperimentRow>(
    `SELECT ${EXPERIMENT_COLUMNS}
     FROM exp_experiments WHERE ${clauses.join(" AND ")} ORDER BY created_at ASC, id ASC`,
    params,
  );
  const out: ExperimentDetail[] = [];
  for (const row of rows) {
    out.push(serializeExperiment(row, await loadVariants(db, row.id)));
  }
  return out;
}

export interface ExperimentVariantInput {
  variantKey?: string;
  variant_key?: string;
  key?: string;
  name?: string;
  weight?: number;
  subStart?: number;
  sub_start?: number;
  subEnd?: number;
  sub_end?: number;
  isControl?: boolean;
  is_control?: boolean;
  rulesetVersion?: string | null;
  ruleset_version?: string | null;
  payload?: unknown;
  algorithmParams?: unknown;
  algorithm_params?: unknown;
}

export interface ExperimentAnalysisParams {
  alpha?: number;
  power?: number;
  mde_rel?: number;
  primary_metric_id?: string | null;
  variance_reduction?: "none" | "cuped";
  multiple_testing?: "holm" | "bonferroni" | "bh" | "none";
}

export interface CreateExperimentInput {
  tenantId: string;
  projectId?: string;
  layerId: string;
  name: string;
  description?: string | null;
  status?: ExperimentStatus;
  rangeStart?: number;
  rangeEnd?: number;
  unallocated?: UnallocatedMode;
  assignmentUnit?: AssignmentUnit;
  targeting?: unknown;
  trigger?: unknown;
  querySet?: unknown;
  querySetId?: string | null;
  clusterId?: string | null;
  clusterIds?: string[];
  guardrailZeroResultMax?: number | null;
  guardrailP95LatencyMaxMs?: number | null;
  guardrailCtrDropMaxRel?: number | null;
  guardrailErrorRateMax?: number | null;
  guardrailAutoPause?: boolean;
  analysisParams?: ExperimentAnalysisParams | null;
  experimentProfile?: ExperimentProfile;
  primaryMetricId?: string | null;
  secondaryMetricIds?: string[];
  guardrailConfigs?: ExperimentGuardrailRule[];
  createdBy?: string | null;
  variants: ExperimentVariantInput[];
  now?: Date;
}

const ANALYSIS_VARIANCE = ["none", "cuped"] as const;
const ANALYSIS_MULTIPLE = ["holm", "bonferroni", "bh", "none"] as const;

export function normalizeAnalysisParams(
  raw: unknown,
): ExperimentAnalysisParams | null {
  if (raw === undefined || raw === null) return null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ExperimentError(400, "invalid_request", "analysis_params must be an object");
  }
  const record = raw as Record<string, unknown>;
  const out: ExperimentAnalysisParams = {};
  if (record.alpha !== undefined) {
    if (typeof record.alpha !== "number" || !(record.alpha > 0 && record.alpha < 1)) {
      throw new ExperimentError(400, "invalid_request", "analysis_params.alpha must be between 0 and 1");
    }
    out.alpha = record.alpha;
  }
  if (record.power !== undefined) {
    if (typeof record.power !== "number" || !(record.power > 0 && record.power < 1)) {
      throw new ExperimentError(400, "invalid_request", "analysis_params.power must be between 0 and 1");
    }
    out.power = record.power;
  }
  if (record.mde_rel !== undefined) {
    if (typeof record.mde_rel !== "number" || !(record.mde_rel > 0 && record.mde_rel < 1)) {
      throw new ExperimentError(400, "invalid_request", "analysis_params.mde_rel must be between 0 and 1");
    }
    out.mde_rel = record.mde_rel;
  }
  if (record.primary_metric_id !== undefined) {
    if (
      record.primary_metric_id !== null &&
      typeof record.primary_metric_id !== "string"
    ) {
      throw new ExperimentError(400, "invalid_request", "analysis_params.primary_metric_id must be a string");
    }
    out.primary_metric_id =
      typeof record.primary_metric_id === "string" && record.primary_metric_id.trim() !== ""
        ? record.primary_metric_id.trim()
        : null;
  }
  if (record.variance_reduction !== undefined) {
    if (
      typeof record.variance_reduction !== "string" ||
      !(ANALYSIS_VARIANCE as readonly string[]).includes(record.variance_reduction)
    ) {
      throw new ExperimentError(400, "invalid_request", "analysis_params.variance_reduction is invalid");
    }
    out.variance_reduction = record.variance_reduction as ExperimentAnalysisParams["variance_reduction"];
  }
  if (record.multiple_testing !== undefined) {
    if (
      typeof record.multiple_testing !== "string" ||
      !(ANALYSIS_MULTIPLE as readonly string[]).includes(record.multiple_testing)
    ) {
      throw new ExperimentError(400, "invalid_request", "analysis_params.multiple_testing is invalid");
    }
    out.multiple_testing = record.multiple_testing as ExperimentAnalysisParams["multiple_testing"];
  }
  return out;
}

export interface BucketConflict {
  id: string;
  name: string;
  status: string;
  range_start: number;
  range_end: number;
}

export async function findBucketConflicts(
  db: PlatformDatabase,
  tenantId: string,
  layerId: string,
  range: { start: number; end: number },
  excludeExperimentId?: string,
): Promise<BucketConflict[]> {
  const rows = await db.all<{
    id: string;
    name: string;
    status: string;
    range_start: number;
    range_end: number;
  }>(
    `SELECT id, name, status, range_start, range_end FROM exp_experiments
     WHERE tenant_id = ? AND layer_id = ? AND status IN ('running', 'paused')
       AND range_start < ? AND range_end > ?`,
    [tenantId, layerId, range.end, range.start],
  );
  return rows
    .filter((row) => row.id !== excludeExperimentId)
    .map((row) => ({
      id: row.id,
      name: row.name,
      status: row.status,
      range_start: Number(row.range_start),
      range_end: Number(row.range_end),
    }));
}

export async function assertNoBucketConflict(
  db: PlatformDatabase,
  tenantId: string,
  layerId: string,
  range: { start: number; end: number },
  excludeExperimentId?: string,
): Promise<void> {
  const conflicts = await findBucketConflicts(
    db,
    tenantId,
    layerId,
    range,
    excludeExperimentId,
  );
  if (conflicts.length > 0) {
    throw new ExperimentError(
      409,
      "bucket_conflict",
      `bucket range ${range.start}-${range.end} overlaps active experiment(s): ${conflicts.map((entry) => entry.id).join(", ")}`,
      {
        conflicting_experiment_ids: conflicts.map((entry) => entry.id),
        conflicting_experiments: conflicts,
        range,
      },
    );
  }
}

export interface OccupancySegment {
  start: number;
  end: number;
  kind: "occupied" | "free";
  experiment_id?: string;
  experiment_name?: string;
  status?: ExperimentStatus;
}

export interface LayerOccupancy {
  layer_id: string;
  project_id: string;
  total_buckets: number;
  experiments: Array<{
    id: string;
    name: string;
    status: ExperimentStatus;
    range_start: number;
    range_end: number;
  }>;
  segments: OccupancySegment[];
  free_ranges: Array<{ start: number; end: number }>;
  suggested_range: { start: number; end: number } | null;
  generated_at: string;
}

export async function getLayerOccupancy(
  db: PlatformDatabase,
  tenantId: string,
  layerId: string,
  options: { projectId?: string; width?: number; now?: Date } = {},
): Promise<LayerOccupancy | null> {
  const layer = await db.get<{ id: string; project_id: string }>(
    "SELECT id, project_id FROM exp_layers WHERE id = ? AND tenant_id = ?",
    [layerId, tenantId],
  );
  if (!layer) return null;
  if (options.projectId && layer.project_id !== options.projectId) return null;
  if (
    options.width !== undefined &&
    (!Number.isInteger(options.width) || options.width < 1 || options.width > 10_000)
  ) {
    throw new ExperimentError(400, "invalid_request", "width must be an integer between 1 and 10000");
  }
  const rows = await db.all<{
    id: string;
    name: string;
    status: ExperimentStatus;
    range_start: number;
    range_end: number;
  }>(
    `SELECT id, name, status, range_start, range_end FROM exp_experiments
     WHERE tenant_id = ? AND layer_id = ? AND status IN ('running', 'paused')
     ORDER BY range_start ASC, id ASC`,
    [tenantId, layerId],
  );
  const experiments = rows
    .map((row) => ({
      id: row.id,
      name: row.name,
      status: row.status,
      range_start: Math.max(0, Math.min(10_000, Number(row.range_start))),
      range_end: Math.max(0, Math.min(10_000, Number(row.range_end))),
    }))
    .filter((row) => row.range_start < row.range_end);
  const segments: OccupancySegment[] = [];
  const freeRanges: Array<{ start: number; end: number }> = [];
  let cursor = 0;
  for (const experiment of experiments) {
    if (experiment.range_start > cursor) {
      segments.push({ start: cursor, end: experiment.range_start, kind: "free" });
      freeRanges.push({ start: cursor, end: experiment.range_start });
    }
    const occupiedStart = Math.max(cursor, experiment.range_start);
    if (experiment.range_end > occupiedStart) {
      segments.push({
        start: occupiedStart,
        end: experiment.range_end,
        kind: "occupied",
        experiment_id: experiment.id,
        experiment_name: experiment.name,
        status: experiment.status,
      });
      cursor = experiment.range_end;
    } else if (experiment.range_end > cursor) {
      cursor = experiment.range_end;
    }
  }
  if (cursor < 10_000) {
    segments.push({ start: cursor, end: 10_000, kind: "free" });
    freeRanges.push({ start: cursor, end: 10_000 });
  }
  if (segments.length === 0) {
    segments.push({ start: 0, end: 10_000, kind: "free" });
    freeRanges.push({ start: 0, end: 10_000 });
  }
  const requestedWidth = options.width;
  const suggested =
    requestedWidth !== undefined
      ? freeRanges.find((range) => range.end - range.start >= requestedWidth) ?? null
      : freeRanges[0] ?? null;
  return {
    layer_id: layer.id,
    project_id: layer.project_id,
    total_buckets: 10_000,
    experiments,
    segments,
    free_ranges: freeRanges,
    suggested_range: suggested ? { start: suggested.start, end: suggested.end } : null,
    generated_at: (options.now ?? new Date()).toISOString(),
  };
}

const STATUSES: readonly ExperimentStatus[] = [
  "draft",
  "running",
  "paused",
  "concluded",
  "archived",
];
const ASSIGNMENT_UNITS: readonly AssignmentUnit[] = ["user", "session", "query", "request"];

export function assignSubRanges(
  variants: ExperimentVariantInput[],
  rangeStart: number,
  rangeEnd: number,
): Array<{ subStart: number; subEnd: number }> {
  const direct = variants.map((variant) => ({
    subStart: variant.subStart ?? variant.sub_start,
    subEnd: variant.subEnd ?? variant.sub_end,
  }));
  if (direct.every((range) => range.subStart !== undefined && range.subEnd !== undefined)) {
    return direct.map((range) => ({
      subStart: range.subStart!,
      subEnd: range.subEnd!,
    }));
  }
  const weights = variants.map((variant) =>
    variant.weight === undefined ? 1 : variant.weight,
  );
  if (weights.some((weight) => !Number.isFinite(weight) || weight < 0)) {
    throw new ExperimentError(400, "invalid_request", "variant weights must be non-negative");
  }
  const totalWeight = weights.reduce((sum, value) => sum + value, 0);
  if (!(totalWeight > 0)) {
    throw new ExperimentError(400, "invalid_request", "variant weights must sum above zero");
  }
  const length = rangeEnd - rangeStart;
  let cursor = rangeStart;
  return weights.map((weight, index) => {
    const start = cursor;
    const end =
      index === weights.length - 1
        ? rangeEnd
        : start + Math.floor((length * weight) / totalWeight);
    cursor = end;
    return { subStart: start, subEnd: end };
  });
}

export async function createExperiment(
  db: PlatformDatabase,
  input: CreateExperimentInput,
): Promise<ExperimentDetail> {
  const layer = await db.get<{ id: string; project_id: string }>(
    "SELECT id, project_id FROM exp_layers WHERE id = ? AND tenant_id = ?",
    [input.layerId, input.tenantId],
  );
  if (!layer) throw new ExperimentError(404, "not_found");
  let targetProjectId = layer.project_id;
  if (input.projectId) {
    const project = await resolveExpProject(db, input.tenantId, input.projectId);
    if (layer.project_id !== project.id) {
      throw new ExperimentError(
        400,
        "cross_project_operation_forbidden",
        "layer belongs to another project",
      );
    }
    targetProjectId = project.id;
  }
  if (typeof input.name !== "string" || input.name.trim() === "") {
    throw new ExperimentError(400, "invalid_request", "name is required");
  }
  const status = input.status ?? "draft";
  if (!STATUSES.includes(status)) {
    throw new ExperimentError(400, "invalid_request", "invalid experiment status");
  }
  const rangeStart = input.rangeStart ?? 0;
  const rangeEnd = input.rangeEnd ?? 10_000;
  if (
    !Number.isInteger(rangeStart) ||
    !Number.isInteger(rangeEnd) ||
    rangeStart < 0 ||
    rangeEnd > 10_000 ||
    rangeStart >= rangeEnd
  ) {
    throw new ExperimentError(
      400,
      "invalid_request",
      "range_start/range_end must satisfy 0 <= start < end <= 10000",
    );
  }
  const unallocated = input.unallocated ?? "control";
  if (unallocated !== "control" && unallocated !== "none") {
    throw new ExperimentError(400, "invalid_request", "invalid unallocated mode");
  }
  const assignmentUnit = input.assignmentUnit ?? "user";
  if (!ASSIGNMENT_UNITS.includes(assignmentUnit)) {
    throw new ExperimentError(400, "invalid_request", "invalid assignment unit");
  }
  const targetingError = validateTargetingInput(input.targeting);
  if (targetingError) throw new ExperimentError(400, "invalid_request", targetingError);
  if (
    input.guardrailZeroResultMax !== undefined &&
    input.guardrailZeroResultMax !== null &&
    (typeof input.guardrailZeroResultMax !== "number" ||
      input.guardrailZeroResultMax < 0 ||
      input.guardrailZeroResultMax > 1)
  ) {
    throw new ExperimentError(
      400,
      "invalid_request",
      "guardrail_zero_result_max must be between 0 and 1",
    );
  }
  if (
    input.guardrailP95LatencyMaxMs !== undefined &&
    input.guardrailP95LatencyMaxMs !== null &&
    (typeof input.guardrailP95LatencyMaxMs !== "number" ||
      !Number.isFinite(input.guardrailP95LatencyMaxMs) ||
      input.guardrailP95LatencyMaxMs <= 0)
  ) {
    throw new ExperimentError(
      400,
      "invalid_request",
      "guardrail_p95_latency_max_ms must be a positive number",
    );
  }
  for (const [field, value] of [
    ["guardrail_ctr_drop_max_rel", input.guardrailCtrDropMaxRel],
    ["guardrail_error_rate_max", input.guardrailErrorRateMax],
  ] as const) {
    if (
      value !== undefined &&
      value !== null &&
      (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1)
    ) {
      throw new ExperimentError(400, "invalid_request", `${field} must be between 0 and 1`);
    }
  }
  if (
    input.guardrailAutoPause !== undefined &&
    typeof input.guardrailAutoPause !== "boolean"
  ) {
    throw new ExperimentError(400, "invalid_request", "guardrail_auto_pause must be a boolean");
  }
  const analysisParams = normalizeAnalysisParams(input.analysisParams);
  const linkedClusterIds = Array.from(
    new Set(
      [input.clusterId ?? "", ...(input.clusterIds ?? [])]
        .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
        .filter(Boolean),
    ),
  );
  const querySetId =
    typeof input.querySetId === "string" && input.querySetId.trim() !== ""
      ? input.querySetId.trim()
      : null;
  if (status === "running" || status === "paused") {
    await assertNoBucketConflict(db, input.tenantId, input.layerId, {
      start: rangeStart,
      end: rangeEnd,
    });
  }
  if (!Array.isArray(input.variants) || input.variants.length === 0) {
    throw new ExperimentError(400, "invalid_request", "variants must be a non-empty array");
  }
  const normalizedVariants = input.variants.map((variant) => {
    const variantKey = variant.variantKey ?? variant.variant_key ?? variant.key;
    if (typeof variantKey !== "string" || variantKey.trim() === "") {
      throw new ExperimentError(400, "invalid_request", "variant_key is required");
    }
    return {
      variantKey: variantKey.trim(),
      name: variant.name?.trim() || variantKey.trim(),
      isControl: Boolean(variant.isControl ?? variant.is_control),
      rulesetVersion: variant.rulesetVersion ?? variant.ruleset_version ?? null,
      payload: variant.payload ?? {},
      algorithmParams: variant.algorithmParams ?? variant.algorithm_params ?? {},
    };
  });
  const keys = new Set(normalizedVariants.map((variant) => variant.variantKey));
  if (keys.size !== normalizedVariants.length) {
    throw new ExperimentError(400, "invalid_request", "duplicate variant_key");
  }
  const controls = normalizedVariants.filter((variant) => variant.isControl).length;
  if (controls !== 1) {
    throw new ExperimentError(
      400,
      "invalid_request",
      "exactly one control variant is required",
    );
  }
  const ranges = assignSubRanges(input.variants, rangeStart, rangeEnd);
  ranges.forEach((range, index) => {
    if (
      !Number.isInteger(range.subStart) ||
      !Number.isInteger(range.subEnd) ||
      range.subStart < rangeStart ||
      range.subEnd > rangeEnd ||
      range.subStart >= range.subEnd
    ) {
      throw new ExperimentError(
        400,
        "invalid_request",
        `invalid sub-range for variant ${normalizedVariants[index]!.variantKey}`,
      );
    }
  });

  if (input.experimentProfile !== undefined && !["pure_search", "ai_answer", "hybrid"].includes(input.experimentProfile)) {
    throw new ExperimentError(400, "invalid_request", "experiment_profile is invalid");
  }
  const inferredAiAnswer = normalizedVariants.some((variant) => {
    const params = variant.algorithmParams;
    return (
      params !== null &&
      typeof params === "object" &&
      !Array.isArray(params) &&
      typeof (params as Record<string, unknown>).ai_answer_version === "string" &&
      String((params as Record<string, unknown>).ai_answer_version).trim() !== ""
    );
  });
  const experimentProfile = (input.experimentProfile ??
    (inferredAiAnswer ? "ai_answer" : "pure_search")) as ExperimentProfile;

  let structuredGuardrails: ExperimentGuardrailRule[];
  let legacyZeroResultMax = input.guardrailZeroResultMax ?? null;
  let legacyP95LatencyMaxMs = input.guardrailP95LatencyMaxMs ?? null;
  let legacyCtrDropMaxRel = input.guardrailCtrDropMaxRel ?? null;
  let legacyErrorRateMax = input.guardrailErrorRateMax ?? null;
  if (input.guardrailConfigs !== undefined) {
    structuredGuardrails = normalizeGuardrailConfigs(input.guardrailConfigs);
    const findRule = (metricKey: string, operator: ExperimentGuardrailRule["operator"]) =>
      structuredGuardrails.find(
        (rule) => rule.metric_key === metricKey && rule.operator === operator,
      ) ?? null;
    legacyZeroResultMax = findRule("zero_result_rate", "max")?.threshold ?? null;
    legacyP95LatencyMaxMs = findRule("p95_latency_ms", "max")?.threshold ?? null;
    legacyCtrDropMaxRel = findRule("ctr", "relative_drop_max")?.threshold ?? null;
    legacyErrorRateMax = findRule("error_rate", "max")?.threshold ?? null;
  } else {
    const converted: ExperimentGuardrailRule[] = [];
    if (legacyZeroResultMax !== null) {
      converted.push({
        metric_key: "zero_result_rate",
        operator: "max",
        threshold: legacyZeroResultMax,
        severity: "critical",
        min_sample_per_arm: 0,
      });
    }
    if (legacyP95LatencyMaxMs !== null) {
      converted.push({
        metric_key: "p95_latency_ms",
        operator: "max",
        threshold: legacyP95LatencyMaxMs,
        severity: "critical",
        min_sample_per_arm: 0,
      });
    }
    if (legacyCtrDropMaxRel !== null) {
      converted.push({
        metric_key: "ctr",
        operator: "relative_drop_max",
        threshold: legacyCtrDropMaxRel,
        severity: "critical",
        min_sample_per_arm: 0,
      });
    }
    if (legacyErrorRateMax !== null) {
      converted.push({
        metric_key: "error_rate",
        operator: "max",
        threshold: legacyErrorRateMax,
        severity: "critical",
        min_sample_per_arm: 0,
      });
    }
    structuredGuardrails = converted;
  }

  const explicitPrimary =
    typeof input.primaryMetricId === "string" && input.primaryMetricId.trim() !== ""
      ? input.primaryMetricId.trim()
      : typeof analysisParams?.primary_metric_id === "string" &&
          analysisParams.primary_metric_id.trim() !== ""
        ? analysisParams.primary_metric_id.trim()
        : "";
  const primaryMetricId =
    explicitPrimary || defaultPrimaryMetricForProfile(experimentProfile);
  const secondaryMetricIds = Array.from(
    new Set(
      (input.secondaryMetricIds ?? [])
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  ).filter((key) => key !== primaryMetricId);

  if (
    explicitPrimary &&
    analysisParams &&
    (analysisParams.primary_metric_id === undefined ||
      analysisParams.primary_metric_id === null)
  ) {
    analysisParams.primary_metric_id = explicitPrimary;
  }

  await validateExperimentMetricBindings(db, {
    tenantId: input.tenantId,
    projectId: targetProjectId,
    profile: experimentProfile,
    primaryMetricId,
    secondaryMetricIds,
    guardrailConfigs: structuredGuardrails,
    ...(input.now ? { now: input.now } : {}),
  });

  for (const variant of normalizedVariants) {
    if (variant.rulesetVersion) {
      try {
        const rel = await db.get<{ project_id: string }>(
          "SELECT project_id FROM rule_releases WHERE tenant_id = ? AND ruleset_version = ?",
          [input.tenantId, variant.rulesetVersion],
        );
        if (rel && rel.project_id !== targetProjectId) {
          throw new ExperimentError(
            400,
            "cross_project_operation_forbidden",
            "ruleset_version belongs to another project",
          );
        }
      } catch (err) {
        if (err instanceof ExperimentError) throw err;
        // rule_releases table may not exist in isolated experiments-only databases
      }
    }
  }

  const now = (input.now ?? new Date()).toISOString();
  const trigger =
    input.trigger === undefined || input.trigger === null
      ? { type: "always" }
      : input.trigger;
  const row: ExperimentRow = {
    id: randomId("exp"),
    tenant_id: input.tenantId,
    project_id: targetProjectId,
    layer_id: input.layerId,
    name: input.name.trim(),
    description: input.description ?? null,
    status,
    range_start: rangeStart,
    range_end: rangeEnd,
    unallocated,
    assignment_unit: assignmentUnit,
    targeting: JSON.stringify(input.targeting ?? {}),
    trigger: JSON.stringify(trigger),
    query_set:
      input.querySet === undefined || input.querySet === null
        ? null
        : JSON.stringify(input.querySet),
    config_version: 1,
    guardrail_zero_result_max: legacyZeroResultMax,
    guardrail_p95_latency_max_ms: legacyP95LatencyMaxMs,
    guardrail_ctr_drop_max_rel: legacyCtrDropMaxRel,
    guardrail_error_rate_max: legacyErrorRateMax,
    guardrail_auto_pause: input.guardrailAutoPause === true,
    analysis_params_json: analysisParams ? JSON.stringify(analysisParams) : null,
    experiment_profile: experimentProfile,
    primary_metric_id: primaryMetricId,
    secondary_metric_ids_json: JSON.stringify(secondaryMetricIds),
    guardrail_configs_json: JSON.stringify(structuredGuardrails),
    query_set_id: querySetId,
    linked_cluster_ids_json: JSON.stringify(linkedClusterIds),
    decision: null,
    created_by: input.createdBy ?? null,
    started_at: status === "running" ? now : null,
    concluded_at: null,
    created_at: now,
    updated_at: now,
  };
  await db.run(
    `INSERT INTO exp_experiments
      (id, tenant_id, project_id, layer_id, name, description, status, range_start, range_end, unallocated, assignment_unit, targeting, trigger, query_set, config_version, guardrail_zero_result_max, guardrail_p95_latency_max_ms, guardrail_ctr_drop_max_rel, guardrail_error_rate_max, guardrail_auto_pause, analysis_params_json, experiment_profile, primary_metric_id, secondary_metric_ids_json, guardrail_configs_json, query_set_id, linked_cluster_ids_json, decision, created_by, started_at, concluded_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.tenant_id,
      row.project_id,
      row.layer_id,
      row.name,
      row.description,
      row.status,
      row.range_start,
      row.range_end,
      row.unallocated,
      row.assignment_unit,
      row.targeting,
      row.trigger,
      row.query_set,
      row.config_version,
      row.guardrail_zero_result_max,
      row.guardrail_p95_latency_max_ms,
      row.guardrail_ctr_drop_max_rel,
      row.guardrail_error_rate_max,
      row.guardrail_auto_pause ? 1 : 0,
      row.analysis_params_json,
      row.experiment_profile,
      row.primary_metric_id,
      row.secondary_metric_ids_json,
      row.guardrail_configs_json,
      row.query_set_id,
      row.linked_cluster_ids_json,
      row.decision,
      row.created_by,
      row.started_at,
      row.concluded_at,
      row.created_at,
      row.updated_at,
    ],
  );
  const variantRows: ExperimentVariant[] = [];
  for (let index = 0; index < normalizedVariants.length; index += 1) {
    const variant = normalizedVariants[index]!;
    const range = ranges[index]!;
    const variantRow: RawVariantRow = {
      id: randomId("exp_var"),
      experiment_id: row.id,
      variant_key: variant.variantKey,
      name: variant.name,
      sub_start: range.subStart,
      sub_end: range.subEnd,
      is_control: variant.isControl,
      ruleset_version: variant.rulesetVersion,
      payload: JSON.stringify(variant.payload ?? {}),
      algorithm_params_json: JSON.stringify(variant.algorithmParams ?? {}),
      created_at: now,
    };
    await db.run(
      `INSERT INTO exp_variants
        (id, experiment_id, variant_key, name, sub_start, sub_end, is_control, ruleset_version, payload, algorithm_params_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        variantRow.id,
        variantRow.experiment_id,
        variantRow.variant_key,
        variantRow.name,
        variantRow.sub_start,
        variantRow.sub_end,
        variantRow.is_control,
        variantRow.ruleset_version,
        variantRow.payload,
        variantRow.algorithm_params_json ?? "{}",
        variantRow.created_at,
      ],
    );
    variantRows.push(serializeVariant(variantRow));
  }
  return serializeExperiment(row, variantRows);
}



/* ------------------------------------------------------------------ */
/* Assignment config compilation & local resolution                    */
/* ------------------------------------------------------------------ */

export interface AssignmentConfigVariant {
  variant_key: string;
  sub_start: number;
  sub_end: number;
  weight: number;
  is_control: boolean;
  ruleset_version: string | null;
  payload: unknown;
  algorithm_params: unknown;
}

export interface AssignmentConfigExperiment {
  experiment_id: string;
  layer_id: string;
  salt: string;
  name: string;
  status: ExperimentStatus;
  experiment_mode: string;
  assignment_unit: AssignmentUnit;
  config_version: number;
  range_start: number;
  range_end: number;
  unallocated: UnallocatedMode;
  targeting: unknown;
  trigger: unknown;
  query_set: unknown;
  requires_server_resolve: boolean;
  variants: AssignmentConfigVariant[];
}

export interface AssignmentConfigEnvelope {
  config_version: number;
  salt: string;
  layer: { id: string; name: string; salt: string };
  experiments: AssignmentConfigExperiment[];
}

function normalizeTargetingOutput(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (Object.keys(record).length === 0) return null;
  return record;
}

function triggerTypeOf(trigger: unknown): string | undefined {
  if (!trigger || typeof trigger !== "object" || Array.isArray(trigger)) return undefined;
  const type = (trigger as { type?: unknown }).type;
  return typeof type === "string" ? type : undefined;
}

export async function compileAssignmentConfig(
  db: PlatformDatabase,
  tenantId: string,
  layerId: string,
  options: { localResolve?: boolean; projectId?: string } = {},
): Promise<AssignmentConfigEnvelope | null> {
  const localResolve = options.localResolve ?? false;
  const layer = await db.get<ExperimentLayerRow>(
    `SELECT id, tenant_id, project_id, name, description, salt, allocation_version, created_at, updated_at
     FROM exp_layers WHERE id = ? AND tenant_id = ?`,
    [layerId, tenantId],
  );
  if (!layer) return null;
  if (options.projectId && layer.project_id !== options.projectId) return null;
  const rows = await db.all<ExperimentRow>(
    `SELECT ${EXPERIMENT_COLUMNS}
     FROM exp_experiments
     WHERE tenant_id = ? AND layer_id = ? AND status = ?
     ORDER BY range_start ASC, id ASC`,
    [tenantId, layerId, "running"],
  );
  const experiments: AssignmentConfigExperiment[] = [];
  let maxVersion = 1;
  for (const row of rows) {
    const variants = await loadVariants(db, row.id);
    const trigger = safeParse(row.trigger, { type: "always" });
    const triggerType = triggerTypeOf(trigger);
    const requiresServerResolve = localResolve
      ? triggerType !== undefined && triggerType !== "always"
      : true;
    maxVersion = Math.max(maxVersion, row.config_version);
    experiments.push({
      experiment_id: row.id,
      layer_id: row.layer_id,
      salt: layer.salt,
      name: row.name,
      status: row.status,
      experiment_mode: "ab",
      assignment_unit: row.assignment_unit,
      config_version: row.config_version,
      range_start: row.range_start,
      range_end: row.range_end,
      unallocated: row.unallocated,
      targeting: normalizeTargetingOutput(safeParse(row.targeting, {})),
      trigger,
      query_set: row.query_set === null ? null : safeParse(row.query_set, null),
      requires_server_resolve: requiresServerResolve,
      variants: variants.map((variant) => ({
        variant_key: variant.variant_key,
        sub_start: variant.sub_start,
        sub_end: variant.sub_end,
        weight: variant.sub_end - variant.sub_start,
        is_control: variant.is_control,
        ruleset_version: variant.ruleset_version,
        payload: variant.payload,
        algorithm_params: variant.algorithm_params ?? {},
      })),
    });
  }
  return {
    config_version: maxVersion,
    salt: layer.salt,
    layer: { id: layer.id, name: layer.name, salt: layer.salt },
    experiments,
  };
}

export interface AssignmentInput {
  query?: string;
  queryHash?: string;
  traceId?: string;
  userContext?: UserContext;
  unitId?: string;
  userId?: string;
  sessionId?: string;
  requestId?: string;
  querySetId?: string;
  categoryL1?: string;
  intentType?: string;
  frequencyBucket?: string;
  branded?: boolean;
  device?: string;
  market?: string;
  locale?: string;
  appVersion?: string;
}

export interface LocalAssignment {
  experiment_id: string;
  variant_key: string;
  config_version: number;
  unit_id: string;
  layer_id: string;
  bucket: number;
  ruleset_version: string | null;
  payload: unknown | null;
  algorithm_params: unknown | null;
  requires_server_resolve: boolean;
  source: "local" | "server";
}

export function resolveAssignment(
  config: AssignmentConfigEnvelope,
  input: AssignmentInput,
): LocalAssignment | null {
  let hash = input.queryHash;
  if (input.query !== undefined) {
    const computed = queryHash(input.query);
    if (hash !== undefined && hash !== computed) {
      throw new ExperimentError(400, "query_hash_mismatch");
    }
    hash = computed;
  }
  const userContext: UserContext = {
    ...(input.userContext ?? {}),
    ...(input.userId !== undefined || input.userContext?.user_id !== undefined
      ? { user_id: input.userId ?? input.userContext?.user_id }
      : {}),
    ...(input.sessionId !== undefined || input.userContext?.session_id !== undefined
      ? { session_id: input.sessionId ?? input.userContext?.session_id }
      : {}),
  };
  const traceId = input.traceId ?? input.requestId ?? "";
  const targetingContext: TargetingContext = {
    ...(input.query !== undefined ? { query: input.query } : {}),
    ...(hash !== undefined ? { queryHash: hash } : {}),
    ...(input.querySetId !== undefined ? { querySetId: input.querySetId } : {}),
    ...(input.categoryL1 !== undefined ? { categoryL1: input.categoryL1 } : {}),
    ...(input.intentType !== undefined ? { intentType: input.intentType } : {}),
    ...(input.frequencyBucket !== undefined
      ? { frequencyBucket: input.frequencyBucket }
      : {}),
    ...(input.branded !== undefined ? { branded: input.branded } : {}),
    ...(input.device !== undefined ? { device: input.device } : {}),
    ...(input.market !== undefined ? { market: input.market } : {}),
    ...(input.locale !== undefined ? { locale: input.locale } : {}),
    ...(input.appVersion !== undefined ? { appVersion: input.appVersion } : {}),
  };

  for (const experiment of config.experiments) {
    if (experiment.status !== undefined && experiment.status !== "running") continue;
    const triggerType = triggerTypeOf(experiment.trigger);
    if (triggerType !== undefined && triggerType !== "always") continue;
    if (!matchesTargeting(experiment.targeting, targetingContext)) continue;
    const querySet = experiment.query_set as
      | { query_hashes?: unknown; holdout_hashes?: unknown }
      | null
      | undefined;
    if (querySet !== null && querySet !== undefined) {
      const hashes = Array.isArray(querySet.query_hashes)
        ? (querySet.query_hashes as string[])
        : [];
      const holdout = Array.isArray(querySet.holdout_hashes)
        ? (querySet.holdout_hashes as string[])
        : [];
      if (hash === undefined || !hashes.includes(hash)) continue;
      if (holdout.includes(hash)) continue;
    }
    const assignmentUnit = experiment.assignment_unit ?? "user";
    if ((assignmentUnit === "query") && hash === undefined) {
      throw new ExperimentError(400, "missing_unit_id");
    }
    const resolvedUnit = resolveUnitId({
      assignmentUnit,
      queryHash: hash ?? "",
      traceId,
      userContext,
    });
    const unitId =
      assignmentUnit === "query"
        ? resolvedUnit
        : input.unitId !== undefined && input.unitId !== ""
          ? input.unitId
          : resolvedUnit;
    if (!unitId) throw new ExperimentError(400, "missing_unit_id");
    const layerId = experiment.layer_id;
    const salt = experiment.salt ?? config.salt;
    const bucket = bucketFor(unitId, layerId, salt);
    if (bucket < experiment.range_start || bucket >= experiment.range_end) continue;
    let variant = experiment.variants.find(
      (candidate) => bucket >= candidate.sub_start && bucket < candidate.sub_end,
    );
    if (!variant && experiment.unallocated === "control") {
      variant = experiment.variants.find((candidate) => candidate.is_control);
    }
    if (!variant) continue;
    return {
      experiment_id: experiment.experiment_id,
      variant_key: variant.variant_key,
      config_version: experiment.config_version ?? config.config_version,
      unit_id: unitId,
      layer_id: layerId,
      bucket,
      ruleset_version: variant.ruleset_version ?? null,
      payload: variant.payload ?? null,
      algorithm_params: variant.algorithm_params ?? null,
      requires_server_resolve: Boolean(experiment.requires_server_resolve),
      source: "local",
    };
  }
  return null;
}

export interface ServerAssignmentInput extends AssignmentInput {
  experimentId?: string;
  bucket?: number;
}

function selectServerVariant(
  experiment: AssignmentConfigExperiment,
  bucket: number,
): AssignmentConfigVariant | null {
  const covering = experiment.variants.find(
    (variant) => bucket >= variant.sub_start && bucket < variant.sub_end,
  );
  if (covering) return covering;
  if (experiment.unallocated === "control") {
    return experiment.variants.find((variant) => variant.is_control) ?? null;
  }
  return null;
}

/** Server-side assignment resolution that also covers trigger-driven experiments. */
export function resolveServerAssignment(
  config: AssignmentConfigEnvelope,
  input: ServerAssignmentInput,
): LocalAssignment | null {
  let hash = input.queryHash;
  if (input.query !== undefined) {
    const computed = queryHash(input.query);
    if (hash !== undefined && hash !== computed) {
      throw new ExperimentError(400, "query_hash_mismatch");
    }
    hash = computed;
  }
  const userContext: UserContext = {
    ...(input.userContext ?? {}),
    ...(input.userId !== undefined || input.userContext?.user_id !== undefined
      ? { user_id: input.userId ?? input.userContext?.user_id }
      : {}),
    ...(input.sessionId !== undefined || input.userContext?.session_id !== undefined
      ? { session_id: input.sessionId ?? input.userContext?.session_id }
      : {}),
  };
  const traceId = input.traceId ?? input.requestId ?? "";
  const targetingContext: TargetingContext = {
    ...(input.query !== undefined ? { query: input.query } : {}),
    ...(hash !== undefined ? { queryHash: hash } : {}),
    ...(input.querySetId !== undefined ? { querySetId: input.querySetId } : {}),
    ...(input.categoryL1 !== undefined ? { categoryL1: input.categoryL1 } : {}),
    ...(input.intentType !== undefined ? { intentType: input.intentType } : {}),
    ...(input.frequencyBucket !== undefined
      ? { frequencyBucket: input.frequencyBucket }
      : {}),
    ...(input.branded !== undefined ? { branded: input.branded } : {}),
    ...(input.device !== undefined ? { device: input.device } : {}),
    ...(input.market !== undefined ? { market: input.market } : {}),
    ...(input.locale !== undefined ? { locale: input.locale } : {}),
    ...(input.appVersion !== undefined ? { appVersion: input.appVersion } : {}),
  };
  const candidates =
    input.experimentId !== undefined
      ? config.experiments.filter((experiment) => experiment.experiment_id === input.experimentId)
      : config.experiments;
  for (const experiment of candidates) {
    if (experiment.status !== undefined && experiment.status !== "running") continue;
    if (!matchesTargeting(experiment.targeting, targetingContext)) continue;
    const querySet = experiment.query_set as
      | { query_hashes?: unknown; holdout_hashes?: unknown }
      | null
      | undefined;
    if (querySet !== null && querySet !== undefined) {
      const hashes = Array.isArray(querySet.query_hashes)
        ? (querySet.query_hashes as string[])
        : [];
      const holdout = Array.isArray(querySet.holdout_hashes)
        ? (querySet.holdout_hashes as string[])
        : [];
      if (hash === undefined || !hashes.includes(hash)) continue;
      if (holdout.includes(hash)) continue;
    }
    const assignmentUnit = experiment.assignment_unit ?? "user";
    if (assignmentUnit === "query" && hash === undefined) {
      throw new ExperimentError(400, "missing_unit_id");
    }
    const resolvedUnit = resolveUnitId({
      assignmentUnit,
      queryHash: hash ?? "",
      traceId,
      userContext,
    });
    const unitId =
      input.unitId !== undefined && input.unitId !== ""
        ? input.unitId
        : resolvedUnit;
    if (!unitId) throw new ExperimentError(400, "missing_unit_id");
    const layerId = experiment.layer_id;
    const salt = experiment.salt ?? config.salt;
    const bucket =
      typeof input.bucket === "number" && Number.isInteger(input.bucket)
        ? input.bucket
        : bucketFor(unitId, layerId, salt);
    if (bucket < experiment.range_start || bucket >= experiment.range_end) continue;
    const variant = selectServerVariant(experiment, bucket);
    if (!variant) continue;
    return {
      experiment_id: experiment.experiment_id,
      variant_key: variant.variant_key,
      config_version: experiment.config_version ?? config.config_version,
      unit_id: unitId,
      layer_id: layerId,
      bucket,
      ruleset_version: variant.ruleset_version ?? null,
      payload: variant.payload ?? null,
      algorithm_params: variant.algorithm_params ?? null,
      requires_server_resolve: Boolean(experiment.requires_server_resolve),
      source: "server",
    };
  }
  return null;
}
