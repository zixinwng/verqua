import { describe, expect, it } from "vitest";
import { applyMigrations, createSqliteDatabase } from "@verqua/platform";
import {
  applyEvalMigrations,
  createAiAnswerEvalRound,
  deterministicScoreAiAnswer5Dim,
  runAiAnswerRegressionGate,
  submitHumanAiAnswerScore,
  summarizeAiAnswerRound,
} from "../src/index.js";

describe("AI Answer 5-dim offline evaluation & regression gates (AA-04)", () => {
  it("scores faithful grounded answers high and flags ungrounded hallucinations", () => {
    const good = deterministicScoreAiAnswer5Dim({
      query: "降噪耳机怎么选",
      triggered: true,
      trigger_expected: true,
      abstained: false,
      answer_text: "通勤场景推荐主动降噪深度 40dB 以上的头戴式降噪耳机 [1]。",
      citations: [
        {
          index: 1,
          source_type: "external_kb",
          source_id: "kb_1",
          title: "降噪耳机指南",
          snippet: "通勤场景推荐主动降噪深度 40dB 以上的头戴式降噪耳机。",
        },
      ],
      context_sources: ["faq-kb"],
      ttft_ms: 420,
      total_ms: 900,
      token_count: 80,
      estimated_cost_usd: 0.001,
    });
    expect(good.faithfulness).toBeGreaterThanOrEqual(0.9);
    expect(good.citation_accuracy).toBe(1);
    expect(good.severe_hallucination).toBe(false);

    const hallucinated = deterministicScoreAiAnswer5Dim({
      query: "耳机续航",
      triggered: true,
      trigger_expected: true,
      abstained: false,
      answer_text: "这款产品绝对第一，续航 500 小时 [9]。",
      citations: [],
      context_sources: [],
      ttft_ms: 500,
      total_ms: 1000,
      token_count: 50,
      estimated_cost_usd: 0.001,
    });
    expect(hallucinated.severe_hallucination).toBe(true);
    expect(hallucinated.safety_tone).toBeLessThan(0.5);
  });

  it("persists eval rounds, supports human override scores, and evaluates regression gates", async () => {
    const db = await createSqliteDatabase();
    await applyMigrations(db);
    await applyEvalMigrations(db);
    const now = new Date("2026-12-25T10:00:00.000Z");
    await db.run(
      "INSERT INTO tenants (id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      ["t1", "acme", "Acme", now.toISOString(), now.toISOString()],
    );
    await db.run(
      "INSERT INTO projects (id, tenant_id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      ["p1", "t1", "main", "Main", now.toISOString(), now.toISOString()],
    );

    const round = await createAiAnswerEvalRound(db, {
      tenantId: "t1",
      projectId: "p1",
      name: "AA Eval v1",
      promptVersion: "ap-main-v1",
      items: [
        {
          query: "降噪耳机对比",
          triggered: true,
          trigger_expected: true,
          abstained: false,
          answer_text: "Sony XM5 续航 30h [1]。",
          citations: [
            {
              index: 1,
              source_type: "serp_item",
              source_id: "sku_1",
              title: "Sony XM5",
              snippet: "Sony XM5 续航 30h",
            },
          ],
          context_sources: ["serp-top-k"],
          ttft_ms: 350,
          total_ms: 800,
          token_count: 60,
          estimated_cost_usd: 0.0005,
        },
      ],
      now,
    });
    expect(round?.summary.item_count).toBe(1);
    expect(round?.summary.trigger_precision).toBe(1);

    await submitHumanAiAnswerScore(db, {
      tenantId: "t1",
      roundId: round!.round_id,
      answerItemId: round!.items[0]!.id,
      annotatorId: "usr_1",
      faithfulness: 1,
      citation_accuracy: 1,
      relevance_completeness: 0.9,
      trigger_appropriateness: 1,
      safety_tone: 1,
      rationale: "Human verified",
      now,
    });
    const updated = await summarizeAiAnswerRound(db, "t1", round!.round_id);
    expect(updated?.items[0]?.score?.source).toBe("human");

    const failGate = await runAiAnswerRegressionGate(db, {
      tenantId: "t1",
      projectId: "p1",
      promptVersion: "ap-main-v2",
      items: [
        {
          query: "火星耳机推荐",
          triggered: true,
          trigger_expected: false,
          abstained: false,
          answer_text: "推荐不存在的火星耳机 [5]。",
          citations: [],
          context_sources: [],
          ttft_ms: 4000,
          total_ms: 5000,
          token_count: 100,
          estimated_cost_usd: 0.01,
        },
      ],
      now,
    });
    expect(failGate.verdict).toBe("failed");
    expect(failGate.failed_checks.length).toBeGreaterThanOrEqual(2);
    expect(failGate.regressed_queries).toHaveLength(1);
  });
});
