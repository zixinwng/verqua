import { describe, expect, it } from "vitest";
import { classifyTriageTrack } from "../src/autopilot/pipeline.js";

describe("autopilot triage personalization root causes", () => {
  it("routes cold_start_degradation to model and personalization_overfit to rules", () => {
    expect(classifyTriageTrack("cold_start_degradation")).toBe("model");
    expect(classifyTriageTrack("personalization_overfit")).toBe("rules");
    expect(classifyTriageTrack("ranking")).toBe("model");
  });
});
