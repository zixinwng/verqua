import {
  appendAudit,
  randomId,
  type DomainEventBus,
  type PlatformDatabase,
} from "@verqua/platform";
import {
  assignSubRanges,
  assertNoBucketConflict,
  getExperiment,
  type ExperimentDetail,
  type ExperimentStatus,
} from "./assignment.js";
import { ExperimentError } from "./errors.js";

export type LifecycleEventType =
  | "started"
  | "paused"
  | "resumed"
  | "ramped"
  | "auto_paused"
  | "concluded";

export interface LifecycleActor {
  type: "user" | "token" | "system";
  id?: string | null;
}

export interface ExperimentLifecycleEvent {
  id: string;
  tenant_id: string;
  project_id: string;
  experiment_id: string;
  event_type: LifecycleEventType;
  actor_type: string;
  actor_id: string | null;
  reason: string;
  from_status: string | null;
  to_status: string | null;
  range_start: number | null;
  range_end: number | null;
  payload: unknown;
  created_at: string;
}

interface RawLifecycleRow {
  id: string;
  tenant_id: string;
  project_id: string;
  experiment_id: string;
  event_type: string;
  actor_type: string;
  actor_id: string | null;
  reason: string;
  from_status: string | null;
  to_status: string | null;
  range_start: number | null;
  range_end: number | null;
  payload_json: string;
  created_at: string;
}

const LIFECYCLE_SELECT =
  "id, tenant_id, project_id, experiment_id, event_type, actor_type, actor_id, reason, from_status, to_status, range_start, range_end, payload_json, created_at";

function parsePayload(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return {};
  }
}

function serializeLifecycleRow(row: RawLifecycleRow): ExperimentLifecycleEvent {
  const {
    payload_json,
    event_type,
    ...rest
  } = row;
  return {
    ...rest,
    event_type: event_type as LifecycleEventType,
    payload: parsePayload(payload_json),
  };
}

export interface RecordLifecycleEventInput {
  tenantId: string;
  projectId: string;
  experimentId: string;
  eventType: LifecycleEventType;
  actor: LifecycleActor;
  reason: string;
  fromStatus: string | null;
  toStatus: string | null;
  rangeStart: number | null;
  rangeEnd: number | null;
  payload?: Record<string, unknown>;
  now: Date;
}

let lifecycleSequence = 0;

function nextLifecycleId(now: Date): string {
  lifecycleSequence = (lifecycleSequence + 1) % 1_000_000;
  const timePart = Math.max(0, now.getTime()).toString(36).padStart(11, "0");
  const seqPart = lifecycleSequence.toString(36).padStart(4, "0");
  return `exple_${timePart}_${seqPart}_${randomId("").slice(0, 8)}`;
}

export async function recordLifecycleEvent(
  db: PlatformDatabase,
  input: RecordLifecycleEventInput,
): Promise<ExperimentLifecycleEvent> {
  const row: RawLifecycleRow = {
    id: nextLifecycleId(input.now),
    tenant_id: input.tenantId,
    project_id: input.projectId,
    experiment_id: input.experimentId,
    event_type: input.eventType,
    actor_type: input.actor.type,
    actor_id: input.actor.id ?? null,
    reason: input.reason,
    from_status: input.fromStatus,
    to_status: input.toStatus,
    range_start: input.rangeStart,
    range_end: input.rangeEnd,
    payload_json: JSON.stringify(input.payload ?? {}),
    created_at: input.now.toISOString(),
  };
  await db.run(
    `INSERT INTO exp_lifecycle_events
      (id, tenant_id, project_id, experiment_id, event_type, actor_type, actor_id, reason, from_status, to_status, range_start, range_end, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.tenant_id,
      row.project_id,
      row.experiment_id,
      row.event_type,
      row.actor_type,
      row.actor_id,
      row.reason,
      row.from_status,
      row.to_status,
      row.range_start,
      row.range_end,
      row.payload_json,
      row.created_at,
    ],
  );
  return serializeLifecycleRow(row);
}

export async function listLifecycleEvents(
  db: PlatformDatabase,
  tenantId: string,
  experimentId: string,
): Promise<ExperimentLifecycleEvent[]> {
  const rows = await db.all<RawLifecycleRow>(
    `SELECT ${LIFECYCLE_SELECT}
     FROM exp_lifecycle_events
     WHERE tenant_id = ? AND experiment_id = ?
     ORDER BY created_at DESC, id DESC`,
    [tenantId, experimentId],
  );
  return rows.map(serializeLifecycleRow);
}

async function incrementLayerAllocation(
  db: PlatformDatabase,
  tenantId: string,
  layerId: string,
  nowIso: string,
): Promise<number> {
  const row = await db.get<{ allocation_version: number | string }>(
    "SELECT allocation_version FROM exp_layers WHERE id = ? AND tenant_id = ?",
    [layerId, tenantId],
  );
  const next = Number(row?.allocation_version ?? 0) + 1;
  await db.run(
    "UPDATE exp_layers SET allocation_version = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
    [next, nowIso, layerId, tenantId],
  );
  return next;
}

function requireReason(reason: string | undefined): string {
  const trimmed = typeof reason === "string" ? reason.trim() : "";
  if (!trimmed) {
    throw new ExperimentError(400, "invalid_request", "reason is required");
  }
  return trimmed;
}

function assertStatus(
  experiment: ExperimentDetail,
  allowed: readonly ExperimentStatus[],
  target: string,
): void {
  if (!allowed.includes(experiment.status)) {
    throw new ExperimentError(
      409,
      "invalid_state_transition",
      `cannot transition experiment from ${experiment.status} to ${target}`,
    );
  }
}

async function publishLifecycleEvent(
  bus: DomainEventBus | undefined,
  input: {
    type: string;
    tenantId: string;
    projectId: string;
    nowIso: string;
    payload: Record<string, unknown>;
  },
): Promise<boolean> {
  if (!bus) return false;
  const result = await bus.publish({
    type: input.type,
    tenantId: input.tenantId,
    projectId: input.projectId,
    source: "experiments",
    occurredAt: input.nowIso,
    payload: input.payload,
  });
  return !result.skipped;
}

export interface LifecycleOptions {
  actor?: LifecycleActor;
  now?: Date;
  bus?: DomainEventBus;
}

export interface LifecycleActionResult {
  experiment: ExperimentDetail;
  lifecycle_event: ExperimentLifecycleEvent;
  event_published: boolean;
}

function normalizedActor(actor: LifecycleActor | undefined): LifecycleActor {
  return {
    type: actor?.type ?? "system",
    id: actor?.id ?? null,
  };
}

export async function startExperiment(
  db: PlatformDatabase,
  tenantId: string,
  experimentId: string,
  options: LifecycleOptions = {},
): Promise<ExperimentDetail> {
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const actor = normalizedActor(options.actor);
  const experiment = await getExperiment(db, tenantId, experimentId);
  if (!experiment) throw new ExperimentError(404, "not_found");
  assertStatus(experiment, ["draft"], "running");
  await assertNoBucketConflict(
    db,
    tenantId,
    experiment.layer_id,
    { start: experiment.range_start, end: experiment.range_end },
    experiment.id,
  );
  const nextConfigVersion = experiment.config_version + 1;
  await db.run(
    `UPDATE exp_experiments SET status = ?, started_at = COALESCE(started_at, ?),
       config_version = ?, updated_at = ? WHERE id = ? AND tenant_id = ?`,
    ["running", nowIso, nextConfigVersion, nowIso, experimentId, tenantId],
  );
  const allocationVersion = await incrementLayerAllocation(
    db,
    tenantId,
    experiment.layer_id,
    nowIso,
  );
  await recordLifecycleEvent(db, {
    tenantId,
    projectId: experiment.project_id,
    experimentId,
    eventType: "started",
    actor,
    reason: "",
    fromStatus: "draft",
    toStatus: "running",
    rangeStart: experiment.range_start,
    rangeEnd: experiment.range_end,
    payload: { config_version: nextConfigVersion, allocation_version: allocationVersion },
    now,
  });
  await appendAudit(db, {
    tenantId,
    actorId: actor.id ?? null,
    actorType: actor.type,
    action: "experiment.started",
    resourceType: "experiment",
    resourceId: experimentId,
    detail: { from: "draft", to: "running", project_id: experiment.project_id },
    now,
  });
  await publishLifecycleEvent(options.bus, {
    type: "experiments.experiment.started",
    tenantId,
    projectId: experiment.project_id,
    nowIso,
    payload: {
      experiment_id: experimentId,
      experiment_name: experiment.name,
      project_id: experiment.project_id,
      status: "running",
      previous_status: "draft",
      actor_id: actor.id ?? null,
      occurred_at: nowIso,
    },
  });
  return (await getExperiment(db, tenantId, experimentId))!;
}

export async function pauseExperimentDetailed(
  db: PlatformDatabase,
  tenantId: string,
  experimentId: string,
  reason: string,
  options: LifecycleOptions = {},
): Promise<LifecycleActionResult> {
  const trimmedReason = requireReason(reason);
  const result = await transitionToPaused(db, tenantId, experimentId, trimmedReason, {
    ...options,
    actor: normalizedActor(options.actor),
  });
  return {
    experiment: result.experiment,
    lifecycle_event: result.lifecycle_event,
    event_published: result.event_published,
  };
}

export async function pauseExperiment(
  db: PlatformDatabase,
  tenantId: string,
  experimentId: string,
  reason: string,
  options: LifecycleOptions = {},
): Promise<ExperimentDetail> {
  const result = await pauseExperimentDetailed(
    db,
    tenantId,
    experimentId,
    reason,
    options,
  );
  return result.experiment;
}

async function transitionToPaused(
  db: PlatformDatabase,
  tenantId: string,
  experimentId: string,
  reason: string,
  options: LifecycleOptions & { actor: LifecycleActor; eventType?: "paused" | "auto_paused" },
): Promise<LifecycleActionResult & { allocation_version: number }> {
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const actor = options.actor;
  const eventType = options.eventType ?? "paused";
  const experiment = await getExperiment(db, tenantId, experimentId);
  if (!experiment) throw new ExperimentError(404, "not_found");
  assertStatus(experiment, ["running"], "paused");
  const nextConfigVersion = experiment.config_version + 1;
  await db.run(
    `UPDATE exp_experiments SET status = ?, config_version = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ?`,
    ["paused", nextConfigVersion, nowIso, experimentId, tenantId],
  );
  const allocationVersion = await incrementLayerAllocation(
    db,
    tenantId,
    experiment.layer_id,
    nowIso,
  );
  const lifecycleEvent = await recordLifecycleEvent(db, {
    tenantId,
    projectId: experiment.project_id,
    experimentId,
    eventType,
    actor,
    reason,
    fromStatus: "running",
    toStatus: "paused",
    rangeStart: experiment.range_start,
    rangeEnd: experiment.range_end,
    payload: { config_version: nextConfigVersion, allocation_version: allocationVersion },
    now,
  });
  await appendAudit(db, {
    tenantId,
    actorId: actor.id ?? null,
    actorType: actor.type,
    action: eventType === "auto_paused" ? "experiment.auto_paused" : "experiment.paused",
    resourceType: "experiment",
    resourceId: experimentId,
    detail: {
      from: "running",
      to: "paused",
      project_id: experiment.project_id,
      reason,
    },
    now,
  });
  const eventPublished = await publishLifecycleEvent(options.bus, {
    type:
      eventType === "auto_paused"
        ? "experiments.experiment.auto_paused"
        : "experiments.experiment.paused",
    tenantId,
    projectId: experiment.project_id,
    nowIso,
    payload: {
      experiment_id: experimentId,
      experiment_name: experiment.name,
      project_id: experiment.project_id,
      status: "paused",
      previous_status: "running",
      actor_id: actor.id ?? null,
      reason,
      config_version: nextConfigVersion,
      range_start: experiment.range_start,
      range_end: experiment.range_end,
      occurred_at: nowIso,
    },
  });
  return {
    experiment: (await getExperiment(db, tenantId, experimentId))!,
    lifecycle_event: lifecycleEvent,
    event_published: eventPublished,
    allocation_version: allocationVersion,
  };
}

export async function autoPauseExperiment(
  db: PlatformDatabase,
  tenantId: string,
  experimentId: string,
  reason: string,
  options: { now?: Date; bus?: DomainEventBus } = {},
): Promise<LifecycleActionResult> {
  const result = await transitionToPaused(
    db,
    tenantId,
    experimentId,
    requireReason(reason),
    {
      now: options.now,
      bus: options.bus,
      actor: { type: "system", id: "experiments.guardrails" },
      eventType: "auto_paused",
    },
  );
  return {
    experiment: result.experiment,
    lifecycle_event: result.lifecycle_event,
    event_published: result.event_published,
  };
}

export async function resumeExperiment(
  db: PlatformDatabase,
  tenantId: string,
  experimentId: string,
  reason: string,
  options: LifecycleOptions = {},
): Promise<ExperimentDetail> {
  const trimmedReason = requireReason(reason);
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const actor = normalizedActor(options.actor);
  const experiment = await getExperiment(db, tenantId, experimentId);
  if (!experiment) throw new ExperimentError(404, "not_found");
  assertStatus(experiment, ["paused"], "running");
  await assertNoBucketConflict(
    db,
    tenantId,
    experiment.layer_id,
    { start: experiment.range_start, end: experiment.range_end },
    experiment.id,
  );
  const nextConfigVersion = experiment.config_version + 1;
  await db.run(
    `UPDATE exp_experiments SET status = ?, config_version = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ?`,
    ["running", nextConfigVersion, nowIso, experimentId, tenantId],
  );
  const allocationVersion = await incrementLayerAllocation(
    db,
    tenantId,
    experiment.layer_id,
    nowIso,
  );
  await recordLifecycleEvent(db, {
    tenantId,
    projectId: experiment.project_id,
    experimentId,
    eventType: "resumed",
    actor,
    reason: trimmedReason,
    fromStatus: "paused",
    toStatus: "running",
    rangeStart: experiment.range_start,
    rangeEnd: experiment.range_end,
    payload: { config_version: nextConfigVersion, allocation_version: allocationVersion },
    now,
  });
  await appendAudit(db, {
    tenantId,
    actorId: actor.id ?? null,
    actorType: actor.type,
    action: "experiment.resumed",
    resourceType: "experiment",
    resourceId: experimentId,
    detail: {
      from: "paused",
      to: "running",
      project_id: experiment.project_id,
      reason: trimmedReason,
    },
    now,
  });
  await publishLifecycleEvent(options.bus, {
    type: "experiments.experiment.resumed",
    tenantId,
    projectId: experiment.project_id,
    nowIso,
    payload: {
      experiment_id: experimentId,
      experiment_name: experiment.name,
      project_id: experiment.project_id,
      status: "running",
      previous_status: "paused",
      actor_id: actor.id ?? null,
      reason: trimmedReason,
      config_version: nextConfigVersion,
      range_start: experiment.range_start,
      range_end: experiment.range_end,
      occurred_at: nowIso,
    },
  });
  return (await getExperiment(db, tenantId, experimentId))!;
}

export interface RampExperimentInput {
  reason: string;
  trafficPct?: number;
  rangeStart?: number;
  rangeEnd?: number;
}

export async function rampExperiment(
  db: PlatformDatabase,
  tenantId: string,
  experimentId: string,
  input: RampExperimentInput,
  options: LifecycleOptions = {},
): Promise<LifecycleActionResult> {
  const trimmedReason = requireReason(input.reason);
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const actor = normalizedActor(options.actor);
  const experiment = await getExperiment(db, tenantId, experimentId);
  if (!experiment) throw new ExperimentError(404, "not_found");
  assertStatus(experiment, ["running", "paused"], "ramped");

  let start: number;
  let end: number;
  if (input.trafficPct !== undefined) {
    if (
      typeof input.trafficPct !== "number" ||
      !Number.isFinite(input.trafficPct) ||
      input.trafficPct <= 0 ||
      input.trafficPct > 100
    ) {
      throw new ExperimentError(422, "invalid_range", "traffic_pct must be between 0 and 100");
    }
    start = experiment.range_start;
    end = start + Math.round(input.trafficPct * 100);
  } else {
    if (
      typeof input.rangeStart !== "number" ||
      typeof input.rangeEnd !== "number" ||
      !Number.isInteger(input.rangeStart) ||
      !Number.isInteger(input.rangeEnd)
    ) {
      throw new ExperimentError(
        422,
        "invalid_range",
        "range_start and range_end integers or traffic_pct are required",
      );
    }
    start = input.rangeStart;
    end = input.rangeEnd;
  }
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end > 10_000 ||
    start >= end
  ) {
    throw new ExperimentError(
      422,
      "invalid_range",
      "range_start/range_end must satisfy 0 <= start < end <= 10000",
    );
  }
  await assertNoBucketConflict(
    db,
    tenantId,
    experiment.layer_id,
    { start, end },
    experiment.id,
  );
  const weights = experiment.variants.map((variant) => ({
    variant_key: variant.variant_key,
    weight: Math.max(0, variant.sub_end - variant.sub_start),
  }));
  const totalWeight = weights.reduce((sum, entry) => sum + entry.weight, 0);
  const variantInputs = weights.map((entry) => ({
    variantKey: entry.variant_key,
    weight: totalWeight > 0 ? entry.weight : 1,
  }));
  const subRanges = assignSubRanges(variantInputs, start, end);
  for (const range of subRanges) {
    if (range.subStart >= range.subEnd) {
      throw new ExperimentError(
        422,
        "invalid_range",
        "range is too small to allocate all variants",
      );
    }
  }

  const nextConfigVersion = experiment.config_version + 1;
  await db.run(
    `UPDATE exp_experiments SET range_start = ?, range_end = ?, config_version = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ?`,
    [start, end, nextConfigVersion, nowIso, experimentId, tenantId],
  );
  const variantRanges: Array<{ variant_key: string; sub_start: number; sub_end: number }> = [];
  for (let index = 0; index < experiment.variants.length; index += 1) {
    const variant = experiment.variants[index]!;
    const range = subRanges[index]!;
    await db.run(
      "UPDATE exp_variants SET sub_start = ?, sub_end = ? WHERE id = ? AND experiment_id = ?",
      [range.subStart, range.subEnd, variant.id, experimentId],
    );
    variantRanges.push({
      variant_key: variant.variant_key,
      sub_start: range.subStart,
      sub_end: range.subEnd,
    });
  }
  const allocationVersion = await incrementLayerAllocation(
    db,
    tenantId,
    experiment.layer_id,
    nowIso,
  );
  const lifecycleEvent = await recordLifecycleEvent(db, {
    tenantId,
    projectId: experiment.project_id,
    experimentId,
    eventType: "ramped",
    actor,
    reason: trimmedReason,
    fromStatus: experiment.status,
    toStatus: experiment.status,
    rangeStart: start,
    rangeEnd: end,
    payload: {
      old_range_start: experiment.range_start,
      old_range_end: experiment.range_end,
      ...(input.trafficPct !== undefined ? { traffic_pct: input.trafficPct } : {}),
      variant_ranges: variantRanges,
      config_version: nextConfigVersion,
      allocation_version: allocationVersion,
    },
    now,
  });
  await appendAudit(db, {
    tenantId,
    actorId: actor.id ?? null,
    actorType: actor.type,
    action: "experiment.ramped",
    resourceType: "experiment",
    resourceId: experimentId,
    detail: {
      project_id: experiment.project_id,
      reason: trimmedReason,
      from_range: [experiment.range_start, experiment.range_end],
      to_range: [start, end],
      ...(input.trafficPct !== undefined ? { traffic_pct: input.trafficPct } : {}),
    },
    now,
  });
  const eventPublished = await publishLifecycleEvent(options.bus, {
    type: "experiments.experiment.ramped",
    tenantId,
    projectId: experiment.project_id,
    nowIso,
    payload: {
      experiment_id: experimentId,
      experiment_name: experiment.name,
      project_id: experiment.project_id,
      status: experiment.status,
      previous_status: experiment.status,
      previous_range_start: experiment.range_start,
      previous_range_end: experiment.range_end,
      range_start: start,
      range_end: end,
      ...(input.trafficPct !== undefined ? { traffic_pct: input.trafficPct } : {}),
      variant_ranges: variantRanges,
      actor_id: actor.id ?? null,
      reason: trimmedReason,
      config_version: nextConfigVersion,
      occurred_at: nowIso,
    },
  });
  return {
    experiment: (await getExperiment(db, tenantId, experimentId))!,
    lifecycle_event: lifecycleEvent,
    event_published: eventPublished,
  };
}
