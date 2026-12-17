import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const evalProjectConfigs = sqliteTable(
  "eval_project_configs",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    gradingLevels: integer("grading_levels").notNull().default(4),
    fingerprintFields: text("fingerprint_fields")
      .notNull()
      .default('["title","category","image_url","price"]'),
    qcRatio: real("qc_ratio").notNull().default(0.1),
    symptomTagsConfig: text("symptom_tags_config")
      .notNull()
      .default('{"enabled":false,"require_below_grade":null,"tags":[]}'),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("eval_project_configs_tenant_project_unique").on(
      t.tenantId,
      t.projectId,
    ),
    index("eval_project_configs_tenant_id_idx").on(t.tenantId),
  ],
);

export const evalRounds = sqliteTable(
  "eval_rounds",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    name: text("name").notNull(),
    status: text("status").notNull().default("draft"),
    mode: text("mode").notNull().default("human"),
    sourceMode: text("source_mode").notNull().default("manual"),
    connectorId: text("connector_id"),
    config: text("config").notNull().default("{}"),
    createdAt: text("created_at").notNull(),
    completedAt: text("completed_at"),
  },
  (t) => [
    index("eval_rounds_project_id_idx").on(t.projectId),
    index("eval_rounds_tenant_id_idx").on(t.tenantId),
  ],
);

export const evalQueries = sqliteTable(
  "eval_queries",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    text: text("text").notNull(),
    queryHash: text("query_hash").notNull(),
    category: text("category"),
    dailyPv: integer("daily_pv"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("eval_queries_project_id_query_hash_unique").on(
      t.projectId,
      t.queryHash,
    ),
    index("eval_queries_tenant_id_idx").on(t.tenantId),
  ],
);

export const evalItems = sqliteTable(
  "eval_items",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    roundId: text("round_id").notNull(),
    queryId: text("query_id").notNull(),
    itemId: text("item_id").notNull(),
    title: text("title").notNull(),
    category: text("category"),
    imageUrl: text("image_url"),
    price: text("price"),
    attrs: text("attrs"),
    rank: integer("rank").notNull(),
    fingerprint: text("fingerprint").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("eval_items_round_query_item_unique").on(
      t.roundId,
      t.queryId,
      t.itemId,
    ),
    index("eval_items_round_id_idx").on(t.roundId),
  ],
);

export const evalJudgments = sqliteTable(
  "eval_judgments",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    roundId: text("round_id").notNull(),
    queryId: text("query_id").notNull(),
    itemRowId: text("item_row_id").notNull(),
    source: text("source").notNull().default("human"),
    grade: integer("grade").notNull(),
    reason: text("reason"),
    confidence: real("confidence"),
    symptomTags: text("symptom_tags").notNull().default("[]"),
    annotatorId: text("annotator_id"),
    llmConfigId: text("llm_config_id"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("eval_judgments_round_id_idx").on(t.roundId),
    index("eval_judgments_item_row_id_idx").on(t.itemRowId),
  ],
);

export const evalGoldLabels = sqliteTable(
  "eval_gold_labels",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    queryId: text("query_id").notNull(),
    itemId: text("item_id").notNull(),
    grade: integer("grade").notNull(),
    fingerprint: text("fingerprint"),
    symptomTags: text("symptom_tags").notNull().default("[]"),
    source: text("source").notNull(),
    version: integer("version").notNull().default(1),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("eval_gold_labels_project_query_item_version_unique").on(
      t.projectId,
      t.queryId,
      t.itemId,
      t.version,
    ),
    index("eval_gold_labels_project_id_idx").on(t.projectId),
  ],
);

export const evalCalibrationRuns = sqliteTable(
  "eval_calibration_runs",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    model: text("model").notNull(),
    llmConfigId: text("llm_config_id"),
    status: text("status").notNull().default("running"),
    kappa: real("kappa"),
    ece: real("ece"),
    sampleCount: integer("sample_count").notNull().default(0),
    metadata: text("metadata").notNull().default("{}"),
    createdAt: text("created_at").notNull(),
    completedAt: text("completed_at"),
  },
  (t) => [
    index("eval_calibration_runs_project_id_idx").on(
      t.projectId,
      t.status,
      t.createdAt,
    ),
  ],
);

export const evalGateRuns = sqliteTable(
  "eval_gate_runs",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    requestFingerprint: text("request_fingerprint").notNull(),
    mode: text("mode").notNull(),
    status: text("status").notNull().default("queued"),
    verdict: text("verdict"),
    sourceRef: text("source_ref").notNull().default("{}"),
    baselineRoundId: text("baseline_round_id"),
    candidateRoundId: text("candidate_round_id"),
    thresholds: text("thresholds").notNull().default("{}"),
    metrics: text("metrics"),
    failedChecks: text("failed_checks").notNull().default("[]"),
    regressedQueries: text("regressed_queries").notNull().default("[]"),
    callbackUrl: text("callback_url"),
    errorCode: text("error_code"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    completedAt: text("completed_at"),
  },
  (t) => [
    uniqueIndex("eval_gate_runs_project_idempotency_unique").on(
      t.projectId,
      t.idempotencyKey,
    ),
    index("eval_gate_runs_tenant_project_created_idx").on(
      t.tenantId,
      t.projectId,
      t.createdAt,
    ),
  ],
);
