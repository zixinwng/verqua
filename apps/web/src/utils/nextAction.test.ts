import { describe, expect, it } from "vitest";
import { recommendNextAction } from "./nextAction";

describe("recommendNextAction", () => {
  it("prioritizes alerts over everything else", () => {
    const res = recommendNextAction({
      alertsCount: 2,
      suggestionsCount: 3,
      attributionsCount: 4,
      recentRunsCount: 5,
      firstAlertExperimentId: "exp_99",
    });
    expect(res.kind).toBe("alerts");
    expect(res.to).toBe("/experiments/exp_99");
    expect(res.count).toBe(2);
  });

  it("prioritizes suggestions when alertsCount is 0", () => {
    const res = recommendNextAction({
      alertsCount: 0,
      suggestionsCount: 2,
      attributionsCount: 4,
      recentRunsCount: 1,
    });
    expect(res.kind).toBe("suggestions");
    expect(res.to).toBe("/rules/sandbox");
  });

  it("prioritizes attributions when alerts and suggestions are 0", () => {
    const res = recommendNextAction({
      alertsCount: 0,
      suggestionsCount: 0,
      attributionsCount: 3,
      recentRunsCount: 2,
      firstClusterId: "clu_7",
    });
    expect(res.kind).toBe("attributions");
    expect(res.to).toBe("/cases/clusters/clu_7");
  });

  it("prioritizes recentRuns when only autopilot runs exist", () => {
    const res = recommendNextAction({
      alertsCount: 0,
      suggestionsCount: 0,
      attributionsCount: 0,
      recentRunsCount: 2,
    });
    expect(res.kind).toBe("recentRuns");
    expect(res.to).toBe("/overview/autopilot");
  });

  it("returns clear state when all counts are 0", () => {
    const res = recommendNextAction({
      alertsCount: 0,
      suggestionsCount: 0,
      attributionsCount: 0,
      recentRunsCount: 0,
    });
    expect(res.kind).toBe("clear");
    expect(res.count).toBe(0);
    expect(res.to).toBe("/eval/rounds");
  });
});
