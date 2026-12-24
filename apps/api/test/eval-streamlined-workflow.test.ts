import { describe, expect, it } from "vitest";
import { createApi } from "../src/index.js";
import {
  DEMO_ADMIN_EMAIL,
  DEMO_ADMIN_PASSWORD,
  DEMO_TENANT_SLUG,
  seedDemoData,
} from "../src/seed.js";
import {
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
  seedTenant,
} from "./helpers.js";

function postJson(body: unknown, token?: string) {
  return {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  };
}

describe("eval streamlined workflow API integration", () => {
  it("previews/creates Telemetry Query Sets with a Cases cluster filter and pushes gate regressions to Cases", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    try {
      const seeded = await seedTenant(api.db);
      const token = seeded.token;
      const connectorRes = await api.app.request(
        "/api/platform/connectors",
        postJson({ name: "Integration Demo", type: "demo", is_default: true }, token),
      );
      expect(connectorRes.status).toBe(201);
      const connector = ((await connectorRes.json()) as { item: { id: string } }).item;
      const projectRes = await api.app.request(
        "/api/platform/projects",
        postJson(
          {
            name: "Integration Search",
            slug: "integration-search",
            primary_connector_id: connector.id,
            is_default: true,
          },
          token,
        ),
      );
      expect(projectRes.status).toBe(201);
      const project = ((await projectRes.json()) as { item: { id: string } }).item;

      await api.services.telemetry.ingestEvents(seeded.tenantId, project.id, {
        events: [
          {
            event_id: "evt_int_1",
            event_name: "search",
            occurred_at: "2026-12-23T10:00:00.000Z",
            unit_id: "u1",
            query: "降噪耳机",
            result_count: 0,
          },
          {
            event_id: "evt_int_2",
            event_name: "search",
            occurred_at: "2026-12-23T11:00:00.000Z",
            unit_id: "u2",
            query: "蓝牙音箱",
            result_count: 5,
          },
          {
            event_id: "evt_int_3",
            event_name: "click",
            occurred_at: "2026-12-23T11:01:00.000Z",
            unit_id: "u2",
            query: "蓝牙音箱",
            rank: 1,
            item_id: "sku_1",
          },
        ],
      });

      const window = {
        from: "2026-12-23T00:00:00.000Z",
        to: "2026-12-24T00:00:00.000Z",
      };
      const previewRes = await api.app.request(
        `/api/eval/projects/${project.id}/query-sets/telemetry/preview`,
        postJson({ ...window, preset: "top_pv" }, token),
      );
      expect(previewRes.status).toBe(200);
      const preview = (await previewRes.json()) as {
        known: boolean;
        items: Array<{ query: string; window_pv: number; zero_result_rate: number }>;
      };
      expect(preview.known).toBe(true);
      expect(preview.items.map((i) => i.query).sort()).toEqual(["蓝牙音箱", "降噪耳机"]);
      const noisy = preview.items.find((i) => i.query === "降噪耳机")!;
      expect(noisy).toMatchObject({ window_pv: 1, zero_result_rate: 1 });

      const createRes = await api.app.request(
        `/api/eval/projects/${project.id}/query-sets/telemetry`,
        postJson({ ...window, preset: "zero_result", name: "零结果埋点集" }, token),
      );
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as {
        item: { id: string; method: string; name: string };
        summary: { known: boolean };
      };
      expect(created.item).toMatchObject({
        name: "零结果埋点集",
        method: "telemetry",
      });
      expect(created.summary.known).toBe(true);

      // Ingest a case so deterministic clustering yields a cluster for the filter.
      await api.services.cases.ingestBadcases(seeded.tenantId, {
        project_id: project.id,
        source: "online_signal",
        batch_id: "int_cases",
        items: [{ query: "降噪耳机", affected_pv: 50 }],
      });
      const clusters = await api.services.cases.listClusters(seeded.tenantId, {
        project_id: project.id,
      });
      expect(clusters.length).toBeGreaterThan(0);
      const clusterId = clusters[0]!.cluster_id;
      const clusteredRes = await api.app.request(
        `/api/eval/projects/${project.id}/query-sets/telemetry/preview`,
        postJson(
          { ...window, preset: "top_pv", cluster_id: clusterId },
          token,
        ),
      );
      expect(clusteredRes.status).toBe(200);
      const clustered = (await clusteredRes.json()) as {
        cluster: { cluster_id: string; title: string } | null;
        items: Array<{ query: string }>;
      };
      expect(clustered.cluster?.cluster_id).toBe(clusterId);
      expect(clustered.items.map((i) => i.query)).toEqual(["降噪耳机"]);

      // Gate regressed query push via apps/api seam creates a case with gate metadata.
      const roundRes = await api.app.request(
        `/api/eval/projects/${project.id}/rounds`,
        postJson(
          {
            name: "Gate regression source round",
            queries: [
              {
                query: "降噪耳机",
                items: [{ item_id: "sku_a", title: "降噪耳机 A", rank: 1 }],
              },
            ],
          },
          token,
        ),
      );
      expect(roundRes.status).toBe(201);
      const round = (await roundRes.json()) as {
        round: { id: string };
        queries: Array<{ id: string }>;
      };
      const at = "2026-12-24T00:00:00.000Z";
      await api.db.run(
        `INSERT INTO eval_gate_runs
         (id, tenant_id, project_id, idempotency_key, request_fingerprint, mode, status, verdict,
          source_ref, baseline_round_id, candidate_round_id, thresholds, metrics, failed_checks,
          regressed_queries, callback_url, error_code, created_at, updated_at, completed_at)
         VALUES ('gate_int', ?, ?, 'gate-int', 'fp', 'fast_llm', 'completed', 'fail',
          ?, NULL, ?, '{}', ?, '[]', ?, NULL, NULL, ?, ?, ?)`,
        [
          seeded.tenantId,
          project.id,
          JSON.stringify({
            system: "rulepilot",
            ruleset_id: "rs_int",
            ruleset_version: "rp-int-v1",
            query_set_id: created.item.id,
          }),
          round.round.id,
          JSON.stringify({ ndcg_delta: -0.1, regressed_query_count: 1 }),
          JSON.stringify([
            {
              query_id: round.queries[0]!.id,
              query: "降噪耳机",
              role: "target",
              base_score: 0.8,
              target_score: 0.5,
              delta: -0.3,
            },
          ]),
          at,
          at,
          at,
        ],
      );
      const pushRes = await api.app.request(
        "/api/eval/gates/gate_int/push-to-cases",
        postJson({ queries: ["降噪耳机"] }, token),
      );
      expect(pushRes.status).toBe(200);
      const pushBody = (await pushRes.json()) as {
        pushed: number;
        cluster_ids: string[];
      };
      expect(pushBody.pushed).toBeGreaterThan(0);
      expect(pushBody.cluster_ids.length).toBeGreaterThan(0);
      const caseRow = await api.db.get<{ metadata_json: string }>(
        "SELECT metadata_json FROM case_items WHERE query = '降噪耳机' ORDER BY created_at DESC LIMIT 1",
      );
      expect(caseRow).toBeTruthy();
      const metadata = JSON.parse(caseRow!.metadata_json) as Record<string, unknown>;
      expect(metadata.gate_run_id).toBe("gate_int");
    } finally {
      await api.close();
    }
  });

  it("replays published ruleset and pipeline targets for connector round comparison and rejects unpublished targets", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    try {
      // Empty demoSearchUrl makes the seeded demo connector resolve to the
      // in-process demo engine, keeping this integration test independent of
      // a separately running demo-search HTTP server.
      await seedDemoData(api.db, {
        now: () => new Date("2026-12-20T08:00:00.000Z"),
        demoSearchUrl: "",
      });
      const loginRes = await api.app.request(
        "/api/platform/auth/login",
        postJson({
          email: DEMO_ADMIN_EMAIL,
          password: DEMO_ADMIN_PASSWORD,
          tenant_slug: DEMO_TENANT_SLUG,
        }),
      );
      const token = ((await loginRes.json()) as { token: string }).token;

      const rulesetRound = await api.app.request(
        "/api/eval/projects/proj_demo_main/rounds",
        postJson(
          {
            name: "规则集离线对比",
            source_mode: "connector",
            top_k: 2,
            queries: ["降噪耳机"],
            comparison_target: {
              type: "ruleset",
              ruleset_id: "rs_demo_main",
              ruleset_version: "rp-main-search-main-v1",
            },
          },
          token,
        ),
      );
      expect(rulesetRound.status).toBe(201);
      const rulesetBody = (await rulesetRound.json()) as {
        round: { id: string };
        queries: Array<{ items: Array<{ title: string }> }>;
        comparison: { baseline_round_id: string; target: { type: string } };
      };
      expect(rulesetBody.comparison.target.type).toBe("ruleset");
      expect(rulesetBody.comparison.baseline_round_id).toBeTruthy();
      expect(rulesetBody.queries[0]!.items.length).toBeGreaterThan(0);

      const pipelineRound = await api.app.request(
        "/api/eval/projects/proj_demo_main/rounds",
        postJson(
          {
            name: "管线离线对比",
            source_mode: "connector",
            top_k: 2,
            queries: ["降噪耳机"],
            comparison_target: {
              type: "pipeline",
              profile: "semantic-rerank",
              version: "pl-semantic-rerank-v1",
            },
          },
          token,
        ),
      );
      expect(pipelineRound.status).toBe(201);
      const pipelineBody = (await pipelineRound.json()) as {
        comparison: { target: { type: string; profile?: string; version?: string } };
      };
      expect(pipelineBody.comparison.target).toMatchObject({
        type: "pipeline",
        profile: "semantic-rerank",
        version: "pl-semantic-rerank-v1",
      });

      const combinedRound = await api.app.request(
        "/api/eval/projects/proj_demo_main/rounds",
        postJson(
          {
            name: "联合离线对比",
            source_mode: "connector",
            top_k: 2,
            queries: ["降噪耳机"],
            comparison_target: {
              type: "combined",
              ruleset_id: "rs_demo_main",
              ruleset_version: "rp-main-search-main-v1",
              pipeline: {
                profile: "semantic-rerank",
                version: "pl-semantic-rerank-v1",
              },
            },
          },
          token,
        ),
      );
      expect(combinedRound.status).toBe(201);
      const combinedBody = (await combinedRound.json()) as {
        queries: Array<{ items: Array<{ title: string }> }>;
        comparison: {
          baseline_round_id: string;
          target: {
            type: string;
            ruleset_version?: string;
            pipeline?: { profile?: string; version?: string };
          };
        };
      };
      expect(combinedBody.comparison.baseline_round_id).toBeTruthy();
      expect(combinedBody.comparison.target).toMatchObject({
        type: "combined",
        ruleset_version: "rp-main-search-main-v1",
        pipeline: { profile: "semantic-rerank", version: "pl-semantic-rerank-v1" },
      });
      expect(combinedBody.queries[0]!.items.length).toBeGreaterThan(0);

      const draftRound = await api.app.request(
        "/api/eval/projects/proj_demo_main/rounds",
        postJson(
          {
            name: "草稿规则集对比",
            source_mode: "connector",
            queries: ["降噪耳机"],
            comparison_target: {
              type: "ruleset",
              ruleset_version: "rp-main-search-main-v2",
            },
          },
          token,
        ),
      );
      expect(draftRound.status).toBe(422);
      expect(await draftRound.json()).toMatchObject({ error: "ruleset_not_published" });

      const draftPipeline = await api.app.request(
        "/api/eval/projects/proj_demo_main/rounds",
        postJson(
          {
            name: "未发布管线对比",
            source_mode: "connector",
            queries: ["降噪耳机"],
            comparison_target: {
              type: "pipeline",
              profile: "semantic-rerank",
              version: "pl-semantic-rerank-v2",
            },
          },
          token,
        ),
      );
      expect(draftPipeline.status).toBe(422);
      expect(await draftPipeline.json()).toMatchObject({ error: "pipeline_not_published" });
    } finally {
      await api.close();
    }
  });
});
