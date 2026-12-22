import { beforeEach, describe, expect, it } from "vitest";
import { DomainEventBus, type PlatformDatabase } from "@verqua/platform";
import {
  arbitrateItem,
  completeRound,
  createProject,
  createRound,
  preannotateRound,
  resolveItemVotes,
  selectQcItemIds,
  submitJudgment,
} from "../src/index.js";
import {
  createEvalTestDb,
  makeFakeLlmClient,
  seedEvalTenant,
  TENANT_ID,
} from "./helpers.js";

describe("round lifecycle: blind arbitration, QC sampling and LLM pre-annotation", () => {
  let db: PlatformDatabase;
  let projectId: string;

  beforeEach(async () => {
    db = await createEvalTestDb();
    await seedEvalTenant(db);
    await db.run(
      `INSERT INTO projects
        (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
         field_mapping_json, status, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["proj_rounds_test", TENANT_ID, "rounds-test", "Rounds Project", null, null, null, "{}", "active", true, "2026-12-15T00:00:00.000Z", "2026-12-15T00:00:00.000Z"],
    );
    const project = await createProject(db, {
      tenantId: TENANT_ID,
      projectId: "proj_rounds_test",
    });
    projectId = project.id;
  });

  it("resolves agreed votes, requires arbitration on disagreement, and publishes round completed", async () => {
    const detail = await createRound(db, TENANT_ID, projectId, {
      name: "Arbitration round",
      queries: [
        {
          query: "耳机",
          items: [
            { item_id: "sku_a", title: "蓝牙耳机 A", rank: 1 },
            { item_id: "sku_b", title: "蓝牙耳机 B", rank: 2 },
            { item_id: "sku_c", title: "耳机配件 C", rank: 3 },
          ],
        },
      ],
    });
    const roundId = detail.round.id;
    const itemA = detail.queries[0]!.items[0]!;
    const itemB = detail.queries[0]!.items[1]!;
    const itemC = detail.queries[0]!.items[2]!;
    await submitJudgment(db, {
      tenantId: TENANT_ID,
      roundId,
      itemRowId: itemC.id,
      grade: 0,
      reason: "配件不相关",
      annotatorId: "r1",
    });

    await submitJudgment(db, {
      tenantId: TENANT_ID,
      roundId,
      itemRowId: itemA.id,
      grade: 3,
      annotatorId: "r1",
    });
    await submitJudgment(db, {
      tenantId: TENANT_ID,
      roundId,
      itemRowId: itemA.id,
      grade: 3,
      annotatorId: "r2",
    });
    expect(await resolveItemVotes(db, roundId, itemA.id)).toMatchObject({
      status: "agreed",
      grade: 3,
    });

    await submitJudgment(db, {
      tenantId: TENANT_ID,
      roundId,
      itemRowId: itemB.id,
      grade: 0,
      reason: "不相关",
      annotatorId: "r1",
    });
    await submitJudgment(db, {
      tenantId: TENANT_ID,
      roundId,
      itemRowId: itemB.id,
      grade: 2,
      annotatorId: "r2",
    });
    expect(await resolveItemVotes(db, roundId, itemB.id)).toMatchObject({
      status: "needs_arbitration",
      grade: null,
    });

    const ruling = await arbitrateItem(db, {
      tenantId: TENANT_ID,
      roundId,
      itemRowId: itemB.id,
      arbitratorId: "arb_1",
      grade: 1,
      reason: "仲裁判定低相关",
    });
    expect(ruling.source).toBe("arbitration");
    expect(await resolveItemVotes(db, roundId, itemB.id)).toMatchObject({
      status: "arbitrated",
      grade: 1,
    });

    const bus = new DomainEventBus({ db });
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    bus.subscribe("eval.round.completed", (event) => events.push(event));
    const completed = await completeRound(db, { bus }, TENANT_ID, roundId);
    expect(completed.round.status).toBe("done");
    expect(completed.event?.skipped).toBe(false);
    expect(events).toHaveLength(1);
    expect(events[0]!.payload).toMatchObject({
      round_id: roundId,
      project_id: projectId,
      low_score_max_score: 1.5,
      low_score_query_count: 1,
    });

    const gold = await db.all<{ item_id: string; grade: number; source: string }>(
      `SELECT item_id, grade, source FROM eval_gold_labels WHERE project_id = ? AND active = ? ORDER BY item_id`,
      [projectId, true],
    );
    expect(gold).toEqual([
      { item_id: "sku_a", grade: 3, source: "human" },
      { item_id: "sku_b", grade: 1, source: "arbitration" },
      { item_id: "sku_c", grade: 0, source: "human" },
    ]);
  });

  it("samples QC items deterministically by qc_ratio", () => {
    const ids = Array.from({ length: 50 }, (_, index) => `item_${index}`);
    expect(selectQcItemIds(ids, 0)).toEqual([]);
    expect(selectQcItemIds(ids, 1)).toEqual(ids);
    const half = selectQcItemIds(ids, 0.5);
    expect(half.length).toBeGreaterThan(0);
    expect(half.length).toBeLessThan(ids.length);
    expect(selectQcItemIds(ids, 0.5)).toEqual(half);
  });

  it("preannotates round items with an LlmClient and skips existing LLM votes", async () => {
    const detail = await createRound(db, TENANT_ID, projectId, {
      name: "LLM pre-annotation round",
      queries: [
        {
          query: "手机",
          items: [{ item_id: "sku_1", title: "智能手机", rank: 1 }],
        },
      ],
    });
    const calls: Array<{ system: string; user: string }> = [];
    const client = makeFakeLlmClient(
      () => ({ grade: 2, reason: "一般相关", confidence: 0.9, symptom_tags: [] }),
      calls,
    );
    const first = await preannotateRound(db, {
      tenantId: TENANT_ID,
      roundId: detail.round.id,
      llmClient: client,
    });
    expect(first.annotated).toBe(1);
    expect(first.judgments[0]).toMatchObject({ source: "llm", grade: 2 });
    const second = await preannotateRound(db, {
      tenantId: TENANT_ID,
      roundId: detail.round.id,
      llmClient: client,
    });
    expect(second.annotated).toBe(0);
    expect(calls).toHaveLength(1);
  });
});
