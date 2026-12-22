import { afterEach, describe, expect, it } from "vitest";
import { createEvalTestEnv } from "./helpers.js";
import { upsertGoldLabels, listGoldLabels } from "../src/gold-labels.js";
import { runGoldLabelCalibration } from "../src/calibration.js";
import { updateProject } from "../src/projects.js";
import { completeRound, createRound, submitJudgment } from "../src/rounds.js";
import {
  getExamStatus,
  getNextExamQuestion,
  getProjectQcHealth,
  startExam,
  submitExamAnswer,
} from "../src/exam.js";
import {
  getNextArbitrationCase,
  getNextRatingTask,
  submitRatingTask,
  triggerRoundResample,
} from "../src/workbench.js";

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
  if (cleanup) {
    await cleanup();
    cleanup = null;
  }
});

describe("standard bank, exam, in-task mixing, circuit breaker & workbenches", () => {
  it("separates standard bank from reuse labels and preserves product title in calibration", async () => {
    const env = await createEvalTestEnv();
    cleanup = env.close;

    await upsertGoldLabels(env.db, env.tenantId, env.projectId, {
      items: [
        {
          query: "蓝牙耳机",
          item_id: "sku_std_1",
          title: "主动降噪蓝牙耳机 Pro",
          category: "数码",
          price: "299",
          grade: 3,
          rationale: "标题类目完全匹配",
        },
      ],
    });

    const round = await createRound(env.db, env.tenantId, env.projectId, {
      name: "r1",
      queries: [
        {
          query: "机械键盘",
          items: [{ item_id: "sku_kb_1", title: "热插拔机械键盘", category: "外设", price: "239", rank: 1 }],
        },
      ],
    });
    await submitJudgment(env.db, {
      tenantId: env.tenantId,
      roundId: round.round.id,
      itemRowId: round.queries[0]!.items[0]!.id,
      grade: 2,
      source: "human",
    });
    await completeRound(env.db, {}, env.tenantId, round.round.id);

    const std = await listGoldLabels(env.db, env.tenantId, env.projectId, { scope: "standard" });
    const reuse = await listGoldLabels(env.db, env.tenantId, env.projectId, { scope: "reuse" });
    expect(std.map((x) => x.item_id)).toEqual(["sku_std_1"]);
    expect(reuse.map((x) => x.item_id)).toEqual(["sku_kb_1"]);

    let capturedTitle = "";
    const run = await runGoldLabelCalibration(env.db, {
      tenantId: env.tenantId,
      projectId: env.projectId,
      llmClient: {
        provider: "openai_compatible",
        model: "mock-judge",
        async generateStructured<T>(req: { user: string; parse?: (v: unknown) => T }) {
          const parsed = JSON.parse(req.user) as { item: { title: string } };
          capturedTitle = parsed.item.title;
          const data = { grade: 3, reason: "完全相关", confidence: 0.95, symptom_tags: [] };
          return {
            data: req.parse ? req.parse(data) : (data as T),
            raw: JSON.stringify(data),
            provider: "openai_compatible",
            model: "mock-judge",
            latencyMs: 1,
          };
        },
      },
    });
    expect(capturedTitle).toBe("主动降噪蓝牙耳机 Pro");
    expect(run.sample_count).toBe(1);
    expect(run.items).toHaveLength(1);
    expect(run.items![0]!.correct).toBe(true);
  });

  it("gates rating behind exam, mixes opaque standard items, suspends on consecutive wrong, and reinstates on re-exam", async () => {
    const env = await createEvalTestEnv();
    cleanup = env.close;

    await updateProject(env.db, env.tenantId, env.projectId, {
      qcConfig: {
        kappa_threshold: 0.6,
        require_exam: true,
        exam_size: 2,
        exam_pass_score: 0.5,
        golden_mix_ratio: 1, // force mix when regular items exist
        breaker_consecutive_wrong: 2,
        breaker_window_size: 20,
        breaker_min_accuracy: 0.7,
        breaker_action: "suspend",
      },
    });

    await upsertGoldLabels(env.db, env.tenantId, env.projectId, {
      items: [
        { query: "蓝牙耳机", item_id: "g1", title: "降噪耳机", grade: 3, rationale: "完全匹配" },
        { query: "蓝牙耳机", item_id: "g2", title: "手机壳", grade: 0, rationale: "无关配件" },
      ],
    });

    const round = await createRound(env.db, env.tenantId, env.projectId, {
      name: "human-round",
      mode: "human",
      status: "rating",
      queries: [
        { query: "咖啡机", items: [{ item_id: "c1", title: "意式咖啡机", rank: 1 }] },
      ],
    });

    // Unqualified user is blocked
    const blocked = await getNextRatingTask(env.db, env.tenantId, env.projectId, "u1", {
      roundId: round.round.id,
    });
    expect(blocked.task).toBeNull();
    expect(blocked.qualification).toBe("required");

    // Start & pass exam (without leaking expected grade)
    await startExam(env.db, env.tenantId, env.projectId, "u1");
    for (let i = 0; i < 2; i += 1) {
      const next = await getNextExamQuestion(env.db, env.tenantId, env.projectId, "u1");
      expect(next.question).not.toBeNull();
      expect((next.question as Record<string, unknown>).grade).toBeUndefined();
      const grade = next.question!.product!.title === "降噪耳机" ? 3 : 0;
      const res = await submitExamAnswer(env.db, env.tenantId, "u1", next.question!.assignment_id, {
        grade,
        reason: grade < 2 ? "无关" : undefined,
      });
      expect(res.result).toBe("recorded");
    }
    const statusAfterExam = await getExamStatus(env.db, env.tenantId, env.projectId, "u1");
    expect(statusAfterExam.qualification?.status).toBe("qualified");

    // In-task mixing serves opaque golden task with identical shape
    const mixed1 = await getNextRatingTask(env.db, env.tenantId, env.projectId, "u1", {
      roundId: round.round.id,
      forceMixRoll: 0,
    });
    expect(mixed1.task).not.toBeNull();
    expect(mixed1.task!.assignment_id.startsWith("ega_")).toBe(true);
    // Answer wrong #1
    await submitRatingTask(env.db, env.tenantId, "u1", mixed1.task!.assignment_id, {
      grade: mixed1.task!.product!.title === "降噪耳机" ? 0 : 3,
      reason: "故意答错",
    });

    const mixed2 = await getNextRatingTask(env.db, env.tenantId, env.projectId, "u1", {
      roundId: round.round.id,
      forceMixRoll: 0,
    });
    expect(mixed2.task).not.toBeNull();
    // Answer wrong #2 -> triggers circuit breaker suspend
    await submitRatingTask(env.db, env.tenantId, "u1", mixed2.task!.assignment_id, {
      grade: mixed2.task!.product!.title === "降噪耳机" ? 0 : 3,
      reason: "再次答错",
    });

    const suspended = await getNextRatingTask(env.db, env.tenantId, env.projectId, "u1", {
      roundId: round.round.id,
    });
    expect(suspended.qualification).toBe("suspended");

    const health = await getProjectQcHealth(env.db, env.tenantId, env.projectId);
    expect(health.suspended_raters).toHaveLength(1);
    expect(health.golden_stats.served).toBe(2);
    expect(health.golden_stats.correct).toBe(0);
  });

  it("serves blind arbitration cases for dual-human disagreements and resample overturns", async () => {
    const env = await createEvalTestEnv();
    cleanup = env.close;

    await updateProject(env.db, env.tenantId, env.projectId, {
      qcRatio: 1,
      qcConfig: { require_exam: false },
    });

    const round = await createRound(env.db, env.tenantId, env.projectId, {
      name: "arb-round",
      mode: "human",
      status: "rating",
      queries: [{ query: "露营灯", items: [{ item_id: "l1", title: "折叠露营灯", rank: 1 }] }],
    });
    const itemId = round.queries[0]!.items[0]!.id;
    await submitJudgment(env.db, {
      tenantId: env.tenantId,
      roundId: round.round.id,
      itemRowId: itemId,
      grade: 3,
      reason: "完全相关",
      source: "human",
      annotatorId: "u1",
    });
    await submitJudgment(env.db, {
      tenantId: env.tenantId,
      roundId: round.round.id,
      itemRowId: itemId,
      grade: 1,
      reason: "属性不全",
      source: "human",
      annotatorId: "u2",
    });

    const arb = await getNextArbitrationCase(env.db, env.tenantId, env.projectId, "u3", {
      roundId: round.round.id,
    });
    expect(arb.case).not.toBeNull();
    expect(arb.case!.query.text).toBe("露营灯");
    expect(arb.case!.product.title).toBe("折叠露营灯");
    expect(arb.case!.judgments).toHaveLength(2);
    expect(arb.case!.judgments.map((j) => j.label).sort()).toEqual(["A", "B"]);
    expect(arb.case!.disagreement_type).toBe("human_human");

    // Complete round and trigger resample
    await completeRound(env.db, {}, env.tenantId, round.round.id);
    const resample = await triggerRoundResample(env.db, env.tenantId, round.round.id);
    expect(resample.sampled).toBe(1);
    const resampleIdempotent = await triggerRoundResample(env.db, env.tenantId, round.round.id);
    expect(resampleIdempotent.already_in_progress).toBe(true);
  });
});
