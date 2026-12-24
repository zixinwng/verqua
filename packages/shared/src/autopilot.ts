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
