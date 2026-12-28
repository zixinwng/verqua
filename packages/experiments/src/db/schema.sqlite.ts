import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const expLayers = sqliteTable(
  "exp_layers",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    salt: text("salt").notNull(),
    allocationVersion: integer("allocation_version").notNull().default(0),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("exp_layers_tenant_project_name_unique").on(
      t.tenantId,
      t.projectId,
      t.name,
    ),
  ],
);

export const expExperiments = sqliteTable(
  "exp_experiments",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    layerId: text("layer_id").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    status: text("status").notNull().default("draft"),
    rangeStart: integer("range_start").notNull().default(0),
    rangeEnd: integer("range_end").notNull().default(10000),
    unallocated: text("unallocated").notNull().default("control"),
    assignmentUnit: text("assignment_unit").notNull().default("user"),
    targeting: text("targeting").notNull().default("{}"),
    trigger: text("trigger")
      .notNull()
      .default('{"type":"always"}'),
    querySet: text("query_set"),
    configVersion: integer("config_version").notNull().default(1),
    guardrailZeroResultMax: real("guardrail_zero_result_max"),
    guardrailP95LatencyMaxMs: real("guardrail_p95_latency_max_ms"),
    guardrailCtrDropMaxRel: real("guardrail_ctr_drop_max_rel"),
    guardrailErrorRateMax: real("guardrail_error_rate_max"),
    guardrailAutoPause: integer("guardrail_auto_pause", { mode: "boolean" })
      .notNull()
      .default(false),
    analysisParamsJson: text("analysis_params_json"),
    experimentProfile: text("experiment_profile")
      .notNull()
      .default("pure_search"),
    primaryMetricId: text("primary_metric_id"),
    secondaryMetricIdsJson: text("secondary_metric_ids_json")
      .notNull()
      .default("[]"),
    guardrailConfigsJson: text("guardrail_configs_json")
      .notNull()
      .default("[]"),
    querySetId: text("query_set_id"),
    linkedClusterIdsJson: text("linked_cluster_ids_json").notNull().default("[]"),
    decision: text("decision"),
    createdBy: text("created_by"),
    startedAt: text("started_at"),
    concludedAt: text("concluded_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("exp_experiments_tenant_layer_status_idx").on(
      t.tenantId,
      t.layerId,
      t.status,
    ),
    index("exp_experiments_tenant_project_status_idx").on(
      t.tenantId,
      t.projectId,
      t.status,
    ),
  ],
);

export const expVariants = sqliteTable(
  "exp_variants",
  {
    id: text("id").primaryKey(),
    experimentId: text("experiment_id").notNull(),
    variantKey: text("variant_key").notNull(),
    name: text("name").notNull(),
    subStart: integer("sub_start").notNull(),
    subEnd: integer("sub_end").notNull(),
    isControl: integer("is_control", { mode: "boolean" }).notNull().default(false),
    rulesetVersion: text("ruleset_version"),
    payload: text("payload").notNull().default("{}"),
    algorithmParamsJson: text("algorithm_params_json").notNull().default("{}"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("exp_variants_experiment_variant_key_unique").on(
      t.experimentId,
      t.variantKey,
    ),
    index("exp_variants_experiment_id_idx").on(t.experimentId),
  ],
);

export const expMetrics = sqliteTable(
  "exp_metrics",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    metricKey: text("metric_key").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    sourceKind: text("source_kind").notNull(),
    capabilityScope: text("capability_scope").notNull(),
    category: text("category").notNull(),
    statType: text("stat_type").notNull(),
    unitScope: text("unit_scope").notNull(),
    direction: text("direction").notNull(),
    valueFormat: text("value_format").notNull(),
    definitionJson: text("definition_json").notNull().default("{}"),
    isDefaultGuardrail: integer("is_default_guardrail", { mode: "boolean" })
      .notNull()
      .default(false),
    defaultGuardrailConfigJson: text("default_guardrail_config_json"),
    isArchived: integer("is_archived", { mode: "boolean" })
      .notNull()
      .default(false),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("exp_metrics_tenant_project_key_unique").on(
      t.tenantId,
      t.projectId,
      t.metricKey,
    ),
    index("exp_metrics_tenant_project_scope_idx").on(
      t.tenantId,
      t.projectId,
      t.capabilityScope,
      t.isArchived,
    ),
  ],
);

export const expEvents = sqliteTable(
  "exp_events",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    experimentId: text("experiment_id").notNull(),
    variantKey: text("variant_key"),
    eventName: text("event_name").notNull(),
    unitId: text("unit_id").notNull(),
    eventId: text("event_id"),
    configVersion: integer("config_version"),
    rulesetVersion: text("ruleset_version"),
    queryHash: text("query_hash"),
    traceId: text("trace_id"),
    rank: integer("rank"),
    itemId: text("item_id"),
    resultCount: integer("result_count"),
    tookMs: integer("took_ms"),
    firstClickRank: integer("first_click_rank"),
    latencyMs: real("latency_ms"),
    rewritten: integer("rewritten"),
    queryBucket: text("query_bucket"),
    props: text("props").notNull().default("{}"),
    context: text("context").notNull().default("{}"),
    occurredAt: text("occurred_at").notNull(),
    receivedAt: text("received_at").notNull(),
  },
  (t) => [
    uniqueIndex("exp_events_tenant_event_id_unique").on(t.tenantId, t.eventId),
    index("exp_events_experiment_event_variant_idx").on(
      t.experimentId,
      t.eventName,
      t.variantKey,
    ),
    index("exp_events_tenant_experiment_occurred_idx").on(
      t.tenantId,
      t.experimentId,
      t.occurredAt,
      t.id,
    ),
  ],
);

export const expAlerts = sqliteTable(
  "exp_alerts",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    experimentId: text("experiment_id").notNull(),
    alertType: text("alert_type").notNull(),
    severity: text("severity").notNull().default("warning"),
    variantKey: text("variant_key"),
    message: text("message").notNull(),
    details: text("details").notNull().default("{}"),
    suggestedConclusion: text("suggested_conclusion"),
    status: text("status").notNull().default("open"),
    acknowledgedBy: text("acknowledged_by"),
    acknowledgedAt: text("acknowledged_at"),
    resolvedBy: text("resolved_by"),
    resolvedAt: text("resolved_at"),
    resolutionNote: text("resolution_note"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("exp_alerts_experiment_status_idx").on(t.experimentId, t.status),
    index("exp_alerts_tenant_project_status_idx").on(
      t.tenantId,
      t.projectId,
      t.status,
    ),
  ],
);

export const expLifecycleEvents = sqliteTable(
  "exp_lifecycle_events",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    experimentId: text("experiment_id").notNull(),
    eventType: text("event_type").notNull(),
    actorType: text("actor_type").notNull(),
    actorId: text("actor_id"),
    reason: text("reason").notNull().default(""),
    fromStatus: text("from_status"),
    toStatus: text("to_status"),
    rangeStart: integer("range_start"),
    rangeEnd: integer("range_end"),
    payloadJson: text("payload_json").notNull().default("{}"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("exp_lifecycle_events_experiment_created_idx").on(
      t.experimentId,
      t.createdAt,
    ),
    index("exp_lifecycle_events_tenant_project_idx").on(t.tenantId, t.projectId),
  ],
);

export const expConclusions = sqliteTable(
  "exp_conclusions",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    experimentId: text("experiment_id").notNull(),
    decision: text("decision").notNull(),
    variantKey: text("variant_key"),
    rulesetVersion: text("ruleset_version"),
    reason: text("reason").notNull(),
    humanConfirmed: integer("human_confirmed", { mode: "boolean" })
      .notNull()
      .default(false),
    decidedBy: text("decided_by"),
    evidence: text("evidence").notNull().default("{}"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("exp_conclusions_experiment_created_idx").on(
      t.experimentId,
      t.createdAt,
    ),
  ],
);
