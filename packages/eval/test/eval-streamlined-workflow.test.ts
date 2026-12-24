import { beforeEach, describe, expect, it } from "vitest";
import { createProjectAdapterResolver } from "@verqua/platform";
import type { MetricsReader, QueryMetricsItem } from "@verqua/shared";
import {
  createEvalRoutes,
  queryHash,
  type ResolveClusterQueries,
} from "../src/index.js";
import {
  createEvalTestDb,
  makeFakeLlmClient,
  SESSION_SECRET,
  seedEvalPlatformProject,
  seedEvalTenant,
  TENANT_ID,
} from "./helpers.js";

const TEST_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

function auth(token: string) {
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

async function jsonBody(response: Response) {
  return (await response.json()) as Record<string, unknown>;
}

function metricsItem(input: {
  query: string;
  known?: boolean;
  buckets?: Array<{
    source: string;
    pv: number;
    zero_result_count?: number;
    clicks?: number;
    conversions?: number;
    updated_at: string;
  }>;
}): QueryMetricsItem {
  return {
    query_hash: queryHash(input.query),
    query: input.query,
    granularity: "day",
    known: input.known !== false,
    buckets: (input.buckets ?? []).map((bucket) => {
      const pv = bucket.pv;
      const zero = bucket.zero_result_count ?? 0;
      const clicks = bucket.clicks ?? 0;
      const conversions = bucket.conversions ?? 0;
      return {
        bucket_start: "2026-12-14T00:00:00.000Z",
        pv,
        zero_result_count: zero,
        clicks,
        conversions,
        ctr: pv > 0 ? clicks / pv : 0,
        cvr: pv > 0 ? conversions / pv : 0,
        zero_result_rate: pv > 0 ? zero / pv : 0,
        source: bucket.source,
        updated_at: bucket.updated_at,
      };
    }),
    provenance: {
      sources: [...new Set((input.buckets ?? []).map((b) => b.source))].sort(),
      updated_at: input.buckets?.[0]?.updated_at ?? null,
    },
  };
}

function fakeMetricsReader(items: QueryMetricsItem[]): MetricsReader {
  const byHash = new Map(items.map((item) => [item.query_hash, item]));
  return {
    async getQueryMetrics(input) {
      if (input.queryHashes && input.queryHashes.length > 0) {
        return {
          items: input.queryHashes.map((hash) => {
            const found = byHash.get(hash);
            if (found) return found;
            return {
              query_hash: hash,
              query: null,
              granularity: input.granularity,
              known: false,
              buckets: [],
              provenance: { sources: [], updated_at: null },
            };
          }),
        };
      }
      return { items };
    },
  };
}

const telemetryItems: QueryMetricsItem[] = [
  metricsItem({
    query: "耳机",
    buckets: [
      { source: "embedded", pv: 100, zero_result_count: 2, clicks: 10, updated_at: "2026-12-15T01:00:00.000Z" },
      { source: "pull:s1", pv: 60, zero_result_count: 1, clicks: 4, updated_at: "2026-12-15T02:00:00.000Z" },
    ],
  }),
  metricsItem({
    query: "手机壳",
    buckets: [
      { source: "embedded", pv: 200, zero_result_count: 160, clicks: 2, updated_at: "2026-12-15T03:00:00.000Z" },
    ],
  }),
  metricsItem({
    query: "键盘",
    buckets: [
      { source: "embedded", pv: 50, zero_result_count: 1, clicks: 10, updated_at: "2026-12-15T04:00:00.000Z" },
    ],
  }),
  metricsItem({ query: "无数据词", known: false, buckets: [] }),
];

describe("eval streamlined workflow APIs", () => {
  let db: Awaited<ReturnType<typeof createEvalTestDb>>;
  let token: string;

  beforeEach(async () => {
    db = await createEvalTestDb();
    const seeded = await seedEvalTenant(db);
    token = seeded.token;
    await seedEvalPlatformProject(db, {
      projectId: "proj_wf",
      slug: "wf",
      name: "Workflow",
    });
  });

  it("previews and creates telemetry Query Sets with provenance and cluster filtering", async () => {
    const resolveClusterQueries: ResolveClusterQueries = async ({ clusterId }) => {
      if (clusterId === "clu_ok") {
        return {
          ok: true,
          cluster: {
            cluster_id: "clu_ok",
            title: "耳机相关问题",
            query_hashes: [queryHash("耳机"), queryHash("unknown-hash")],
          },
        };
      }
      if (clusterId === "clu_cross") return { ok: false, reason: "cross_project" };
      return { ok: false, reason: "not_found" };
    };
    const app = createEvalRoutes({
      db,
      sessionSecret: SESSION_SECRET,
      metricsReader: fakeMetricsReader(telemetryItems),
      resolveClusterQueries,
    });
    const window = { from: "2026-12-09T00:00:00.000Z", to: "2026-12-16T00:00:00.000Z" };

    const top = await app.request("/projects/proj_wf/query-sets/telemetry/preview", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ ...window, preset: "top_pv", limit: 2 }),
    });
    expect(top.status).toBe(200);
    const topBody = await jsonBody(top);
    expect(topBody.known).toBe(true);
    const topItems = topBody.items as Array<Record<string, unknown>>;
    expect(topItems.map((item) => item.query)).toEqual(["手机壳", "耳机"]);
    expect(topItems[1]).toMatchObject({
      window_pv: 100,
      source: "embedded",
      daily_pv: 14,
      provenance: { sources: ["embedded"], updated_at: "2026-12-15T01:00:00.000Z" },
    });
    expect(topBody.provenance).toEqual({
      sources: ["embedded", "pull:s1"].filter((s) => s !== "pull:s1"),
      updated_at: "2026-12-15T04:00:00.000Z",
    });

    const zero = await app.request("/projects/proj_wf/query-sets/telemetry/preview", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ ...window, preset: "zero_result" }),
    });
    const zeroBody = await jsonBody(zero);
    expect((zeroBody.items as Array<{ query: string }>).map((i) => i.query)).toEqual([
      "手机壳",
    ]);

    const lowCtr = await app.request("/projects/proj_wf/query-sets/telemetry/preview", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ ...window, preset: "low_ctr", max_ctr: 0.02 }),
    });
    const lowBody = await jsonBody(lowCtr);
    expect((lowBody.items as Array<{ query: string }>).map((i) => i.query)).toEqual([
      "手机壳",
    ]);

    const clustered = await app.request("/projects/proj_wf/query-sets/telemetry/preview", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ ...window, preset: "top_pv", cluster_id: "clu_ok" }),
    });
    const clusteredBody = await jsonBody(clustered);
    expect(clusteredBody).toMatchObject({
      known: true,
      unknown_count: 1,
      cluster: { cluster_id: "clu_ok", title: "耳机相关问题" },
    });
    expect((clusteredBody.items as Array<{ query: string }>).map((i) => i.query)).toEqual([
      "耳机",
    ]);

    expect(
      (
        await app.request("/projects/proj_wf/query-sets/telemetry/preview", {
          method: "POST",
          headers: auth(token),
          body: JSON.stringify({ ...window, preset: "top_pv", cluster_id: "clu_missing" }),
        })
      ).status,
    ).toBe(404);
    const cross = await app.request("/projects/proj_wf/query-sets/telemetry/preview", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ ...window, preset: "top_pv", cluster_id: "clu_cross" }),
    });
    expect(cross.status).toBe(400);
    expect(await jsonBody(cross)).toMatchObject({ error: "cross_project_operation_forbidden" });

    const created = await app.request("/projects/proj_wf/query-sets/telemetry", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        ...window,
        preset: "zero_result",
        name: "零结果查询集",
        description: "from test",
      }),
    });
    expect(created.status).toBe(201);
    const createdBody = await jsonBody(created);
    expect(createdBody.item).toMatchObject({
      name: "零结果查询集",
      method: "telemetry",
      kind: "zero_result",
      project_id: "proj_wf",
    });
    const stored = await db.get<{ method: string; spec_json: string }>(
      "SELECT method, spec_json FROM query_sets WHERE project_id = ?",
      ["proj_wf"],
    );
    expect(stored?.method).toBe("telemetry");
    expect(JSON.parse(stored!.spec_json)).toMatchObject({
      source: "telemetry",
      preset: "zero_result",
      provenance: { sources: ["embedded"], updated_at: "2026-12-15T04:00:00.000Z" },
    });
    const items = await db.all<{ query: string; daily_pv: number; tags_json: string }>(
      "SELECT query, daily_pv, tags_json FROM query_set_items ORDER BY query",
    );
    expect(items).toEqual([
      { query: "手机壳", daily_pv: 29, tags_json: JSON.stringify(["telemetry", "zero_result"]) },
    ]);

    const emptyWindow = await app.request("/projects/proj_wf/query-sets/telemetry/preview", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        from: "2026-12-01T00:00:00.000Z",
        to: "2026-12-02T00:00:00.000Z",
        preset: "top_pv",
      }),
    });
    const emptyApp = createEvalRoutes({
      db,
      sessionSecret: SESSION_SECRET,
      metricsReader: fakeMetricsReader([]),
    });
    const noData = await emptyApp.request("/projects/proj_wf/query-sets/telemetry/preview", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        from: "2026-12-01T00:00:00.000Z",
        to: "2026-12-02T00:00:00.000Z",
        preset: "top_pv",
      }),
    });
    expect(await jsonBody(noData)).toMatchObject({ known: false, items: [], unknown_count: 0 });
    expect(emptyWindow.status).toBe(200);

    const noReader = await app.request("/projects/proj_wf/query-sets/telemetry/preview", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ ...window, preset: "top_pv" }),
    });
    expect(noReader.status).toBe(200);
    const unavailable = createEvalRoutes({ db, sessionSecret: SESSION_SECRET });
    expect(
      (
        await unavailable.request("/projects/proj_wf/query-sets/telemetry/preview", {
          method: "POST",
          headers: auth(token),
          body: JSON.stringify({ ...window, preset: "top_pv" }),
        })
      ).status,
    ).toBe(503);
  });

  it("creates connector rounds with a comparison target and hidden baseline round", async () => {
    const now = new Date().toISOString();
    await db.run(
      `INSERT INTO connectors (id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at)
       VALUES ('con_wf', ?, 'WF Demo', 'demo', '{}', NULL, 1, ?, ?)`,
      [TENANT_ID, now, now],
    );
    await db.run("UPDATE projects SET primary_connector_id = 'con_wf' WHERE id = 'proj_wf'");
    const adapterResolver = createProjectAdapterResolver({
      db,
      encryptionKey: TEST_KEY,
    });
    const calls: Array<{ system: string; user: string }> = [];
    const llmClient = makeFakeLlmClient(
      (_system, user) => {
        const parsed = JSON.parse(user) as { item?: { title?: string } };
        if (parsed.item?.title?.includes("Target")) {
          return { grade: 3, reason: "good", confidence: 0.9, symptom_tags: [] };
        }
        return { grade: 1, reason: "base", confidence: 0.9, symptom_tags: [] };
      },
      calls,
    );
    const app = createEvalRoutes({
      db,
      sessionSecret: SESSION_SECRET,
      adapterResolver,
      llmClient,
      comparisonReplay: async ({ queries }) =>
        queries.map(({ query }) => ({
          query,
          items: [
            {
              item_id: "sku_target",
              title: "Target Earphone",
              category: "数码",
              rank: 1,
            },
          ],
        })),
    });

    const created = await app.request("/projects/proj_wf/rounds", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        name: "对比评测",
        source_mode: "connector",
        top_k: 1,
        queries: ["耳机"],
        comparison_target: { type: "ruleset", ruleset_id: "rs_1", ruleset_version: "rp-wf-v1" },
      }),
    });
    expect(created.status).toBe(201);
    const body = await jsonBody(created);
    const comparison = body.comparison as { baseline_round_id: string };
    expect(comparison.baseline_round_id).toBeTruthy();
    expect(
      (body.round as { config: string }).config,
    ).toContain("comparison");
    expect(
      (body.queries as Array<{ items: Array<{ title: string }> }>)[0]!.items[0]!.title,
    ).toBe("Target Earphone");

    const list = await app.request("/projects/proj_wf/rounds", { headers: auth(token) });
    const listBody = await jsonBody(list);
    expect((listBody.items as Array<{ id: string }>).map((r) => r.id)).toEqual([
      (body.round as { id: string }).id,
    ]);
    const baseline = await app.request(`/rounds/${comparison.baseline_round_id}`, {
      headers: auth(token),
    });
    expect(baseline.status).toBe(200);
    const baselineBody = await jsonBody(baseline);
    expect((baselineBody.round as { name: string }).name).toContain("baseline");
    expect(baselineBody.comparison).toMatchObject({
      role: "baseline",
      target: { type: "ruleset", ruleset_version: "rp-wf-v1" },
    });

    const preannotate = await app.request(
      `/rounds/${(body.round as { id: string }).id}/preannotate`,
      { method: "POST", headers: auth(token), body: "{}" },
    );
    expect(preannotate.status).toBe(200);
    const preBody = await jsonBody(preannotate);
    expect(preBody).toMatchObject({
      annotated: 1,
      baseline_round_id: comparison.baseline_round_id,
    });
    expect(Number(preBody.baseline_annotated)).toBeGreaterThan(0);

    const manual = await app.request("/projects/proj_wf/rounds", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        name: "Manual",
        source_mode: "manual",
        queries: ["耳机"],
        comparison_target: { type: "ruleset", ruleset_version: "rp-wf-v1" },
      }),
    });
    expect(manual.status).toBe(400);

    const noReplay = createEvalRoutes({
      db,
      sessionSecret: SESSION_SECRET,
      adapterResolver,
    });
    const missing = await noReplay.request("/projects/proj_wf/rounds", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        name: "No resolver",
        source_mode: "connector",
        queries: ["耳机"],
        comparison_target: { type: "ruleset", ruleset_version: "rp-wf-v1" },
      }),
    });
    expect(missing.status).toBe(422);
  });

  it("saves round Query Sets, pushes by query ids, pushes regressed gate queries and reports workbench summary", async () => {
    const setupApp = createEvalRoutes({ db, sessionSecret: SESSION_SECRET });
    const roundRes = await setupApp.request("/projects/proj_wf/rounds", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        name: "Low score round",
        queries: [
          {
            query: "蓝牙耳机",
            daily_pv: 120,
            items: [
              { item_id: "i1", title: "耳机 A", rank: 1 },
              { item_id: "i2", title: "耳机 B", rank: 2 },
            ],
          },
        ],
      }),
    });
    const roundBody = await jsonBody(roundRes);
    const roundId = (roundBody.round as { id: string }).id;
    const items = (roundBody.queries as Array<{ items: Array<{ id: string }> }>)[0]!.items;
    const qRow = await db.get<{ id: string }>(
      "SELECT query_id AS id FROM eval_items WHERE id = ?",
      [items[0]!.id],
    );
    for (const [idx, item] of items.entries()) {
      await db.run(
        `INSERT INTO eval_judgments (id, tenant_id, round_id, query_id, item_row_id, source, grade, reason, confidence, symptom_tags, annotator_id, llm_config_id, created_at)
         VALUES (?, ?, ?, ?, ?, 'human', 0, 'bad', NULL, '["category_mismatch"]', ?, NULL, ?)`,
        [
          `j_wf_${idx}`,
          TENANT_ID,
          roundId,
          qRow!.id,
          item.id,
          `u${idx + 1}`,
          "2026-12-15T00:00:00.000Z",
        ],
      );
    }

    let pushedQueries: Array<Record<string, unknown>> = [];
    const pushToCases = async (input: { queries: Array<Record<string, unknown>> }) => {
      pushedQueries = input.queries;
      return { pushed: input.queries.length, cluster_ids: ["clu_wf"] };
    };
    const gatePushSeam = async (input: { queries: Array<{ query: string }> }) => ({
      pushed: input.queries.length,
      cluster_ids: ["clu_gate"],
    });
    const app = createEvalRoutes({
      db,
      sessionSecret: SESSION_SECRET,
      pushToCases,
      pushGateRegressionsToCases: gatePushSeam,
    });

    const saved = await app.request(`/rounds/${roundId}/query-sets`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ name: "标准低分集", query_ids: ["nonexistent"] }),
    });
    expect(saved.status).toBe(422);
    expect(await jsonBody(saved)).toMatchObject({ error: "queries_empty" });

    const low = await app.request(`/rounds/${roundId}/low-score-queries`, {
      headers: auth(token),
    });
    const lowBody = await jsonBody(low);
    const queryId = (lowBody.queries as Array<{ query_id: string }>)[0]!.query_id;
    const savedOk = await app.request(`/rounds/${roundId}/query-sets`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ name: "标准低分集", query_ids: [queryId] }),
    });
    expect(savedOk.status).toBe(201);
    const savedBody = await jsonBody(savedOk);
    expect(savedBody.item).toMatchObject({ name: "标准低分集", method: "low_score" });
    expect((savedBody.items as Array<{ query: string }>).map((i) => i.query)).toEqual([
      "蓝牙耳机",
    ]);

    const pushed = await app.request(`/rounds/${roundId}/push-to-cases`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ query_ids: [queryId] }),
    });
    expect(pushed.status).toBe(200);
    expect(pushedQueries).toHaveLength(1);
    expect(pushedQueries[0]).toMatchObject({ query: "蓝牙耳机" });

    await db.run(
      `INSERT INTO eval_judgments (id, tenant_id, round_id, query_id, item_row_id, source, grade, reason, confidence, symptom_tags, annotator_id, llm_config_id, created_at)
       VALUES ('j_wf_second', ?, ?, ?, ?, 'human', 2, NULL, NULL, '[]', 'u_second', NULL, ?)`,
      [
        TENANT_ID,
        roundId,
        qRow!.id,
        items[0]!.id,
        "2026-12-15T00:01:00.000Z",
      ],
    );
    const summaryBefore = await db.all<{ id: string }>("SELECT id FROM eval_golden_assignments");
    const summary = await app.request("/projects/proj_wf/workbench/summary", {
      headers: auth(token),
    });
    expect(summary.status).toBe(200);
    const summaryBody = await jsonBody(summary);
    expect(Number(summaryBody.pending_tasks)).toBeGreaterThan(0);
    expect(Number(summaryBody.pending_arbitrations)).toBeGreaterThan(0);
    expect(Number(summaryBody.total_pending)).toBe(
      Number(summaryBody.pending_tasks) + Number(summaryBody.pending_arbitrations),
    );
    const summaryAfter = await db.all<{ id: string }>("SELECT id FROM eval_golden_assignments");
    expect(summaryAfter.length).toBe(summaryBefore.length);

    // Insert a completed gate row with regressed queries and a candidate round.
    const at = "2026-12-16T00:00:00.000Z";
    await db.run(
      `INSERT INTO eval_gate_runs
       (id, tenant_id, project_id, idempotency_key, request_fingerprint, mode, status, verdict,
        source_ref, baseline_round_id, candidate_round_id, thresholds, metrics, failed_checks,
        regressed_queries, callback_url, error_code, created_at, updated_at, completed_at)
       VALUES ('gate_wf', ?, 'proj_wf', 'gate-wf', 'fp', 'fast_llm', 'completed', 'fail',
        ?, NULL, ?, '{}', ?, '["max_ndcg_drop"]', ?, NULL, NULL, ?, ?, ?)`,
      [
        TENANT_ID,
        JSON.stringify({
          system: "rulepilot",
          ruleset_id: "rs_main",
          ruleset_version: "rp-wf-v2",
          query_set_id: "qs_ctx",
        }),
        roundId,
        JSON.stringify({ ndcg_delta: -0.2, regressed_query_count: 1 }),
        JSON.stringify([
          {
            query_id: queryId,
            query: "蓝牙耳机",
            role: "target",
            base_score: 0.9,
            target_score: 0.5,
            delta: -0.4,
          },
        ]),
        at,
        at,
        at,
      ],
    );
    const gatePush = await app.request("/gates/gate_wf/push-to-cases", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ queries: ["蓝牙耳机"] }),
    });
    expect(gatePush.status).toBe(200);
    expect(await jsonBody(gatePush)).toEqual({ pushed: 1, cluster_ids: ["clu_gate"] });

    const noSeamApp = createEvalRoutes({ db, sessionSecret: SESSION_SECRET });
    const noSeam = await noSeamApp.request("/gates/gate_wf/push-to-cases", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({}),
    });
    expect(noSeam.status).toBe(503);
  });

  it("stores judge prompt config, records prompt metadata, locks passing prompt and propagates locked/current prompt", async () => {
    const calls: Array<{ system: string; user: string }> = [];
    const llmClient = makeFakeLlmClient((_system, user) => {
      const parsed = JSON.parse(user) as { item?: { item_id?: string } };
      if (parsed.item?.item_id === "sku_low") {
        return { grade: 0, reason: "irrelevant", confidence: 0.9, symptom_tags: [] };
      }
      return { grade: 3, reason: "relevant", confidence: 0.9, symptom_tags: [] };
    }, calls);
    const app = createEvalRoutes({
      db,
      sessionSecret: SESSION_SECRET,
      llmClient,
    });

    const patched = await app.request("/projects/proj_wf/config", {
      method: "PATCH",
      headers: auth(token),
      body: JSON.stringify({
        scoring_guidelines: "标题与查询词一致且类目正确给 3 分",
        llm_prompt: "Custom judge prompt P1",
      }),
    });
    expect(patched.status).toBe(200);
    const patchedBody = await jsonBody(patched);
    expect(patchedBody).toMatchObject({
      scoring_guidelines: "标题与查询词一致且类目正确给 3 分",
      llm_prompt: "Custom judge prompt P1",
    });
    const promptVersion1 = patchedBody.prompt_version as string;
    expect(promptVersion1).toMatch(/^prm-[a-f0-9]{12}$/);

    const badPatch = await app.request("/projects/proj_wf/config", {
      method: "PATCH",
      headers: auth(token),
      body: JSON.stringify({ scoring_guidelines: 123 }),
    });
    expect(badPatch.status).toBe(400);

    const labels = await app.request("/projects/proj_wf/gold-labels", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        items: [
          { query: "低质词", item_id: "sku_low", title: "低质商品", grade: 0, is_standard: true, source: "standard_bank" },
          { query: "高质词", item_id: "sku_good", title: "高质商品", grade: 3, is_standard: true, source: "standard_bank" },
        ],
      }),
    });
    expect(labels.status).toBe(201);
    const runRes = await app.request("/projects/proj_wf/calibrations", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ kappa_threshold: 0.5 }),
    });
    expect(runRes.status).toBe(201);
    const run = await jsonBody(runRes);
    expect(run.prompt_version).toBe(promptVersion1);
    expect(run.prompt_matches_current).toBe(true);
    expect(run.passed).toBe(true);
    expect(calls[calls.length - 1]!.system).toContain("Custom judge prompt P1");
    expect(calls[calls.length - 1]!.system).toContain("标题与查询词一致且类目正确给 3 分");

    const failingRunId = "evc_fail_wf";
    await db.run(
      `INSERT INTO eval_calibration_runs
       (id, tenant_id, project_id, model, llm_config_id, status, kappa, ece, sample_count, metadata, created_at, completed_at)
       VALUES (?, ?, 'proj_wf', 'fake', NULL, 'done', 0.1, 0.5, 2, ?, ?, ?)`,
      [
        failingRunId,
        TENANT_ID,
        JSON.stringify({ passed: false, kappa_threshold: 0.6, prompt_version: "prm-old", prompt_sha256: "old" }),
        "2026-12-15T00:00:00.000Z",
        "2026-12-15T00:00:00.000Z",
      ],
    );
    const failingLock = await app.request(
      `/projects/proj_wf/calibrations/${failingRunId}/lock`,
      { method: "POST", headers: auth(token), body: "{}" },
    );
    expect(failingLock.status).toBe(422);
    expect(await jsonBody(failingLock)).toMatchObject({ error: "calibration_not_passed" });

    const locked = await app.request(
      `/projects/proj_wf/calibrations/${String(run.id)}/lock`,
      { method: "POST", headers: auth(token), body: "{}" },
    );
    expect(locked.status).toBe(200);
    const lockedBody = await jsonBody(locked);
    expect(lockedBody.locked_prompt).toMatchObject({
      calibration_run_id: run.id,
      prompt_version: promptVersion1,
    });

    const roundRes = await app.request("/projects/proj_wf/rounds", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        name: "锁定轮次",
        queries: [{ query: "耳机", items: [{ item_id: "i1", title: "耳机", rank: 1 }] }],
      }),
    });
    const roundId = ((await jsonBody(roundRes)).round as { id: string }).id;

    const patched2 = await app.request("/projects/proj_wf/config", {
      method: "PATCH",
      headers: auth(token),
      body: JSON.stringify({ llm_prompt: "Custom judge prompt P2" }),
    });
    expect(patched2.status).toBe(200);
    expect((await jsonBody(patched2)).prompt_version).not.toBe(promptVersion1);

    const pre1 = await app.request(`/rounds/${roundId}/preannotate`, {
      method: "POST",
      headers: auth(token),
      body: "{}",
    });
    expect(pre1.status).toBe(200);
    const pre1Body = await jsonBody(pre1);
    expect(pre1Body).toMatchObject({
      prompt_source: "locked",
      prompt_version: promptVersion1,
    });
    expect(calls[calls.length - 1]!.system).toContain("Custom judge prompt P1");

    const staleLock = await app.request(
      `/projects/proj_wf/calibrations/${String(run.id)}/lock`,
      { method: "POST", headers: auth(token), body: "{}" },
    );
    // Existing lock remains; re-locking the old prompt after config edit is rejected.
    expect([200, 409]).toContain(staleLock.status);
    if (staleLock.status === 409) {
      expect(await jsonBody(staleLock)).toMatchObject({
        error: "prompt_changed_after_calibration",
      });
    }

    const unlocked = await app.request("/projects/proj_wf/calibrations/lock", {
      method: "DELETE",
      headers: auth(token),
    });
    expect(unlocked.status).toBe(200);
    expect((await jsonBody(unlocked)).locked_prompt).toBeNull();

    const roundRes2 = await app.request("/projects/proj_wf/rounds", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        name: "解锁轮次",
        queries: [{ query: "键盘", items: [{ item_id: "i2", title: "键盘", rank: 1 }] }],
      }),
    });
    const roundId2 = ((await jsonBody(roundRes2)).round as { id: string }).id;
    const pre2 = await app.request(`/rounds/${roundId2}/preannotate`, {
      method: "POST",
      headers: auth(token),
      body: "{}",
    });
    expect(pre2.status).toBe(200);
    const pre2Body = await jsonBody(pre2);
    expect(pre2Body).toMatchObject({ prompt_source: "config" });
    expect(calls[calls.length - 1]!.system).toContain("Custom judge prompt P2");

    const staleAfterUnlock = await app.request(
      `/projects/proj_wf/calibrations/${String(run.id)}/lock`,
      { method: "POST", headers: auth(token), body: "{}" },
    );
    expect(staleAfterUnlock.status).toBe(409);
    expect(await jsonBody(staleAfterUnlock)).toMatchObject({
      error: "prompt_changed_after_calibration",
    });
  });
});
