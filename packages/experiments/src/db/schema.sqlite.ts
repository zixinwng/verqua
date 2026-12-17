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
