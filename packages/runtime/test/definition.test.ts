import { describe, expect, it } from "vitest";
import {
  DEFAULT_PIPELINE,
  PipelineDefinitionError,
  clonePipelineDefinition,
  resolvePipelineForAssignment,
  validatePipelineDefinition,
  type PipelineDefinition,
} from "../src/index.js";

function customDefinition(): PipelineDefinition {
  return {
    schema_version: "1.0",
    pipeline_id: "rerank-v2",
    pipeline_version: "pl-rerank-v2",
    stages: [
      { stage_id: "recall", kind: "recall", provider: "adapter" },
      {
        stage_id: "rerank",
        kind: "rerank",
        provider: "model",
        timeout_ms: 150,
        failure_policy: "fail_open",
        tunables: {
          top_n: { type: "number", default: 20, min: 1, max: 100 },
          mode: { type: "string", default: "fast", enum: ["fast", "accurate"] },
        },
      },
    ],
  };
}

describe("pipeline definition validation", () => {
  it("accepts the built-in default pipeline", () => {
    expect(validatePipelineDefinition(DEFAULT_PIPELINE)).toEqual(DEFAULT_PIPELINE);
  });

  it("rejects duplicate stage ids", () => {
    const definition = customDefinition();
    definition.stages[1] = { ...definition.stages[1]!, stage_id: "recall" };
    expect(() => validatePipelineDefinition(definition)).toThrow(PipelineDefinitionError);
  });

  it("rejects unknown stage kinds and unbound providers/hooks", () => {
    expect(() =>
      validatePipelineDefinition({ ...customDefinition(), stages: [{ stage_id: "x", kind: "magic" }] }),
    ).toThrow(/kind/);
    expect(() =>
      validatePipelineDefinition({
        ...customDefinition(),
        stages: [{ stage_id: "x", kind: "recall" }],
      }),
    ).toThrow(/provider/);
    expect(() =>
      validatePipelineDefinition({
        ...customDefinition(),
        stages: [{ stage_id: "x", kind: "rule_hook" }],
      }),
    ).toThrow(/hook/);
  });

  it("rejects invalid versions and tunable specs", () => {
    expect(() =>
      validatePipelineDefinition({ ...customDefinition(), pipeline_version: "v1" }),
    ).toThrow(/pl-/);
    const definition = customDefinition();
    definition.stages[1]!.tunables!.top_n = { type: "number", default: 0, min: 5, max: 1 };
    expect(() => validatePipelineDefinition(definition)).toThrow(PipelineDefinitionError);
  });
});

describe("pipeline profile resolution and tunable overrides", () => {
  const profiles = { [DEFAULT_PIPELINE.pipeline_id]: DEFAULT_PIPELINE };

  it("selects a profile and applies allowlisted tunables with a deterministic effective version", () => {
    const def = customDefinition();
    const resolved = resolvePipelineForAssignment({ ...profiles, "rerank-v2": def }, "default", {
      pipeline: { profile: "rerank-v2", tunables: { rerank: { top_n: 30 } } },
    });
    expect(resolved.profile_id).toBe("rerank-v2");
    expect(resolved.warnings).toEqual([]);
    expect(resolved.effective_version).toMatch(/^pl-rerank-v2@[0-9a-f]{8}$/);
    const again = resolvePipelineForAssignment({ ...profiles, "rerank-v2": def }, "default", {
      pipeline: { profile: "rerank-v2", tunables: { rerank: { top_n: 30 } } },
    });
    expect(again.effective_version).toBe(resolved.effective_version);
    expect(clonePipelineDefinition(def).stages[1]!.config).toBeUndefined();
    const stage = resolved.definition.stages.find((entry) => entry.stage_id === "rerank")!;
    expect(stage.config).toMatchObject({ top_n: 30 });
  });

  it("falls back on unknown profiles and invalid tunables", () => {
    const def = customDefinition();
    const unknown = resolvePipelineForAssignment({ ...profiles, "rerank-v2": def }, "default", {
      pipeline: { profile: "missing" },
    });
    expect(unknown.profile_id).toBe("default");
    expect(unknown.warnings.map((warning) => warning.code)).toContain("PIPELINE_PROFILE_UNKNOWN");

    const invalid = resolvePipelineForAssignment({ ...profiles, "rerank-v2": def }, "default", {
      pipeline: {
        profile: "rerank-v2",
        tunables: { rerank: { top_n: 999, unknown: 1 }, missing_stage: { x: 1 } },
      },
    });
    expect(invalid.profile_id).toBe("rerank-v2");
    expect(invalid.effective_version).toBe("pl-rerank-v2");
    expect(invalid.warnings.map((warning) => warning.code)).toEqual([
      "PIPELINE_TUNABLE_INVALID",
      "PIPELINE_TUNABLE_INVALID",
      "PIPELINE_TUNABLE_INVALID",
    ]);
  });
});
