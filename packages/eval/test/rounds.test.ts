import { beforeEach, describe, expect, it } from "vitest";
import { DomainEventBus, type PlatformDatabase } from "@verqua/platform";
import {
  arbitrateItem,
  completeRound,
  createProject,
  createRound,
  getRound,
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

  it("supports single-target execution_target, records snapshots/traces without changing fingerprint, and handles legacy rounds", async () => {
    const adapterSearchCalls: string[] = [];
    const fakeAdapterResolver = {
      resolve: async () => ({
        connector: { id: "conn_1", name: "Demo Search", type: "demo" },
        adapter: {
          search: async (req: { query: string }) => {
            adapterSearchCalls.push(req.query);
            return {
              total: 1,
              took_ms: 5,
              items: [
                {
                  item_id: "sku_1",
                  title: "降噪耳机 Pro",
                  category: "耳机",
                  price: 299,
                  rank: 1,
                  attributes: { brand: "Verqua" },
                },
              ],
            };
          },
        },
      }),
    };
    const fakeLiveResolver = async () => ({
      pipeline: {
        profile_id: "rpp_live",
        profile: "main-search",
        name: "主搜管线",
        version: "pl-live-v1",
        is_system_preset: false,
      },
      ruleset: {
        ruleset_id: "rs_live",
        name: "主搜规则集",
        version: "rp-live-v2",
      },
    });
    const fakeReplay = async ({ queries }: { queries: Array<{ query: string }> }) =>
      queries.map((q) => ({
        query: q.query,
        effective_query: `${q.query} 无线`,
        expanded_queries: ["主动降噪耳机"],
        matched_rules: [
          {
            rule_id: "rul_syn",
            type: "synonym",
            match_mode: "contains",
            match_pattern: "耳机",
            scope: "query" as const,
            ruleset_id: "rs_cand",
            ruleset_version: "rp-cand-v3",
            ruleset_name: "候选规则集",
          },
        ],
        resolved_pipeline: {
          profile_id: "rpp_cand",
          profile: "ltr-rank",
          name: "LTR 精排管线",
          version: "pl-ltr-v1",
          source: "override" as const,
        },
        resolved_ruleset: {
          ruleset_id: "rs_cand",
          name: "候选规则集",
          version: "rp-cand-v3",
          source: "override" as const,
        },
        items: [
          {
            item_id: "sku_1",
            title: "降噪耳机 Pro",
            category: "耳机",
            price: 299,
            rank: 1,
            score: 0.92,
            attrs: { brand: "Verqua" },
            matched_rules: [
              {
                rule_id: "rul_boost",
                type: "boost",
                match_mode: "contains",
                match_pattern: "耳机",
                scope: "item" as const,
                ruleset_id: "rs_cand",
                ruleset_version: "rp-cand-v3",
                ruleset_name: "候选规则集",
              },
            ],
          },
        ],
      }));

    // 1. Default connector round captures live snapshot & clean baseline fingerprint.
    const defaultRound = await createRound(
      db,
      TENANT_ID,
      projectId,
      {
        name: "Default live round",
        source_mode: "connector",
        env: "primary",
        top_k: 5,
        queries: [{ query: "降噪耳机" }],
      },
      {
        adapterResolver: fakeAdapterResolver as never,
        liveTargetResolver: fakeLiveResolver,
      },
    );
    expect(defaultRound.execution_snapshot).toMatchObject({
      source_mode: "connector",
      connector_name: "Demo Search",
      env: "primary",
      top_k: 5,
      eval_mode: "single_target",
      pipeline: { profile: "main-search", version: "pl-live-v1", source: "live_active" },
      ruleset: { ruleset_id: "rs_live", version: "rp-live-v2", source: "live_active" },
    });
    const baselineFingerprint = defaultRound.queries[0]!.items[0]!.fingerprint;
    adapterSearchCalls.length = 0;

    // 2. Single-target execution_target skips baseline search and creates only 1 round.
    const singleRound = await createRound(
      db,
      TENANT_ID,
      projectId,
      {
        name: "Single target override round",
        source_mode: "connector",
        env: "staging",
        top_k: 10,
        execution_target: {
          type: "combined",
          ruleset_id: "rs_cand",
          ruleset_version: "rp-cand-v3",
          pipeline: { profile: "ltr-rank", version: "pl-ltr-v1" },
        },
        queries: [{ query: "降噪耳机" }],
      },
      {
        adapterResolver: fakeAdapterResolver as never,
        comparisonReplay: fakeReplay,
        liveTargetResolver: fakeLiveResolver,
      },
    );
    expect(adapterSearchCalls).toHaveLength(0);
    expect(singleRound.comparison).toBeUndefined();
    const fetchedSingle = await getRound(db, TENANT_ID, singleRound.round.id);
    expect(fetchedSingle?.execution_snapshot).toMatchObject({
      source_mode: "connector",
      eval_mode: "single_target",
      env: "staging",
      top_k: 10,
      pipeline: { profile: "ltr-rank", version: "pl-ltr-v1", source: "override" },
      ruleset: { ruleset_id: "rs_cand", version: "rp-cand-v3", source: "override" },
    });
    const tracedItem = fetchedSingle!.queries[0]!.items[0]!;
    expect(tracedItem.fingerprint).toBe(baselineFingerprint);
    expect(JSON.parse(tracedItem.attrs!)).toMatchObject({
      brand: "Verqua",
      _eval_trace: {
        score: 0.92,
        matched_rules: [{ rule_id: "rul_boost", type: "boost" }],
      },
    });
    expect(fetchedSingle!.matched_rules_summary).toHaveLength(2);
    const queryId = fetchedSingle!.queries[0]!.id;
    expect(fetchedSingle!.query_traces?.[queryId]).toMatchObject({
      effective_query: "降噪耳机 无线",
      expanded_queries: ["主动降噪耳机"],
    });

    // 3. Reject mutually exclusive execution_target + comparison_target.
    await expect(
      createRound(
        db,
        TENANT_ID,
        projectId,
        {
          name: "Invalid mutual exclusive",
          source_mode: "connector",
          execution_target: { type: "ruleset", ruleset_version: "rp-cand-v3" },
          comparison_target: { type: "ruleset", ruleset_version: "rp-cand-v3" },
          queries: [{ query: "降噪耳机" }],
        },
        {
          adapterResolver: fakeAdapterResolver as never,
          comparisonReplay: fakeReplay,
        },
      ),
    ).rejects.toThrow("mutually exclusive");

    // 4. Legacy round without execution_snapshot degrades to null.
    await db.run(
      `INSERT INTO eval_rounds
        (id, tenant_id, project_id, name, status, mode, source_mode, connector_id, config, created_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["evr_legacy", TENANT_ID, projectId, "Legacy", "done", "human", "manual", null, "{}", "2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z"],
    );
    const legacy = await getRound(db, TENANT_ID, "evr_legacy");
    expect(legacy?.execution_snapshot).toBeNull();
    expect(legacy?.query_traces).toEqual({});
    expect(legacy?.matched_rules_summary).toEqual([]);
  });
});
