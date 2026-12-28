export const CASE_SOURCES = [
  "manual",
  "queryjudge",
  "online_signal",
  "feedback",
  "gateway_zero_result",
  "csv_import",
] as const;
export type CaseSource = (typeof CASE_SOURCES)[number];

export const CASE_STATUSES = [
  "new",
  "triaged",
  "attributed",
  "fixing",
  "verified",
  "closed",
  "reopened",
] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];

export const CASE_SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type CaseSeverity = (typeof CASE_SEVERITIES)[number];

export const CASE_SIGNAL_TYPES = [
  "zero_result",
  "low_relevance",
  "low_ctr",
  "feedback",
  "other",
  "ai_answer_hallucination",
  "ai_answer_unsolved",
  "ai_answer_trigger_mismatch",
] as const;
export type CaseSignalType = (typeof CASE_SIGNAL_TYPES)[number];

export const CLUSTER_STATUSES = [
  "open",
  "attributed",
  "fixing",
  "verified",
  "closed",
] as const;
export type ClusterStatus = (typeof CLUSTER_STATUSES)[number];

export const CLUSTER_SIGNAL_BUCKETS = [
  "zero_result",
  "low_relevance",
  "low_ctr",
  "feedback",
  "mixed",
  "policy_risk",
] as const;
export type ClusterSignalBucket = (typeof CLUSTER_SIGNAL_BUCKETS)[number];

export const CLUSTER_ROOT_CAUSE_CATEGORIES = [
  "tokenization",
  "synonym",
  "recall",
  "ranking",
  "data",
  "frontend",
  "other",
  "retrieval_context_missing",
  "trigger_mismatch",
  "prompt_defect",
  "model_capability_gap",
  "personalization_overfit",
  "cold_start_degradation",
] as const;
export type ClusterRootCauseCategory =
  (typeof CLUSTER_ROOT_CAUSE_CATEGORIES)[number];

export const ATTRIBUTION_STATUSES = [
  "proposed",
  "confirmed",
  "rejected",
] as const;
export type AttributionStatus = (typeof ATTRIBUTION_STATUSES)[number];

export const ATTRIBUTION_PROPOSED_BY = ["human", "agent", "rule"] as const;
export type AttributionProposedBy = (typeof ATTRIBUTION_PROPOSED_BY)[number];

export const CASE_EVENT_ACTOR_TYPES = ["user", "token", "system"] as const;
export type CaseEventActorType = (typeof CASE_EVENT_ACTOR_TYPES)[number];

export const CASE_EVENT_KINDS = [
  "transition",
  "attribution",
  "evidence",
  "snapshot",
  "note",
  "brief",
] as const;
export type CaseEventKind = (typeof CASE_EVENT_KINDS)[number];

export const INGEST_LIMITS = {
  maxItems: 200,
  maxQueryChars: 500,
  maxDescriptionChars: 10_000,
  maxTagCount: 50,
  maxTagChars: 200,
  maxRulesetVersionChars: 64,
} as const;
