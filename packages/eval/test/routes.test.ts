import { beforeEach, describe, expect, it } from "vitest";
import type { PlatformDatabase } from "@verqua/platform";
import {
  createEvalRoutes,
  parseSymptomTagsConfig,
  recordCalibrationRun,
} from "../src/index.js";
import {
  createEvalTestDb,
  makeFakeLlmClient,
  OTHER_TENANT_ID,
  SESSION_SECRET,
  seedEvalPlatformProject,
  seedEvalTenant,
  TENANT_ID,
} from "./helpers.js";

function auth(token: string) {
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

async function jsonBody(response: Response) {
  return (await response.json()) as Record<string, unknown>;
}

describe("eval HTTP routes", () => {
  let db: PlatformDatabase;
  let token: string;
  let app: ReturnType<typeof createEvalRoutes>;

  beforeEach(async () => {
    db = await createEvalTestDb();
    const seeded = await seedEvalTenant(db);
    token = seeded.token;
    app = createEvalRoutes({
      db,
      sessionSecret: SESSION_SECRET,
      llmClient: makeFakeLlmClient(() => ({
        grade: 3,
        reason: "fine",
        confidence: 0.9,
        symptom_tags: [],
      })),
    });
  });

  it("rejects unauthenticated and module-disabled requests with 401/403", async () => {
    expect((await app.request("/rounds")).status).toBe(401);

    const disabled = await createEvalTestDb();
    const seededDisabled = await seedEvalTenant(disabled, {
      tenantId: "ten_eval_disabled",
      ownerId: "usr_disabled",
      enabledModules: ["rules"],
    });
    const disabledApp = createEvalRoutes({ db: disabled, sessionSecret: SESSION_SECRET });
    const res = await disabledApp.request("/rounds", {
      headers: { authorization: `Bearer ${seededDisabled.token}` },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "module_disabled", module: "eval" });
  });

  it("removes legacy /projects CRUD routes", async () => {
    await seedEvalPlatformProject(db, { projectId: "proj_legacy", slug: "legacy", name: "Legacy" });
    expect((await app.request("/projects", { headers: auth(token) })).status).toBe(404);
    expect(
      (
        await app.request("/projects", {
          method: "POST",
          headers: auth(token),
          body: JSON.stringify({ name: "Should Fail" }),
        })
      ).status,
    ).toBe(404);
    expect((await app.request("/projects/proj_legacy", { headers: auth(token) })).status).toBe(404);
    expect(
      (
        await app.request("/projects/proj_legacy", {
          method: "PATCH",
          headers: auth(token),
          body: JSON.stringify({ qc_ratio: 0.5 }),
        })
      ).status,
    ).toBe(404);
  });

  it("manages project config, rounds, judgments, low-score export and gates", async () => {
    await seedEvalPlatformProject(db, {
      projectId: "proj_demo_eval",
      slug: "demo-eval",
      name: "Demo Eval",
    });
    const configured = await app.request("/projects/proj_demo_eval/config", {
      method: "PATCH",
      headers: auth(token),
      body: JSON.stringify({
        grading_levels: 4,
        fingerprint_fields: ["title", "category", "price"],
        qc_ratio: 0.2,
        symptom_tags_config: {
          enabled: true,
          require_below_grade: 1,
          tags: [
            { key: "category_mismatch", label: "类目不符" },
            { key: "brand_model_mismatch", label: "品牌或型号不符" },
          ],
        },
      }),
    });
    expect(configured.status).toBe(200);
    const project = await jsonBody(configured);
    const projectId = project.id as string;
    expect(project).toMatchObject({
      name: "Demo Eval",
      grading_levels: 4,
      qc_ratio: 0.2,
    });
    expect(
      parseSymptomTagsConfig(JSON.stringify(project.symptom_tags_config)).tags,
    ).toHaveLength(2);

    const patched = await app.request(`/projects/${projectId}/config`, {
      method: "PATCH",
      headers: auth(token),
      body: JSON.stringify({ qc_ratio: 0.35 }),
    });
    expect(patched.status).toBe(200);
    expect((await jsonBody(patched)).qc_ratio).toBe(0.35);

    const invalidProject = await app.request(`/projects/${projectId}/config`, {
      method: "PATCH",
      headers: auth(token),
      body: JSON.stringify({ qc_ratio: 2 }),
    });
    expect(invalidProject.status).toBe(400);

    const roundRes = await app.request(`/projects/${projectId}/rounds`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        name: "Weekly review",
        queries: [
          {
            query: "苹果16",
            daily_pv: 100,
            items: [
              { item_id: "sku_1", title: "手机壳", rank: 1 },
              { item_id: "sku_2", title: "iPhone 16", rank: 2 },
            ],
          },
        ],
      }),
    });
    expect(roundRes.status).toBe(201);
    const roundBody = await jsonBody(roundRes);
    const round = roundBody.round as { id: string };
    const queries = roundBody.queries as Array<{
      id: string;
      text: string;
      items: Array<{ id: string; item_id: string }>;
    }>;
    const caseItem = queries[0]!.items[0]!;
    expect(caseItem.item_id).toBe("sku_1");

    const judgmentRes = await app.request("/judgments", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        round_id: round.id,
        item_row_id: caseItem.id,
        grade: 0,
        reason: "类目不符",
        symptom_tags: ["category_mismatch"],
        annotator_id: "rater_1",
      }),
    });
    expect(judgmentRes.status).toBe(201);
    expect(await jsonBody(judgmentRes)).toMatchObject({
      round_id: round.id,
      grade: 0,
      source: "human",
      symptom_tags: ["category_mismatch"],
    });

    const badJudgment = await app.request("/judgments", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        round_id: round.id,
        item_row_id: caseItem.id,
        grade: 3,
        symptom_tags: ["unknown_tag"],
      }),
    });
    expect(badJudgment.status).toBe(400);

    const lowScore = await app.request(
      `/rounds/${round.id}/low-score-queries?max_score=1.5&limit=10&top_k=2`,
      { headers: auth(token) },
    );
    expect(lowScore.status).toBe(200);
    const lowBody = await jsonBody(lowScore);
    expect(lowBody.total).toBe(1);
    expect(Array.isArray(lowBody.queries)).toBe(true);

    const completed = await app.request(`/rounds/${round.id}/complete`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ low_score_max_score: 1.5 }),
    });
    expect(completed.status).toBe(200);
    expect((await jsonBody(completed)).round).toMatchObject({ status: "done" });

    await recordCalibrationRun(db, {
      projectId,
      model: "fake-judge",
      kappa: 0.9,
      ece: 0.04,
      sampleCount: 10,
    });
    const gateRes = await app.request(`/projects/${projectId}/gates`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        idempotency_key: "gate-route-1",
        source_ref: {
          system: "rulepilot",
          ruleset_id: "rs_main",
          ruleset_version: "rp-main-v14",
        },
        mode: "fast_llm",
        thresholds: {
          max_ndcg_drop: 0.01,
          max_single_query_drop: 0.2,
          max_zero_result_rate_increase: 0.01,
          min_improved_target_queries_ratio: 0,
        },
        queries: [
          {
            query: "苹果16",
            role: "target",
            baseline_items: [
              {
                rank: 1,
                product_id: "sku_1",
                title: "手机壳",
                category: "配件",
                image_url: null,
                price: "29",
                attrs: null,
              },
            ],
            candidate_items: [
              {
                rank: 1,
                product_id: "sku_2",
                title: "iPhone 16",
                category: "手机",
                image_url: null,
                price: "7999",
                attrs: null,
              },
            ],
          },
        ],
      }),
    });
    expect(gateRes.status).toBe(201);
    const gate = await jsonBody(gateRes);
    expect(gate).toMatchObject({ mode: "fast_llm", status: "completed", verdict: "pass" });

    const gateGet = await app.request(`/gates/${gate.gate_run_id as string}`, {
      headers: auth(token),
    });
    expect(gateGet.status).toBe(200);
    expect(await jsonBody(gateGet)).toMatchObject({ gate_run_id: gate.gate_run_id });

    const list = await app.request(`/projects/${projectId}/gates`, {
      headers: auth(token),
    });
    expect(list.status).toBe(200);
    expect(await jsonBody(list)).toMatchObject({ total: 1 });

    // Top-level /rounds and /gates with optional project_id
    const allRounds = await jsonBody(await app.request("/rounds", { headers: auth(token) }));
    expect((allRounds.items as unknown[]).length).toBeGreaterThanOrEqual(1);
    const scopedRounds = await jsonBody(
      await app.request(`/rounds?project_id=demo-eval`, { headers: auth(token) }),
    );
    expect((scopedRounds.items as unknown[]).length).toBeGreaterThanOrEqual(1);
    const unknownRounds = await jsonBody(
      await app.request(`/rounds?project_id=missing-proj`, { headers: auth(token) }),
    );
    expect(unknownRounds.items).toEqual([]);

    const scopedGates = await jsonBody(
      await app.request(`/gates?project_id=demo-eval`, { headers: auth(token) }),
    );
    expect(scopedGates).toMatchObject({ total: 1 });
  });

  it("normalizes project slug to canonical project.id when creating and listing gates", async () => {
    const project = await seedEvalPlatformProject(db, {
      projectId: "proj_slug_gate",
      slug: "slug-gate",
      name: "Slug Gate",
    });
    await recordCalibrationRun(db, {
      projectId: project.id,
      model: "fake-judge",
      kappa: 0.9,
      ece: 0.05,
      sampleCount: 10,
    });
    const gateRes = await app.request(`/projects/${project.slug}/gates`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        idempotency_key: "slug-gate-key-1",
        mode: "fast_llm",
        source_ref: { system: "rulepilot", ruleset_id: "rs_slug_1", ruleset_version: "v1" },
        queries: [
          {
            query: "耳机",
            role: "target",
            baseline_items: [{ product_id: "p1", title: "耳机", rank: 1 }],
            candidate_items: [{ product_id: "p1", title: "耳机", rank: 1 }],
          },
        ],
      }),
    });
    expect(gateRes.status).toBe(201);
    const gateBody = await jsonBody(gateRes);
    expect(gateBody.project_id).toBe(project.id);

    const listBySlug = await jsonBody(
      await app.request(`/projects/${project.slug}/gates`, { headers: auth(token) }),
    );
    expect(listBySlug).toMatchObject({ total: 1 });
    const listTop = await jsonBody(
      await app.request(`/gates?project_id=${project.id}`, { headers: auth(token) }),
    );
    expect(listTop).toMatchObject({ total: 1 });
  });

  it("preannotates with a deterministic fallback, generates heuristic AI insights and pushes to cases", async () => {
    const fallbackApp = createEvalRoutes({
      db,
      sessionSecret: SESSION_SECRET,
    });
    const project = await seedEvalPlatformProject(db, {
      projectId: "proj_ai_routes",
      slug: "ai-routes",
      name: "AI Routes Project",
    });
    const roundRes = await fallbackApp.request(`/projects/${project.id}/rounds`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        name: "AI Round",
        queries: [
          {
            query: "蓝牙耳机",
            items: [
              { item_id: "sku_phone", title: "手机壳", rank: 1 },
              { item_id: "sku_ear", title: "蓝牙耳机", rank: 2 },
            ],
          },
        ],
      }),
    });
    const roundBody = await jsonBody(roundRes);
    const roundId = (roundBody.round as { id: string }).id;

    const preannotateRes = await fallbackApp.request(`/rounds/${roundId}/preannotate`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({}),
    });
    expect(preannotateRes.status).toBe(200);
    const preannotated = await jsonBody(preannotateRes);
    expect(preannotated).toMatchObject({
      round_id: roundId,
      annotated: 2,
      total: 2,
      remaining: 0,
      source: "fallback",
    });

    const insightsRes = await fallbackApp.request(`/rounds/${roundId}/ai-insights`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({}),
    });
    expect(insightsRes.status).toBe(200);
    const insights = await jsonBody(insightsRes);
    expect(insights).toMatchObject({ round_id: roundId, source: "heuristic" });
    expect(typeof insights.summary).toBe("string");
    expect((insights.summary as string).length).toBeGreaterThan(0);
    expect(Array.isArray(insights.degradation_patterns)).toBe(true);
    expect(Array.isArray(insights.recommended_actions)).toBe(true);

    const pushes: unknown[] = [];
    const pushApp = createEvalRoutes({
      db,
      sessionSecret: SESSION_SECRET,
      async pushToCases(input) {
        pushes.push(input);
        return { pushed: input.queries.length, cluster_ids: ["clu_pushed_1"] };
      },
    });
    const pushRes = await pushApp.request(`/rounds/${roundId}/push-to-cases`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ queries: ["蓝牙耳机"] }),
    });
    expect(pushRes.status).toBe(200);
    expect(await jsonBody(pushRes)).toEqual({
      pushed: 1,
      cluster_ids: ["clu_pushed_1"],
    });
    expect(pushes).toHaveLength(1);
  });

  it("exposes round judgments in round detail and via the judgments endpoint", async () => {
    const project = await seedEvalPlatformProject(db, {
      projectId: "proj_judgment_read",
      slug: "judgment-read",
      name: "Judgment Read Project",
    });
    const roundRes = await app.request(`/projects/${project.id}/rounds`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        name: "Judgment Read Round",
        queries: [
          {
            query: "机械键盘",
            items: [{ item_id: "sku_kb", title: "机械键盘", rank: 1 }],
          },
        ],
      }),
    });
    const roundBody = await jsonBody(roundRes);
    const roundId = (roundBody.round as { id: string }).id;
    const queries = roundBody.queries as Array<{ items: Array<{ id: string }> }>;
    const itemRowId = queries[0]!.items[0]!.id;

    const judgmentRes = await app.request("/judgments", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        round_id: roundId,
        item_row_id: itemRowId,
        grade: 1,
        reason: "部分相关",
      }),
    });
    expect(judgmentRes.status).toBe(201);

    const detailRes = await app.request(`/rounds/${roundId}`, {
      headers: auth(token),
    });
    expect(detailRes.status).toBe(200);
    const detail = await jsonBody(detailRes);
    const detailJudgments = detail.judgments as Array<Record<string, unknown>>;
    expect(Array.isArray(detailJudgments)).toBe(true);
    expect(detailJudgments).toHaveLength(1);
    expect(detailJudgments[0]).toMatchObject({
      round_id: roundId,
      item_row_id: itemRowId,
      grade: 1,
      reason: "部分相关",
    });

    const judgmentsRes = await app.request(`/rounds/${roundId}/judgments`, {
      headers: auth(token),
    });
    expect(judgmentsRes.status).toBe(200);
    const judgmentsBody = await jsonBody(judgmentsRes);
    expect(judgmentsBody.items).toHaveLength(1);
    expect((judgmentsBody.items as Array<Record<string, unknown>>)[0]).toMatchObject({
      item_row_id: itemRowId,
      grade: 1,
    });
  });

  it("lazily initializes eval_project_configs for platform projects and rejects unknown or cross-tenant projects", async () => {
    const at = "2026-12-15T00:00:00.000Z";
    await db.run(
      `INSERT INTO projects
        (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
         field_mapping_json, status, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["proj_platform_1", TENANT_ID, "main-search", "主搜", null, null, null, "{}", "active", true, at, at],
    );

    // Lazily creates default eval_project_configs on read
    const getCfg = await app.request("/projects/proj_platform_1/config", { headers: auth(token) });
    expect(getCfg.status).toBe(200);
    expect(await jsonBody(getCfg)).toMatchObject({
      id: "proj_platform_1",
      name: "主搜",
      grading_levels: 4,
      qc_ratio: 0.1,
    });

    const patchCfg = await app.request("/projects/proj_platform_1/config", {
      method: "PATCH",
      headers: auth(token),
      body: JSON.stringify({ grading_levels: 5, qc_ratio: 0.25 }),
    });
    expect(patchCfg.status).toBe(200);
    expect(await jsonBody(patchCfg)).toMatchObject({
      id: "proj_platform_1",
      grading_levels: 5,
      qc_ratio: 0.25,
    });

    // Unknown project returns 404 project_not_found
    const missing = await app.request("/projects/proj_unknown/rounds", { headers: auth(token) });
    expect(missing.status).toBe(404);
    expect(await jsonBody(missing)).toMatchObject({ error: "project_not_found" });

    // Cross-tenant project returns 404 project_not_found
    const other = await seedEvalTenant(db, { tenantId: OTHER_TENANT_ID, ownerId: "usr_eval_other" });
    await db.run(
      `INSERT INTO projects
        (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
         field_mapping_json, status, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["proj_other_1", other.tenantId, "other", "Other", null, null, null, "{}", "active", true, at, at],
    );
    const crossTenant = await app.request("/projects/proj_other_1/config", { headers: auth(token) });
    expect(crossTenant.status).toBe(404);
    expect(await jsonBody(crossTenant)).toMatchObject({ error: "project_not_found" });
  });
});
