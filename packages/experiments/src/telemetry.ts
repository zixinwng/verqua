import { randomId, type DomainEventBus, type PlatformDatabase } from "@verqua/platform";
import { ExperimentError } from "./errors.js";
import { autoPauseExperiment } from "./lifecycle.js";

export type TelemetryEventName = "exposure" | "zero_result" | "click" | "conversion" | "error";

const EVENT_NAMES: readonly TelemetryEventName[] = [
  "exposure",
  "zero_result",
  "click",
  "conversion",
  "error",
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
  acknowledged_by: string | null;
  acknowledged_at: string | null;
  resolved_by: string | null;
  resolved_at: string | null;
  resolution_note: string | null;
  created_at: string;
  updated_at: string;
}

export interface RawAlertRow {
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
  acknowledged_by?: string | null;
  acknowledged_at?: string | null;
  resolved_by?: string | null;
  resolved_at?: string | null;
  resolution_note?: string | null;
  created_at: string;
  updated_at: string;
}

export const ALERT_COLUMNS =
  "id, tenant_id, project_id, experiment_id, alert_type, severity, variant_key, message, details, suggested_conclusion, status, acknowledged_by, acknowledged_at, resolved_by, resolved_at, resolution_note, created_at, updated_at";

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
  return {
    ...row,
    acknowledged_by: row.acknowledged_by ?? null,
    acknowledged_at: row.acknowledged_at ?? null,
    resolved_by: row.resolved_by ?? null,
    resolved_at: row.resolved_at ?? null,
    resolution_note: row.resolution_note ?? null,
    details,
  };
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
    `SELECT ${ALERT_COLUMNS}
     FROM exp_alerts WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC, id DESC`,
    params,
  );
  return rows.map(serializeAlert);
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

function p95Of(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1));
  return sorted[index]!;
}

interface GuardrailCandidate {
  alertType: string;
  variantKey: string;
  message: string;
  details: Record<string, unknown>;
}

async function upsertGuardrailAlert(
  db: PlatformDatabase,
  input: {
    tenantId: string;
    projectId: string;
    experimentId: string;
    candidate: GuardrailCandidate;
    nowIso: string;
  },
): Promise<ExperimentAlert> {
  const { candidate } = input;
  const existing = await db.get<RawAlertRow>(
    `SELECT ${ALERT_COLUMNS}
     FROM exp_alerts
     WHERE experiment_id = ? AND alert_type = ? AND variant_key = ?
       AND status IN ('open', 'acknowledged')
     ORDER BY created_at ASC, id ASC
     LIMIT 1`,
    [input.experimentId, candidate.alertType, candidate.variantKey],
  );
  if (existing) {
    await db.run(
      `UPDATE exp_alerts SET severity = ?, message = ?, details = ?, suggested_conclusion = ?, updated_at = ? WHERE id = ?`,
      [
        "critical",
        candidate.message,
        JSON.stringify(candidate.details),
        "rollback",
        input.nowIso,
        existing.id,
      ],
    );
    return serializeAlert({
      ...existing,
      severity: "critical",
      message: candidate.message,
      details: JSON.stringify(candidate.details),
      suggested_conclusion: "rollback",
      updated_at: input.nowIso,
    });
  }
  const row: RawAlertRow = {
    id: randomId("expa"),
    tenant_id: input.tenantId,
    project_id: input.projectId,
    experiment_id: input.experimentId,
    alert_type: candidate.alertType,
    severity: "critical",
    variant_key: candidate.variantKey,
    message: candidate.message,
    details: JSON.stringify(candidate.details),
    suggested_conclusion: "rollback",
    status: "open",
    acknowledged_by: null,
    acknowledged_at: null,
    resolved_by: null,
    resolved_at: null,
    resolution_note: null,
    created_at: input.nowIso,
    updated_at: input.nowIso,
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
  return serializeAlert(row);
}

export interface GuardrailEvaluationResult {
  alerts: ExperimentAlert[];
  auto_paused: boolean;
}

export async function evaluateExperimentGuardrails(
  db: PlatformDatabase,
  tenantId: string,
  experimentId: string,
  now: Date = new Date(),
  options: { bus?: DomainEventBus; onlyZeroResult?: boolean } = {},
): Promise<GuardrailEvaluationResult> {
  const experiment = await db.get<{
    id: string;
    project_id: string;
    name: string;
    status: string;
    guardrail_zero_result_max: number | null;
    guardrail_p95_latency_max_ms: number | null;
    guardrail_ctr_drop_max_rel: number | null;
    guardrail_error_rate_max: number | null;
    guardrail_auto_pause: number | boolean;
  }>(
    `SELECT id, project_id, name, status, guardrail_zero_result_max,
            guardrail_p95_latency_max_ms, guardrail_ctr_drop_max_rel,
            guardrail_error_rate_max, guardrail_auto_pause
     FROM exp_experiments WHERE id = ? AND tenant_id = ?`,
    [experimentId, tenantId],
  );
  if (!experiment) return { alerts: [], auto_paused: false };
  const zeroThreshold = experiment.guardrail_zero_result_max;
  const p95Threshold = options.onlyZeroResult ? null : experiment.guardrail_p95_latency_max_ms;
  const ctrDropThreshold = options.onlyZeroResult ? null : experiment.guardrail_ctr_drop_max_rel;
  const errorRateThreshold = options.onlyZeroResult ? null : experiment.guardrail_error_rate_max;
  if (
    zeroThreshold === null &&
    p95Threshold === null &&
    ctrDropThreshold === null &&
    errorRateThreshold === null
  ) {
    return { alerts: [], auto_paused: false };
  }
  const variants = await db.all<{
    variant_key: string;
    is_control: number | boolean;
  }>(
    `SELECT variant_key, is_control FROM exp_variants WHERE experiment_id = ?`,
    [experimentId],
  );
  if (variants.length === 0) return { alerts: [], auto_paused: false };
  const controlVariant = variants.find((variant) => Boolean(variant.is_control));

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

  const clickRows = await db.all<{ variant_key: string | null; n: number }>(
    `SELECT variant_key, COUNT(*) AS n FROM exp_events
     WHERE experiment_id = ? AND event_name = ?
     GROUP BY variant_key`,
    [experimentId, "click"],
  );
  const clickCounts = new Map<string, number>();
  for (const row of clickRows) {
    if (row.variant_key === null) continue;
    clickCounts.set(row.variant_key, Number(row.n));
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

  const errorRows = await db.all<{ variant_key: string | null; n: number }>(
    `SELECT variant_key, COUNT(*) AS n FROM exp_events
     WHERE experiment_id = ? AND event_name = ?
     GROUP BY variant_key`,
    [experimentId, "error"],
  );
  const errorCounts = new Map<string, number>();
  for (const row of errorRows) {
    if (row.variant_key === null) continue;
    errorCounts.set(row.variant_key, Number(row.n));
  }

  const latencyRows = await db.all<{ variant_key: string | null; latency_ms: number }>(
    `SELECT variant_key, latency_ms FROM exp_events
     WHERE experiment_id = ? AND latency_ms IS NOT NULL`,
    [experimentId],
  );
  const latenciesByVariant = new Map<string, number[]>();
  for (const row of latencyRows) {
    if (row.variant_key === null) continue;
    if (typeof row.latency_ms !== "number" || !Number.isFinite(row.latency_ms)) continue;
    const list = latenciesByVariant.get(row.variant_key) ?? [];
    list.push(Number(row.latency_ms));
    latenciesByVariant.set(row.variant_key, list);
  }

  const controlExposures = controlVariant
    ? (exposureCounts.get(controlVariant.variant_key) ?? 0)
    : 0;
  const controlClicks = controlVariant
    ? (clickCounts.get(controlVariant.variant_key) ?? 0)
    : 0;
  const controlCtr =
    controlExposures > 0 ? controlClicks / controlExposures : null;

  const candidates: GuardrailCandidate[] = [];
  for (const variant of variants) {
    if (Boolean(variant.is_control)) continue;
    const exposures = exposureCounts.get(variant.variant_key) ?? 0;
    if (zeroThreshold !== null) {
      const zeroResults = zeroCounts.get(variant.variant_key) ?? 0;
      const rate = exposures > 0 ? zeroResults / exposures : zeroResults > 0 ? 1 : 0;
      if (rate > zeroThreshold) {
        candidates.push({
          alertType: "zero_result_guardrail",
          variantKey: variant.variant_key,
          message: `Zero-result rate ${(rate * 100).toFixed(2)}% exceeds guardrail ${(zeroThreshold * 100).toFixed(2)}% for variant ${variant.variant_key}`,
          details: {
            threshold: zeroThreshold,
            rate,
            exposure_count: exposures,
            zero_result_count: zeroResults,
            variant_key: variant.variant_key,
          },
        });
      }
    }
    if (p95Threshold !== null) {
      const latencies = latenciesByVariant.get(variant.variant_key) ?? [];
      const value = p95Of(latencies);
      if (latencies.length > 0 && value !== null && value > p95Threshold) {
        candidates.push({
          alertType: "p95_latency_guardrail",
          variantKey: variant.variant_key,
          message: `P95 latency ${value}ms exceeds guardrail ${p95Threshold}ms for variant ${variant.variant_key}`,
          details: {
            threshold_ms: p95Threshold,
            p95_latency_ms: value,
            samples: latencies.length,
            variant_key: variant.variant_key,
          },
        });
      }
    }
    if (ctrDropThreshold !== null && controlCtr !== null && controlCtr > 0 && exposures > 0) {
      const clicks = clickCounts.get(variant.variant_key) ?? 0;
      const rate = clicks / exposures;
      const relativeDrop = 1 - rate / controlCtr;
      if (relativeDrop > ctrDropThreshold) {
        candidates.push({
          alertType: "ctr_drop_guardrail",
          variantKey: variant.variant_key,
          message: `CTR drop ${(relativeDrop * 100).toFixed(2)}% exceeds guardrail ${(ctrDropThreshold * 100).toFixed(2)}% for variant ${variant.variant_key}`,
          details: {
            threshold_rel: ctrDropThreshold,
            control_rate: controlCtr,
            rate,
            relative_drop: relativeDrop,
            exposure_count: exposures,
            variant_key: variant.variant_key,
          },
        });
      }
    }
    if (errorRateThreshold !== null && exposures > 0) {
      const errors = errorCounts.get(variant.variant_key) ?? 0;
      const rate = errors / exposures;
      if (rate > errorRateThreshold) {
        candidates.push({
          alertType: "error_rate_guardrail",
          variantKey: variant.variant_key,
          message: `Error rate ${(rate * 100).toFixed(2)}% exceeds guardrail ${(errorRateThreshold * 100).toFixed(2)}% for variant ${variant.variant_key}`,
          details: {
            threshold: errorRateThreshold,
            rate,
            exposure_count: exposures,
            error_count: errors,
            variant_key: variant.variant_key,
          },
        });
      }
    }
  }

  const nowIso = now.toISOString();
  const alerts: ExperimentAlert[] = [];
  for (const candidate of candidates) {
    alerts.push(
      await upsertGuardrailAlert(db, {
        tenantId,
        projectId: experiment.project_id,
        experimentId,
        candidate,
        nowIso,
      }),
    );
  }

  let autoPaused = false;
  if (
    !options.onlyZeroResult &&
    Boolean(experiment.guardrail_auto_pause) &&
    experiment.status === "running" &&
    candidates.length > 0
  ) {
    const reason = `护栏严重越界：${candidates
      .map((candidate) => `${candidate.alertType}:${candidate.variantKey}`)
      .join(", ")}`;
    const result = await autoPauseExperiment(db, tenantId, experimentId, reason, {
      now,
      ...(options.bus ? { bus: options.bus } : {}),
    });
    autoPaused = true;
    void result;
  }
  return { alerts, auto_paused: autoPaused };
}

export async function evaluateZeroResultGuardrail(
  db: PlatformDatabase,
  tenantId: string,
  experimentId: string,
  now: Date = new Date(),
): Promise<ExperimentAlert[]> {
  const result = await evaluateExperimentGuardrails(db, tenantId, experimentId, now, {
    onlyZeroResult: true,
  });
  return result.alerts;
}

export interface EventIngestResult {
  accepted: number;
  invalid: number;
  duplicates: number;
  invalid_samples: Array<{ index: number; reason: string }>;
  alerts: ExperimentAlert[];
  auto_paused_experiments: string[];
}

export async function ingestEvents(
  db: PlatformDatabase,
  options: { now?: () => Date; bus?: DomainEventBus },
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
  const touchedExperiments = new Set<string>();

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
    touchedExperiments.add(event.experimentId);
  }

  const alerts: ExperimentAlert[] = [];
  const autoPausedExperiments: string[] = [];
  for (const experimentId of touchedExperiments) {
    const evaluation = await evaluateExperimentGuardrails(
      db,
      tenantId,
      experimentId,
      now,
      { ...(options.bus ? { bus: options.bus } : {}) },
    );
    alerts.push(...evaluation.alerts);
    if (evaluation.auto_paused) autoPausedExperiments.push(experimentId);
  }
  return {
    accepted,
    invalid: invalidSamples.length,
    duplicates,
    invalid_samples: invalidSamples,
    alerts,
    auto_paused_experiments: autoPausedExperiments,
  };
}
