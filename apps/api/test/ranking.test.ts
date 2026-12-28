import { describe, expect, it } from "vitest";
import { createApi } from "../src/index.js";
import {
  seedTenant,
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
} from "./helpers.js";
import { sha256Hex } from "@verqua/shared";

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("ranking endpoints, models, datasets, training jobs & sandbox replay", () => {
  async function setup(fetchImpl?: typeof fetch) {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      ...(fetchImpl ? { fetchImpl } : {}),
    });
    const seeded = await seedTenant(api.db);
    const headers = {
      authorization: `Bearer ${seeded.token}`,
      "content-type": "application/json",
    };
    const connRes = await api.app.request("/api/platform/connectors", {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "In-Process Demo",
        type: "demo",
        config: { mode: "in-process" },
        is_default: true,
      }),
    });
    expect(connRes.status).toBe(201);
    const connector = ((await connRes.json()) as { item: { id: string } }).item;

    const projRes = await api.app.request("/api/platform/projects", {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Main Search",
        slug: "main-search",
        is_default: true,
        primary_connector_id: connector.id,
        // Traditional ranking must NOT be blocked when LLM AI capabilities are disabled.
        ai_capabilities: { enabled: false },
      }),
    });
    expect(projRes.status).toBe(201);
    const project = ((await projRes.json()) as { item: { id: string } }).item;
    return { api, seeded, headers, project };
  }

  it("manages endpoints with encrypted auth secrets, SSRF guard, health test & deploy snippets", async () => {
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/healthz")) {
        return jsonResp({ ok: true, runtime: "onnx", loaded_models: ["v1"] });
      }
      if (url.endsWith("/v1/score")) {
        const body = JSON.parse(String(init?.body)) as { candidates: Array<{ item_id: string }> };
        return jsonResp({
          model_version: "v1",
          took_ms: 3.1,
          order: [...body.candidates].reverse().map((c, idx) => ({
            item_id: c.item_id,
            score: 0.9 - idx * 0.1,
            sub_scores: { ctr: 0.2, gmv: 99.0 },
          })),
        });
      }
      return jsonResp({ error: "not_found" }, 404);
    }) as typeof fetch;

    const { api, headers, project } = await setup(mockFetch);
    try {
      // SSRF guard: reject file:// and metadata host
      const badScheme = await api.app.request(
        `/v1/platform/projects/${project.id}/ranking/endpoints`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            name: "Bad",
            stage_kind: "rank",
            provider_mode: "external_http",
            endpoint_url: "file:///etc/passwd",
          }),
        },
      );
      expect(badScheme.status).toBe(422);

      const badMeta = await api.app.request(
        `/v1/platform/projects/${project.id}/ranking/endpoints`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            name: "Meta",
            stage_kind: "rank",
            provider_mode: "external_http",
            endpoint_url: "http://169.254.169.254/latest/meta-data",
          }),
        },
      );
      expect(badMeta.status).toBe(422);

      // Create valid endpoint with encrypted auth header
      const createRes = await api.app.request(
        `/v1/platform/projects/${project.id}/ranking/endpoints`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            name: "DeepFM Ranker",
            slug: "deepfm-v1",
            stage_kind: "rank",
            provider_mode: "verqua_ranker",
            endpoint_url: "http://ranker.internal/v1/score",
            auth_header: "Bearer super-secret-key",
            timeout_ms: 150,
            failure_policy: "fail_open",
            feature_fields: ["sales_30d", "ctr_7d"],
          }),
        },
      );
      expect(createRes.status).toBe(201);
      const created = ((await createRes.json()) as { item: Record<string, unknown> }).item;
      expect(created.has_auth_secret).toBe(true);
      expect(JSON.stringify(created)).not.toContain("super-secret-key");

      // Test connection & score probe
      const testRes = await api.app.request(`/v1/platform/ranking/endpoints/${created.id}/test`, {
        method: "POST",
        headers,
        body: JSON.stringify({ query: "headphones" }),
      });
      expect(testRes.status).toBe(200);
      const tested = (await testRes.json()) as {
        status: string;
        health: { ok: boolean; runtime: string };
        score_test: { ok: boolean; sub_scores_present: boolean };
      };
      expect(tested.status).toBe("healthy");
      expect(tested.health.ok).toBe(true);
      expect(tested.health.runtime).toBe("onnx");
      expect(tested.score_test.ok).toBe(true);
      expect(tested.score_test.sub_scores_present).toBe(true);

      // Deploy snippets
      const snipRes = await api.app.request(
        `/v1/platform/ranking/endpoints/${created.id}/deploy-snippets`,
        { headers },
      );
      expect(snipRes.status).toBe(200);
      const snip = (await snipRes.json()) as { snippets: Record<string, string> };
      expect(snip.snippets.docker_run).toContain("deepfm-v1");
      expect(snip.snippets.docker_compose).toContain("verqua-ranker");
      expect(snip.snippets.k8s_yaml).toContain("HorizontalPodAutoscaler");
      expect(snip.snippets.curl_test).toContain("protocol_version");

      // Pipeline catalog with project_id includes registered endpoint
      const catalogRes = await api.app.request(
        `/v1/rules/pipeline/catalog?project_id=${project.id}`,
        { headers },
      );
      expect(catalogRes.status).toBe(200);
      const catalog = (await catalogRes.json()) as {
        provider_slots: Array<{ kind: string; external: string[] }>;
        registered_endpoints: Array<{ slug: string }>;
      };
      expect(catalog.provider_slots.find((s) => s.kind === "rank")?.external).toContain("deepfm-v1");
      expect(catalog.registered_endpoints[0]?.slug).toBe("deepfm-v1");

      // Gateway delivery endpoint
      const delivRes = await api.app.request(
        `/v1/rules/delivery/ranking/endpoints/active?project_id=${project.id}`,
        { headers },
      );
      expect(delivRes.status).toBe(200);
      const deliv = (await delivRes.json()) as { endpoints: Array<{ slug: string }> };
      expect(deliv.endpoints[0]?.slug).toBe("deepfm-v1");
    } finally {
      await api.close();
    }
  });

  it("uploads ONNX artifact, serves manifest/binary, and executes live sandbox diff + fail-open", async () => {
    let failRanker = false;
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "http://ext-model.internal/v1/score") {
        if (failRanker) return jsonResp({ error: "boom" }, 500);
        const body = JSON.parse(String(init?.body)) as { candidates: Array<{ item_id: string }> };
        return jsonResp({
          model_version: "py-v1",
          order: [...body.candidates].reverse().map((c, idx) => ({
            item_id: c.item_id,
            score: 10 - idx * 0.1,
            sub_scores: { ctr: 0.31, cvr: 0.08 },
          })),
        });
      }
      return jsonResp({ ok: true }, 200);
    }) as typeof fetch;

    const { api, headers, project } = await setup(mockFetch);
    try {
      // Model & ONNX version upload
      const modelRes = await api.app.request(
        `/v1/platform/projects/${project.id}/ranking/models`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            name: "PyTorch ONNX Ranker",
            source_type: "byo_artifact",
            framework: "onnx",
          }),
        },
      );
      expect(modelRes.status).toBe(201);
      const model = ((await modelRes.json()) as { item: { id: string } }).item;

      const sampleBytes = new Uint8Array([0x08, 0x07, 0x12, 0x04, 0x74, 0x65, 0x73, 0x74]);
      const expectedSha = await sha256Hex(sampleBytes);
      const verRes = await api.app.request(`/v1/platform/ranking/models/${model.id}/versions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          artifact_format: "onnx",
          artifact_base64: Buffer.from(sampleBytes).toString("base64"),
          feature_schema: [{ name: "base_score" }],
          metrics: { ndcg_10: 0.812, baseline_ndcg_10: 0.721 },
        }),
      });
      expect(verRes.status).toBe(201);
      const version = ((await verRes.json()) as { item: { id: string; artifact_sha256: string } }).item;
      expect(version.artifact_sha256).toBe(expectedSha);

      // Binary artifact download
      const binRes = await api.app.request(`/v1/platform/ranking/versions/${version.id}/artifact`, {
        headers: { authorization: headers.authorization },
      });
      expect(binRes.status).toBe(200);
      expect(binRes.headers.get("x-verqua-sha256")).toBe(expectedSha);
      const downloaded = new Uint8Array(await binRes.arrayBuffer());
      expect(Array.from(downloaded)).toEqual(Array.from(sampleBytes));

      // Register endpoint bound to model/version & test manifest
      const epRes = await api.app.request(
        `/v1/platform/projects/${project.id}/ranking/endpoints`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            name: "Ext Ranker",
            slug: "ext-model",
            stage_kind: "rank",
            provider_mode: "verqua_ranker",
            endpoint_url: "http://ext-model.internal/v1/score",
            bound_model_id: model.id,
            bound_version_id: version.id,
          }),
        },
      );
      expect(epRes.status).toBe(201);

      const manifestRes = await api.app.request(
        `/v1/platform/ranking/endpoints/by-slug/ext-model/manifest?project_id=${project.id}`,
        { headers },
      );
      expect(manifestRes.status).toBe(200);
      const manifest = (await manifestRes.json()) as { artifact_download_path: string };
      expect(manifest.artifact_download_path).toContain(version.id);

      // Live Sandbox preview against mocked external ranker
      const sandboxRes = await api.app.request("/v1/rules/sandbox/preview", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          query: "耳机",
          top_k: 5,
          ranking_endpoint_slug: "ext-model",
        }),
      });
      const sandboxText = await sandboxRes.text();
      expect(sandboxRes.status, sandboxText).toBe(200);
      const preview = JSON.parse(sandboxText) as {
        serp_diff: { items: Array<{ item_id: string; sub_scores?: Record<string, number> }> };
        result: { stage_traces: Array<{ stage_id: string; status: string }> };
      };
      expect(preview.serp_diff.items[0]?.sub_scores).toEqual({ ctr: 0.31, cvr: 0.08 });
      expect(preview.result.stage_traces.find((t) => t.stage_id === "candidate_rank")?.status).toBe("ok");

      // Fail-open when external ranker errors
      failRanker = true;
      const failOpenRes = await api.app.request("/v1/rules/sandbox/preview", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          query: "耳机",
          top_k: 5,
          ranking_endpoint_slug: "ext-model",
        }),
      });
      expect(failOpenRes.status).toBe(200);
      const failedPreview = (await failOpenRes.json()) as {
        result: { stage_traces: Array<{ stage_id: string; status: string }> };
      };
      expect(failedPreview.result.stage_traces.find((t) => t.stage_id === "candidate_rank")?.status).toBe(
        "failed_open",
      );
    } finally {
      await api.close();
    }
  });

  it("builds position-debiased dataset, exports JSONL & Parquet, and completes Auto-LTR job lifecycle", async () => {
    const { api, seeded, headers, project } = await setup();
    try {
      const nowIso = new Date().toISOString();
      // Insert impression, click, and conversion events into tel_events
      await api.db.run(
        `INSERT INTO tel_events (id, tenant_id, project_id, event_id, event_name, occurred_at, received_at, unit_id, query, query_hash, trace_id, rank, item_id, dwell_ms, value, props_json, context_json, sample_weight, source)
         VALUES
           ('e1', ?, ?, 'ev_1', 'impression', ?, ?, 'u1', 'headphones', 'qh_1', 'trc_1', 3, 'sku_1', NULL, NULL, '{"base_score":12.1,"price":299}', '{"device":"mobile"}', 1, 'sdk'),
           ('e2', ?, ?, 'ev_2', 'click', ?, ?, 'u1', 'headphones', 'qh_1', 'trc_1', 3, 'sku_1', 4200, NULL, '{"price":299}', '{"device":"mobile"}', 1, 'sdk'),
           ('e3', ?, ?, 'ev_3', 'conversion', ?, ?, 'u1', 'headphones', 'qh_1', 'trc_1', 3, 'sku_1', NULL, 299, '{}', '{"device":"mobile"}', 1, 'sdk')`,
        [
          seeded.tenantId, project.id, nowIso, nowIso,
          seeded.tenantId, project.id, nowIso, nowIso,
          seeded.tenantId, project.id, nowIso, nowIso,
        ],
      );

      // Dataset health check warns when click count < 2000
      const healthRes = await api.app.request(
        `/v1/platform/projects/${project.id}/ranking/datasets/health`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ days: 7, objective_preset: "gmv", position_debiasing: true }),
        },
      );
      expect(healthRes.status).toBe(200);
      const health = (await healthRes.json()) as {
        stats: { total_rows: number; click_count: number; conversion_count: number; warnings: Array<{ code: string }> };
        sample_rows: Array<{ position_weight: number; gmv: number; rank: number }>;
      };
      expect(health.stats.total_rows).toBe(1);
      expect(health.stats.click_count).toBe(1);
      expect(health.stats.conversion_count).toBe(1);
      expect(health.stats.warnings.some((w) => w.code === "low_click_volume")).toBe(true);
      expect(health.sample_rows[0]?.rank).toBe(3);
      expect(health.sample_rows[0]?.position_weight).toBeGreaterThan(1);
      expect(health.sample_rows[0]?.gmv).toBe(299);

      // JSONL export
      const jsonlRes = await api.app.request(
        `/v1/platform/projects/${project.id}/ranking/datasets/export`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ format: "jsonl", days: 7, objective_preset: "gmv" }),
        },
      );
      expect(jsonlRes.status).toBe(200);
      const lines = (await jsonlRes.text()).trim().split("\n");
      expect(lines).toHaveLength(1);
      const row = JSON.parse(lines[0]!) as { item_id: string; position_weight: number; gmv: number };
      expect(row.item_id).toBe("sku_1");
      expect(row.gmv).toBe(299);

      // Parquet export: valid PAR1 magic header & footer
      const pqRes = await api.app.request(
        `/v1/platform/projects/${project.id}/ranking/datasets/export`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ format: "parquet", days: 7, objective_preset: "gmv" }),
        },
      );
      expect(pqRes.status).toBe(200);
      const pqBytes = new Uint8Array(await pqRes.arrayBuffer());
      expect(new TextDecoder().decode(pqBytes.slice(0, 4))).toBe("PAR1");
      expect(new TextDecoder().decode(pqBytes.slice(-4))).toBe("PAR1");

      // Training job lifecycle: create -> claim -> progress -> complete
      const startRes = await api.app.request(
        `/v1/platform/projects/${project.id}/ranking/training-jobs`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            model_name: "Auto GMV LightGBM",
            framework: "lightgbm",
            objective_preset: "gmv",
            days: 30,
          }),
        },
      );
      expect(startRes.status).toBe(201);
      const job = ((await startRes.json()) as { item: { id: string; status: string; model_id: string } }).item;
      expect(job.status).toBe("queued");

      const claimRes = await api.app.request("/v1/platform/ranking/trainer/claim", {
        method: "POST",
        headers,
      });
      expect(claimRes.status).toBe(200);
      const claimed = ((await claimRes.json()) as { item: { id: string; status: string } }).item;
      expect(claimed.id).toBe(job.id);
      expect(claimed.status).toBe("exporting");

      const progRes = await api.app.request(`/v1/platform/ranking/training-jobs/${job.id}/progress`, {
        method: "POST",
        headers,
        body: JSON.stringify({ status: "training", progress_pct: 60, logs_tail: "fold 2/3" }),
      });
      expect(progRes.status).toBe(200);

      const compRes = await api.app.request(`/v1/platform/ranking/training-jobs/${job.id}/complete`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          artifact_format: "onnx",
          artifact_base64: Buffer.from("onnx-binary").toString("base64"),
          metrics: { ndcg_10: 0.84, baseline_ndcg_10: 0.75, expected_gmv_lift: 12.0 },
        }),
      });
      expect(compRes.status).toBe(200);
      const completed = (await compRes.json()) as {
        item: { status: string; progress_pct: number; result_version_id: string };
        version: { version: string };
      };
      expect(completed.item.status).toBe("succeeded");
      expect(completed.item.progress_pct).toBe(100);
      expect(completed.version.version).toBe("v1");
    } finally {
      await api.close();
    }
  });

  it("merges real eval_gold_labels into dataset rows and reports gold_label_count", async () => {
    const { api, seeded, headers, project } = await setup();
    try {
      const nowIso = new Date().toISOString();
      const goldHash = "qh_gold_test_1";
      await api.db.run(
        `INSERT INTO eval_queries
           (id, tenant_id, project_id, text, query_hash, category, query_type, daily_pv, created_at)
         VALUES ('eq_gold_1', ?, ?, 'gold headphones', ?, '数码', 'head', 1200, ?)`,
        [seeded.tenantId, project.id, goldHash, nowIso],
      );
      await api.db.run(
        `INSERT INTO eval_gold_labels
           (id, tenant_id, project_id, query_id, item_id, grade, source, active, category, price, created_at, updated_at)
         VALUES
           ('egl_gold_1', ?, ?, 'eq_gold_1', 'sku_gold_merged', 3, 'reconciled', 1, '数码', '299', ?, ?),
           ('egl_gold_2', ?, ?, 'eq_gold_1', 'sku_gold_only', 2, 'standard_bank', 1, '服饰', '88.5', ?, ?)`,
        [
          seeded.tenantId, project.id, nowIso, nowIso,
          seeded.tenantId, project.id, nowIso, nowIso,
        ],
      );
      // A telemetry bucket for the same (query_hash, item_id) should receive gold_grade + gold features.
      await api.db.run(
        `INSERT INTO tel_events (id, tenant_id, project_id, event_id, event_name, occurred_at, received_at, unit_id, query, query_hash, trace_id, rank, item_id, props_json, context_json, sample_weight, source)
         VALUES ('eg_imp_1', ?, ?, 'ev_gold_1', 'impression', ?, ?, 'u1', 'gold headphones', ?, 'trc_gold_1', 1, 'sku_gold_merged', '{"base_score":2.5,"ctr_7d":0.12}', '{"device":"mobile"}', 1, 'sdk')`,
        [seeded.tenantId, project.id, nowIso, nowIso, goldHash],
      );

      const healthRes = await api.app.request(
        `/v1/platform/projects/${project.id}/ranking/datasets/health`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ days: 7, objective_preset: "ctr", include_gold_labels: true }),
        },
      );
      expect(healthRes.status).toBe(200);
      const health = (await healthRes.json()) as {
        stats: { gold_label_count: number; total_rows: number; feature_missing_rate: number };
      };
      expect(health.stats.gold_label_count).toBe(2);
      expect(health.stats.total_rows).toBe(2);
      expect(health.stats.feature_missing_rate).toBe(0);

      const exportRes = await api.app.request(
        `/v1/platform/projects/${project.id}/ranking/datasets/export`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ format: "jsonl", days: 7, objective_preset: "ctr" }),
        },
      );
      expect(exportRes.status).toBe(200);
      const rows = (await exportRes.text())
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as {
          item_id: string;
          gold_grade: number;
          features: Record<string, unknown>;
        });
      const merged = rows.find((row) => row.item_id === "sku_gold_merged");
      expect(merged?.gold_grade).toBe(3);
      expect(merged?.features.category).toBe("数码");
      expect(merged?.features.price).toBe(299);
      const goldOnly = rows.find((row) => row.item_id === "sku_gold_only");
      expect(goldOnly?.gold_grade).toBe(2);
      expect(goldOnly?.features).toMatchObject({
        gold_source: "eval",
        category: "服饰",
        price: 88.5,
      });
    } finally {
      await api.close();
    }
  });

  it("exposes trainer_configured and bound_pipelines on model detail and training jobs", async () => {
    const { api, seeded, headers, project } = await setup();
    try {
      const createModel = await api.app.request(
        `/v1/platform/projects/${project.id}/ranking/models`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            name: "Bound LTR Model",
            slug: "bound-ltr",
            source_type: "auto_ltr",
            framework: "lightgbm",
            objective_preset: "gmv",
          }),
        },
      );
      expect(createModel.status).toBe(201);
      const model = ((await createModel.json()) as { item: { id: string } }).item;
      const versionRes = await api.app.request(`/v1/platform/ranking/models/${model.id}/versions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          version: "v1",
          artifact_format: "onnx",
          artifact_base64: Buffer.from("onnx-bound").toString("base64"),
          metrics: { ndcg_10: 0.85 },
        }),
      });
      expect(versionRes.status).toBe(201);
      const version = ((await versionRes.json()) as { item: { id: string } }).item;
      const endpointRes = await api.app.request(
        `/v1/platform/projects/${project.id}/ranking/endpoints`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            name: "Bound Ranker",
            slug: "bound-ranker",
            stage_kind: "rank",
            provider_mode: "verqua_ranker",
            endpoint_url: "http://ranker.internal/v1/score",
            bound_model_id: model.id,
            bound_version_id: version.id,
          }),
        },
      );
      expect(endpointRes.status).toBe(201);

      const nowIso = new Date().toISOString();
      const definition = JSON.stringify({
        schema_version: "1.0",
        pipeline_id: "bound-ltr",
        pipeline_version: "pl-bound-ltr-v1",
        stages: [
          { stage_id: "primary_recall", kind: "recall", provider: "adapter" },
          { stage_id: "ltr_rank", kind: "rank", provider: "bound-ranker" },
        ],
      });
      await api.db.run(
        `INSERT INTO rule_pipeline_profiles
           (id, tenant_id, project_id, slug, name, description, draft_definition_json, active_version, is_default, next_seq, created_by, created_at, updated_at)
         VALUES ('rpp_bound', ?, ?, 'bound-ltr', 'Bound LTR Pipeline', NULL, ?, NULL, 0, 2, 'u1', ?, ?)`,
        [seeded.tenantId, project.id, definition, nowIso, nowIso],
      );
      await api.db.run(
        `INSERT INTO rule_pipeline_versions
           (id, tenant_id, project_id, profile_id, slug, pipeline_version, seq, definition_json, status, created_by, created_at)
         VALUES ('rpv_bound_1', ?, ?, 'rpp_bound', 'bound-ltr', 'pl-bound-ltr-v1', 1, ?, 'published_experiment', 'u1', ?)`,
        [seeded.tenantId, project.id, definition, nowIso],
      );

      const detailRes = await api.app.request(`/v1/platform/ranking/models/${model.id}`, {
        headers,
      });
      expect(detailRes.status).toBe(200);
      const detail = (await detailRes.json()) as {
        trainer_configured: boolean;
        bound_pipelines: Array<{
          profile_slug: string;
          pipeline_version: string;
          status: string;
          endpoint_slugs: string[];
        }>;
      };
      expect(typeof detail.trainer_configured).toBe("boolean");
      expect(detail.trainer_configured).toBe(
        Boolean(process.env.VERQUA_TRAINER_URL?.trim()),
      );
      expect(detail.bound_pipelines).toContainEqual(
        expect.objectContaining({
          profile_slug: "bound-ltr",
          pipeline_version: "pl-bound-ltr-v1",
          status: "published_experiment",
          endpoint_slugs: ["bound-ranker"],
        }),
      );

      const startJobRes = await api.app.request(
        `/v1/platform/projects/${project.id}/ranking/training-jobs`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            model_id: model.id,
            framework: "lightgbm",
            objective_preset: "gmv",
            days: 7,
          }),
        },
      );
      expect(startJobRes.status).toBe(201);
      const started = (await startJobRes.json()) as {
        item: { status: string };
        trainer_configured: boolean;
      };
      expect(started.item.status).toBe("queued");
      expect(typeof started.trainer_configured).toBe("boolean");
      expect(started.trainer_configured).toBe(Boolean(process.env.VERQUA_TRAINER_URL?.trim()));

      const listJobsRes = await api.app.request(
        `/v1/platform/projects/${project.id}/ranking/training-jobs`,
        { headers },
      );
      expect(listJobsRes.status).toBe(200);
      const listed = (await listJobsRes.json()) as {
        items: unknown[];
        trainer_configured: boolean;
      };
      expect(listed.items).toHaveLength(1);
      expect(typeof listed.trainer_configured).toBe("boolean");
    } finally {
      await api.close();
    }
  });

  it("carries supports_personalization and profile_fields through DTO, delivery, ETag and RulePilotClient", async () => {
    const { api, headers, project } = await setup();
    try {
      const createRes = await api.app.request(
        `/v1/platform/projects/${project.id}/ranking/endpoints`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            name: "Pers Rerank",
            slug: "pers-rerank-v1",
            stage_kind: "rerank",
            provider_mode: "external_http",
            endpoint_url: "https://pers-ranker.example.com/score",
            supports_personalization: true,
            profile_fields: ["preferred_brands", "price_band"],
          }),
        },
      );
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as {
        item?: { id: string; supports_personalization: boolean; profile_fields: string[] };
        id?: string;
      };
      const dto = created.item ?? (created as unknown as { id: string; supports_personalization: boolean; profile_fields: string[] });
      expect(dto.supports_personalization).toBe(true);
      expect(dto.profile_fields).toEqual(["preferred_brands", "price_band"]);
      const endpointId = dto.id;

      const deliv1 = await api.app.request(
        `/v1/rules/delivery/ranking/endpoints/active?project_id=${project.id}`,
        { headers },
      );
      expect(deliv1.status).toBe(200);
      const etag1 = deliv1.headers.get("etag");
      const d1 = (await deliv1.json()) as { endpoints: Array<{ slug: string; supports_personalization?: boolean; profile_fields?: string[] }> };
      const entry = d1.endpoints.find((e) => e.slug === "pers-rerank-v1");
      expect(entry?.supports_personalization).toBe(true);
      expect(entry?.profile_fields).toEqual(["preferred_brands", "price_band"]);

      const patchRes = await api.app.request(`/v1/platform/ranking/endpoints/${endpointId}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ supports_personalization: false }),
      });
      expect(patchRes.status).toBe(200);

      const deliv2 = await api.app.request(
        `/v1/rules/delivery/ranking/endpoints/active?project_id=${project.id}`,
        { headers },
      );
      const etag2 = deliv2.headers.get("etag");
      expect(etag2).toBeTruthy();
      expect(etag2).not.toBe(etag1);

      const { createRulePilotClient } = await import("@verqua/runtime");
      const client = createRulePilotClient({
        baseUrl: "http://verqua.test",
        apiBasePath: "/v1/rules/delivery",
        deliveryToken: "test-token",
        projectId: project.id,
        startPolling: false,
        fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
          const u = new URL(String(input));
          return api.app.request(`${u.pathname}${u.search}`, {
            method: init?.method ?? "GET",
            headers: { ...(init?.headers as Record<string, string> | undefined), ...headers },
          });
        }) as never,
      });
      const fetched = await client.getActiveRankingEndpoints(true);
      const fEntry = fetched?.find((e) => e.slug === "pers-rerank-v1");
      expect(fEntry?.supports_personalization).toBe(false);
      expect(fEntry?.profile_fields).toEqual(["preferred_brands", "price_band"]);
    } finally {
      await api.close();
    }
  });


  it("exports user context and cross features only when includeUserContext is enabled", async () => {
    const { api, seeded, project } = await setup();
    try {
      const nowIso = new Date().toISOString();
      await api.db.run(
        `INSERT INTO tel_events (id, tenant_id, project_id, event_id, event_name, occurred_at, received_at, unit_id, query, query_hash, trace_id, rank, item_id, dwell_ms, value, props_json, context_json, sample_weight, source)
         VALUES ('ep1', ?, ?, 'ev_p1', 'impression', ?, ?, 'raw-user-42', '跑鞋', 'qh_shoe', 'trc_shoe', 1, 'sku_shoe', NULL, NULL, '{"brand":"Asics","category":"running_shoes","price":600,"base_score":2.5,"personalization_delta":0.4,"phone":"13800001111"}', '{"device":"mobile","cohort":"active"}', 1, 'sdk')`,
        [seeded.tenantId, project.id, nowIso, nowIso],
      );
      const { buildRankingDataset, serializeDatasetParquet, serializeDatasetJsonl } = await import("../src/ranking/datasets.js");
      const { computeUserIdHash, computeUserItemCrossFeatures } = await import("@verqua/shared");
      void computeUserItemCrossFeatures;
      const hash = computeUserIdHash("raw-user-42");

      const baseDs = await buildRankingDataset(api.db, {
        tenantId: seeded.tenantId,
        projectId: project.id,
        days: 7,
      });
      expect(baseDs.rows).toHaveLength(1);
      expect("user_profile_json" in baseDs.rows[0]!).toBe(false);
      expect("brand_match_score" in baseDs.rows[0]!).toBe(false);

      const profile = {
        source: "telemetry_builtin" as const,
        preferred_brands: [{ key: "Asics", weight: 1 }],
        preferred_categories: [{ key: "running_shoes", weight: 0.8 }],
        price_band: { min: 400, max: 800, median: 600 },
        tags: [],
      };
      const ds = await buildRankingDataset(api.db, {
        tenantId: seeded.tenantId,
        projectId: project.id,
        days: 7,
        includeUserContext: true,
        loadUserProfiles: async () =>
          new Map([
            [
              hash,
              {
                user_id_hash: hash,
                cohort: "active" as const,
                interaction_count: 5,
                profile,
                recent_interactions: [
                  { item_id: "sku_shoe", category: "running_shoes", brand: "Asics", price: 600, event: "click", ts: nowIso },
                ],
                purchased_item_ids: [],
                last_event_at: nowIso,
                updated_at: nowIso,
              },
            ],
          ]),
      });
      const row = ds.rows[0]!;
      expect(row.user_id_hash).toBe(hash);
      expect(row.user_id_hash).not.toBe("raw-user-42");
      expect(row.cohort).toBe("active");
      expect(row.base_score).toBe(2.5);
      expect(row.personalization_delta).toBe(0.4);
      expect(row.brand_match_score).toBe(1);
      expect(row.category_match_score).toBe(0.8);
      expect(row.price_zscore_to_user).toBe(0);
      expect(row.user_profile_json).toContain("Asics");
      expect(row.recent_clicks_json).toContain("sku_shoe");
      expect(serializeDatasetJsonl(ds.rows)).not.toContain("13800001111");

      const pqDefault = serializeDatasetParquet(baseDs.rows);
      const pqCtx = serializeDatasetParquet(ds.rows, { includeUserContext: true });
      expect(Buffer.from(pqDefault).includes(Buffer.from("brand_match_score"))).toBe(false);
      expect(Buffer.from(pqCtx).includes(Buffer.from("brand_match_score"))).toBe(true);
      expect(Buffer.from(pqCtx).includes(Buffer.from("user_profile_json"))).toBe(true);
      expect(new TextDecoder().decode(pqCtx.slice(0, 4))).toBe("PAR1");
      expect(new TextDecoder().decode(pqCtx.slice(-4))).toBe("PAR1");
    } finally {
      await api.close();
    }
  });


  it("enriches ranking dataset export with item viewable CTR features", async () => {
    const { api, seeded, headers, project } = await setup();
    try {
      const keyRes = await api.app.request(
        "/v1/telemetry/ingest-keys",
        {
          method: "POST",
          headers,
          body: JSON.stringify({ project_id: project.id, name: "feature sdk" }),
        },
      );
      expect(keyRes.status).toBe(201);
      const ingestKey = ((await keyRes.json()) as { key: string }).key;
      const nowMs = Date.now();
      const occurredAt = new Date(nowMs - 60_000).toISOString();
      const ingestRes = await api.app.request("/v1/telemetry/events", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-verqua-ingest-key": ingestKey,
        },
        body: JSON.stringify({
          events: [
            {
              event_id: "ev_feat_search",
              event_name: "search",
              occurred_at: occurredAt,
              unit_id: "u1",
              query: "headphones",
              result_count: 10,
            },
            {
              event_id: "ev_feat_imp_1",
              event_name: "impression",
              occurred_at: occurredAt,
              unit_id: "u1",
              query: "headphones",
              trace_id: "trc_feat",
              rank: 2,
              item_id: "sku_feat",
            },
            {
              event_id: "ev_feat_imp_2",
              event_name: "impression",
              occurred_at: occurredAt,
              unit_id: "u2",
              query: "headphones",
              trace_id: "trc_feat_2",
              rank: 2,
              item_id: "sku_feat",
            },
            {
              event_id: "ev_feat_click",
              event_name: "click",
              occurred_at: occurredAt,
              unit_id: "u1",
              query: "headphones",
              trace_id: "trc_feat",
              rank: 2,
              item_id: "sku_feat",
            },
          ],
        }),
      });
      expect(ingestRes.status).toBe(200);
      expect(await ingestRes.json()).toMatchObject({ accepted: 4, invalid: 0 });

      const exportRes = await api.app.request(
        `/v1/platform/projects/${project.id}/ranking/datasets/export`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ format: "jsonl", days: 7, objective_preset: "ctr" }),
        },
      );
      expect(exportRes.status).toBe(200);
      const rows = (await exportRes.text())
        .trim()
        .split("\n")
        .map(
          (line) =>
            JSON.parse(line) as {
              item_id: string;
              query_hash: string;
              features: Record<string, unknown>;
            },
        );
      const row = rows.find((entry) => entry.item_id === "sku_feat");
      expect(row).toBeDefined();
      expect(typeof row!.features.ctr_7d).toBe("number");
      expect(typeof row!.features.ctr_30d).toBe("number");
      expect(typeof row!.features.query_item_ctr).toBe("number");
      expect(row!.features.ctr_7d as number).toBeGreaterThan(0);
      expect(row!.features.ctr_7d as number).toBeLessThan(1);

      const healthRes = await api.app.request(
        `/v1/platform/projects/${project.id}/ranking/datasets/health`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ days: 7, objective_preset: "ctr" }),
        },
      );
      expect(healthRes.status).toBe(200);
      const health = (await healthRes.json()) as {
        stats: { feature_preview: string[] };
      };
      expect(health.stats.feature_preview).toEqual(
        expect.arrayContaining(["ctr_7d", "ctr_30d", "query_item_ctr"]),
      );
    } finally {
      await api.close();
    }
  });

});
