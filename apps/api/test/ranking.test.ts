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
});
