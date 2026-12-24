import { randomId, type PlatformDatabase } from "@verqua/platform";
import { ExperimentError } from "./errors.js";

export type TelemetryEventName = "exposure" | "zero_result" | "click" | "conversion";

const EVENT_NAMES: readonly TelemetryEventName[] = [
  "exposure",
  "zero_result",
  "click",
  "conversion",
];

export interface ExperimentAlert {
  id: string;
  tenant_id: string;
  project_id: string;
  experiment_id: string;
  alert_type: string;
  severity: string;
  variant_key: string | null;
  message: string;
  details: Record<string, unknown>;
  suggested_conclusion: string | null;
  status: string;
  created_at: string;
  updated_at: string;
}

export async function listProjectAlerts(
  db: PlatformDatabase,
  tenantId: string,
  projectId?: string,
): Promise<ExperimentAlert[]> {
  const clauses = ["tenant_id = ?"];
  const params: unknown[] = [tenantId];
  if (projectId) {
    clauses.push("project_id = ?");
    params.push(projectId);
  }
  const rows = await db.all<RawAlertRow>(
    `SELECT id, tenant_id, project_id, experiment_id, alert_type, severity, variant_key, message, details, suggested_conclusion, status, created_at, updated_at
     FROM exp_alerts WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC, id DESC`,
    params,
  );
  return rows.map(serializeAlert);
}

interface RawAlertRow {
  id: string;
  tenant_id: string;
  project_id: string;
  experiment_id: string;
  alert_type: string;
  severity: string;
  variant_key: string | null;
  message: string;
  details: string;
  suggested_conclusion: string | null;
  status: string;
  created_at: string;
  updated_at: string;
}

export function serializeAlert(row: RawAlertRow): ExperimentAlert {
  let details: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.details) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      details = parsed as Record<string, unknown>;
    }
  } catch {
    details = {};
  }
  return { ...row, details };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function optionalInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : undefined;
}

interface NormalizedEvent {
  eventName: TelemetryEventName;
  experimentId: string;
  variantKey: string | null;
  unitId: string;
  eventId: string | null;
  configVersion: number | null;
  rulesetVersion: string | null;
  queryHash: string | null;
  traceId: string | null;
  rank: number | null;
  itemId: string | null;
  resultCount: number | null;
  tookMs: number | null;
  firstClickRank: number | null;
  latencyMs: number | null;
  rewritten: number | null;
  queryBucket: string | null;
  props: Record<string, unknown>;
  context: Record<string, unknown>;
  occurredAt: string;
}

type EventValidation =
  | { ok: true; event: NormalizedEvent }
  | { ok: false; reason: string };

function validateEvent(raw: unknown, nowIso: string): EventValidation {
  if (!isRecord(raw)) return { ok: false, reason: "invalid_event" };
  const eventNameRaw = raw.event_name ?? raw.event;
  if (typeof eventNameRaw !== "string" || eventNameRaw === "") {
    return { ok: false, reason: "missing_event_name" };
  }
  if (!EVENT_NAMES.includes(eventNameRaw as TelemetryEventName)) {
    return { ok: false, reason: "invalid_event_name" };
  }
  const eventName = eventNameRaw as TelemetryEventName;
  const experimentId = nonEmptyString(raw.experiment_id);
  if (!experimentId) return { ok: false, reason: "missing_experiment_id" };
  const variantRaw = raw.variant_key ?? raw.variant_id;
  if (
    variantRaw !== undefined &&
    variantRaw !== null &&
    typeof variantRaw !== "string"
  ) {
    return { ok: false, reason: "invalid_variant_key" };
  }
  const variantKey = nonEmptyString(variantRaw) ?? null;
  const props: Record<string, unknown> = isRecord(raw.props) ? { ...raw.props } : {};
  const context: Record<string, unknown> = isRecord(raw.context)
    ? { ...raw.context }
    : {};
  for (const key of [
    "result_count",
    "took_ms",
    "rank",
    "item_id",
    "policy_blocked",
    "first_click_rank",
    "latency_ms",
    "rewritten",
    "query_bucket",
  ]) {
    if (raw[key] !== undefined && props[key] === undefined) props[key] = raw[key];
  }
  for (const key of ["query_hash", "trace_id"]) {
    if (raw[key] !== undefined && context[key] === undefined) context[key] = raw[key];
  }
  const traceId = nonEmptyString(raw.trace_id) ?? nonEmptyString(context.trace_id) ?? null;
  if (traceId !== null) context.trace_id = traceId;
  const queryHash =
    nonEmptyString(raw.query_hash) ?? nonEmptyString(context.query_hash) ?? null;
  if (queryHash !== null) {
    if (!/^[a-f0-9]{64}$/u.test(queryHash)) {
      return { ok: false, reason: "invalid_query_hash" };
    }
    context.query_hash = queryHash;
  }
  const unitId =
    nonEmptyString(raw.unit_id) ??
    nonEmptyString(raw.user_id) ??
    nonEmptyString(raw.session_id) ??
    traceId ??
    queryHash;
  if (!unitId) return { ok: false, reason: "missing_unit_id" };

  const eventId = nonEmptyString(raw.event_id) ?? null;
  if (raw.event_id !== undefined && eventId === null) {
    return { ok: false, reason: "invalid_event_id" };
  }
  const configVersionRaw = raw.config_version;
  if (
    configVersionRaw !== undefined &&
    configVersionRaw !== null &&
    (typeof configVersionRaw !== "number" ||
      !Number.isSafeInteger(configVersionRaw) ||
      configVersionRaw < 0)
  ) {
    return { ok: false, reason: "invalid_config_version" };
  }
  const configVersion =
    configVersionRaw === undefined || configVersionRaw === null
      ? null
      : (configVersionRaw as number);

  const resultCountRaw = props.result_count;
  if (resultCountRaw !== undefined) {
    if (
      typeof resultCountRaw !== "number" ||
      !Number.isSafeInteger(resultCountRaw) ||
      resultCountRaw < 0
    ) {
      return { ok: false, reason: "invalid_result_count" };
    }
  }
  const rankRaw = props.rank;
  if (rankRaw !== undefined) {
    if (typeof rankRaw !== "number" || !Number.isSafeInteger(rankRaw) || rankRaw < 0) {
      return { ok: false, reason: "invalid_rank" };
    }
  }
  const tookMsRaw = props.took_ms;
  if (tookMsRaw !== undefined) {
    if (typeof tookMsRaw !== "number" || !Number.isFinite(tookMsRaw) || tookMsRaw < 0) {
      return { ok: false, reason: "invalid_took_ms" };
    }
  }
  if (
    eventName === "zero_result" &&
    props.policy_blocked !== undefined &&
    typeof props.policy_blocked !== "boolean"
  ) {
    return { ok: false, reason: "invalid_zero_result_props" };
  }
  const firstClickRankRaw = props.first_click_rank;
  if (firstClickRankRaw !== undefined && firstClickRankRaw !== null) {
    if (
      typeof firstClickRankRaw !== "number" ||
      !Number.isSafeInteger(firstClickRankRaw) ||
      firstClickRankRaw < 0
    ) {
      return { ok: false, reason: "invalid_first_click_rank" };
    }
  }
  const latencyMsRaw = props.latency_ms;
  if (latencyMsRaw !== undefined && latencyMsRaw !== null) {
    if (typeof latencyMsRaw !== "number" || !Number.isFinite(latencyMsRaw) || latencyMsRaw < 0) {
      return { ok: false, reason: "invalid_latency_ms" };
    }
  }
  const rewrittenRaw = props.rewritten;
  let rewritten: number | null = null;
  if (rewrittenRaw !== undefined && rewrittenRaw !== null) {
    if (typeof rewrittenRaw === "boolean") rewritten = rewrittenRaw ? 1 : 0;
    else if (rewrittenRaw === 0 || rewrittenRaw === 1) rewritten = rewrittenRaw;
    else return { ok: false, reason: "invalid_rewritten" };
  }
  const queryBucketRaw = props.query_bucket;
  let queryBucket: string | null = null;
  if (queryBucketRaw !== undefined && queryBucketRaw !== null) {
    if (
      typeof queryBucketRaw !== "string" ||
      !["head", "torso", "tail"].includes(queryBucketRaw)
    ) {
      return { ok: false, reason: "invalid_query_bucket" };
    }
    queryBucket = queryBucketRaw;
  }
  const itemId = nonEmptyString(props.item_id) ?? null;
  if (eventName === "click" || eventName === "conversion") {
    const hasTrace = traceId !== null;
    const hasIdentity =
      variantKey !== null &&
      optionalInteger(props.rank) !== undefined &&
      itemId !== null;
    if (!hasTrace && !hasIdentity) {
      return { ok: false, reason: "invalid_event_identity" };
    }
  }

  let occurredAt = nowIso;
  const tsRaw = raw.ts;
  if (typeof tsRaw === "number" && Number.isFinite(tsRaw) && tsRaw > 0) {
    occurredAt = new Date(tsRaw).toISOString();
  } else if (typeof raw.occurred_at === "string") {
    const parsed = Date.parse(raw.occurred_at);
    if (Number.isFinite(parsed)) occurredAt = new Date(parsed).toISOString();
  }

  return {
    ok: true,
    event: {
      eventName,
      experimentId,
      variantKey,
      unitId,
      eventId,
      configVersion,
      rulesetVersion:
        nonEmptyString(raw.ruleset_version) ?? nonEmptyString(props.ruleset_version) ?? null,
      queryHash,
      traceId,
      rank: optionalInteger(props.rank) ?? null,
      itemId,
      resultCount: optionalInteger(props.result_count) ?? null,
      tookMs: typeof props.took_ms === "number" ? props.took_ms : null,
      firstClickRank:
        typeof firstClickRankRaw === "number" && firstClickRankRaw >= 1
          ? firstClickRankRaw
          : null,
      latencyMs:
        typeof latencyMsRaw === "number" && Number.isFinite(latencyMsRaw)
          ? latencyMsRaw
          : null,
      rewritten,
      queryBucket,
      props,
      context,
      occurredAt,
    },
  };
}

export async function evaluateZeroResultGuardrail(
  db: PlatformDatabase,
  tenantId: string,
  experimentId: string,
  now: Date = new Date(),
): Promise<ExperimentAlert[]> {
  const experiment = await db.get<{
    id: string;
    project_id: string;
    name: string;
    guardrail_zero_result_max: number | null;
  }>(
    `SELECT id, project_id, name, guardrail_zero_result_max FROM exp_experiments WHERE id = ? AND tenant_id = ?`,
    [experimentId, tenantId],
  );
  if (!experiment || experiment.guardrail_zero_result_max === null) return [];
  const threshold = experiment.guardrail_zero_result_max;
  const variants = await db.all<{
    variant_key: string;
    is_control: number | boolean;
  }>(
    `SELECT variant_key, is_control FROM exp_variants WHERE experiment_id = ?`,
    [experimentId],
  );
  if (variants.length === 0) return [];

  const exposureRows = await db.all<{ variant_key: string | null; n: number }>(
    `SELECT variant_key, COUNT(*) AS n FROM exp_events
     WHERE experiment_id = ? AND event_name = ?
     GROUP BY variant_key`,
    [experimentId, "exposure"],
  );
  const exposureCounts = new Map<string, number>();
  for (const row of exposureRows) {
    if (row.variant_key === null) continue;
    exposureCounts.set(row.variant_key, Number(row.n));
  }

  const zeroRows = await db.all<{ variant_key: string | null; props: string }>(
    `SELECT variant_key, props FROM exp_events
     WHERE experiment_id = ? AND event_name = ?`,
    [experimentId, "zero_result"],
  );
  const zeroCounts = new Map<string, number>();
  for (const row of zeroRows) {
    if (row.variant_key === null) continue;
    let props: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(row.props) as unknown;
      if (isRecord(parsed)) props = parsed;
    } catch {
      props = {};
    }
    if (props.policy_blocked === true) continue;
    zeroCounts.set(row.variant_key, (zeroCounts.get(row.variant_key) ?? 0) + 1);
  }

  const nowIso = now.toISOString();
  const alerts: ExperimentAlert[] = [];
  for (const variant of variants) {
    if (Boolean(variant.is_control)) continue;
    const exposures = exposureCounts.get(variant.variant_key) ?? 0;
    const zeroResults = zeroCounts.get(variant.variant_key) ?? 0;
    const rate =
      exposures > 0 ? zeroResults / exposures : zeroResults > 0 ? 1 : 0;
    if (!(rate > threshold)) continue;
    const details = {
      threshold,
      rate,
      exposure_count: exposures,
      zero_result_count: zeroResults,
      variant_key: variant.variant_key,
    };
    const message = `Zero-result rate ${(rate * 100).toFixed(2)}% exceeds guardrail ${(threshold * 100).toFixed(2)}% for variant ${variant.variant_key}`;
    const existing = await db.get<RawAlertRow>(
      `SELECT id, tenant_id, experiment_id, alert_type, severity, variant_key, message, details, suggested_conclusion, status, created_at, updated_at
       FROM exp_alerts
       WHERE experiment_id = ? AND alert_type = ? AND variant_key = ? AND status = ?
       LIMIT 1`,
      [experimentId, "zero_result_guardrail", variant.variant_key, "open"],
    );
    if (existing) {
      await db.run(
        `UPDATE exp_alerts SET severity = ?, message = ?, details = ?, suggested_conclusion = ?, updated_at = ? WHERE id = ?`,
        ["critical", message, JSON.stringify(details), "rollback", nowIso, existing.id],
      );
      alerts.push(
        serializeAlert({
          ...existing,
          severity: "critical",
          message,
          details: JSON.stringify(details),
          suggested_conclusion: "rollback",
          updated_at: nowIso,
        }),
      );
    } else {
      const row: RawAlertRow = {
        id: randomId("expa"),
        tenant_id: tenantId,
        project_id: experiment.project_id,
        experiment_id: experimentId,
        alert_type: "zero_result_guardrail",
        severity: "critical",
        variant_key: variant.variant_key,
        message,
        details: JSON.stringify(details),
        suggested_conclusion: "rollback",
        status: "open",
        created_at: nowIso,
        updated_at: nowIso,
      };
      await db.run(
        `INSERT INTO exp_alerts
          (id, tenant_id, project_id, experiment_id, alert_type, severity, variant_key, message, details, suggested_conclusion, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          row.id,
          row.tenant_id,
          row.project_id,
          row.experiment_id,
          row.alert_type,
          row.severity,
          row.variant_key,
          row.message,
          row.details,
          row.suggested_conclusion,
          row.status,
          row.created_at,
          row.updated_at,
        ],
      );
      alerts.push(serializeAlert(row));
    }
  }
  return alerts;
}

export interface EventIngestResult {
  accepted: number;
  invalid: number;
  duplicates: number;
  invalid_samples: Array<{ index: number; reason: string }>;
  alerts: ExperimentAlert[];
}

export async function ingestEvents(
  db: PlatformDatabase,
  options: { now?: () => Date },
  tenantId: string,
  body: unknown,
): Promise<EventIngestResult> {
  if (!isRecord(body) || !Array.isArray(body.events)) {
    throw new ExperimentError(400, "invalid_params", "events must be an array");
  }
  const now = options.now ? options.now() : new Date();
  const nowIso = now.toISOString();
  const rawEvents = body.events;
  const knownExperiments = new Map(
    (
      await db.all<{ id: string; project_id: string }>(
        `SELECT id, project_id FROM exp_experiments WHERE tenant_id = ?`,
        [tenantId],
      )
    ).map((row) => [row.id, row.project_id]),
  );

  let accepted = 0;
  let duplicates = 0;
  const invalidSamples: Array<{ index: number; reason: string }> = [];
  const touchedZeroResult = new Set<string>();

  for (let index = 0; index < rawEvents.length; index += 1) {
    const validated = validateEvent(rawEvents[index], nowIso);
    if (!validated.ok) {
      invalidSamples.push({ index, reason: validated.reason });
      continue;
    }
    const event = validated.event;
    const expProjectId = knownExperiments.get(event.experimentId);
    if (!expProjectId) {
      invalidSamples.push({ index, reason: "unknown_experiment" });
      continue;
    }
    if (event.eventId !== null) {
      const existing = await db.get<{ id: string }>(
        `SELECT id FROM exp_events WHERE tenant_id = ? AND event_id = ?`,
        [tenantId, event.eventId],
      );
      if (existing) {
        duplicates += 1;
        continue;
      }
    }
    try {
      await db.run(
        `INSERT INTO exp_events
          (id, tenant_id, project_id, experiment_id, variant_key, event_name, unit_id, event_id, config_version, ruleset_version, query_hash, trace_id, rank, item_id, result_count, took_ms, first_click_rank, latency_ms, rewritten, query_bucket, props, context, occurred_at, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          randomId("expev"),
          tenantId,
          expProjectId,
          event.experimentId,
          event.variantKey,
          event.eventName,
          event.unitId,
          event.eventId,
          event.configVersion,
          event.rulesetVersion,
          event.queryHash,
          event.traceId,
          event.rank,
          event.itemId,
          event.resultCount,
          event.tookMs,
          event.firstClickRank,
          event.latencyMs,
          event.rewritten,
          event.queryBucket,
          JSON.stringify(event.props),
          JSON.stringify(event.context),
          event.occurredAt,
          nowIso,
        ],
      );
    } catch (error) {
      if (
        event.eventId !== null &&
        error instanceof Error &&
        /UNIQUE|duplicate/iu.test(error.message)
      ) {
        duplicates += 1;
        continue;
      }
      throw error;
    }
    accepted += 1;
    if (
      event.eventName === "zero_result" &&
      event.props.policy_blocked !== true
    ) {
      touchedZeroResult.add(event.experimentId);
    }
  }

  const alerts: ExperimentAlert[] = [];
  for (const experimentId of touchedZeroResult) {
    alerts.push(...(await evaluateZeroResultGuardrail(db, tenantId, experimentId, now)));
  }
  return {
    accepted,
    invalid: invalidSamples.length,
    duplicates,
    invalid_samples: invalidSamples,
    alerts,
  };
}
