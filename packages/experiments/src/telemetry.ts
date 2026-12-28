import { loadExperimentUserCohorts } from "./personalization-segments.js";
import { randomId, type DomainEventBus, type PlatformDatabase } from "@verqua/platform";
import { ExperimentError } from "./errors.js";
import {
  loadExperimentEvents,
  syncExpEventToTelEvents,
  type NormalizedExperimentEvent,
} from "./events.js";
import { autoPauseExperiment } from "./lifecycle.js";
import {
  buildVariantBuckets,
  computeAiAnswerAnalysis,
  computeMetricResultForCatalog,
  evaluateGuardrailRules,
  parseGuardrailConfigsJson,
  resolveExperimentGuardrailRules,
  type ExperimentGuardrailResult,
} from "./metric-engine.js";
import {
  getBuiltinMetricDefinition,
  listProjectMetrics,
  type ExperimentGuardrailRule,
  type ExperimentMetric,
} from "./metrics.js";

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
  severity?: "critical" | "warning";
  suggestedConclusion?: string;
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
  const severity = candidate.severity ?? "critical";
  const suggestedConclusion = candidate.suggestedConclusion ?? "rollback";
  if (existing) {
    await db.run(
      `UPDATE exp_alerts SET severity = ?, message = ?, details = ?, suggested_conclusion = ?, updated_at = ? WHERE id = ?`,
      [
        severity,
        candidate.message,
        JSON.stringify(candidate.details),
        suggestedConclusion,
        input.nowIso,
        existing.id,
      ],
    );
    return serializeAlert({
      ...existing,
      severity,
      message: candidate.message,
      details: JSON.stringify(candidate.details),
      suggested_conclusion: suggestedConclusion,
      updated_at: input.nowIso,
    });
  }
  const row: RawAlertRow = {
    id: randomId("expa"),
    tenant_id: input.tenantId,
    project_id: input.projectId,
    experiment_id: input.experimentId,
    alert_type: candidate.alertType,
    severity,
    variant_key: candidate.variantKey,
    message: candidate.message,
    details: JSON.stringify(candidate.details),
    suggested_conclusion: suggestedConclusion,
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
    guardrail_configs_json: string | null;
    guardrail_auto_pause: number | boolean;
  }>(
    `SELECT id, project_id, name, status, guardrail_zero_result_max,
            guardrail_p95_latency_max_ms, guardrail_ctr_drop_max_rel,
            guardrail_error_rate_max, guardrail_configs_json, guardrail_auto_pause
     FROM exp_experiments WHERE id = ? AND tenant_id = ?`,
    [experimentId, tenantId],
  );
  if (!experiment) return { alerts: [], auto_paused: false };
  let rules: ExperimentGuardrailRule[] = resolveExperimentGuardrailRules({
    guardrail_configs: parseGuardrailConfigsJson(experiment.guardrail_configs_json),
    guardrail_zero_result_max: experiment.guardrail_zero_result_max,
    guardrail_p95_latency_max_ms: experiment.guardrail_p95_latency_max_ms,
    guardrail_ctr_drop_max_rel: experiment.guardrail_ctr_drop_max_rel,
    guardrail_error_rate_max: experiment.guardrail_error_rate_max,
  });
  if (options.onlyZeroResult) {
    rules = rules.filter((rule) => rule.metric_key === "zero_result_rate");
  }
  if (rules.length === 0) return { alerts: [], auto_paused: false };
  const variantRows = await db.all<{
    variant_key: string;
    is_control: number | boolean;
  }>(
    `SELECT variant_key, is_control FROM exp_variants WHERE experiment_id = ?`,
    [experimentId],
  );
  if (variantRows.length === 0) return { alerts: [], auto_paused: false };
  const variants = variantRows.map((row) => ({
    variant_key: row.variant_key,
    is_control: Boolean(row.is_control),
  }));
  const controlKey =
    variants.find((variant) => variant.is_control)?.variant_key ?? variants[0]?.variant_key ?? null;
  const loaded = await loadExperimentEvents(db, tenantId, experimentId);
  const buckets = buildVariantBuckets(loaded.events, variants);
  const antiSiphoningRule =
    rules.find((rule) => rule.metric_key === "anti_siphoning_health") ?? null;
  const aiAnalysis = computeAiAnswerAnalysis(loaded.events, variants, controlKey, {
    antiSiphoningRule,
  });
  const metricsByKey = new Map<string, ExperimentMetric>();
  try {
    const projectMetrics = await listProjectMetrics(db, tenantId, experiment.project_id, {
      includeArchived: true,
      aiEnabled: true,
    });
    for (const metric of projectMetrics) metricsByKey.set(metric.metric_key, metric);
  } catch {
    // fall through to static builtin catalog
  }
  const userCohorts = await loadExperimentUserCohorts(
    db,
    tenantId,
    experiment.project_id,
    loaded.events,
  ).catch(() => new Map<string, string>());
  const metricResults = new Map<
    string,
    ReturnType<typeof computeMetricResultForCatalog>
  >();
  for (const rule of rules) {
    let metric = metricsByKey.get(rule.metric_key);
    if (!metric) {
      const synthesized = getBuiltinMetricDefinition(rule.metric_key);
      if (synthesized) {
        metricsByKey.set(rule.metric_key, synthesized);
        metric = synthesized;
      }
    }
    if (!metric) continue;
    metricResults.set(
      rule.metric_key,
      computeMetricResultForCatalog(
        metric,
        "guardrail",
        variants,
        buckets,
        aiAnalysis,
        0.05,
        userCohorts,
      ),
    );
  }
  const evaluations: ExperimentGuardrailResult[] = evaluateGuardrailRules({
    rules,
    metricsByKey,
    metricResults,
    buckets,
    aiAnalysis,
    variants,
    alpha: 0.05,
    userCohorts,
  });

  const alertTypeForMetric = (metricKey: string): string => {
    switch (metricKey) {
      case "zero_result_rate":
        return "zero_result_guardrail";
      case "p95_latency_ms":
        return "p95_latency_guardrail";
      case "ctr":
        return "ctr_drop_guardrail";
      case "error_rate":
        return "error_rate_guardrail";
      case "anti_siphoning_health":
        return "anti_siphoning_guardrail";
      case "query_reformulation_rate":
        return "query_reformulation_guardrail";
      case "ai_p95_ttft_ms":
        return "ai_p95_ttft_guardrail";
      case "ai_avg_cost_usd":
        return "ai_avg_cost_guardrail";
      default:
        return `${metricKey}_guardrail`;
    }
  };

  const candidates: GuardrailCandidate[] = [];
  let hasCriticalBreach = false;
  for (const result of evaluations) {
    if (!result.breached) continue;
    if (result.severity === "critical") hasCriticalBreach = true;
    for (const variantKey of result.breaching_variants) {
      const variantResult = result.variants.find(
        (entry) => entry.variant_key === variantKey,
      );
      candidates.push({
        alertType: alertTypeForMetric(result.metric_key),
        variantKey,
        severity: result.severity,
        suggestedConclusion: result.severity === "critical" ? "rollback" : "investigate",
        message: `${result.metric_key} guardrail breached for variant ${variantKey}${
          variantResult?.reason ? `: ${variantResult.reason}` : ""
        }`,
        details: {
          metric_key: result.metric_key,
          operator: result.operator,
          threshold: result.threshold,
          severity: result.severity,
          min_sample_per_arm: result.min_sample_per_arm,
          variant_key: variantKey,
          value: variantResult?.value ?? null,
          rate: variantResult?.value ?? null,
          exposure_count: variantResult?.exposures ?? 0,
          reason: variantResult?.reason ?? null,
          ...(result.metric_key === "anti_siphoning_health"
            ? { verdict: aiAnalysis.anti_siphoning.verdict }
            : {}),
        },
      });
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
    hasCriticalBreach
  ) {
    const criticalCandidates = candidates.filter(
      (candidate) => (candidate.severity ?? "critical") === "critical",
    );
    const reason = `护栏严重越界：${criticalCandidates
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

export type TelemetryMirroredHandler = NonNullable<
  Parameters<typeof syncExpEventToTelEvents>[1]["onMirrored"]
>;

export async function ingestEvents(
  db: PlatformDatabase,
  options: {
    now?: () => Date;
    bus?: DomainEventBus;
    onTelemetryMirrored?: (payload: Parameters<NonNullable<Parameters<typeof syncExpEventToTelEvents>[1]["onMirrored"]>>[0]) => Promise<void>;
  },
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
    const eventRowId = randomId("expev");
    try {
      await db.run(
        `INSERT INTO exp_events
          (id, tenant_id, project_id, experiment_id, variant_key, event_name, unit_id, event_id, config_version, ruleset_version, query_hash, trace_id, rank, item_id, result_count, took_ms, first_click_rank, latency_ms, rewritten, query_bucket, props, context, occurred_at, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          eventRowId,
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
    const normalizedSync: NormalizedExperimentEvent = {
      event_name: event.eventName,
      raw_event_name: event.eventName,
      variant_key: event.variantKey,
      unit_id: event.unitId,
      session_id: null,
      occurred_at: event.occurredAt,
      received_at: nowIso,
      query: null,
      query_hash: event.queryHash,
      trace_id: event.traceId,
      result_count: event.resultCount,
      rank: event.rank,
      item_id: event.itemId,
      dwell_ms: null,
      latency_ms: event.latencyMs,
      value: typeof event.props.value === "number" ? event.props.value : null,
      props: event.props,
      context: event.context,
      rewritten: event.rewritten,
      query_bucket:
        event.queryBucket === "head" ||
        event.queryBucket === "torso" ||
        event.queryBucket === "tail"
          ? event.queryBucket
          : null,
      first_click_rank: event.firstClickRank,
      qu_filtered: typeof event.props.qu_filtered === "boolean" ? event.props.qu_filtered : null,
      policy_blocked: event.props.policy_blocked === true,
      category: typeof event.props.category === "string" ? event.props.category : null,
      custom_event_name:
        typeof event.props.custom_event_name === "string"
          ? event.props.custom_event_name
          : null,
      event_id: event.eventId,
      config_version: event.configVersion,
      ruleset_version: event.rulesetVersion,
      source: "exp_events",
    };
    await syncExpEventToTelEvents(db, {
      tenantId,
      projectId: expProjectId,
      experimentId: event.experimentId,
      eventRowId,
      event: normalizedSync,
      ...(options.onTelemetryMirrored
        ? { onMirrored: options.onTelemetryMirrored }
        : {}),
    });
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
