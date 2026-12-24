import { beforeEach, describe, expect, it } from "vitest";
import {
  buildSandboxQueryDiff,
  createRulesRoutes,
  RulesService,
  summarizeSandboxQueries,
  type SandboxBatchResolver,
  type SandboxQueryDiff,
} from "../src/index.js";
import { PROJECT_ID, TENANT_ID, TEST_SESSION_SECRET, sessionToken, setupRulesDb } from "./helpers.js";

const token = sessionToken();

function headers() {
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

function item(
  item_id: string,
  rank: number,
  score: number,
  title = item_id,
): Record<string, unknown> {
  return {
    item_id,
    title,
    score,
    rank,
    category: "数码",
    brand: "品牌",
    shop_id: "shop",
    price: 100,
    image_url: "",
    attributes: {},
    raw: {},
  };
}

describe("sandbox structured diff helpers", () => {
  it("classifies movements, rank/score deltas and summary counts", () => {
    const diff = buildSandboxQueryDiff({
      index: 0,
      query: "耳机",
      beforeItems: [item("a", 1, 1), item("b", 2, 0.5), item("c", 3, 0.2)] as never,
      result: {
        items: [item("b", 1, 0.9), item("a", 2, 1), item("d", 3, 0.4)],
        effective_query: "耳机",
        expanded_queries: [],
        policy_blocked: false,
        blocked_item_ids: ["c"],
        warnings: [],
      } as never,
    });
    const byId = new Map(diff.items.map((entry) => [entry.item_id, entry]));
    expect(byId.get("b")).toMatchObject({
      movement: "up",
      before_rank: 2,
      after_rank: 1,
      rank_delta: 1,
      score_delta: 0.4,
    });
    expect(byId.get("a")).toMatchObject({ movement: "down", rank_delta: -1 });
    expect(byId.get("d")).toMatchObject({ movement: "new", before_rank: null, after_rank: 3 });
    expect(byId.get("c")).toMatchObject({ movement: "blocked", after_rank: null });
    expect(diff.counts).toEqual({ up: 1, down: 1, new: 1, dropped: 0, blocked: 1 });
    expect(diff.outcome).toBe("regressed");
    expect(diff.has_conflict).toBe(false);
  });

  it("applies outcome rules for rewrite, unchanged and suspected regression", () => {
    const improved = buildSandboxQueryDiff({
      index: 0,
      query: "耳机",
      beforeItems: [item("a", 1, 1)] as never,
      result: {
        items: [item("a", 1, 1)],
        effective_query: "降噪耳机",
        expanded_queries: ["降噪耳机"],
        policy_blocked: false,
        blocked_item_ids: [],
        warnings: [],
      } as never,
    });
    expect(improved.outcome).toBe("improved");
    expect(improved.coverage).toMatchObject({ rewritten: true, expanded: true });

    const unchanged = buildSandboxQueryDiff({
      index: 1,
      query: "耳机",
      beforeItems: [item("a", 1, 1)] as never,
      result: {
        items: [item("a", 1, 1)],
        effective_query: "耳机",
        expanded_queries: [],
        policy_blocked: false,
        blocked_item_ids: [],
        warnings: [],
      } as never,
    });
    expect(unchanged.outcome).toBe("unchanged");

    const regressed = buildSandboxQueryDiff({
      index: 2,
      query: "耳机",
      beforeItems: [item("a", 1, 1), item("b", 2, 0.5)] as never,
      result: {
        items: [item("b", 1, 0.5), item("a", 2, 1)],
        effective_query: "耳机",
        expanded_queries: [],
        policy_blocked: false,
        blocked_item_ids: [],
        warnings: [],
      } as never,
    });
    // One up and one down is a reorder, not a pure regression.
    expect(regressed.outcome).toBe("improved");

    const dropped = buildSandboxQueryDiff({
      index: 3,
      query: "耳机",
      beforeItems: [item("a", 1, 1), item("b", 2, 0.5)] as never,
      result: {
        items: [item("a", 1, 1)],
        effective_query: "耳机",
        expanded_queries: [],
        policy_blocked: false,
        blocked_item_ids: [],
        warnings: [],
      } as never,
    });
    expect(dropped.outcome).toBe("regressed");
    expect(dropped.counts.dropped).toBe(1);
  });

  it("flags relevant static conflicts and risk warnings but ignores informational warnings", () => {
    const conflicts = {
      blocking: [],
      warnings: [
        {
          severity: "warning",
          code: "rule_expiring_soon",
          rule_ids: ["rul-1"],
          match: { mode: "contains", pattern: "耳机" },
          detail: {},
        },
        {
          severity: "warning",
          code: "boost_bury_stacking",
          rule_ids: ["other"],
          match: { mode: "any", pattern: "" },
          detail: {},
        },
      ],
      conflicts: [],
    };
    const relevant = buildSandboxQueryDiff({
      index: 0,
      query: "降噪耳机",
      beforeItems: [] as never,
      result: {
        items: [],
        effective_query: "降噪耳机",
        expanded_queries: [],
        policy_blocked: false,
        blocked_item_ids: [],
        warnings: [{ code: "fallback_secondary_recall" }],
      } as never,
      conflicts: conflicts as never,
      appliedRules: [
        {
          rule_id: "rul-1",
          type: "reward",
          match: { mode: "contains", pattern: "耳机" },
          priority: 1,
          group_name: null,
        },
      ],
    });
    expect(relevant.has_conflict).toBe(true);
    expect(relevant.conflict_codes).toEqual(
      expect.arrayContaining(["rule_expiring_soon", "boost_bury_stacking"]),
    );
    expect(relevant.conflict_codes).not.toContain("fallback_secondary_recall");

    const infoWarning = buildSandboxQueryDiff({
      index: 1,
      query: "完全无关",
      beforeItems: [] as never,
      result: {
        items: [],
        effective_query: "完全无关",
        expanded_queries: [],
        policy_blocked: false,
        blocked_item_ids: [],
        warnings: [
          { code: "fallback_secondary_recall" },
          { code: "STAGE_FAILED_OPEN" },
        ],
      } as never,
      conflicts: { blocking: [], warnings: [], conflicts: [] } as never,
    });
    expect(infoWarning.has_conflict).toBe(true);
    expect(infoWarning.conflict_codes).toEqual(["STAGE_FAILED_OPEN"]);
  });

  it("summarizes outcomes, coverage and side-effect totals", () => {
    const diffs: SandboxQueryDiff[] = [
      buildSandboxQueryDiff({
        index: 0,
        query: "a",
        beforeItems: [item("x", 2, 1)] as never,
        result: {
          items: [item("x", 1, 2)],
          effective_query: "a",
          expanded_queries: [],
          policy_blocked: false,
          blocked_item_ids: [],
          warnings: [],
        } as never,
        appliedRules: [
          {
            rule_id: "r1",
            type: "boost",
            match: { mode: "contains", pattern: "a" },
            priority: 1,
            group_name: null,
          },
        ],
      }),
      buildSandboxQueryDiff({
        index: 1,
        query: "b",
        beforeItems: [item("y", 1, 1)] as never,
        result: {
          items: [item("y", 1, 1)],
          effective_query: "b",
          expanded_queries: [],
          policy_blocked: false,
          blocked_item_ids: [],
          warnings: [],
        } as never,
      }),
    ];
    const summary = summarizeSandboxQueries(diffs);
    expect(summary).toMatchObject({
      total: 2,
      improved: 1,
      unchanged: 1,
      regressed: 0,
      conflict_queries: 0,
      coverage: { changed_queries: 1, rewritten_queries: 0, matched_queries: 1 },
      totals: { up: 1, down: 0, new: 0, dropped: 0, blocked: 0 },
    });
  });
});

describe("POST /sandbox/batch-preview", () => {
  let db: Awaited<ReturnType<typeof setupRulesDb>>;
  let service: RulesService;
  let resolver: SandboxBatchResolver;
  let app: ReturnType<typeof createRulesRoutes>;
  let rulesetId: string;

  beforeEach(async () => {
    db = await setupRulesDb();
    service = new RulesService({ db });
    const ruleset = await service.createRuleset(TENANT_ID, { slug: "main", name: "主规则集" });
    rulesetId = ruleset.id;
    await service.addRule(TENANT_ID, ruleset.id, {
      type: "rewrite",
      match: { mode: "contains", pattern: "耳机" },
      priority: 100,
      payload: { target_query: "降噪耳机" },
      group_name: "音频组",
    });
    resolver = {
      async resolveCluster({ clusterId, limit }) {
        if (clusterId === "clu_missing") return null;
        return {
          projectId: clusterId === "clu_other" ? "proj_other" : PROJECT_ID,
          title: "耳机问题簇",
          queries: [{ query: "耳机" }, { query: "蓝牙耳机" }, { query: "完全无关" }].slice(0, limit),
        };
      },
      async resolveQuerySet({ querySetId, limit }) {
        if (querySetId === "qset_missing") return null;
        return {
          projectId: PROJECT_ID,
          name: "回归词集",
          slug: "regression",
          version: 2,
          queries: [{ query: "耳机" }, { query: "降噪耳机" }, { query: "蓝牙耳机" }].slice(0, limit),
        };
      },
    };
    app = createRulesRoutes({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      service,
      sandboxBatchResolver: resolver,
    });
  });

  it("replays cluster queries with structured diffs and provenance", async () => {
    const res = await app.request("/sandbox/batch-preview", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        project_id: PROJECT_ID,
        cluster_id: "clu_1",
        ruleset_id: rulesetId,
        top_k: 5,
        limit: 3,
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      source: { type: string; id: string; title: string; query_count: number; requested_limit: number; project_id: string };
      pipeline: { pipeline_id: string; pipeline_version: string };
      applied_rulesets: Array<{ ruleset_id: string; ruleset_version: string }>;
      summary: { total: number } & Record<string, unknown>;
      queries: SandboxQueryDiff[];
    };
    expect(body.source).toMatchObject({
      type: "cluster",
      id: "clu_1",
      title: "耳机问题簇",
      query_count: 3,
      requested_limit: 3,
      project_id: PROJECT_ID,
    });
    expect(body.pipeline.pipeline_id).toBeTruthy();
    expect(body.applied_rulesets[0]?.ruleset_id).toBe(rulesetId);
    expect(body.summary.total).toBe(3);
    expect(body.queries).toHaveLength(3);
    expect(body.queries[0]!.query).toBe("耳机");
    expect(body.queries[0]!.effective_query).toBe("降噪耳机");
    expect(body.queries[0]!.outcome).not.toBe("unchanged");
    expect(body.queries[0]!.applied_rules.length).toBeGreaterThan(0);
    expect(body.queries[0]!.applied_rules[0]).toMatchObject({
      type: "rewrite",
      group_name: "音频组",
      ruleset_id: rulesetId,
      ruleset_slug: "main",
      ruleset_version: "draft:main",
    });
    expect(body.queries[0]!.items.some((entry) => entry.after_rank !== null)).toBe(true);
    expect(body.queries[0]!.items.every((entry) => typeof entry.movement === "string")).toBe(true);
    expect(body.queries[2]!.outcome).toBe("unchanged");
  });

  it("replays query-set items with limit/top_k and matches single preview", async () => {
    const batchRes = await app.request("/sandbox/batch-preview", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        project_id: PROJECT_ID,
        query_set_id: "qset_1",
        ruleset_id: rulesetId,
        limit: 2,
        top_k: 4,
      }),
    });
    expect(batchRes.status).toBe(200);
    const batch = (await batchRes.json()) as {
      source: { type: string; name: string; slug: string; version: number; query_count: number };
      queries: SandboxQueryDiff[];
    };
    expect(batch.source).toMatchObject({
      type: "query_set",
      name: "回归词集",
      slug: "regression",
      version: 2,
      query_count: 2,
    });
    expect(batch.queries.map((entry) => entry.query)).toEqual(["耳机", "降噪耳机"]);

    const singleRes = await app.request("/sandbox/preview", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        project_id: PROJECT_ID,
        query: "耳机",
        ruleset_id: rulesetId,
        top_k: 4,
      }),
    });
    expect(singleRes.status).toBe(200);
    const single = (await singleRes.json()) as {
      result: { effective_query: string; items: Array<{ item_id: string; rank: number; score: number }> };
      applied_rule_ids: string[];
      applied_rules: Array<Record<string, unknown>>;
    };
    expect(single.result.effective_query).toBe(batch.queries[0]!.effective_query);
    expect(single.result.items.slice(0, 4).map((i) => [i.item_id, i.rank])).toEqual(
      batch.queries[0]!.items
        .filter((i) => i.after_rank !== null)
        .slice(0, 4)
        .map((i) => [i.item_id, i.after_rank]),
    );
    expect(single.applied_rules[0]).toMatchObject({
      rule_id: expect.any(String),
      type: "rewrite",
      ruleset_version: "draft:main",
    });
  });

  it("validates sources, limits, project isolation and empty results", async () => {
    const base = { project_id: PROJECT_ID, ruleset_id: rulesetId };
    const post = (body: unknown) =>
      app.request("/sandbox/batch-preview", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify(body),
      });

    expect((await post({ ...base })).status).toBe(422);
    expect((await post({ ...base, cluster_id: "clu_1", query_set_id: "qset_1" })).status).toBe(422);
    expect((await post({ ...base, cluster_id: "clu_1", limit: 0 })).status).toBe(422);
    expect((await post({ ...base, cluster_id: "clu_1", limit: 26 })).status).toBe(422);
    const missing = await post({ ...base, cluster_id: "clu_missing" });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: "sandbox_source_not_found" });
    const cross = await post({ ...base, cluster_id: "clu_other" });
    expect(cross.status).toBe(400);
    expect(await cross.json()).toMatchObject({ error: "cross_project_operation_forbidden" });
    expect((await post({ ...base, query_set_id: "qset_missing" })).status).toBe(404);
    const crossExplicit = await post({
      ...base,
      project_id: "proj_other",
      cluster_id: "clu_1",
    });
    expect(crossExplicit.status).toBe(400);
  });

  it("returns 422 queries_empty when the source has no queries", async () => {
    const emptyResolver: SandboxBatchResolver = {
      async resolveCluster() {
        return { projectId: PROJECT_ID, title: "空簇", queries: [] };
      },
      async resolveQuerySet() {
        return null;
      },
    };
    const emptyApp = createRulesRoutes({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      service,
      sandboxBatchResolver: emptyResolver,
    });
    const res = await emptyApp.request("/sandbox/batch-preview", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ project_id: PROJECT_ID, cluster_id: "clu_empty", ruleset_id: rulesetId }),
    });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: "queries_empty" });
  });
});
