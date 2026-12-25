import { describe, expect, it } from "vitest";
import { applyMigrations, createSqliteDatabase } from "@verqua/platform";
import { applyTelemetryMigrations, createTelemetryService } from "../src/index.js";

describe("AI Answer session resolution telemetry (AA-05)", () => {
  it("returns known: false without fabricating zeros when empty", async () => {
    const db = await createSqliteDatabase();
    await applyMigrations(db);
    await applyTelemetryMigrations(db);
    const service = createTelemetryService({
      db,
      now: () => new Date("2026-12-25T10:00:00.000Z"),
    });
    const res = await service.getAiAnswerResolutionMetrics({
      tenantId: "t1",
      projectId: "p1",
      days: 7,
    });
    expect(res.known).toBe(false);
    expect(res.trigger_rate).toBeNull();
    expect(res.session_resolution_rate).toBeNull();
  });

  it("computes solved vs reformulated sessions, feedback reasons, and TTFT percentiles", async () => {
    const db = await createSqliteDatabase();
    await applyMigrations(db);
    await applyTelemetryMigrations(db);
    const service = createTelemetryService({
      db,
      now: () => new Date("2026-12-25T12:00:00.000Z"),
    });

    await service.ingestEvents("t1", "p1", {
      events: [
        // Session 1: Solved (impression + dwell + citation click + thumbs up)
        {
          event_id: "e1",
          event_name: "search",
          occurred_at: "2026-12-25T08:00:00.000Z",
          unit_id: "u1",
          session_id: "s1",
          query: "降噪耳机怎么选",
        },
        {
          event_id: "e2",
          event_name: "ai_answer_impression",
          occurred_at: "2026-12-25T08:00:01.000Z",
          unit_id: "u1",
          session_id: "s1",
          query: "降噪耳机怎么选",
          dwell_ms: 8000,
          latency_ms: 420,
          props: { ttft_ms: 420, cost_usd: 0.002 },
        },
        {
          event_id: "e3",
          event_name: "ai_answer_citation_click",
          occurred_at: "2026-12-25T08:00:05.000Z",
          unit_id: "u1",
          session_id: "s1",
          query: "降噪耳机怎么选",
        },
        {
          event_id: "e4",
          event_name: "ai_answer_feedback",
          occurred_at: "2026-12-25T08:00:09.000Z",
          unit_id: "u1",
          session_id: "s1",
          props: { rating: "up" },
        },
        // Session 2: Unsolved (rapid query reformulation + thumbs down)
        {
          event_id: "e5",
          event_name: "search",
          occurred_at: "2026-12-25T09:00:00.000Z",
          unit_id: "u2",
          session_id: "s2",
          query: "耳机连不上",
        },
        {
          event_id: "e6",
          event_name: "ai_answer_impression",
          occurred_at: "2026-12-25T09:00:01.000Z",
          unit_id: "u2",
          session_id: "s2",
          query: "耳机连不上",
          dwell_ms: 1500,
          latency_ms: 980,
          props: { ttft_ms: 980, cost_usd: 0.004 },
        },
        {
          event_id: "e7",
          event_name: "ai_answer_feedback",
          occurred_at: "2026-12-25T09:00:03.000Z",
          unit_id: "u2",
          session_id: "s2",
          props: { rating: "down", reason: "factual_error" },
        },
        {
          event_id: "e8",
          event_name: "search",
          occurred_at: "2026-12-25T09:00:10.000Z",
          unit_id: "u2",
          session_id: "s2",
          query: "Sony XM5 蓝牙配对重置",
        },
      ],
    });

    const metrics = await service.getAiAnswerResolutionMetrics({
      tenantId: "t1",
      projectId: "p1",
      days: 7,
    });
    expect(metrics.known).toBe(true);
    expect(metrics.ai_impressions).toBe(2);
    expect(metrics.citation_clicks).toBe(1);
    expect(metrics.thumbs_up).toBe(1);
    expect(metrics.thumbs_down).toBe(1);
    expect(metrics.explicit_positive_rate).toBe(0.5);
    expect(metrics.feedback_reasons).toEqual({ factual_error: 1 });
    expect(metrics.solved_sessions).toBe(1);
    expect(metrics.unsolved_sessions).toBe(1);
    expect(metrics.reformulated_sessions).toBe(1);
    expect(metrics.session_resolution_rate).toBe(0.5);
    expect(metrics.query_reformulation_rate).toBe(0.5);
    expect(metrics.avg_ttft_ms).toBe(700);
    expect(metrics.p95_ttft_ms).toBe(980);
  });
});
