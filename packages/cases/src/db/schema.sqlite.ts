import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

/* ------------------------------------------------------------------ */
/* cases module tables (`case_*` namespace).                          */
/* ------------------------------------------------------------------ */

export const caseItems = sqliteTable(
  "case_items",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    query: text("query").notNull(),
    queryHash: text("query_hash").notNull(),
    title: text("title"),
    description: text("description"),
    source: text("source").notNull(),
    status: text("status").notNull().default("new"),
    severity: text("severity").notNull().default("medium"),
    signalType: text("signal_type").notNull().default("low_relevance"),
    affectedPv: integer("affected_pv").notNull().default(0),
    occurrenceCount: integer("occurrence_count").notNull().default(1),
    recurrenceCount: integer("recurrence_count").notNull().default(0),
    symptomTagsJson: text("symptom_tags_json"),
    reasonsJson: text("reasons_json"),
    snapshotItemsJson: text("snapshot_items_json"),
    userContextSnapshotJson: text("user_context_snapshot_json"),
    personalizationTraceJson: text("personalization_trace_json"),
    metadataJson: text("metadata_json"),
    batchId: text("batch_id"),
    clusterId: text("cluster_id"),
    sourceRoundId: text("source_round_id"),
    experimentId: text("experiment_id"),
    variantKey: text("variant_key"),
    linkedRulesetVersion: text("linked_ruleset_version"),
    linkedExperimentId: text("linked_experiment_id"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("case_items_tenant_status_idx").on(t.tenantId, t.status),
    index("case_items_tenant_project_status_idx").on(t.tenantId, t.projectId, t.status),
    index("case_items_tenant_query_hash_idx").on(
      t.tenantId,
      t.queryHash,
      t.status,
    ),
    index("case_items_tenant_cluster_idx").on(t.tenantId, t.clusterId),
    index("case_items_tenant_affected_pv_idx").on(t.tenantId, t.affectedPv),
  ],
);

export const caseClusters = sqliteTable(
  "case_clusters",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    clusterKey: text("cluster_key").notNull(),
    title: text("title").notNull(),
    status: text("status").notNull().default("open"),
    signalBucket: text("signal_bucket").notNull(),
    rootCauseCategory: text("root_cause_category"),
    rootCauseSummary: text("root_cause_summary"),
    confidence: integer("confidence"),
    recommendation: text("recommendation"),
    affectedPv: integer("affected_pv").notNull().default(0),
    caseCount: integer("case_count").notNull().default(0),
    centroidEmbeddingJson: text("centroid_embedding_json"),
    assigneeId: text("assignee_id"),
    linkedRulesetVersion: text("linked_ruleset_version"),
    linkedExperimentId: text("linked_experiment_id"),
    severity: text("severity").notNull().default("medium"),
    severitySource: text("severity_source").notNull().default("derived"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("case_clusters_tenant_project_key_unique").on(
      t.tenantId,
      t.projectId,
      t.clusterKey,
    ),
    index("case_clusters_tenant_status_pv_idx").on(
      t.tenantId,
      t.status,
      t.affectedPv,
    ),
  ],
);

export const caseAttributions = sqliteTable(
  "case_attributions",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    caseId: text("case_id"),
    clusterId: text("cluster_id"),
    category: text("category").notNull(),
    hypothesis: text("hypothesis").notNull(),
    confidence: integer("confidence"),
    evidenceJson: text("evidence_json"),
    status: text("status").notNull().default("proposed"),
    proposedBy: text("proposed_by").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("case_attributions_tenant_cluster_idx").on(
      t.tenantId,
      t.clusterId,
    ),
    index("case_attributions_case_idx").on(t.caseId),
  ],
);

export const caseHistoryEvents = sqliteTable(
  "case_history_events",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    caseId: text("case_id"),
    clusterId: text("cluster_id"),
    actorType: text("actor_type").notNull(),
    actorId: text("actor_id"),
    kind: text("kind").notNull(),
    fromStatus: text("from_status"),
    toStatus: text("to_status"),
    payloadJson: text("payload_json"),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("case_history_events_tenant_case_idx").on(
      t.tenantId,
      t.caseId,
      t.createdAt,
    ),
    index("case_history_events_tenant_cluster_idx").on(
      t.tenantId,
      t.clusterId,
      t.createdAt,
    ),
  ],
);

export const caseActionTickets = sqliteTable(
  "case_action_tickets",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    projectId: text("project_id").notNull(),
    clusterId: text("cluster_id").notNull(),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    status: text("status").notNull().default("open"),
    assigneeId: text("assignee_id"),
    externalRef: text("external_ref"),
    briefJson: text("brief_json").notNull(),
    querySetId: text("query_set_id"),
    outboundEventId: text("outbound_event_id"),
    webhookScheduled: integer("webhook_scheduled").notNull().default(0),
    createdBy: text("created_by"),
    createdByType: text("created_by_type"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    index("case_action_tickets_tenant_project_cluster_idx").on(
      t.tenantId,
      t.projectId,
      t.clusterId,
    ),
    index("case_action_tickets_tenant_cluster_created_idx").on(
      t.tenantId,
      t.clusterId,
      t.createdAt,
    ),
  ],
);

export type CaseItemRow = typeof caseItems.$inferSelect;
export type CaseClusterRow = typeof caseClusters.$inferSelect;
export type CaseAttributionRow = typeof caseAttributions.$inferSelect;
export type CaseHistoryEventRow = typeof caseHistoryEvents.$inferSelect;
export type CaseActionTicketRow = typeof caseActionTickets.$inferSelect;
