import { randomId, type PlatformDatabase } from "@verqua/platform";

/** Unified experiment event view normalized from `tel_events` or `exp_events`. */
export interface NormalizedExperimentEvent {
  event_name: string;
  raw_event_name: string;
  variant_key: string | null;
  unit_id: string;
  session_id: string | null;
  occurred_at: string;
  received_at: string | null;
  query: string | null;
  query_hash: string | null;
  trace_id: string | null;
  result_count: number | null;
  rank: number | null;
  item_id: string | null;
  dwell_ms: number | null;
  latency_ms: number | null;
  value: number | null;
  props: Record<string, unknown>;
  context: Record<string, unknown>;
  rewritten: number | null;
  query_bucket: "head" | "torso" | "tail" | null;
  first_click_rank: number | null;
  qu_filtered: boolean | null;
  policy_blocked: boolean;
  category: string | null;
  custom_event_name: string | null;
  event_id: string | null;
  config_version: number | null;
  ruleset_version: string | null;
  source: "tel_events" | "exp_events";
}

export interface LoadedExperimentEvents {
  source: "tel_events" | "exp_events";
  events: NormalizedExperimentEvent[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function integerNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

function bucketOf(value: unknown): "head" | "torso" | "tail" | null {
  return value === "head" || value === "torso" || value === "tail" ? value : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function enrichedProps(
  props: Record<string, unknown>,
  fields: {
    rewritten?: number | null;
    query_bucket?: string | null;
    first_click_rank?: number | null;
    policy_blocked?: boolean;
    value?: number | null;
    category?: string | null;
    qu_filtered?: boolean | null;
  },
): Record<string, unknown> {
  const out = { ...props };
  if (fields.rewritten !== undefined && fields.rewritten !== null && out.rewritten === undefined) {
    out.rewritten = fields.rewritten === 1;
  }
  if (
    fields.query_bucket !== undefined &&
    fields.query_bucket !== null &&
    out.query_bucket === undefined
  ) {
    out.query_bucket = fields.query_bucket;
  }
  if (
    fields.first_click_rank !== undefined &&
    fields.first_click_rank !== null &&
    out.first_click_rank === undefined
  ) {
    out.first_click_rank = fields.first_click_rank;
  }
  if (fields.policy_blocked && out.policy_blocked === undefined) {
    out.policy_blocked = true;
  }
  if (fields.value !== undefined && fields.value !== null && out.value === undefined) {
    out.value = fields.value;
  }
  if (fields.category !== undefined && fields.category !== null && out.category === undefined) {
    out.category = fields.category;
  }
  if (fields.qu_filtered !== undefined && fields.qu_filtered !== null && out.qu_filtered === undefined) {
    out.qu_filtered = fields.qu_filtered;
  }
  return out;
}

function normalizeTelRow(row: {
  event_name: string;
  variant_key: string | null;
  unit_id: string;
  session_id: string | null;
  occurred_at: string;
  received_at: string | null;
  query: string | null;
  query_hash: string | null;
  trace_id: string | null;
  result_count: number | null;
  rank: number | null;
  item_id: string | null;
  dwell_ms: number | null;
  latency_ms: number | null;
  value: number | null;
  props_json: string | null;
  context_json: string | null;
  event_id: string | null;
  ruleset_version: string | null;
}): NormalizedExperimentEvent {
  const props = parseObject(row.props_json);
  const context = parseObject(row.context_json);
  const rawName = row.event_name;
  const eventName = rawName === "search" ? "exposure" : rawName;
  const rewrittenRaw = props.rewritten;
  const rewriteCount = finiteNumber(props.rewrite_count);
  const rewritten =
    typeof rewrittenRaw === "boolean"
      ? rewrittenRaw
        ? 1
        : 0
      : rewrittenRaw === 1 || rewrittenRaw === 0
        ? rewrittenRaw
        : rewriteCount !== null && rewriteCount > 0
          ? 1
          : null;
  const firstClickRank =
    integerNumber(props.first_click_rank) !== null && (integerNumber(props.first_click_rank) as number) >= 1
      ? (integerNumber(props.first_click_rank) as number)
      : null;
  const policyBlocked = props.policy_blocked === true;
  const queryBucket = bucketOf(props.query_bucket);
  const category = nonEmptyString(props.category);
  const quFiltered = typeof props.qu_filtered === "boolean" ? props.qu_filtered : null;
  const customEventName = nonEmptyString(props.custom_event_name);
  const value = finiteNumber(row.value) ?? finiteNumber(props.value);
  return {
    event_name: eventName,
    raw_event_name: rawName,
    variant_key: row.variant_key,
    unit_id: row.unit_id,
    session_id: row.session_id,
    occurred_at: row.occurred_at,
    received_at: row.received_at,
    query: row.query,
    query_hash: row.query_hash,
    trace_id: row.trace_id,
    result_count: row.result_count ?? integerNumber(props.result_count),
    rank: row.rank ?? integerNumber(props.rank),
    item_id: row.item_id,
    dwell_ms: finiteNumber(row.dwell_ms),
    latency_ms: finiteNumber(row.latency_ms) ?? finiteNumber(props.latency_ms),
    value,
    props: enrichedProps(props, {
      rewritten,
      query_bucket: queryBucket,
      first_click_rank: firstClickRank,
      policy_blocked: policyBlocked,
      value,
      category,
      qu_filtered: quFiltered,
    }),
    context,
    rewritten,
    query_bucket: queryBucket,
    first_click_rank: firstClickRank,
    qu_filtered: quFiltered,
    policy_blocked: policyBlocked,
    category,
    custom_event_name: customEventName,
    event_id: row.event_id,
    config_version: integerNumber(context.config_version),
    ruleset_version: row.ruleset_version,
    source: "tel_events",
  };
}

function normalizeExpRow(row: {
  id: string;
  variant_key: string | null;
  event_name: string;
  unit_id: string;
  event_id: string | null;
  config_version: number | null;
  ruleset_version: string | null;
  query_hash: string | null;
  trace_id: string | null;
  rank: number | null;
  item_id: string | null;
  result_count: number | null;
  first_click_rank: number | null;
  latency_ms: number | null;
  rewritten: number | null;
  query_bucket: string | null;
  props: string | null;
  context: string | null;
  occurred_at: string;
  received_at: string | null;
}): NormalizedExperimentEvent {
  const rawName = row.event_name;
  const props = parseObject(row.props);
  const context = parseObject(row.context);
  const eventName = rawName === "search" ? "exposure" : rawName;
  const rewritten =
    row.rewritten === null || row.rewritten === undefined
      ? props.rewritten === true
        ? 1
        : props.rewritten === false
          ? 0
          : null
      : row.rewritten === 1
        ? 1
        : 0;
  const firstClickRank =
    row.first_click_rank !== null &&
    Number.isInteger(row.first_click_rank) &&
    row.first_click_rank >= 1
      ? row.first_click_rank
      : integerNumber(props.first_click_rank) !== null &&
          (integerNumber(props.first_click_rank) as number) >= 1
        ? (integerNumber(props.first_click_rank) as number)
        : null;
  const queryBucket = bucketOf(row.query_bucket) ?? bucketOf(props.query_bucket);
  const policyBlocked = props.policy_blocked === true;
  const category = nonEmptyString(props.category);
  const quFiltered = typeof props.qu_filtered === "boolean" ? props.qu_filtered : null;
  const customEventName = nonEmptyString(props.custom_event_name);
  const value = finiteNumber(props.value);
  return {
    event_name: eventName,
    raw_event_name: rawName,
    variant_key: row.variant_key,
    unit_id: row.unit_id,
    session_id: nonEmptyString(props.session_id) ?? nonEmptyString(context.session_id),
    occurred_at: row.occurred_at,
    received_at: row.received_at,
    query: nonEmptyString(context.query),
    query_hash: row.query_hash,
    trace_id: row.trace_id,
    result_count: row.result_count ?? integerNumber(props.result_count),
    rank: row.rank ?? integerNumber(props.rank),
    item_id: row.item_id,
    dwell_ms: finiteNumber(props.dwell_ms),
    latency_ms: finiteNumber(row.latency_ms) ?? finiteNumber(props.latency_ms),
    value,
    props: enrichedProps(props, {
      rewritten,
      query_bucket: queryBucket,
      first_click_rank: firstClickRank,
      policy_blocked: policyBlocked,
      value,
      category,
      qu_filtered: quFiltered,
    }),
    context,
    rewritten,
    query_bucket: queryBucket,
    first_click_rank: firstClickRank,
    qu_filtered: quFiltered,
    policy_blocked: policyBlocked,
    category,
    custom_event_name: customEventName,
    event_id: row.event_id,
    config_version: row.config_version,
    ruleset_version: row.ruleset_version,
    source: "exp_events",
  };
}

interface TelRawRow {
  event_name: string;
  variant_key: string | null;
  unit_id: string;
  session_id: string | null;
  occurred_at: string;
  received_at: string | null;
  query: string | null;
  query_hash: string | null;
  trace_id: string | null;
  result_count: number | null;
  rank: number | null;
  item_id: string | null;
  dwell_ms: number | null;
  latency_ms: number | null;
  value: number | null;
  props_json: string | null;
  context_json: string | null;
  event_id: string | null;
  ruleset_version: string | null;
}

interface ExpRawRow {
  id: string;
  variant_key: string | null;
  event_name: string;
  unit_id: string;
  event_id: string | null;
  config_version: number | null;
  ruleset_version: string | null;
  query_hash: string | null;
  trace_id: string | null;
  rank: number | null;
  item_id: string | null;
  result_count: number | null;
  first_click_rank: number | null;
  latency_ms: number | null;
  rewritten: number | null;
  query_bucket: string | null;
  props: string | null;
  context: string | null;
  occurred_at: string;
  received_at: string | null;
}

/**
 * Prefer `tel_events` when present for the experiment; gracefully fall back to
 * legacy `exp_events` (isolated experiments-only databases or historic data).
 */
export async function loadExperimentEvents(
  db: PlatformDatabase,
  tenantId: string,
  experimentId: string,
): Promise<LoadedExperimentEvents> {
  let telRows: TelRawRow[] | null = null;
  try {
    telRows = await db.all<TelRawRow>(
      `SELECT event_name, variant_key, unit_id, session_id, occurred_at, received_at,
              query, query_hash, trace_id, result_count, rank, item_id, dwell_ms,
              latency_ms, value, props_json, context_json, event_id, ruleset_version
       FROM tel_events
       WHERE experiment_id = ? AND tenant_id = ?
       ORDER BY occurred_at ASC, id ASC`,
      [experimentId, tenantId],
    );
  } catch {
    telRows = null;
  }
  if (telRows && telRows.length > 0) {
    return { source: "tel_events", events: telRows.map(normalizeTelRow) };
  }
  const expRows = await db.all<ExpRawRow>(
    `SELECT id, variant_key, event_name, unit_id, event_id, config_version, ruleset_version,
            query_hash, trace_id, rank, item_id, result_count, first_click_rank, latency_ms,
            rewritten, query_bucket, props, context, occurred_at, received_at
     FROM exp_events
     WHERE experiment_id = ? AND tenant_id = ?
     ORDER BY occurred_at ASC, id ASC`,
    [experimentId, tenantId],
  );
  return { source: "exp_events", events: expRows.map(normalizeExpRow) };
}

/** Normalize and persist one exp_events row into `tel_events` (`source = exp_api`). */
export interface MirroredTelemetryEvent {
  tenantId: string;
  projectId: string;
  event: {
    unit_id: string;
    event_name: string;
    occurred_at: string;
    item_id: string | null;
    dwell_ms: number | null;
    session_id: string | null;
    props: Record<string, unknown>;
    context: Record<string, unknown>;
  };
}

export async function syncExpEventToTelEvents(
  db: PlatformDatabase,
  input: {
    tenantId: string;
    projectId: string;
    experimentId: string;
    eventRowId: string;
    event: NormalizedExperimentEvent;
    onMirrored?: (payload: MirroredTelemetryEvent) => Promise<void>;
  },
): Promise<void> {
  const event = input.event;
  const rawName = event.raw_event_name === "exposure" ? "exposure" : event.raw_event_name;
  const telEventName = rawName === "exposure" ? "search" : rawName;
  const eventId =
    event.event_id && event.event_id.trim() !== ""
      ? event.event_id
      : `exp_api:${input.eventRowId}`;
  const props: Record<string, unknown> = { ...event.props };
  if (event.query_bucket && props.query_bucket === undefined) {
    props.query_bucket = event.query_bucket;
  }
  if (event.first_click_rank !== null && props.first_click_rank === undefined) {
    props.first_click_rank = event.first_click_rank;
  }
  if (event.rewritten !== null && props.rewritten === undefined) {
    props.rewritten = event.rewritten === 1;
  }
  if (event.qu_filtered !== null && props.qu_filtered === undefined) {
    props.qu_filtered = event.qu_filtered;
  }
  if (event.policy_blocked && props.policy_blocked === undefined) {
    props.policy_blocked = true;
  }
  if (event.category && props.category === undefined) {
    props.category = event.category;
  }
  if (event.custom_event_name && props.custom_event_name === undefined) {
    props.custom_event_name = event.custom_event_name;
  }
  const context = {
    ...event.context,
    ...(event.config_version !== null ? { config_version: event.config_version } : {}),
  };
  try {
    const inserted = await db.run(
      `INSERT INTO tel_events (
         id, tenant_id, project_id, event_id, event_name, occurred_at, received_at,
         unit_id, session_id, query, query_hash, trace_id, result_count, rank, item_id,
         dwell_ms, latency_ms, value, experiment_id, variant_key, ruleset_version,
         props_json, context_json, sample_weight, source
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'exp_api')
       ON CONFLICT (tenant_id, project_id, event_id) DO NOTHING`,
      [
        randomId("tev"),
        input.tenantId,
        input.projectId,
        eventId,
        telEventName,
        event.occurred_at,
        event.received_at ?? event.occurred_at,
        event.unit_id,
        event.session_id,
        event.query,
        event.query_hash,
        event.trace_id,
        event.result_count,
        event.rank,
        event.item_id,
        event.dwell_ms,
        event.latency_ms,
        event.value,
        input.experimentId,
        event.variant_key,
        event.ruleset_version,
        JSON.stringify(props),
        JSON.stringify(context),
      ],
    );
    if (inserted.changes > 0 && input.onMirrored) {
      await input.onMirrored({
        tenantId: input.tenantId,
        projectId: input.projectId,
        event: {
          unit_id: event.unit_id,
          event_name: telEventName,
          occurred_at: event.occurred_at,
          item_id: event.item_id,
          dwell_ms: event.dwell_ms,
          session_id: event.session_id,
          props,
          context,
        },
      });
    }
  } catch {
    // Isolated experiments-only databases or legacy deployments without the
    // telemetry table must keep exp_events ingestion working.
  }
}
