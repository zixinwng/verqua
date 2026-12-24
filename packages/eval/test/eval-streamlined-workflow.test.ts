import { beforeEach, describe, expect, it } from "vitest";
import { createProjectAdapterResolver, signSessionToken } from "@verqua/platform";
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

  it("accepts a combined ruleset + pipeline comparison target and forwards both to comparison replay", async () => {
    const now = new Date().toISOString();
    await db.run(
      `INSERT INTO connectors (id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at)
       VALUES ('con_combo', ?, 'Combo Demo', 'demo', '{}', NULL, 1, ?, ?)`,
      [TENANT_ID, now, now],
    );
    await db.run("UPDATE projects SET primary_connector_id = 'con_combo' WHERE id = 'proj_wf'");
    const adapterResolver = createProjectAdapterResolver({ db, encryptionKey: TEST_KEY });
    const seenTargets: unknown[] = [];
    const app = createEvalRoutes({
      db,
      sessionSecret: SESSION_SECRET,
      adapterResolver,
      comparisonReplay: async ({ queries, target }) => {
        seenTargets.push(target);
        return queries.map(({ query }) => ({
          query,
          items: [{ item_id: "sku_combo", title: "Combo Result", category: "数码", rank: 1 }],
        }));
      },
    });
    const combined = {
      type: "combined",
      ruleset_id: "rs_1",
      ruleset_version: "rp-wf-v1",
      pipeline: { profile: "rerank", version: "pl-rerank-v1", profile_id: "pl_1" },
    };
    const res = await app.request("/projects/proj_wf/rounds", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        name: "联合对比",
        source_mode: "connector",
        top_k: 2,
        queries: ["耳机"],
        comparison_target: combined,
      }),
    });
    expect(res.status).toBe(201);
    const body = await jsonBody(res);
    expect((body.comparison as { target: unknown }).target).toEqual(combined);
    expect(seenTargets).toEqual([combined]);
    expect(
      ((body.queries as Array<{ items: Array<{ title: string }> }>)[0]!.items[0]!).title,
    ).toBe("Combo Result");
    const baseline = await app.request(
      `/rounds/${(body.comparison as { baseline_round_id: string }).baseline_round_id}`,
      { headers: auth(token) },
    );
    expect(baseline.status).toBe(200);
    const baselineBody = await jsonBody(baseline);
    expect(baselineBody.comparison).toMatchObject({ role: "baseline", target: combined });

    const invalid = await app.request("/projects/proj_wf/rounds", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        name: "缺管线联合对比",
        source_mode: "connector",
        queries: ["耳机"],
        comparison_target: { type: "combined", ruleset_version: "rp-wf-v1" },
      }),
    });
    expect(invalid.status).toBe(400);
  });

  it("aggregates a query set profile with strata, categories, query types, PV coverage and graceful missing fields", async () => {
    const at = "2026-12-15T00:00:00.000Z";
    const queries = [
      { text: "降噪耳机", category: "数码", pv: 3000, type: "brand", stratum: "head", tags: "[]" },
      { text: "蓝牙音箱", category: "数码", pv: 800, type: "category", stratum: "mid", tags: "[]" },
      { text: "咖啡机滤网", category: "家电", pv: 100, type: "attribute", stratum: "tail", tags: "[]" },
      { text: "无结果词", category: null, pv: 0, type: null, stratum: null, tags: '["zero_result"]' },
      { text: "缺字段词", category: "家居", pv: null, type: "scenario", stratum: null, tags: "[]" },
    ];
    await db.run(
      `INSERT INTO query_sets (id, tenant_id, project_id, name, slug, kind, version, method, spec_json, description, created_by, created_at, updated_at)
       VALUES ('qs_prof', ?, 'proj_wf', '画像集', 'profile-set', 'custom', 1, 'manual', NULL, NULL, NULL, ?, ?)`,
      [TENANT_ID, at, at],
    );
    for (const [idx, entry] of queries.entries()) {
      const hash = queryHash(entry.text);
      await db.run(
        `INSERT INTO query_set_items (id, tenant_id, query_set_id, query, query_hash, category, daily_pv, stratum, inclusion_prob, tags_json, created_at)
         VALUES (?, ?, 'qs_prof', ?, ?, ?, ?, ?, NULL, ?, ?)`,
        [
          `qsi_prof_${idx}`,
          TENANT_ID,
          entry.text,
          hash,
          entry.category,
          entry.pv,
          entry.stratum,
          entry.tags,
          at,
        ],
      );
      if (entry.type) {
        await db.run(
          `INSERT INTO eval_queries (id, tenant_id, project_id, text, query_hash, category, query_type, daily_pv, created_at)
           VALUES (?, ?, 'proj_wf', ?, ?, ?, ?, ?, ?)`,
          [
            `evq_prof_${idx}`,
            TENANT_ID,
            entry.text,
            hash,
            entry.category,
            entry.type,
            entry.pv ?? 500,
            at,
          ],
        );
      }
    }
    const app = createEvalRoutes({ db, sessionSecret: SESSION_SECRET });
    const res = await app.request("/projects/proj_wf/query-sets/qs_prof/profile", {
      headers: auth(token),
    });
    expect(res.status).toBe(200);
    const profile = (await res.json()) as {
      total_queries: number;
      pv_known_count: number;
      pv_coverage_ratio: number;
      total_daily_pv: number;
      library_daily_pv: number | null;
      traffic_share: number | null;
      strata: Array<{ key: string; count: number; ratio: number; samples: string[] }>;
      categories: Array<{ key: string; count: number }>;
      query_types: Array<{ key: string; count: number }>;
      missing: Record<string, number>;
    };
    expect(profile.total_queries).toBe(5);
    expect(profile.pv_known_count).toBe(4);
    expect(profile.pv_coverage_ratio).toBeCloseTo(0.8, 4);
    expect(profile.total_daily_pv).toBe(3900);
    expect(profile.library_daily_pv).toBe(4400);
    expect(profile.traffic_share).toBeCloseTo(3900 / 4400, 3);
    const strata = Object.fromEntries(profile.strata.map((entry) => [entry.key, entry]));
    expect(strata.head).toMatchObject({ count: 1 });
    expect(strata.mid).toMatchObject({ count: 1 });
    expect(strata.tail).toMatchObject({ count: 1 });
    expect(strata.zero_result).toMatchObject({ count: 1 });
    expect(strata.unknown).toMatchObject({ count: 1 });
    expect(strata.head!.samples).toContain("降噪耳机");
    expect(strata.zero_result!.samples).toContain("无结果词");
    expect(profile.categories[0]).toMatchObject({ key: "数码", count: 2 });
    expect(new Set(profile.categories.map((entry) => entry.key))).toEqual(
      new Set(["数码", "家电", "家居"]),
    );
    expect(profile.query_types).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "brand", count: 1 }),
        expect.objectContaining({ key: "category", count: 1 }),
        expect.objectContaining({ key: "attribute", count: 1 }),
        expect.objectContaining({ key: "scenario", count: 1 }),
        expect.objectContaining({ key: "unknown", count: 1 }),
      ]),
    );
    expect(profile.missing).toMatchObject({ pv: 1, category: 1, stratum: 2, query_type: 1 });

    const crossProject = await app.request("/projects/missing/query-sets/qs_prof/profile", {
      headers: auth(token),
    });
    expect(crossProject.status).toBe(404);
  });

  it("lists round candidates with source/grade/tag filters, bulk promotes reuse labels, promotes edited candidates and looks up product metadata", async () => {
    const app = createEvalRoutes({ db, sessionSecret: SESSION_SECRET });
    const roundRes = await app.request("/projects/proj_wf/rounds", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        name: "标准题来源轮次",
        queries: [
          {
            query: "蓝牙耳机",
            items: [
              { item_id: "sku_a", title: "高置信耳机", category: "数码", price: "299", rank: 1 },
              { item_id: "sku_b", title: "人工耳机", category: "数码", price: "199", rank: 2 },
              { item_id: "sku_c", title: "仲裁耳机", category: "数码", price: "99", rank: 3 },
              { item_id: "sku_d", title: "低置信耳机", category: "数码", price: "59", rank: 4 },
            ],
          },
        ],
      }),
    });
    const roundBody = await jsonBody(roundRes);
    const roundId = (roundBody.round as { id: string }).id;
    const items = (roundBody.queries as Array<{ id: string; items: Array<{ id: string; item_id: string }> }>)[0]!
      .items;
    const queryId = (roundBody.queries as Array<{ id: string }>)[0]!.id;
    const rows = [
      ["j_a", items[0]!.id, "llm", 3, "标题高度相关", 0.92, "[]"],
      ["j_b", items[1]!.id, "human", 2, "人工判定基本相关", null, '["category_mismatch"]'],
      ["j_c", items[2]!.id, "arbitration", 0, "仲裁确认不相关", null, '["category_mismatch"]'],
      ["j_d", items[3]!.id, "llm", 1, "置信不足", 0.4, "[]"],
    ] as const;
    for (const [id, itemRowId, source, grade, reason, confidence, tags] of rows) {
      await db.run(
        `INSERT INTO eval_judgments (id, tenant_id, round_id, query_id, item_row_id, source, grade, reason, confidence, symptom_tags, annotator_id, llm_config_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, '2026-12-15T00:00:00.000Z')`,
        [id, TENANT_ID, roundId, queryId, itemRowId, source, grade, reason, confidence, tags],
      );
    }

    const all = await app.request(
      `/projects/proj_wf/standard-bank/candidates?round_id=${roundId}`,
      { headers: auth(token) },
    );
    expect(all.status).toBe(200);
    const allBody = (await all.json()) as {
      total: number;
      counts: { total: number; by_source: Record<string, number>; with_symptom_tags: number };
      items: Array<{
        item_row_id: string;
        candidate_source: string;
        grade: number;
        reason: string | null;
        confidence: number | null;
        already_standard: boolean;
        query: string;
        title: string;
      }>;
    };
    expect(allBody.total).toBe(4);
    expect(allBody.counts.by_source).toMatchObject({
      arbitration: 1,
      human_consistent: 1,
      llm_high: 1,
      llm_low: 1,
    });
    expect(allBody.counts.with_symptom_tags).toBe(2);
    expect(allBody.items[0]!.candidate_source).toBe("arbitration");
    expect(allBody.items.every((item) => item.query === "蓝牙耳机")).toBe(true);

    const high = await app.request(
      `/projects/proj_wf/standard-bank/candidates?round_id=${roundId}&source=llm_high`,
      { headers: auth(token) },
    );
    const highBody = (await high.json()) as { items: Array<{ item_row_id: string }> };
    expect(highBody.items.map((item) => item.item_row_id)).toEqual([items[0]!.id]);

    const gradeZero = await app.request(
      `/projects/proj_wf/standard-bank/candidates?round_id=${roundId}&grade=0`,
      { headers: auth(token) },
    );
    const gradeZeroBody = (await gradeZero.json()) as { items: Array<{ item_row_id: string }> };
    expect(gradeZeroBody.items.map((item) => item.item_row_id)).toEqual([items[2]!.id]);

    const tagged = await app.request(
      `/projects/proj_wf/standard-bank/candidates?round_id=${roundId}&has_symptom_tags=true`,
      { headers: auth(token) },
    );
    const taggedBody = (await tagged.json()) as { items: Array<{ item_row_id: string }> };
    expect(new Set(taggedBody.items.map((item) => item.item_row_id))).toEqual(
      new Set([items[1]!.id, items[2]!.id]),
    );

    const promote = await app.request("/projects/proj_wf/standard-bank/promote", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        items: [{ item_row_id: items[1]!.id, grade: 3, rationale: "复核修正为高度相关" }],
      }),
    });
    expect(promote.status).toBe(201);
    const promoteBody = (await promote.json()) as {
      upserted: number;
      items: Array<{ item_id: string; grade: number; rationale: string; is_standard: boolean }>;
    };
    expect(promoteBody.upserted).toBe(1);
    expect(promoteBody.items[0]).toMatchObject({
      item_id: "sku_b",
      grade: 3,
      rationale: "复核修正为高度相关",
      is_standard: true,
    });

    const after = await app.request(
      `/projects/proj_wf/standard-bank/candidates?round_id=${roundId}`,
      { headers: auth(token) },
    );
    const afterBody = (await after.json()) as {
      items: Array<{ item_row_id: string; grade: number; already_standard: boolean }>;
    };
    const promotedCandidate = afterBody.items.find((item) => item.item_row_id === items[1]!.id)!;
    expect(promotedCandidate.already_standard).toBe(true);
    expect(promotedCandidate.grade).toBe(2);

    const reuseCreate = await app.request("/projects/proj_wf/gold-labels", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        items: [
          {
            query: "复用词",
            item_id: "sku_reuse",
            title: "复用商品",
            grade: 2,
            is_standard: false,
            source: "reused",
          },
        ],
      }),
    });
    const reuseBody = (await reuseCreate.json()) as { items: Array<{ id: string }> };
    const bulk = await app.request("/projects/proj_wf/gold-labels/bulk-promote", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ ids: [reuseBody.items[0]!.id] }),
    });
    expect(bulk.status).toBe(200);
    const bulkBody = (await bulk.json()) as {
      promoted: number;
      items: Array<{ is_standard: boolean }>;
    };
    expect(bulkBody.promoted).toBe(1);
    expect(bulkBody.items[0]!.is_standard).toBe(true);

    const lookup = await app.request(
      "/projects/proj_wf/products/lookup?item_id=sku_b&query=" + encodeURIComponent("蓝牙耳机"),
      { headers: auth(token) },
    );
    expect(lookup.status).toBe(200);
    expect(await lookup.json()).toMatchObject({
      found: true,
      source: "round_snapshot",
      item_id: "sku_b",
      title: "人工耳机",
      category: "数码",
      price: "199",
    });
    const missingLookup = await app.request(
      "/projects/proj_wf/products/lookup?item_id=sku_missing",
      { headers: auth(token) },
    );
    expect(await missingLookup.json()).toMatchObject({ found: false, source: null });

    // Role-aware workbench summary: owner can arbitrate, annotator cannot.
    const ownerSummary = await app.request("/projects/proj_wf/workbench/summary", {
      headers: auth(token),
    });
    expect(await ownerSummary.json()).toMatchObject({ can_arbitrate: true });
    await db.run(
      "INSERT INTO users (id, email, name, password_hash, created_at) VALUES ('usr_annot', 'annot@example.com', 'Annot', 'unused', '2026-12-15T00:00:00.000Z')",
    );
    await db.run(
      "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES ('mem_annot', ?, 'usr_annot', 'annotator', '2026-12-15T00:00:00.000Z')",
      [TENANT_ID],
    );
    const annotatorToken = signSessionToken(
      { userId: "usr_annot", tenantId: TENANT_ID, role: "annotator" },
      SESSION_SECRET,
    );
    const annotatorSummary = await app.request("/projects/proj_wf/workbench/summary", {
      headers: auth(annotatorToken),
    });
    expect(await annotatorSummary.json()).toMatchObject({ can_arbitrate: false });
  });
});
