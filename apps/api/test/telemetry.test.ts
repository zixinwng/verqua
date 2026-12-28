import { describe, expect, it } from "vitest";
import { queryHash } from "@verqua/shared";
import { createApi } from "../src/index.js";
import { MIGRATION_ORDER } from "../src/bootstrap.js";
import {
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
  seedTenant,
} from "./helpers.js";

function postJson(body: unknown, token?: string, extraHeaders: Record<string, string> = {}) {
  return {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  };
}

async function setupProject(api: Awaited<ReturnType<typeof createApi>>, token: string) {
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const connectorRes = await api.app.request("/v1/platform/connectors", {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "Demo", type: "demo", is_default: true }),
  });
  expect(connectorRes.status).toBe(201);
  const connector = ((await connectorRes.json()) as { item: { id: string } }).item;
  const projectRes = await api.app.request("/v1/platform/projects", {
    method: "POST",
    headers,
    body: JSON.stringify({
      name: "Main Search",
      slug: "main-search",
      primary_connector_id: connector.id,
      is_default: true,
    }),
  });
  expect(projectRes.status).toBe(201);
  return { headers, project: ((await projectRes.json()) as { item: { id: string } }).item };
}

describe("telemetry API integration", () => {
  it("runs the admin key -> SDK ingest -> metrics read loop under both API prefixes", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    try {
      const seeded = await seedTenant(api.db);
      const { project } = await setupProject(api, seeded.token);
      const token = seeded.token;

      expect(MIGRATION_ORDER).toEqual([
        "platform",
        "telemetry",
        "eval",
        "cases",
        "rules",
        "experiments",
      ]);
      const tables = await api.db.all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'tel_%' OR name = 'change_requests')",
      );
      expect(tables.map((row) => row.name).sort()).toEqual(
        [
          "tel_events",
          "tel_ingest_keys",
          "tel_metrics_sources",
          "tel_metrics_sync_runs",
          "tel_user_profiles",
          "tel_query_metrics_daily",
          "tel_query_metrics_hourly",
          "tel_item_daily_stats",
          "change_requests",
        ].sort(),
      );

      const keyRes = await api.app.request(
        "/v1/telemetry/ingest-keys",
        postJson({ project_id: project.id, name: "web sdk" }, token),
      );
      expect(keyRes.status).toBe(201);
      const key = ((await keyRes.json()) as { key: string }).key;

      const ingestRes = await api.app.request(
        "/v1/telemetry/events",
        postJson(
          {
            events: [
              {
                event_id: "evt_api_1",
                event_name: "search",
                occurred_at: "2026-12-23T10:00:00.000Z",
                unit_id: "u1",
                query: "降噪耳机",
                result_count: 0,
              },
              {
                event_id: "evt_api_2",
                event_name: "click",
                occurred_at: "2026-12-23T10:01:00.000Z",
                unit_id: "u1",
                query: "降噪耳机",
                rank: 1,
                item_id: "sku_1",
              },
            ],
          },
          undefined,
          { "x-verqua-ingest-key": key },
        ),
      );
      expect(ingestRes.status).toBe(200);
      expect(await ingestRes.json()).toMatchObject({
        accepted: 2,
        invalid: 0,
        duplicates: 0,
      });

      // /api alias reads the same metrics.
      const metricsRes = await api.app.request(
        `/api/telemetry/metrics/queries?project_id=${project.id}&query_hash=${queryHash("降噪耳机")}&from=2026-12-23T00:00:00.000Z&to=2026-12-24T00:00:00.000Z&granularity=day`,
        { headers: { authorization: `Bearer ${token}` } },
      );
      expect(metricsRes.status).toBe(200);
      expect(await metricsRes.json()).toMatchObject({
        items: [
          {
            query_hash: queryHash("降噪耳机"),
            known: true,
            buckets: [
              {
                pv: 1,
                zero_result_count: 1,
                clicks: 1,
                ctr: 1,
                zero_result_rate: 1,
                source: "embedded",
              },
            ],
            provenance: { sources: ["embedded"] },
          },
        ],
      });

      // Cross-tenant read is blocked.
      const other = await seedTenant(api.db, {
        tenantId: "ten_api_other",
        ownerId: "usr_api_other",
      });
      const crossTenant = await api.app.request(
        `/v1/telemetry/metrics/queries?project_id=${project.id}&query=降噪耳机&from=2026-12-23T00:00:00.000Z&to=2026-12-24T00:00:00.000Z`,
        { headers: { authorization: `Bearer ${other.token}` } },
      );
      expect(crossTenant.status).toBe(404);
    } finally {
      await api.close();
    }
  });

  it("gates source activation and pull sync behind single-human approval and records audit", async () => {
    const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      fetchCalls.push({ url: String(input), ...(init ? { init } : {}) });
      return new Response(
        JSON.stringify({
          items: [
            {
              query: "降噪耳机",
              bucket_start: "2026-12-23T00:00:00.000Z",
              pv: 80,
              zero_result_count: 4,
              clicks: 16,
              conversions: 2,
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      fetchImpl,
    });
    try {
      const seeded = await seedTenant(api.db);
      const { project } = await setupProject(api, seeded.token);
      const token = seeded.token;

      const sourceRes = await api.app.request(
        "/v1/telemetry/sources",
        postJson(
          {
            project_id: project.id,
            name: "warehouse",
            kind: "http_pull",
            config: {
              url: "https://metrics.example.test/query",
              query: { from: "{{from}}", to: "{{to}}" },
            },
            secrets: { headers: { authorization: "Bearer warehouse-token" } },
          },
          token,
        ),
      );
      expect(sourceRes.status).toBe(201);
      const source = (await sourceRes.json()) as { id: string; status: string };
      expect(source.status).toBe("draft");

      const activateRes = await api.app.request(
        `/v1/telemetry/sources/${source.id}/activate`,
        postJson({}, token),
      );
      expect(activateRes.status).toBe(201);
      const activateRequest = ((await activateRes.json()) as {
        change_request: { id: string; status: string; kind: string };
      }).change_request;
      expect(activateRequest).toMatchObject({
        status: "pending",
        kind: "telemetry.source.activate",
      });

      // API token cannot approve even with wildcard scope.
      const tokenRes = await api.app.request(
        "/v1/platform/api-tokens",
        postJson({ name: "automation", scopes: ["change_requests:propose", "*"] }, token),
      );
      const apiToken = ((await tokenRes.json()) as { token: string }).token;
      const tokenApprove = await api.app.request(
        `/v1/platform/change-requests/${activateRequest.id}/approve`,
        postJson({ note: "auto" }, apiToken),
      );
      expect(tokenApprove.status).toBe(403);
      expect(await tokenApprove.json()).toMatchObject({ error: "human_approval_required" });

      const approve = await api.app.request(
        `/v1/platform/change-requests/${activateRequest.id}/approve`,
        postJson({ note: "approved by owner" }, token),
      );
      expect(approve.status).toBe(200);
      const applied = await api.app.request(
        `/v1/platform/change-requests/${activateRequest.id}/apply`,
        postJson({}, token),
      );
      expect(applied.status).toBe(200);
      expect(await applied.json()).toMatchObject({
        status: "applied",
        apply_result: { source_id: source.id, status: "active" },
      });

      const sourceActive = await api.app.request(`/v1/telemetry/sources/${source.id}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(await sourceActive.json()).toMatchObject({ status: "active", has_secret: true });

      const syncRes = await api.app.request(
        `/v1/telemetry/sources/${source.id}/sync`,
        postJson(
          {
            from: "2026-12-23T00:00:00.000Z",
            to: "2026-12-24T00:00:00.000Z",
            granularity: "day",
          },
          token,
        ),
      );
      expect(syncRes.status).toBe(201);
      const syncRequest = ((await syncRes.json()) as { change_request: { id: string; status: string } })
        .change_request;
      expect(syncRequest.status).toBe("pending");
      expect(fetchCalls).toHaveLength(0);

      await api.app.request(
        `/v1/platform/change-requests/${syncRequest.id}/approve`,
        postJson({}, token),
      );
      const syncApply = await api.app.request(
        `/v1/platform/change-requests/${syncRequest.id}/apply`,
        postJson({}, token),
      );
      expect(syncApply.status).toBe(200);
      expect(await syncApply.json()).toMatchObject({
        status: "applied",
        apply_result: { rows_upserted: 1, status: "success" },
      });
      expect(fetchCalls).toHaveLength(1);
      const headers = fetchCalls[0]!.init?.headers as Record<string, string>;
      expect(headers.authorization).toBe("Bearer warehouse-token");

      const metrics = await api.app.request(
        `/v1/telemetry/metrics/queries?project_id=${project.id}&query=${encodeURIComponent("降噪耳机")}&from=2026-12-23T00:00:00.000Z&to=2026-12-24T00:00:00.000Z`,
        { headers: { authorization: `Bearer ${token}` } },
      );
      expect(await metrics.json()).toMatchObject({
        items: [
          {
            known: true,
            buckets: [{ pv: 80, clicks: 16, ctr: 0.2, source: `pull:${source.id}` }],
            provenance: { sources: [`pull:${source.id}`] },
          },
        ],
      });

      const actions = await api.db.all<{ action: string }>(
        "SELECT action FROM audit_logs WHERE action LIKE 'change_request.%' OR action LIKE 'telemetry.source.%' ORDER BY action ASC",
      );
      const actionSet = new Set(actions.map((row) => row.action));
      expect([...actionSet]).toEqual(
        expect.arrayContaining([
          "change_request.created",
          "change_request.approved",
          "change_request.applied",
          "telemetry.source.activated",
          "telemetry.source.synced",
        ]),
      );
    } finally {
      await api.close();
    }
  });

  it("exposes item-level viewable CTR metrics with provenance and query-item scope", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    try {
      const seeded = await seedTenant(api.db);
      const token = seeded.token;
      const { project } = await setupProject(api, token);
      const keyRes = await api.app.request(
        "/v1/telemetry/ingest-keys",
        postJson({ project_id: project.id, name: "viewability sdk" }, token),
      );
      expect(keyRes.status).toBe(201);
      const key = ((await keyRes.json()) as { key: string }).key;
      const now = new Date();
      const occurredAt = new Date(now.getTime() - 30_000).toISOString();
      const otherAt = new Date(now.getTime() - 20_000).toISOString();
      const ingestRes = await api.app.request(
        "/v1/telemetry/events",
        postJson(
          {
            events: [
              {
                event_id: "ev_item_search",
                event_name: "search",
                occurred_at: occurredAt,
                unit_id: "u1",
                query: "降噪耳机",
                result_count: 10,
              },
              {
                event_id: "ev_item_imp_1",
                event_name: "impression",
                occurred_at: occurredAt,
                unit_id: "u1",
                query: "降噪耳机",
                trace_id: "tr_1",
                rank: 2,
                item_id: "sku_1",
              },
              {
                event_id: "ev_item_imp_2",
                event_name: "impression",
                occurred_at: otherAt,
                unit_id: "u2",
                query: "降噪耳机",
                trace_id: "tr_2",
                rank: 1,
                item_id: "sku_1",
              },
              {
                event_id: "ev_item_click",
                event_name: "click",
                occurred_at: occurredAt,
                unit_id: "u1",
                query: "降噪耳机",
                trace_id: "tr_1",
                rank: 2,
                item_id: "sku_1",
              },
            ],
          },
          undefined,
          { "x-verqua-ingest-key": key },
        ),
      );
      expect(ingestRes.status).toBe(200);
      expect(await ingestRes.json()).toMatchObject({ accepted: 4, invalid: 0 });

      const itemsRes = await api.app.request(
        `/api/telemetry/metrics/items?project_id=${project.id}&item_id=sku_1,missing_item&days=7`,
        { headers: { authorization: `Bearer ${token}` } },
      );
      expect(itemsRes.status).toBe(200);
      const body = (await itemsRes.json()) as {
        granularity: string;
        prior_ctr: number;
        prior_strength: number;
        items: Array<Record<string, unknown>>;
      };
      expect(body.granularity).toBe("day");
      expect(body.prior_strength).toBe(50);
      const sku = body.items.find((item) => item.item_id === "sku_1");
      expect(sku).toMatchObject({
        query_hash: null,
        known: true,
        viewable_impressions: 2,
        clicks: 1,
        conversions: 0,
        avg_rank: 1.5,
        raw_ctr: 0.5,
        sources: ["embedded"],
      });
      expect(typeof sku?.ctr).toBe("number");
      expect(typeof sku?.ipw_ctr).toBe("number");
      expect(body.items.find((item) => item.item_id === "missing_item")).toMatchObject({
        known: false,
        viewable_impressions: null,
        ctr: null,
      });

      const queryItemRes = await api.app.request(
        `/api/telemetry/metrics/items?project_id=${project.id}&query_hash=${queryHash("降噪耳机")}&days=7`,
        { headers: { authorization: `Bearer ${token}` } },
      );
      expect(queryItemRes.status).toBe(200);
      const queryBody = (await queryItemRes.json()) as {
        items: Array<Record<string, unknown>>;
      };
      expect(queryBody.items).toHaveLength(1);
      expect(queryBody.items[0]).toMatchObject({
        item_id: "sku_1",
        query_hash: queryHash("降噪耳机"),
        viewable_impressions: 2,
        clicks: 1,
      });

      const badDays = await api.app.request(
        `/api/telemetry/metrics/items?project_id=${project.id}&days=0`,
        { headers: { authorization: `Bearer ${token}` } },
      );
      expect(badDays.status).toBe(400);
    } finally {
      await api.close();
    }
  });
});
