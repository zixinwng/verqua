import { describe, expect, it } from "vitest";
import {
  cascadeAnnotateItem,
  computeEce,
  computeWeightedKappa,
  recordCalibrationRun,
  runCalibration,
} from "../src/index.js";
import { makeFakeLlmClient } from "./helpers.js";

describe("LLM pre-annotation and cascade calibration", () => {
  it("computes weighted kappa and ECE", () => {
    expect(
      computeWeightedKappa(
        [
          { expected: 3, actual: 3 },
          { expected: 3, actual: 3 },
          { expected: 1, actual: 1 },
          { expected: 0, actual: 1 },
        ],
        4,
      ),
    ).toBeGreaterThan(0.5);
    expect(
      computeEce([
        { confidence: 0.9, correct: true },
        { confidence: 0.9, correct: true },
        { confidence: 0.2, correct: false },
        { confidence: 0.2, correct: false },
      ]),
    ).toBeCloseTo(0.15, 5);
  });

  it("runs calibration with a fake LlmClient and stores kappa", async () => {
    const calls: Array<{ system: string; user: string }> = [];
    let index = 0;
    const answers = [3, 1, 0, 2];
    const client = makeFakeLlmClient(() => {
      const grade = answers[index % answers.length]!;
      index += 1;
      return { grade, reason: "calibrated", confidence: 0.9, symptom_tags: [] };
    }, calls);
    const db = await (await import("./helpers.js")).createEvalTestDb();
    await (await import("./helpers.js")).seedEvalTenant(db);
    await db.run(
      `INSERT INTO projects
        (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
         field_mapping_json, status, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["proj_llm_cal", "ten_eval", "llm-cal", "Cal", null, null, null, "{}", "active", true, "2026-12-15T00:00:00.000Z", "2026-12-15T00:00:00.000Z"],
    );
    const run = await runCalibration(db, {
      projectId: (await (await import("../src/index.js")).createProject(db, {
        tenantId: "ten_eval",
        projectId: "proj_llm_cal",
      })).id,
      model: "fake-judge",
      llmClient: client,
      samples: [
        { query: "q1", item: { title: "a" }, expectedGrade: 3 },
        { query: "q2", item: { title: "b" }, expectedGrade: 1 },
        { query: "q3", item: { title: "c" }, expectedGrade: 0 },
        { query: "q4", item: { title: "d" }, expectedGrade: 2 },
      ],
    });
    expect(calls).toHaveLength(4);
    expect(run.status).toBe("done");
    expect(run.kappa).toBeCloseTo(1, 5);
    expect(run.sample_count).toBe(4);

    const direct = await recordCalibrationRun(db, {
      projectId: run.project_id,
      model: "m",
      kappa: 0.7,
    });
    expect(direct.status).toBe("done");
  });

  it("cascades low-confidence annotations to a secondary judge", async () => {
    const primary = makeFakeLlmClient(() => ({
      grade: 1,
      reason: "unsure",
      confidence: 0.4,
      symptom_tags: [],
    }));
    const secondary = makeFakeLlmClient(() => ({
      grade: 3,
      reason: "confident",
      confidence: 0.95,
      symptom_tags: [],
    }));
    const result = await cascadeAnnotateItem(primary, secondary, {
      query: "iphone 16",
      item: { title: "iPhone 16", category: "手机", price: "7999" },
      levels: 4,
      confidenceThreshold: 0.8,
    });
    expect(result.escalated).toBe(true);
    expect(result.grade).toBe(3);
    expect(result.votes).toHaveLength(2);
  });
});
