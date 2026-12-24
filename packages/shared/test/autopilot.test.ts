import { describe, expect, it } from "vitest";
import {
  AUTOPILOT_TRIAGE_BRIEF_EVENT,
  AUTOPILOT_TRIAGE_TRACKS,
  type AutopilotTriageBrief,
  type AutopilotTriageBriefEventPayload,
} from "../src/index.js";

describe("autopilot triage brief contract", () => {
  it("exposes stable tracks and event type", () => {
    expect(AUTOPILOT_TRIAGE_TRACKS).toEqual(["rules", "model", "engineering"]);
    expect(AUTOPILOT_TRIAGE_BRIEF_EVENT).toBe("rules.autopilot.triage_brief_created");
  });

  it("accepts a structured brief payload", () => {
    const brief: AutopilotTriageBrief = {
      brief_id: "brief_1",
      run_id: "run_1",
      project_id: "proj_1",
      cluster_id: "clu_1",
      track: "model",
      root_cause_category: "ranking",
      root_cause_summary: "Ranking model under-ranks fresh items",
      title: "Ranking improvement brief",
      summary: "Improve ranking features",
      problem_patterns: ["fresh items missing"],
      affected_pv: 1200,
      case_count: 3,
      representative_queries: ["降噪耳机"],
      evidence: [{ label: "Badcases", detail: "3 representative queries" }],
      recommended_actions: ["Retrain ranking model"],
      temporary_mitigation: true,
      source: "heuristic",
      generated_at: "2026-12-24T00:00:00.000Z",
      generated_by: "usr_1",
    };
    const payload: AutopilotTriageBriefEventPayload = {
      brief,
      run_id: brief.run_id,
      cluster_id: brief.cluster_id,
      track: brief.track,
    };
    expect(payload.brief.track).toBe("model");
    expect(payload.brief.brief_id).toBe("brief_1");
  });
});
