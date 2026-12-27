export const AUTOPILOT_TRIAGE_TRACKS = ["rules", "model", "engineering"] as const;
export type AutopilotTriageTrack = (typeof AUTOPILOT_TRIAGE_TRACKS)[number];

export const AUTOPILOT_TRIAGE_BRIEF_EVENT = "rules.autopilot.triage_brief_created" as const;

export interface AutopilotTriageBriefEvidence {
  label: string;
  detail: string;
}

export interface AutopilotTriageBrief {
  brief_id: string;
  run_id: string;
  project_id: string;
  cluster_id: string | null;
  track: AutopilotTriageTrack;
  root_cause_category: string | null;
  root_cause_summary: string | null;
  title: string;
  summary: string;
  problem_patterns: string[];
  affected_pv: number;
  case_count: number;
  representative_queries: string[];
  evidence: AutopilotTriageBriefEvidence[];
  recommended_actions: string[];
  temporary_mitigation: boolean;
  source: "llm" | "heuristic";
  model?: string;
  generated_at: string;
  generated_by: string;
}

export interface AutopilotTriageBriefEventPayload {
  brief: AutopilotTriageBrief;
  run_id: string;
  cluster_id: string | null;
  track: AutopilotTriageTrack;
}

export const AUTOPILOT_COMPLETION_SOURCES = [
  "manual",
  "experiment_rollout",
  "ranking_model_verified",
  "cluster_closed",
  "ticket_resolved",
] as const;
export type AutopilotCompletionSource = (typeof AUTOPILOT_COMPLETION_SOURCES)[number];

export const AUTOPILOT_BRIEF_COMPLETED_EVENT = "rules.autopilot.brief_completed" as const;

export interface AutopilotBriefCompletedEventPayload {
  run_id: string;
  cluster_id: string | null;
  track: AutopilotTriageTrack;
  completion_source: AutopilotCompletionSource;
  completed_by?: string | null;
  completed_at: string;
  note?: string | null;
  external_ref?: string | null;
}

export const CASES_CLUSTER_CLOSED_EVENT = "cases.cluster.closed" as const;

export interface CasesClusterClosedEventPayload {
  cluster_id: string;
  project_id: string;
  source: "closure_confirmed" | "status_updated";
  note?: string | null;
  closed_by?: string | null;
  closed_at: string;
}

export const CASES_ROUTING_TICKET_UPDATED_EVENT = "cases.routing.ticket_updated" as const;

export interface CasesRoutingTicketUpdatedEventPayload {
  ticket_id: string;
  cluster_id: string;
  project_id: string;
  kind: string;
  status: string;
  previous_status: string;
  external_ref?: string | null;
  updated_by?: string | null;
  updated_at: string;
}

export const RANKING_TRAINING_JOB_COMPLETED_EVENT = "ranking.training_job.completed" as const;

export interface RankingTrainingJobCompletedEventPayload {
  job_id: string;
  model_id: string;
  version_id: string;
  version: string;
  project_id: string;
  cluster_id: string | null;
  metrics?: Record<string, unknown>;
  completed_at: string;
}
