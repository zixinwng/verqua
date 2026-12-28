import { sql } from "drizzle-orm";
import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const telIngestKeys = sqliteTable(
  "tel_ingest_keys",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    name: text("name").notNull(),
    keyPrefix: text("key_prefix").notNull(),
    keyHash: text("key_hash").notNull(),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
    revokedAt: text("revoked_at"),
  },
  (t) => [
    uniqueIndex("tel_ingest_keys_key_hash_unique").on(t.keyHash),
    index("tel_ingest_keys_tenant_project_idx").on(t.tenantId, t.projectId),
  ],
);

export const telEvents = sqliteTable(
  "tel_events",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    eventId: text("event_id").notNull(),
    eventName: text("event_name").notNull(),
    occurredAt: text("occurred_at").notNull(),
    receivedAt: text("received_at").notNull(),
    unitId: text("unit_id").notNull(),
    sessionId: text("session_id"),
    query: text("query"),
    queryHash: text("query_hash"),
    traceId: text("trace_id"),
    resultCount: integer("result_count"),
    rank: integer("rank"),
    itemId: text("item_id"),
    dwellMs: integer("dwell_ms"),
    latencyMs: real("latency_ms"),
    value: real("value"),
    experimentId: text("experiment_id"),
    variantKey: text("variant_key"),
    rulesetVersion: text("ruleset_version"),
    propsJson: text("props_json"),
    contextJson: text("context_json"),
    sampleWeight: real("sample_weight").notNull().default(1),
    source: text("source").notNull().default("sdk"),
  },
  (t) => [
    uniqueIndex("tel_events_tenant_project_event_unique").on(
      t.tenantId,
      t.projectId,
      t.eventId,
    ),
    index("tel_events_tenant_project_query_idx").on(
      t.tenantId,
      t.projectId,
      t.queryHash,
      t.occurredAt,
    ),
    index("tel_events_tenant_occurred_idx").on(t.tenantId, t.occurredAt),
    index("tel_events_tenant_project_session_idx").on(
      t.tenantId,
      t.projectId,
      t.sessionId,
      t.occurredAt,
    ),
    index("tel_events_tenant_experiment_occurred_idx").on(
      t.tenantId,
      t.experimentId,
      t.occurredAt,
      t.id,
    ),
    index("tel_events_tenant_project_occurred_latency_idx")
      .on(t.tenantId, t.projectId, t.occurredAt, t.latencyMs, t.receivedAt)
      .where(sql`"latency_ms" IS NOT NULL`),
  ],
);

export const telQueryMetricsHourly = sqliteTable(
  "tel_query_metrics_hourly",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    env: text("env").notNull().default("production"),
    queryHash: text("query_hash").notNull(),
    query: text("query"),
    bucketStart: text("bucket_start").notNull(),
    source: text("source").notNull(),
    pv: integer("pv").notNull().default(0),
    zeroResultCount: integer("zero_result_count").notNull().default(0),
    clicks: integer("clicks").notNull().default(0),
    conversions: integer("conversions").notNull().default(0),
    rewriteCount: integer("rewrite_count").notNull().default(0),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("tel_query_metrics_hourly_identity_unique").on(
      t.tenantId,
      t.projectId,
      t.env,
      t.queryHash,
      t.bucketStart,
      t.source,
    ),
    index("tel_query_metrics_hourly_bucket_idx").on(
      t.tenantId,
      t.projectId,
      t.bucketStart,
    ),
  ],
);

export const telQueryMetricsDaily = sqliteTable(
  "tel_query_metrics_daily",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    env: text("env").notNull().default("production"),
    queryHash: text("query_hash").notNull(),
    query: text("query"),
    bucketStart: text("bucket_start").notNull(),
    source: text("source").notNull(),
    pv: integer("pv").notNull().default(0),
    zeroResultCount: integer("zero_result_count").notNull().default(0),
    clicks: integer("clicks").notNull().default(0),
    conversions: integer("conversions").notNull().default(0),
    rewriteCount: integer("rewrite_count").notNull().default(0),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("tel_query_metrics_daily_identity_unique").on(
      t.tenantId,
      t.projectId,
      t.env,
      t.queryHash,
      t.bucketStart,
      t.source,
    ),
    index("tel_query_metrics_daily_bucket_idx").on(
      t.tenantId,
      t.projectId,
      t.bucketStart,
    ),
  ],
);

export const telItemDailyStats = sqliteTable(
  "tel_item_daily_stats",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    env: text("env").notNull().default("production"),
    itemId: text("item_id").notNull(),
    queryHash: text("query_hash").notNull().default(""),
    bucketStart: text("bucket_start").notNull(),
    source: text("source").notNull(),
    viewableImpressions: integer("viewable_impressions").notNull().default(0),
    clicks: integer("clicks").notNull().default(0),
    conversions: integer("conversions").notNull().default(0),
    rankSum: real("rank_sum").notNull().default(0),
    rankCount: integer("rank_count").notNull().default(0),
    impressionWeight: real("impression_weight").notNull().default(0),
    clickWeight: real("click_weight").notNull().default(0),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("tel_item_daily_stats_identity_unique").on(
      t.tenantId,
      t.projectId,
      t.env,
      t.itemId,
      t.queryHash,
      t.bucketStart,
      t.source,
    ),
    index("tel_item_daily_stats_bucket_idx").on(
      t.tenantId,
      t.projectId,
      t.bucketStart,
    ),
    index("tel_item_daily_stats_item_idx").on(
      t.tenantId,
      t.projectId,
      t.queryHash,
      t.itemId,
      t.bucketStart,
    ),
  ],
);

export const telMetricsSources = sqliteTable(
  "tel_metrics_sources",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    configJson: text("config_json").notNull().default("{}"),
    encryptedSecrets: text("encrypted_secrets"),
    status: text("status").notNull().default("draft"),
    watermark: text("watermark"),
    lastSyncAt: text("last_sync_at"),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("tel_metrics_sources_tenant_project_name_unique").on(
      t.tenantId,
      t.projectId,
      t.name,
    ),
    index("tel_metrics_sources_tenant_project_status_idx").on(
      t.tenantId,
      t.projectId,
      t.status,
    ),
  ],
);

export const telMetricsSyncRuns = sqliteTable(
  "tel_metrics_sync_runs",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    sourceId: text("source_id").notNull(),
    changeRequestId: text("change_request_id"),
    status: text("status").notNull(),
    windowFrom: text("window_from").notNull(),
    windowTo: text("window_to").notNull(),
    granularity: text("granularity").notNull(),
    rowsUpserted: integer("rows_upserted").notNull().default(0),
    watermark: text("watermark"),
    error: text("error"),
    startedAt: text("started_at").notNull(),
    finishedAt: text("finished_at"),
  },
  (t) => [
    index("tel_metrics_sync_runs_source_idx").on(
      t.tenantId,
      t.projectId,
      t.sourceId,
      t.startedAt,
    ),
  ],
);

export type TelIngestKeyRow = typeof telIngestKeys.$inferSelect;
export type TelEventRow = typeof telEvents.$inferSelect;
export type TelQueryMetricsHourlyRow = typeof telQueryMetricsHourly.$inferSelect;
export type TelQueryMetricsDailyRow = typeof telQueryMetricsDaily.$inferSelect;
export type TelItemDailyStatsRow = typeof telItemDailyStats.$inferSelect;
export type TelMetricsSourceRow = typeof telMetricsSources.$inferSelect;
export type TelMetricsSyncRunRow = typeof telMetricsSyncRuns.$inferSelect;

export const telUserProfiles = sqliteTable(
  "tel_user_profiles",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    userIdHash: text("user_id_hash").notNull(),
    cohort: text("cohort").notNull().default("cold_start"),
    interactionCount: integer("interaction_count").notNull().default(0),
    categoryWeightsJson: text("category_weights_json").notNull().default("{}"),
    brandWeightsJson: text("brand_weights_json").notNull().default("{}"),
    priceSamplesJson: text("price_samples_json").notNull().default("[]"),
    recentInteractionsJson: text("recent_interactions_json").notNull().default("[]"),
    purchasedItemIdsJson: text("purchased_item_ids_json").notNull().default("[]"),
    lastDecayAt: text("last_decay_at").notNull(),
    lastEventAt: text("last_event_at").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("tel_user_profiles_identity_unique").on(
      t.tenantId,
      t.projectId,
      t.userIdHash,
    ),
    index("tel_user_profiles_tenant_project_last_event_idx").on(
      t.tenantId,
      t.projectId,
      t.lastEventAt,
    ),
    index("tel_user_profiles_tenant_project_cohort_idx").on(
      t.tenantId,
      t.projectId,
      t.cohort,
    ),
  ],
);
