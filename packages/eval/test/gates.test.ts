import { beforeEach, describe, expect, it } from "vitest";
import { DomainEventBus, type PlatformDatabase } from "@verqua/platform";
import {
  completeRound,
  createGateRun,
  createProject,
  createRound,
  getGateRun,
  getRound,
  recordCalibrationRun,
  registerEvalEventHandlers,
  submitJudgment,
} from "../src/index.js";
import {
  createEvalTestDb,
  makeFakeLlmClient,
  seedEvalTenant,
  TENANT_ID,
} from "./helpers.js";

const GATE_REQUEST = {
  idempotency_key: "rp-main-v13-gate-01",
  source_ref: {
    system: "rulepilot",
    ruleset_id: "rs_main",
    ruleset_version: "rp-main-v13",
  },
  mode: "fast_llm" as const,
  thresholds: {
    max_ndcg_drop: 0.01,
    max_single_query_drop: 0.15,
    max_zero_result_rate_increase: 0.005,
    min_improved_target_queries_ratio: 0.5,
  },
  queries: [
    {
      query: "iphone16pro",
      role: "target" as const,
      baseline_items: [
        {
          rank: 1,
          product_id: "sku_case",
          title: "Base Case",
          category: "配件",
          image_url: null,
          price: "29",
          attrs: null,
        },
        {
          rank: 2,
          product_id: "sku_phone_old",
          title: "Base Phone",
          category: "手机",
          image_url: null,
          price: "6999",
          attrs: null,
        },
      ],
      candidate_items: [
        {
          rank: 1,
          product_id: "sku_phone_new",
          title: "Better Phone",
          category: "手机",
          image_url: null,
          price: "7999",
          attrs: null,
        },
        {
          rank: 2,
          product_id: "sku_case",
          title: "Base Case",
          category: "配件",
          image_url: null,
          price: "29",
          attrs: null,
        },
      ],
    },
    {
      query: "蓝牙耳机",
      role: "guardrail" as const,
      baseline_items: [
        {
          rank: 1,
          product_id: "sku_ear",
          title: "Ear Phone",
          category: "耳机",
          image_url: null,
          price: "199",
          attrs: null,
        },
      ],
      candidate_items: [
        {
          rank: 1,
          product_id: "sku_ear",
          title: "Ear Phone",
          category: "耳机",
          image_url: null,
          price: "199",
          attrs: null,
        },
      ],
    },
  ],
};

function gradeOf(system: string, user: string): unknown {
  if (user.includes("Better Phone")) {
    return { grade: 3, reason: "高度相关", confidence: 0.95, symptom_tags: [] };
  }
  if (user.includes("Base Case")) {
    return { grade: 1, reason: "配件不符", confidence: 0.9, symptom_tags: [] };
  }
  if (user.includes("Base Phone")) {
    return { grade: 3, reason: "相关", confidence: 0.9, symptom_tags: [] };
  }
  if (user.includes("Ear Phone")) {
    return { grade: 3, reason: "相关", confidence: 0.9, symptom_tags: [] };
  }
  return { grade: 2, reason: "一般", confidence: 0.8, symptom_tags: [] };
}

describe("offline regression gates", () => {
  let db: PlatformDatabase;
  let projectId: string;
  let calls: Array<{ system: string; user: string }>;

  beforeEach(async () => {
    db = await createEvalTestDb();
    await seedEvalTenant(db);
    await db.run(
      `INSERT INTO projects
        (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
         field_mapping_json, status, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["proj_gate_test", TENANT_ID, "gate-test", "Gate Project", null, null, null, "{}", "active", true, "2026-12-15T00:00:00.000Z", "2026-12-15T00:00:00.000Z"],
    );
    const project = await createProject(db, {
      tenantId: TENANT_ID,
      projectId: "proj_gate_test",
    });
    projectId = project.id;
    await recordCalibrationRun(db, {
      projectId,
      model: "fake-judge",
      kappa: 0.85,
      ece: 0.05,
      sampleCount: 20,
    });
    calls = [];
  });

  it("rejects fast_llm gates when no calibrated LLM is available", async () => {
    await db.run(
      `INSERT INTO projects
        (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
         field_mapping_json, status, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["proj_gate_uncal", TENANT_ID, "gate-uncal", "Uncalibrated", null, null, null, "{}", "active", false, "2026-12-15T00:00:00.000Z", "2026-12-15T00:00:00.000Z"],
    );
    const other = await createProject(db, {
      tenantId: TENANT_ID,
      projectId: "proj_gate_uncal",
    });
    const client = makeFakeLlmClient(gradeOf, calls);
    const result = await createGateRun(
      db,
      { llmClient: client },
      { tenantId: TENANT_ID, projectId: other.id },
      GATE_REQUEST,
    );
    expect(result).toMatchObject({
      ok: false,
      status: 422,
      error: "llm_calibration_required",
    });
    expect(calls).toHaveLength(0);
  });

  it("runs fast_llm gates using calibrated LLM + gold label reuse and is idempotent", async () => {
    const client = makeFakeLlmClient(gradeOf, calls);
    const first = await createGateRun(
      db,
      { llmClient: client, calibrationKappaThreshold: 0.6 },
      { tenantId: TENANT_ID, projectId },
      GATE_REQUEST,
    );
    expect(first).toMatchObject({ ok: true, created: true, status: "completed", verdict: "pass" });
    if (!first.ok) throw new Error("expected ok gate");
    const gate = await getGateRun(db, TENANT_ID, first.gateRunId);
    expect(gate).toMatchObject({
      mode: "fast_llm",
      status: "completed",
      verdict: "pass",
    });
    expect(gate!.failed_checks).toEqual([]);
    expect(gate!.regressed_queries).toEqual([]);
    expect(gate!.metrics).toMatchObject({
      k: 10,
      regressed_query_count: 0,
    });
    expect((gate!.metrics as { ndcg_delta: number }).ndcg_delta).toBeGreaterThan(0);
    expect(calls.length).toBeGreaterThan(0);

    const replay = await createGateRun(
      db,
      { llmClient: client, calibrationKappaThreshold: 0.6 },
      { tenantId: TENANT_ID, projectId },
      GATE_REQUEST,
    );
    expect(replay).toMatchObject({ ok: true, created: false, gateRunId: first.gateRunId });
    expect(calls.length).toBeGreaterThan(0);

    const conflict = await createGateRun(
      db,
      { llmClient: client, calibrationKappaThreshold: 0.6 },
      { tenantId: TENANT_ID, projectId },
      { ...GATE_REQUEST, thresholds: { ...GATE_REQUEST.thresholds, max_ndcg_drop: 0.5 } },
    );
    expect(conflict).toMatchObject({ ok: false, status: 409, error: "idempotency_conflict" });
  });

  it("reuses active gold labels by fingerprint before calling the LLM", async () => {
    const round = await createRound(db, TENANT_ID, projectId, {
      name: "Gold seed round",
      queries: [
        {
          query: "iphone16pro",
          items: [
            {
              item_id: "sku_phone_new",
              title: "Better Phone",
              category: "手机",
              price: "7999",
              rank: 1,
            },
          ],
        },
      ],
    });
    const itemRow = round.queries[0]!.items[0]!;
    await db.run(
      `INSERT INTO eval_gold_labels
        (id, tenant_id, project_id, query_id, item_id, grade, fingerprint, symptom_tags, source, version, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        "gold_1",
        TENANT_ID,
        projectId,
        round.queries[0]!.id,
        "sku_phone_new",
        3,
        itemRow.fingerprint,
        "[]",
        "human",
        1,
        true,
        "2026-12-15T00:00:00.000Z",
        "2026-12-15T00:00:00.000Z",
      ],
    );
    const client = makeFakeLlmClient(gradeOf, calls);
    const result = await createGateRun(
      db,
      { llmClient: client, calibrationKappaThreshold: 0.6 },
      { tenantId: TENANT_ID, projectId },
      {
        ...GATE_REQUEST,
        queries: [
          {
            query: "iphone16pro",
            role: "target",
            baseline_items: [
              {
                rank: 1,
                product_id: "sku_case",
                title: "Base Case",
                category: "配件",
                image_url: null,
                price: "29",
                attrs: null,
              },
              {
                rank: 2,
                product_id: "sku_phone_old",
                title: "Base Phone",
                category: "手机",
                image_url: null,
                price: "6999",
                attrs: null,
              },
            ],
            candidate_items: [
              {
                rank: 1,
                product_id: "sku_phone_new",
                title: "Better Phone",
                category: "手机",
                image_url: null,
                price: "7999",
                attrs: null,
              },
              {
                rank: 2,
                product_id: "sku_case",
                title: "Base Case",
                category: "配件",
                image_url: null,
                price: "29",
                attrs: null,
              },
            ],
          },
        ],
      },
    );
    expect(result).toMatchObject({ ok: true, verdict: "pass" });
    expect(calls.some((call) => call.user.includes("Better Phone"))).toBe(false);
    expect(calls.some((call) => call.user.includes("Base Case"))).toBe(true);
  });

  it("creates a review round for hybrid_async and completes the gate when rounds complete", async () => {
    const bus = new DomainEventBus({ db });
    const roundEvents: unknown[] = [];
    const gateEvents: unknown[] = [];
    bus.subscribe("eval.round.completed", (event) => roundEvents.push(event));
    bus.subscribe("eval.gate.completed", (event) => gateEvents.push(event));
    const client = makeFakeLlmClient(gradeOf, calls);
    const created = await createGateRun(
      db,
      { bus, llmClient: client },
      { tenantId: TENANT_ID, projectId },
      { ...GATE_REQUEST, mode: "hybrid_async" },
    );
    expect(created).toMatchObject({ ok: true, created: true, status: "running", verdict: null });
    if (!created.ok) throw new Error("expected ok");
    expect(created.baselineRoundId).toBeTruthy();
    expect(created.candidateRoundId).toBeTruthy();
    const candidate = await getRound(db, TENANT_ID, created.candidateRoundId!);
    expect(candidate?.round.status).toBe("rating");
    expect(candidate?.queries).toHaveLength(2);

    const baseline = await getRound(db, TENANT_ID, created.baselineRoundId!);
    expect(baseline?.round.status).toBe("rating");
    // Blind human judgments for both sides.
    for (const query of baseline!.queries) {
      for (const item of query.items) {
        await submitJudgment(db, {
          tenantId: TENANT_ID,
          roundId: baseline!.round.id,
          itemRowId: item.id,
          grade: item.item_id === "sku_phone_old" ? 3 : item.item_id === "sku_ear" ? 3 : item.item_id === "sku_case" ? 1 : 3,
          reason: "baseline review",
          annotatorId: "rater_1",
        });
      }
    }
    for (const query of candidate!.queries) {
      for (const item of query.items) {
        await submitJudgment(db, {
          tenantId: TENANT_ID,
          roundId: candidate!.round.id,
          itemRowId: item.id,
          grade: item.item_id === "sku_phone_new" ? 3 : item.item_id === "sku_ear" ? 3 : 1,
          reason: "candidate review",
          annotatorId: "rater_1",
        });
      }
    }
    await completeRound(db, { bus }, TENANT_ID, baseline!.round.id);
    expect(roundEvents.length).toBe(0);
    await completeRound(db, { bus }, TENANT_ID, candidate!.round.id);
    expect(roundEvents.length).toBe(0);

    const gate = await getGateRun(db, TENANT_ID, created.gateRunId);
    expect(gate).toMatchObject({ status: "completed", verdict: "pass" });
    expect(gateEvents.length).toBe(1);
    const event = gateEvents[0] as { type: string; payload: { gate_run_id: string; verdict: string } };
    expect(event.type).toBe("eval.gate.completed");
    expect(event.payload).toMatchObject({
      gate_run_id: created.gateRunId,
      verdict: "pass",
    });
  });

  it("subscribes to rules.gate.requested and publishes eval.gate.completed", async () => {
    const bus = new DomainEventBus({ db });
    const received: Array<{ type: string; payload: unknown }> = [];
    bus.subscribe("eval.gate.completed", (event) => received.push(event));
    const client = makeFakeLlmClient(gradeOf, calls);
    registerEvalEventHandlers(bus, { db, llmClient: client, calibrationKappaThreshold: 0.6 });
    const published = await bus.publish({
      type: "rules.gate.requested",
      tenantId: TENANT_ID,
      projectId,
      payload: { project_id: projectId, request: GATE_REQUEST },
    });
    expect(published.handled).toBe(1);
    expect(published.handlerErrors).toBe(0);
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      type: "eval.gate.completed",
      payload: {
        status: "completed",
        mode: "fast_llm",
        verdict: "pass",
        source_ref: { system: "rulepilot", ruleset_id: "rs_main", ruleset_version: "rp-main-v13" },
      },
    });
  });

  it("auto-replays baseline/candidate items via gateReplayResolver when omitted or query_set_id is given", async () => {
    const client = makeFakeLlmClient(gradeOf, calls);
    await db.run(
      `INSERT INTO query_sets (id, tenant_id, project_id, name, slug, kind, version, method, spec_json, description, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, 'manual', NULL, NULL, NULL, '2026-12-15T00:00:00.000Z', '2026-12-15T00:00:00.000Z')`,
      ["qset_gate", TENANT_ID, projectId, "Gate Set", "gate-set", "regression"],
    );
    await db.run(
      `INSERT INTO query_set_items (id, tenant_id, query_set_id, query, query_hash, category, daily_pv, stratum, inclusion_prob, tags_json, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, '[]', '2026-12-15T00:00:00.000Z')`,
      ["qsi_gate_1", TENANT_ID, "qset_gate", "iphone16pro", "h_iphone"],
    );
    const created = await createGateRun(
      db,
      {
        llmClient: client,
        calibrationKappaThreshold: 0.6,
        gateReplayResolver: async (input) =>
          input.queries.map((q) => ({
            query: q.query,
            baseline_items: [
              { rank: 1, product_id: "sku_case", title: "Base Case", category: "配件", image_url: null, price: "29", attrs: null },
              { rank: 2, product_id: "sku_phone_old", title: "Base Phone", category: "手机", image_url: null, price: "6999", attrs: null },
            ],
            candidate_items: [
              { rank: 1, product_id: "sku_phone_new", title: "Better Phone", category: "手机", image_url: null, price: "7999", attrs: null },
              { rank: 2, product_id: "sku_case", title: "Base Case", category: "配件", image_url: null, price: "29", attrs: null },
            ],
          })),
      },
      { tenantId: TENANT_ID, projectId },
      {
        idempotency_key: "gate-replay-qset-1",
        mode: "fast_llm",
        query_set_id: "qset_gate",
        source_ref: { system: "verqua-web", ruleset_id: "rs_main", ruleset_version: "rp-main-v13" },
        thresholds: GATE_REQUEST.thresholds,
      },
    );
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.status).toBe("completed");
    expect(created.verdict).toBe("pass");
  });
});
