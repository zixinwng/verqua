import {
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export type MembershipRole = "owner" | "admin" | "editor" | "viewer";
export type ConnectorType = "demo" | "rest_json" | "elasticsearch" | "opensearch";
export type LlmProviderKind = "openai_compatible" | "workers_ai";
export type ProjectStatus = "active" | "archived";

export const DEFAULT_ENABLED_MODULES_JSON =
  '["eval","cases","rules","experiments"]';

/* ------------------------------------------------------------------ */
/* Platform-owned tables (no domain prefix).                          */
/* ------------------------------------------------------------------ */

export const tenants = sqliteTable("tenants", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  enabledModules: text("enabled_modules")
    .notNull()
    .default(DEFAULT_ENABLED_MODULES_JSON),
  settings: text("settings").notNull().default("{}"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const users = sqliteTable(
  "users",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    passwordHash: text("password_hash").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [uniqueIndex("users_email_unique").on(t.email)],
);

export const memberships = sqliteTable(
  "memberships",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    role: text("role", {
      enum: ["owner", "admin", "editor", "viewer"],
    }).notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("memberships_tenant_user_unique").on(t.tenantId, t.userId),
    index("memberships_user_id_idx").on(t.userId),
  ],
);

export const apiTokens = sqliteTable(
  "api_tokens",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    tokenPrefix: text("token_prefix").notNull(),
    scopes: text("scopes").notNull().default("[]"),
    expiresAt: text("expires_at"),
    revokedAt: text("revoked_at"),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("api_tokens_token_hash_unique").on(t.tokenHash),
    index("api_tokens_tenant_id_idx").on(t.tenantId),
  ],
);

export const auditLogs = sqliteTable(
  "audit_logs",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    actorId: text("actor_id"),
    actorType: text("actor_type").notNull(),
    action: text("action").notNull(),
    resourceType: text("resource_type").notNull(),
    resourceId: text("resource_id"),
    detail: text("detail"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("audit_logs_tenant_created_idx").on(t.tenantId, t.createdAt),
    index("audit_logs_tenant_action_idx").on(t.tenantId, t.action),
  ],
);

export const connectors = sqliteTable(
  "connectors",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id),
    name: text("name").notNull(),
    type: text("type", {
      enum: ["demo", "rest_json", "elasticsearch", "opensearch"],
    }).notNull(),
    configJson: text("config_json").notNull().default("{}"),
    encryptedSecrets: text("encrypted_secrets"),
    isDefault: integer("is_default", { mode: "boolean" })
      .notNull()
      .default(false),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [index("connectors_tenant_id_idx").on(t.tenantId)],
);

export const projects = sqliteTable(
  "projects",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    primaryConnectorId: text("primary_connector_id").references(() => connectors.id),
    stagingConnectorId: text("staging_connector_id").references(() => connectors.id),
    fieldMappingJson: text("field_mapping_json").notNull().default("{}"),
    approvalPolicyJson: text("approval_policy_json").notNull().default("{}"),
    aiCapabilitiesJson: text("ai_capabilities_json").notNull().default("{}"),
    gatewayPublicUrl: text("gateway_public_url"),
    status: text("status", {
      enum: ["active", "archived"],
    })
      .notNull()
      .default("active"),
    isDefault: integer("is_default", { mode: "boolean" })
      .notNull()
      .default(false),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("projects_tenant_slug_unique").on(t.tenantId, t.slug),
    index("projects_tenant_status_idx").on(t.tenantId, t.status),
  ],
);

export const llmProviders = sqliteTable(
  "llm_providers",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id),
    name: text("name").notNull(),
    kind: text("kind", {
      enum: ["openai_compatible", "workers_ai"],
    }).notNull(),
    baseUrl: text("base_url"),
    model: text("model").notNull(),
    encryptedApiKey: text("encrypted_api_key"),
    isDefault: integer("is_default", { mode: "boolean" })
      .notNull()
      .default(false),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("llm_providers_tenant_id_idx").on(t.tenantId)],
);

export const outboundWebhooks = sqliteTable(
  "outbound_webhooks",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id),
    name: text("name").notNull(),
    url: text("url").notNull(),
    events: text("events").notNull().default("[]"),
    encryptedSecret: text("encrypted_secret").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("outbound_webhooks_tenant_id_idx").on(t.tenantId)],
);

export const webhookDeliveries = sqliteTable(
  "webhook_deliveries",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    deliveryId: text("delivery_id").notNull(),
    source: text("source").notNull(),
    event: text("event").notNull(),
    status: text("status").notNull(),
    createdAt: text("created_at").notNull(),
    expiresAt: text("expires_at").notNull(),
  },
  (t) => [
    uniqueIndex("webhook_deliveries_tenant_source_delivery_unique").on(
      t.tenantId,
      t.source,
      t.deliveryId,
    ),
  ],
);

export const querySets = sqliteTable(
  "query_sets",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    kind: text("kind").notNull(),
    version: integer("version").notNull().default(1),
    method: text("method").notNull().default("manual"),
    specJson: text("spec_json"),
    description: text("description"),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("query_sets_tenant_project_slug_unique").on(
      t.tenantId,
      t.projectId,
      t.slug,
    ),
    index("query_sets_project_id_idx").on(t.projectId),
  ],
);

export const querySetItems = sqliteTable(
  "query_set_items",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    querySetId: text("query_set_id")
      .notNull()
      .references(() => querySets.id, { onDelete: "cascade" }),
    query: text("query").notNull(),
    queryHash: text("query_hash").notNull(),
    category: text("category"),
    dailyPv: integer("daily_pv"),
    stratum: text("stratum"),
    inclusionProb: real("inclusion_prob"),
    tagsJson: text("tags_json").notNull().default("[]"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("query_set_items_query_set_hash_unique").on(
      t.querySetId,
      t.queryHash,
    ),
    index("query_set_items_query_set_id_idx").on(t.querySetId),
  ],
);

export const projectMemberships = sqliteTable(
  "project_memberships",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("project_memberships_project_user_unique").on(
      t.projectId,
      t.userId,
    ),
    index("project_memberships_user_id_idx").on(t.userId),
  ],
);

export const gatewayNodes = sqliteTable(
  "gateway_nodes",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    nodeId: text("node_id").notNull(),
    host: text("host").notNull(),
    adminUrl: text("admin_url"),
    projectSlugsJson: text("project_slugs_json").notNull().default("[]"),
    activeVersionsJson: text("active_versions_json")
      .notNull()
      .default("{}"),
    blocklistVersion: text("blocklist_version"),
    failOpenCount: integer("fail_open_count").notNull().default(0),
    totalRequests: integer("total_requests").notNull().default(0),
    lastHeartbeatAt: text("last_heartbeat_at").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("gateway_nodes_tenant_node_unique").on(t.tenantId, t.nodeId),
    index("gateway_nodes_tenant_id_idx").on(t.tenantId),
  ],
);

export const changeRequests = sqliteTable(
  "change_requests",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id"),
    kind: text("kind").notNull(),
    riskLevel: text("risk_level").notNull().default("medium"),
    title: text("title").notNull(),
    summary: text("summary"),
    diffJson: text("diff_json"),
    payloadJson: text("payload_json").notNull().default("{}"),
    proposerType: text("proposer_type").notNull(),
    proposerId: text("proposer_id"),
    status: text("status").notNull().default("pending"),
    expiresAt: text("expires_at"),
    decidedBy: text("decided_by"),
    decidedAt: text("decided_at"),
    decisionNote: text("decision_note"),
    appliedBy: text("applied_by"),
    appliedAt: text("applied_at"),
    applyResultJson: text("apply_result_json"),
    applyError: text("apply_error"),
    idempotencyKey: text("idempotency_key"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("change_requests_tenant_status_idx").on(t.tenantId, t.status),
    index("change_requests_tenant_project_status_idx").on(
      t.tenantId,
      t.projectId,
      t.status,
    ),
    uniqueIndex("change_requests_tenant_idempotency_unique").on(
      t.tenantId,
      t.idempotencyKey,
    ),
  ],
);

export const agentConversations = sqliteTable(
  "agent_conversations",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id),
    projectId: text("project_id").references(() => projects.id),
    userId: text("user_id")
      .notNull()
      .references(() => users.id),
    title: text("title").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("agent_conversations_tenant_user_updated_idx").on(
      t.tenantId,
      t.userId,
      t.updatedAt,
    ),
  ],
);

export const agentMessages = sqliteTable(
  "agent_messages",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => agentConversations.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    partsJson: text("parts_json").notNull().default("[]"),
    usageJson: text("usage_json"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("agent_messages_conversation_created_idx").on(
      t.conversationId,
      t.createdAt,
    ),
  ],
);

export const rankingEndpoints = sqliteTable(
  "ranking_endpoints",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    stageKind: text("stage_kind").notNull(),
    providerMode: text("provider_mode").notNull().default("verqua_ranker"),
    endpointUrl: text("endpoint_url").notNull(),
    encryptedAuthHeader: text("encrypted_auth_header"),
    timeoutMs: integer("timeout_ms").notNull().default(150),
    failurePolicy: text("failure_policy").notNull().default("fail_open"),
    supportsPersonalization: integer("supports_personalization", { mode: "boolean" }).notNull().default(false),
    profileFieldsJson: text("profile_fields_json").notNull().default("[]"),
    featureFieldsJson: text("feature_fields_json").notNull().default("[]"),
    transformConfigJson: text("transform_config_json").notNull().default("{}"),
    boundModelId: text("bound_model_id"),
    boundVersionId: text("bound_version_id"),
    status: text("status").notNull().default("active"),
    lastHealthStatus: text("last_health_status"),
    lastLatencyMs: integer("last_latency_ms"),
    lastCheckedAt: text("last_checked_at"),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("ranking_endpoints_project_slug_unique").on(
      t.projectId,
      t.slug,
    ),
    index("ranking_endpoints_tenant_project_idx").on(t.tenantId, t.projectId),
  ],
);

export const rankingModels = sqliteTable(
  "ranking_models",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    description: text("description"),
    sourceType: text("source_type").notNull(),
    framework: text("framework").notNull(),
    objectivePreset: text("objective_preset").notNull().default("ctr"),
    activeVersionId: text("active_version_id"),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("ranking_models_project_slug_unique").on(t.projectId, t.slug),
    index("ranking_models_tenant_project_idx").on(t.tenantId, t.projectId),
  ],
);

export const rankingModelVersions = sqliteTable(
  "ranking_model_versions",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    modelId: text("model_id")
      .notNull()
      .references(() => rankingModels.id, { onDelete: "cascade" }),
    version: text("version").notNull(),
    artifactFormat: text("artifact_format").notNull(),
    artifactUri: text("artifact_uri"),
    artifactSha256: text("artifact_sha256"),
    artifactBlobBase64: text("artifact_blob_base64"),
    featureSchemaJson: text("feature_schema_json").notNull().default("[]"),
    metricsJson: text("metrics_json").notNull().default("{}"),
    trainingJobId: text("training_job_id"),
    status: text("status").notNull().default("ready"),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("ranking_model_versions_model_version_unique").on(
      t.modelId,
      t.version,
    ),
    index("ranking_model_versions_tenant_model_idx").on(
      t.tenantId,
      t.modelId,
    ),
  ],
);

export const rankingTrainingJobs = sqliteTable(
  "ranking_training_jobs",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    modelId: text("model_id")
      .notNull()
      .references(() => rankingModels.id, { onDelete: "cascade" }),
    configJson: text("config_json").notNull().default("{}"),
    datasetStatsJson: text("dataset_stats_json").notNull().default("{}"),
    status: text("status").notNull().default("queued"),
    progressPct: integer("progress_pct").notNull().default(0),
    logsTail: text("logs_tail"),
    resultVersionId: text("result_version_id"),
    errorMessage: text("error_message"),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
    finishedAt: text("finished_at"),
  },
  (t) => [
    index("ranking_training_jobs_tenant_project_idx").on(
      t.tenantId,
      t.projectId,
      t.createdAt,
    ),
    index("ranking_training_jobs_model_idx").on(t.modelId),
  ],
);

export const suggestConfigs = sqliteTable(
  "suggest_configs",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
    mode: text("mode").notNull().default("builtin"),
    externalEndpointUrl: text("external_endpoint_url"),
    providerPreset: text("provider_preset").notNull().default("verqua_v1"),
    encryptedAuthHeader: text("encrypted_auth_header"),
    transformConfigJson: text("transform_config_json").notNull().default("{}"),
    timeoutMs: integer("timeout_ms").notNull().default(40),
    failurePolicy: text("failure_policy").notNull().default("fail_open"),
    weightsJson: text("weights_json")
      .notNull()
      .default('{"pv":0.55,"ctr":0.25,"manual":0.2}'),
    zeroResultGuardThreshold: real("zero_result_guard_threshold")
      .notNull()
      .default(0.5),
    lookbackDays: integer("lookback_days").notNull().default(30),
    snapshotJson: text("snapshot_json").notNull().default("[]"),
    snapshotVersion: text("snapshot_version"),
    snapshotUpdatedAt: text("snapshot_updated_at"),
    lastHealthStatus: text("last_health_status"),
    lastLatencyMs: real("last_latency_ms"),
    lastCheckedAt: text("last_checked_at"),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("suggest_configs_project_unique").on(t.projectId),
    index("suggest_configs_tenant_project_idx").on(t.tenantId, t.projectId),
  ],
);

export const suggestDictionaryEntries = sqliteTable(
  "suggest_dictionary_entries",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    term: text("term").notNull(),
    pinyinOverride: text("pinyin_override"),
    manualBoost: real("manual_boost").notNull().default(1),
    category: text("category"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("suggest_dictionary_entries_project_term_unique").on(
      t.projectId,
      t.term,
    ),
    index("suggest_dictionary_entries_tenant_project_idx").on(
      t.tenantId,
      t.projectId,
    ),
  ],
);

export const quConfigs = sqliteTable(
  "qu_configs",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
    mode: text("mode").notNull().default("builtin"),
    externalEndpointUrl: text("external_endpoint_url"),
    encryptedAuthHeader: text("encrypted_auth_header"),
    timeoutMs: integer("timeout_ms").notNull().default(150),
    minRecallFallback: integer("min_recall_fallback").notNull().default(1),
    lastHealthStatus: text("last_health_status"),
    lastLatencyMs: real("last_latency_ms"),
    lastCheckedAt: text("last_checked_at"),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("qu_configs_project_unique").on(t.projectId),
    index("qu_configs_tenant_project_idx").on(t.tenantId, t.projectId),
  ],
);

export const quDictionaryEntries = sqliteTable(
  "qu_dictionary_entries",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    term: text("term").notNull(),
    entityType: text("entity_type").notNull(),
    required: integer("required", { mode: "boolean" }).notNull().default(true),
    weight: real("weight").notNull().default(2.0),
    targetFieldsJson: text("target_fields_json").notNull().default("[]"),
    sortField: text("sort_field"),
    sortOrder: text("sort_order"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("qu_dictionary_entries_project_term_unique").on(
      t.projectId,
      t.term,
    ),
    index("qu_dictionary_entries_tenant_project_idx").on(
      t.tenantId,
      t.projectId,
    ),
  ],
);

export const aiAnswerKnowledgeSources = sqliteTable(
  "ai_answer_knowledge_sources",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    sourceType: text("source_type").notNull(),
    providerPreset: text("provider_preset").notNull().default("verqua_kb_v1"),
    endpointUrl: text("endpoint_url"),
    encryptedAuthHeader: text("encrypted_auth_header"),
    configJson: text("config_json").notNull().default("{}"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    lastHealthStatus: text("last_health_status"),
    lastLatencyMs: real("last_latency_ms"),
    lastCheckedAt: text("last_checked_at"),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("ai_answer_knowledge_sources_project_slug_unique").on(
      t.projectId,
      t.slug,
    ),
    index("ai_answer_knowledge_sources_tenant_project_idx").on(
      t.tenantId,
      t.projectId,
    ),
  ],
);

export const aiAnswerProfiles = sqliteTable(
  "ai_answer_profiles",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    mode: text("mode").notNull().default("builtin_rag"),
    externalEndpointUrl: text("external_endpoint_url"),
    externalProtocol: text("external_protocol")
      .notNull()
      .default("verqua_ai_answer_v1_sse"),
    encryptedExternalAuth: text("encrypted_external_auth"),
    activeVersionId: text("active_version_id"),
    activeVersion: text("active_version"),
    triggerPolicyJson: text("trigger_policy_json").notNull().default("{}"),
    guardrailsJson: text("guardrails_json").notNull().default("{}"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("ai_answer_profiles_project_slug_unique").on(
      t.projectId,
      t.slug,
    ),
    index("ai_answer_profiles_tenant_project_idx").on(t.tenantId, t.projectId),
  ],
);

export const aiAnswerVersions = sqliteTable(
  "ai_answer_versions",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    profileId: text("profile_id")
      .notNull()
      .references(() => aiAnswerProfiles.id, { onDelete: "cascade" }),
    version: text("version").notNull(),
    seq: integer("seq").notNull(),
    status: text("status").notNull().default("draft"),
    systemPrompt: text("system_prompt").notNull().default(""),
    userTemplate: text("user_template").notNull().default(""),
    contextStrategyJson: text("context_strategy_json").notNull().default("{}"),
    modelConfigJson: text("model_config_json").notNull().default("{}"),
    triggerPolicySnapshotJson: text("trigger_policy_snapshot_json")
      .notNull()
      .default("{}"),
    guardrailsSnapshotJson: text("guardrails_snapshot_json")
      .notNull()
      .default("{}"),
    gateRunId: text("gate_run_id"),
    gateStatus: text("gate_status"),
    submittedBy: text("submitted_by"),
    submittedAt: text("submitted_at"),
    approvedBy: text("approved_by"),
    approvedAt: text("approved_at"),
    rejectedBy: text("rejected_by"),
    rejectedAt: text("rejected_at"),
    reviewNote: text("review_note"),
    publishedAt: text("published_at"),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("ai_answer_versions_project_version_unique").on(
      t.projectId,
      t.version,
    ),
    uniqueIndex("ai_answer_versions_profile_seq_unique").on(
      t.profileId,
      t.seq,
    ),
    index("ai_answer_versions_tenant_project_status_idx").on(
      t.tenantId,
      t.projectId,
      t.status,
    ),
  ],
);

export const aiAnswerUsageDaily = sqliteTable(
  "ai_answer_usage_daily",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    profileId: text("profile_id").notNull(),
    dayUtc: text("day_utc").notNull(),
    requests: integer("requests").notNull().default(0),
    triggered: integer("triggered").notNull().default(0),
    abstained: integer("abstained").notNull().default(0),
    tokensUsed: integer("tokens_used").notNull().default(0),
    costUsd: real("cost_usd").notNull().default(0),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("ai_answer_usage_daily_identity_unique").on(
      t.projectId,
      t.profileId,
      t.dayUtc,
    ),
    index("ai_answer_usage_daily_tenant_project_day_idx").on(
      t.tenantId,
      t.projectId,
      t.dayUtc,
    ),
  ],
);
export const searchApiKeys = sqliteTable(
  "search_api_keys",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id")
      .notNull()
      .references(() => tenants.id),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id),
    name: text("name").notNull(),
    keyPrefix: text("key_prefix").notNull(),
    keyHash: text("key_hash").notNull(),
    scopes: text("scopes")
      .notNull()
      .default('["search","suggest","ai_answer","events"]'),
    expiresAt: text("expires_at"),
    revokedAt: text("revoked_at"),
    lastUsedAt: text("last_used_at"),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("search_api_keys_key_hash_unique").on(t.keyHash),
    index("search_api_keys_tenant_project_idx").on(t.tenantId, t.projectId),
  ],
);

export type SearchApiKeyRow = typeof searchApiKeys.$inferSelect;
export type QuerySetRow = typeof querySets.$inferSelect;
export type QuerySetItemRow = typeof querySetItems.$inferSelect;
export type TenantRow = typeof tenants.$inferSelect;
export type UserRow = typeof users.$inferSelect;
export type MembershipRow = typeof memberships.$inferSelect;
export type ApiTokenRow = typeof apiTokens.$inferSelect;
export type AuditLogRow = typeof auditLogs.$inferSelect;
export type ConnectorRow = typeof connectors.$inferSelect;
export type ProjectRow = typeof projects.$inferSelect;
export type LlmProviderRow = typeof llmProviders.$inferSelect;
export type OutboundWebhookRow = typeof outboundWebhooks.$inferSelect;
export type WebhookDeliveryRow = typeof webhookDeliveries.$inferSelect;
export type ChangeRequestRow = typeof changeRequests.$inferSelect;

export const personalizationProfileProviders = sqliteTable(
  "personalization_profile_providers",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    name: text("name").notNull(),
    mode: text("mode").notNull(),
    endpointUrl: text("endpoint_url"),
    encryptedAuthHeader: text("encrypted_auth_header"),
    timeoutMs: integer("timeout_ms").notNull().default(40),
    cacheTtlSec: integer("cache_ttl_sec").notNull().default(60),
    failurePolicy: text("failure_policy").notNull().default("fail_open"),
    status: text("status").notNull().default("active"),
    lastHealthStatus: text("last_health_status"),
    lastLatencyMs: integer("last_latency_ms"),
    lastCheckedAt: text("last_checked_at"),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("personalization_profile_providers_tenant_project_idx").on(
      t.tenantId,
      t.projectId,
    ),
    index("personalization_profile_providers_project_status_idx").on(
      t.projectId,
      t.status,
    ),
  ],
);

export const personalizationSettings = sqliteTable(
  "personalization_settings",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    mode: text("mode").notNull().default("off"),
    profileMergeMode: text("profile_merge_mode").notNull().default("merge"),
    activeProviderId: text("active_provider_id"),
    configJson: text("config_json").notNull().default("{}"),
    ttlDays: integer("ttl_days").notNull().default(30),
    updatedBy: text("updated_by"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("personalization_settings_project_unique").on(
      t.tenantId,
      t.projectId,
    ),
  ],
);
