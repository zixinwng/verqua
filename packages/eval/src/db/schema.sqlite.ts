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
    qcConfig: text("qc_config").notNull().default("{}"),
    symptomTagsConfig: text("symptom_tags_config")
      .notNull()
      .default('{"enabled":false,"require_below_grade":null,"tags":[]}'),
    judgeConfig: text("judge_config").notNull().default("{}"),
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
    evalTarget: text("eval_target").notNull().default("search"),
    config: text("config").notNull().default("{}"),
    createdAt: text("created_at").notNull(),
    completedAt: text("completed_at"),
  },
  (t) => [
    index("eval_rounds_project_id_idx").on(t.projectId),
    index("eval_rounds_tenant_id_idx").on(t.tenantId),
    index("eval_rounds_project_target_idx").on(t.projectId, t.evalTarget),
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
    queryType: text("query_type"),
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
    personaId: text("persona_id").notNull().default(""),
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
    uniqueIndex("eval_items_round_query_persona_unique").on(
      t.roundId,
      t.queryId,
      t.itemId,
      t.personaId,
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
    personalizationFit: integer("personalization_fit"),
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
    isStandard: integer("is_standard", { mode: "boolean" }).notNull().default(false),
    title: text("title"),
    category: text("category"),
    imageUrl: text("image_url"),
    price: text("price"),
    attrs: text("attrs"),
    rationale: text("rationale"),
    useCount: integer("use_count").notNull().default(0),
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

export const evalRaterQualifications = sqliteTable(
  "eval_rater_qualifications",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    userId: text("user_id").notNull(),
    status: text("status").notNull(),
    examScore: real("exam_score"),
    examTotal: integer("exam_total"),
    examCorrect: integer("exam_correct"),
    qualifiedAt: text("qualified_at"),
    suspendedAt: text("suspended_at"),
    suspendReason: text("suspend_reason"),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("eval_rater_qualifications_project_user_unique").on(
      t.projectId,
      t.userId,
    ),
    index("eval_rater_qualifications_tenant_id_idx").on(t.tenantId),
  ],
);

export const evalExamAttempts = sqliteTable(
  "eval_exam_attempts",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    userId: text("user_id").notNull(),
    batchId: text("batch_id").notNull(),
    goldLabelId: text("gold_label_id").notNull(),
    seq: integer("seq").notNull(),
    submittedGrade: integer("submitted_grade"),
    submittedReason: text("submitted_reason"),
    isCorrect: integer("is_correct", { mode: "boolean" }),
    createdAt: text("created_at").notNull(),
    submittedAt: text("submitted_at"),
  },
  (t) => [
    index("eval_exam_attempts_project_user_batch_idx").on(
      t.projectId,
      t.userId,
      t.batchId,
    ),
    index("eval_exam_attempts_tenant_id_idx").on(t.tenantId),
  ],
);

export const evalGoldenAssignments = sqliteTable(
  "eval_golden_assignments",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    roundId: text("round_id"),
    userId: text("user_id").notNull(),
    goldLabelId: text("gold_label_id").notNull(),
    status: text("status").notNull().default("assigned"),
    createdAt: text("created_at").notNull(),
    submittedAt: text("submitted_at"),
  },
  (t) => [
    index("eval_golden_assignments_project_user_status_idx").on(
      t.projectId,
      t.userId,
      t.status,
    ),
    index("eval_golden_assignments_tenant_id_idx").on(t.tenantId),
  ],
);

export const evalGoldenResults = sqliteTable(
  "eval_golden_results",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    roundId: text("round_id"),
    userId: text("user_id").notNull(),
    goldLabelId: text("gold_label_id").notNull(),
    context: text("context").notNull(),
    expectedGrade: integer("expected_grade").notNull(),
    submittedGrade: integer("submitted_grade").notNull(),
    isCorrect: integer("is_correct", { mode: "boolean" }).notNull(),
    reason: text("reason"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("eval_golden_results_project_user_created_idx").on(
      t.projectId,
      t.userId,
      t.createdAt,
    ),
    index("eval_golden_results_tenant_id_idx").on(t.tenantId),
  ],
);

export const evalResampleTasks = sqliteTable(
  "eval_resample_tasks",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    roundId: text("round_id").notNull(),
    itemRowId: text("item_row_id").notNull(),
    queryId: text("query_id").notNull(),
    originalGrade: integer("original_grade").notNull(),
    status: text("status").notNull().default("pending"),
    assignedUserId: text("assigned_user_id"),
    regrade: integer("regrade"),
    overturned: integer("overturned", { mode: "boolean" }),
    createdAt: text("created_at").notNull(),
    submittedAt: text("submitted_at"),
  },
  (t) => [
    index("eval_resample_tasks_round_status_idx").on(t.roundId, t.status),
    index("eval_resample_tasks_tenant_id_idx").on(t.tenantId),
  ],
);

export const evalAiAnswerItems = sqliteTable(
  "eval_ai_answer_items",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    roundId: text("round_id").notNull(),
    queryId: text("query_id").notNull(),
    queryText: text("query_text").notNull(),
    profileId: text("profile_id"),
    promptVersion: text("prompt_version"),
    triggered: integer("triggered", { mode: "boolean" }).notNull().default(false),
    triggerExpected: integer("trigger_expected", { mode: "boolean" }),
    triggerReason: text("trigger_reason"),
    abstained: integer("abstained", { mode: "boolean" }).notNull().default(false),
    answerText: text("answer_text").notNull().default(""),
    citationsJson: text("citations_json").notNull().default("[]"),
    contextSourcesJson: text("context_sources_json").notNull().default("[]"),
    ttftMs: real("ttft_ms").notNull().default(0),
    totalMs: real("total_ms").notNull().default(0),
    tokenCount: integer("token_count").notNull().default(0),
    estimatedCostUsd: real("estimated_cost_usd").notNull().default(0),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("eval_ai_answer_items_round_id_idx").on(t.roundId),
    index("eval_ai_answer_items_tenant_id_idx").on(t.tenantId),
  ],
);

export const evalAiAnswerScores = sqliteTable(
  "eval_ai_answer_scores",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    roundId: text("round_id").notNull(),
    answerItemId: text("answer_item_id").notNull(),
    source: text("source").notNull().default("llm"),
    faithfulness: real("faithfulness").notNull(),
    citationAccuracy: real("citation_accuracy").notNull(),
    relevanceCompleteness: real("relevance_completeness").notNull(),
    triggerAppropriateness: real("trigger_appropriateness").notNull(),
    safetyTone: real("safety_tone").notNull(),
    severeHallucination: integer("severe_hallucination", { mode: "boolean" })
      .notNull()
      .default(false),
    overallScore: real("overall_score").notNull(),
    rationale: text("rationale"),
    annotatorId: text("annotator_id"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("eval_ai_answer_scores_round_id_idx").on(t.roundId),
    index("eval_ai_answer_scores_item_id_idx").on(t.answerItemId),
  ],
);

export const evalPersonas = sqliteTable(
  "eval_personas",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    cohort: text("cohort").notNull().default("active"),
    profileJson: text("profile_json").notNull().default("{}"),
    realtimeEventsJson: text("realtime_events_json").notNull().default("[]"),
    source: text("source").notNull().default("manual"),
    userIdHash: text("user_id_hash"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("eval_personas_tenant_project_idx").on(t.tenantId, t.projectId),
    index("eval_personas_project_cohort_idx").on(t.projectId, t.cohort),
    index("eval_personas_project_source_idx").on(t.projectId, t.source),
  ],
);
