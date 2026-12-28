import { randomId, type PlatformDatabase } from "@verqua/platform";
import {
  TELEMETRY_LIMITS,
  queryHash as hashQuery,
  validateTelemetryEventShape,
  type TelemetryEventV1,
  type TelemetryIngestResult,
} from "@verqua/shared";
import { TEL_DEFAULT_ENV, TEL_DEFAULT_RETENTION_DAYS } from "./db/schema.shared.js";
import { TelemetryError } from "./errors.js";
import { ipwWeightForRank } from "./item-metrics.js";
import { isRecord, runtimeNow, type TelemetryRuntime } from "./model.js";
import { recordTelemetryUserEvents } from "./user-profiles.js";

export interface IngestEnvelopeResult extends TelemetryIngestResult {
  batch_size: number;
}

interface RollupIncrements {
  pv: number;
  zeroResultCount: number;
  clicks: number;
  conversions: number;
  rewriteCount: number;
}

function bucketStarts(occurredAt: string): { hour: string; day: string } {
  return {
    hour: `${occurredAt.slice(0, 13)}:00:00.000Z`,
    day: `${occurredAt.slice(0, 10)}T00:00:00.000Z`,
  };
}

function isRewrittenSearch(event: TelemetryEventV1): boolean {
  if (event.event_name !== "search") return false;
  const props = event.props;
  if (!props) return false;
  if (props.rewritten === true) return true;
  const count = props.rewrite_count;
  return typeof count === "number" && Number.isFinite(count) && count > 0;
}

function incrementsFor(event: TelemetryEventV1, factor: number): RollupIncrements {
  const increments: RollupIncrements = {
    pv: 0,
    zeroResultCount: 0,
    clicks: 0,
    conversions: 0,
    rewriteCount: 0,
  };
  if (factor <= 0) return increments;
  switch (event.event_name) {
    case "search":
      increments.pv = factor;
      if (event.result_count === 0) increments.zeroResultCount = factor;
      if (isRewrittenSearch(event)) increments.rewriteCount = factor;
      break;
    case "zero_result":
      increments.zeroResultCount = factor;
      break;
    case "click":
      increments.clicks = factor;
      break;
    case "conversion":
      increments.conversions = factor;
      break;
    default:
      break;
  }
  return increments;
}

async function upsertRollup(
  tx: PlatformDatabase,
  input: {
    table: "tel_query_metrics_hourly" | "tel_query_metrics_daily";
    tenantId: string;
    projectId: string;
    env: string;
    queryHash: string;
    query: string | null;
    bucketStart: string;
    increments: RollupIncrements;
    updatedAt: string;
  },
): Promise<void> {
  await tx.run(
    `INSERT INTO ${input.table}
       (id, tenant_id, project_id, env, query_hash, query, bucket_start, source,
        pv, zero_result_count, clicks, conversions, rewrite_count, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'embedded', ?, ?, ?, ?, ?, ?)
     ON CONFLICT (tenant_id, project_id, env, query_hash, bucket_start, source)
     DO UPDATE SET
       pv = pv + excluded.pv,
       zero_result_count = zero_result_count + excluded.zero_result_count,
       clicks = clicks + excluded.clicks,
       conversions = conversions + excluded.conversions,
       rewrite_count = rewrite_count + excluded.rewrite_count,
       query = COALESCE(excluded.query, query),
       updated_at = excluded.updated_at`,
    [
      randomId("tqm"),
      input.tenantId,
      input.projectId,
      input.env,
      input.queryHash,
      input.query,
      input.bucketStart,
      input.increments.pv,
      input.increments.zeroResultCount,
      input.increments.clicks,
      input.increments.conversions,
      input.increments.rewriteCount,
      input.updatedAt,
    ],
  );
}

interface ItemStatIncrements {
  viewableImpressions: number;
  clicks: number;
  conversions: number;
  rankSum: number;
  rankCount: number;
  impressionWeight: number;
  clickWeight: number;
}

function itemIncrementsFor(
  event: TelemetryEventV1,
  factor: number,
): ItemStatIncrements | null {
  if (factor <= 0 || !event.item_id) return null;
  const rank =
    typeof event.rank === "number" && Number.isFinite(event.rank) && event.rank > 0
      ? event.rank
      : null;
  switch (event.event_name) {
    case "impression": {
      const weight = ipwWeightForRank(rank);
      return {
        viewableImpressions: factor,
        clicks: 0,
        conversions: 0,
        rankSum: rank !== null ? rank * factor : 0,
        rankCount: rank !== null ? factor : 0,
        impressionWeight: weight * factor,
        clickWeight: 0,
      };
    }
    case "click": {
      const weight = ipwWeightForRank(rank);
      return {
        viewableImpressions: 0,
        clicks: factor,
        conversions: 0,
        rankSum: 0,
        rankCount: 0,
        impressionWeight: 0,
        clickWeight: weight * factor,
      };
    }
    case "conversion":
      return {
        viewableImpressions: 0,
        clicks: 0,
        conversions: factor,
        rankSum: 0,
        rankCount: 0,
        impressionWeight: 0,
        clickWeight: 0,
      };
    default:
      return null;
  }
}

async function upsertItemDailyStats(
  tx: PlatformDatabase,
  input: {
    tenantId: string;
    projectId: string;
    env: string;
    itemId: string;
    queryHash: string;
    bucketStart: string;
    increments: ItemStatIncrements;
    updatedAt: string;
  },
): Promise<void> {
  await tx.run(
    `INSERT INTO tel_item_daily_stats
       (id, tenant_id, project_id, env, item_id, query_hash, bucket_start, source,
        viewable_impressions, clicks, conversions, rank_sum, rank_count,
        impression_weight, click_weight, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'embedded', ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (tenant_id, project_id, env, item_id, query_hash, bucket_start, source)
     DO UPDATE SET
       viewable_impressions = viewable_impressions + excluded.viewable_impressions,
       clicks = clicks + excluded.clicks,
       conversions = conversions + excluded.conversions,
       rank_sum = rank_sum + excluded.rank_sum,
       rank_count = rank_count + excluded.rank_count,
       impression_weight = impression_weight + excluded.impression_weight,
       click_weight = click_weight + excluded.click_weight,
       updated_at = excluded.updated_at`,
    [
      randomId("tis"),
      input.tenantId,
      input.projectId,
      input.env,
      input.itemId,
      input.queryHash,
      input.bucketStart,
      input.increments.viewableImpressions,
      input.increments.clicks,
      input.increments.conversions,
      input.increments.rankSum,
      input.increments.rankCount,
      input.increments.impressionWeight,
      input.increments.clickWeight,
      input.updatedAt,
    ],
  );
}

function extractEvents(body: unknown): unknown[] {
  if (Array.isArray(body)) return body;
  if (isRecord(body) && Array.isArray(body.events)) return body.events;
  throw new TelemetryError(
    400,
    "invalid_request",
    "Request body must be a JSON object with an events array",
  );
}

function envOf(event: TelemetryEventV1): string {
  const raw = event.context?.env;
  if (typeof raw === "string" && raw.trim()) {
    return raw.trim().slice(0, 64);
  }
  return TEL_DEFAULT_ENV;
}

function factorOf(event: TelemetryEventV1): number {
  if (event.sample_weight === undefined || event.sample_weight === null) return 1;
  if (event.sample_weight <= 0) return 0;
  return Math.max(1, Math.round(event.sample_weight));
}

export async function ingestTelemetryEvents(
  runtime: TelemetryRuntime,
  input: {
    tenantId: string;
    projectId: string;
    body: unknown;
  },
): Promise<IngestEnvelopeResult> {
  const rawEvents = extractEvents(input.body);
  if (rawEvents.length > TELEMETRY_LIMITS.maxBatchEvents) {
    throw new TelemetryError(
      413,
      "batch_too_large",
      `Batch exceeds ${TELEMETRY_LIMITS.maxBatchEvents} events`,
      { max_events: TELEMETRY_LIMITS.maxBatchEvents },
    );
  }
  const receivedAt = runtimeNow(runtime);
  let accepted = 0;
  let invalid = 0;
  let duplicates = 0;
  const invalidSamples: unknown[] = [];

  await runtime.db.transaction(async (tx) => {
    const acceptedForProfiles: Parameters<typeof recordTelemetryUserEvents>[1]["events"] = [];
    for (let index = 0; index < rawEvents.length; index += 1) {
      const raw = rawEvents[index];
      const issues = validateTelemetryEventShape(raw);
      if (issues.length > 0) {
        invalid += 1;
        if (invalidSamples.length < 5) {
          invalidSamples.push({ index, issues });
        }
        continue;
      }
      const event = raw as TelemetryEventV1;
      const occurredAt = new Date(event.occurred_at).toISOString();
      const query =
        typeof event.query === "string" && event.query.trim()
          ? event.query.trim()
          : null;
      const queryHash = query ? hashQuery(query) : event.query_hash ?? null;
      const env = envOf(event);
      const factor = factorOf(event);
      const increments = incrementsFor(event, factor);
      const inserted = await tx.run(
        `INSERT INTO tel_events (
           id, tenant_id, project_id, event_id, event_name, occurred_at, received_at,
           unit_id, session_id, query, query_hash, trace_id, result_count, rank, item_id,
           dwell_ms, latency_ms, value, experiment_id, variant_key, ruleset_version,
           props_json, context_json, sample_weight, source
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (tenant_id, project_id, event_id) DO NOTHING`,
        [
          randomId("tev"),
          input.tenantId,
          input.projectId,
          event.event_id,
          event.event_name,
          occurredAt,
          receivedAt,
          event.unit_id,
          event.session_id ?? null,
          query,
          queryHash,
          event.trace_id ?? null,
          event.result_count ?? null,
          event.rank ?? null,
          event.item_id ?? null,
          event.dwell_ms ?? null,
          event.latency_ms ?? null,
          event.value ?? null,
          event.experiment_id ?? null,
          event.variant_key ?? null,
          event.ruleset_version ?? null,
          event.props === undefined ? null : JSON.stringify(event.props),
          event.context === undefined ? null : JSON.stringify(event.context),
          event.sample_weight ?? 1,
          "sdk",
        ],
      );
      if (inserted.changes === 0) {
        duplicates += 1;
        continue;
      }
      accepted += 1;
      acceptedForProfiles.push({
        unit_id: event.unit_id,
        event_name: event.event_name,
        occurred_at: occurredAt,
        item_id: event.item_id ?? null,
        dwell_ms: event.dwell_ms ?? null,
        session_id: event.session_id ?? null,
        props: event.props ?? null,
        context: event.context ?? null,
      });
      const buckets = bucketStarts(occurredAt);
      if (
        queryHash &&
        (increments.pv > 0 ||
          increments.zeroResultCount > 0 ||
          increments.clicks > 0 ||
          increments.conversions > 0 ||
          increments.rewriteCount > 0)
      ) {
        await upsertRollup(tx, {
          table: "tel_query_metrics_hourly",
          tenantId: input.tenantId,
          projectId: input.projectId,
          env,
          queryHash,
          query,
          bucketStart: buckets.hour,
          increments,
          updatedAt: receivedAt,
        });
        await upsertRollup(tx, {
          table: "tel_query_metrics_daily",
          tenantId: input.tenantId,
          projectId: input.projectId,
          env,
          queryHash,
          query,
          bucketStart: buckets.day,
          increments,
          updatedAt: receivedAt,
        });
      }
      const itemIncrements = itemIncrementsFor(event, factor);
      if (event.item_id && itemIncrements) {
        await upsertItemDailyStats(tx, {
          tenantId: input.tenantId,
          projectId: input.projectId,
          env,
          itemId: event.item_id,
          queryHash: "",
          bucketStart: buckets.day,
          increments: itemIncrements,
          updatedAt: receivedAt,
        });
        if (queryHash) {
          await upsertItemDailyStats(tx, {
            tenantId: input.tenantId,
            projectId: input.projectId,
            env,
            itemId: event.item_id,
            queryHash,
            bucketStart: buckets.day,
            increments: itemIncrements,
            updatedAt: receivedAt,
          });
        }
      }
    }
    if (acceptedForProfiles.length > 0) {
      await recordTelemetryUserEvents(tx, {
        tenantId: input.tenantId,
        projectId: input.projectId,
        events: acceptedForProfiles,
        nowIso: receivedAt,
      });
    }
  });

  return {
    accepted,
    invalid,
    duplicates,
    invalid_samples: invalidSamples,
    batch_size: rawEvents.length,
  };
}

export async function pruneTelemetryEvents(
  runtime: TelemetryRuntime,
  options: { tenantId?: string; before?: string; retentionDays?: number } = {},
): Promise<{ deleted: number; cutoff: string }> {
  let cutoff: string;
  if (options.before !== undefined) {
    const parsed = Date.parse(options.before);
    if (!Number.isFinite(parsed)) {
      throw new TelemetryError(422, "invalid_params", "before must be an ISO-8601 timestamp");
    }
    cutoff = new Date(parsed).toISOString();
  } else {
    const days =
      options.retentionDays ??
      runtime.retentionDays ??
      TEL_DEFAULT_RETENTION_DAYS;
    if (!Number.isFinite(days) || days <= 0) {
      throw new TelemetryError(422, "invalid_params", "retentionDays must be positive");
    }
    const nowMs = (runtime.now ? runtime.now() : new Date()).getTime();
    cutoff = new Date(nowMs - days * 24 * 60 * 60 * 1000).toISOString();
  }
  const result = options.tenantId
    ? await runtime.db.run(
        "DELETE FROM tel_events WHERE tenant_id = ? AND occurred_at < ?",
        [options.tenantId, cutoff],
      )
    : await runtime.db.run("DELETE FROM tel_events WHERE occurred_at < ?", [cutoff]);
  return { deleted: result.changes, cutoff };
}
