import { describe, expect, it } from "vitest";
import { applyMigrations, createSqliteDatabase } from "@verqua/platform";
import { applyExperimentMigrations, computeExperimentReport } from "../src/index.js";

const MINIMAL_TEL_EVENTS_SQL = `
CREATE TABLE IF NOT EXISTS "tel_events" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "event_id" text NOT NULL,
  "event_name" text NOT NULL,
  "occurred_at" text NOT NULL,
  "received_at" text NOT NULL,
  "unit_id" text NOT NULL,
  "session_id" text,
  "query" text,
  "query_hash" text,
  "trace_id" text,
  "result_count" integer,
  "rank" integer,
  "item_id" text,
  "dwell_ms" integer,
  "latency_ms" real,
  "value" real,
  "experiment_id" text,
  "variant_key" text,
  "ruleset_version" text,
  "props_json" text,
  "context_json" text,
  "sample_weight" real NOT NULL DEFAULT 1,
  "source" text NOT NULL DEFAULT 'sdk'
);`;

describe("experiment AI Answer anti-siphoning report (AA-05)", () => {
  it("omits ai_answer_report for pure search experiments and detects net_positive_zero_click", async () => {
    const db = await createSqliteDatabase();
    await applyMigrations(db);
    await db.exec(MINIMAL_TEL_EVENTS_SQL);
    await applyExperimentMigrations(db);
    const now = "2026-12-25T10:00:00.000Z";

    await db.run(
      "INSERT INTO tenants (id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      ["t1", "acme", "Acme", now, now],
    );
    await db.run(
      "INSERT INTO projects (id, tenant_id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      ["p1", "t1", "main", "Main", now, now],
    );
    await db.run(
      `INSERT INTO exp_layers (id, tenant_id, project_id, name, salt, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ["layer_1", "t1", "p1", "Main Layer", "salt_1", now, now],
    );
    await db.run(
      `INSERT INTO exp_experiments (id, tenant_id, project_id, layer_id, name, status, assignment_unit, config_version, created_at, updated_at)
       VALUES (?, ?, ?, 'layer_1', ?, 'running', 'user', 1, ?, ?)`,
      ["exp_pure", "t1", "p1", "Pure Search", now, now],
    );
    await db.run(
      `INSERT INTO exp_variants (id, experiment_id, variant_key, name, sub_start, sub_end, is_control, created_at)
       VALUES (?, ?, 'control', 'Control', 0, 5000, 1, ?)`,
      ["v_p1", "exp_pure", now],
    );
    await db.run(
      `INSERT INTO exp_variants (id, experiment_id, variant_key, name, sub_start, sub_end, is_control, created_at)
       VALUES (?, ?, 'treat', 'Treat', 5000, 10000, 0, ?)`,
      ["v_p2", "exp_pure", now],
    );

    const pureReport = await computeExperimentReport(db, "t1", "exp_pure");
    expect(pureReport.ai_answer_report).toBeUndefined();

    await db.run(
      `INSERT INTO exp_experiments (id, tenant_id, project_id, layer_id, name, status, assignment_unit, config_version, created_at, updated_at)
       VALUES (?, ?, ?, 'layer_1', ?, 'running', 'user', 1, ?, ?)`,
      ["exp_ai", "t1", "p1", "AI Answer Test", now, now],
    );
    await db.run(
      `INSERT INTO exp_variants (id, experiment_id, variant_key, name, sub_start, sub_end, is_control, created_at)
       VALUES (?, ?, 'control', 'Control', 0, 5000, 1, ?)`,
      ["v_a1", "exp_ai", now],
    );
    await db.run(
      `INSERT INTO exp_variants (id, experiment_id, variant_key, name, sub_start, sub_end, is_control, created_at)
       VALUES (?, ?, 'treatment', 'Treatment', 5000, 10000, 0, ?)`,
      ["v_a2", "exp_ai", now],
    );

    const insertEv = (
      id: string,
      eventName: string,
      variantKey: string,
      sessionId: string,
      extra: { value?: number | null; dwellMs?: number | null; props?: Record<string, unknown> } = {},
    ) =>
      db.run(
        `INSERT INTO tel_events (id, tenant_id, project_id, event_id, event_name, occurred_at, received_at, unit_id, session_id, experiment_id, variant_key, value, dwell_ms, props_json)
         VALUES (?, 't1', 'p1', ?, ?, ?, ?, ?, ?, 'exp_ai', ?, ?, ?, ?)`,
        [
          id,
          id,
          eventName,
          now,
          now,
          sessionId,
          sessionId,
          variantKey,
          extra.value ?? null,
          extra.dwellMs ?? null,
          JSON.stringify(extra.props ?? {}),
        ],
      );

    await insertEv("e1", "search", "control", "sc1");
    await insertEv("e2", "click", "control", "sc1");
    await insertEv("e3", "search", "treatment", "st1");
    await insertEv("e4", "ai_answer_impression", "treatment", "st1", {
      dwellMs: 9000,
      props: { ttft_ms: 400 },
    });
    await insertEv("e5", "conversion", "treatment", "st1", { value: 2499 });

    const aiReport = await computeExperimentReport(db, "t1", "exp_ai");
    expect(aiReport.ai_answer_report).toBeDefined();
    expect(aiReport.ai_answer_report!.anti_siphoning.verdict).toBe("net_positive_zero_click");
    expect(aiReport.ai_answer_report!.anti_siphoning.serp_ctr_delta).toBeLessThan(0);
    expect(aiReport.ai_answer_report!.anti_siphoning.overall_cvr_delta).toBeGreaterThan(0);
  });
});
