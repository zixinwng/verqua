import { describe, expect, it } from "vitest";
import { buildAiAnswerRoutingBrief, trackForRootCause } from "../src/routing.js";

describe("AI Answer 4-track badcase routing (AA-06)", () => {
  it("maps the 4 AI Answer root causes to their respective tracks", () => {
    expect(trackForRootCause("retrieval_context_missing")).toBe("data_engineering");
    expect(trackForRootCause("trigger_mismatch")).toBe("ai_answer_trigger");
    expect(trackForRootCause("prompt_defect")).toBe("ai_answer_prompt");
    expect(trackForRootCause("model_capability_gap")).toBe("ai_answer_model");
  });

  it("builds a prompt revision diff brief for prompt_defect clusters", () => {
    const brief = buildAiAnswerRoutingBrief("clu_1", "prompt_defect", ["降噪耳机续航"]);
    expect(brief?.track).toBe("ai_answer_prompt");
    expect(brief?.prompt_revision_diff?.after).toContain("[ABSTAIN]");
    expect(brief?.sandbox_path).toContain("/rules/ai-answers?tab=sandbox&cluster_id=clu_1");
    expect(buildAiAnswerRoutingBrief("clu_2", "synonym", ["手机壳"])).toBeNull();
  });
});
