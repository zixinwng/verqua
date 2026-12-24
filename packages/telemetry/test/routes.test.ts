import { beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import {
  ChangeRequestService,
  signSessionToken,
  type PlatformDatabase,
  type PlatformEnv,
} from "@verqua/platform";
import { queryHash } from "@verqua/shared";
import { createTelemetryRoutes } from "../src/routes.js";
import { TelemetryService } from "../src/service.js";
import {
  OWNER_ID,
  OTHER_PROJECT_ID,
  PROJECT_ID,
  TENANT_ID,
  TEST_ENCRYPTION_KEY,
  ownerActor,
  setupTelemetryDb,
} from "./helpers.js";

const SESSION_SECRET = "telemetry-routes-test-session-secret-32b";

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

function patchJson(body: unknown, token: string) {
  return {
    method: "PATCH",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  };
}

describe("telemetry routes", () => {
  let db: PlatformDatabase;
  let app: Hono<PlatformEnv>;
  let changeRequests: ChangeRequestService;
  let service: TelemetryService;
  let token: string;
  let fetchCalls: Array<{ url: string; init?: RequestInit }>;
  let fetchResponse: () => Response;

  beforeEach(async () => {
    db = await setupTelemetryDb();
    token = signSessionToken(
      { userId: OWNER_ID, tenantId: TENANT_ID, role: "owner" },
      SESSION_SECRET,
    );
    changeRequests = new ChangeRequestService({ db });
    fetchCalls = [];
    fetchResponse = () =>
      new Response(
        JSON.stringify({
          items: [
            {
              query: "降噪耳机",
              bucket_start: "2026-12-23T00:00:00.000Z",
              pv: 50,
              zero_result_count: 2,
              clicks: 10,
              conversions: 1,
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    const fetchImpl: typeof fetch = async (input, init) => {
      fetchCalls.push({ url: String(input), ...(init ? { init } : {}) });
      return fetchResponse();
    };
    service = new TelemetryService({
      db,
      encryptionKey: TEST_ENCRYPTION_KEY,
      fetchImpl,
      now: () => new Date("2026-12-23T12:00:00.000Z"),
    });
    const routes = createTelemetryRoutes({
      db,
      sessionSecret: SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      fetchImpl,
      now: () => new Date("2026-12-23T12:00:00.000Z"),
      changeRequests,
      service,
    });
    app = new Hono<PlatformEnv>();
    app.route("/v1/telemetry", routes);
  });

  async function createKey(): Promise<string> {
    const res = await app.request(
      "/v1/telemetry/ingest-keys",
      postJson({ project_id: PROJECT_ID, name: "web" }, token),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { key: string; item: { id: string; key_prefix: string } };
    expect(body.key).toMatch(/^vtk_/u);
    expect(body.item.key_prefix).toBe(body.key.slice(0, 12));
    return body.key;
  }

  it("requires admin session for key management and supports ingest auth, validation and idempotency", async () => {
    const unauth = await app.request("/v1/telemetry/ingest-keys", {
      method: "GET",
    });
    expect(unauth.status).toBe(401);

    const key = await createKey();
    const events = {
      events: [
        {
          event_id: "evt_route_1",
          event_name: "search",
          occurred_at: "2026-12-23T10:00:00.000Z",
          unit_id: "u1",
          query: "降噪耳机",
          result_count: 8,
        },
        {
          event_id: "evt_bad",
          event_name: "unknown",
          occurred_at: "2026-12-23T10:00:00.000Z",
          unit_id: "u1",
        },
      ],
    };
    const invalidKey = await app.request(
      "/v1/telemetry/events",
      postJson(events, undefined, { "x-verqua-ingest-key": "vtk_wrong" }),
    );
    expect(invalidKey.status).toBe(401);
    expect(await invalidKey.json()).toEqual({ error: "invalid_ingest_key" });

    const ingested = await app.request(
      "/v1/telemetry/events",
      postJson(events, undefined, { "x-verqua-ingest-key": key }),
    );
    expect(ingested.status).toBe(200);
    expect(await ingested.json()).toMatchObject({
      accepted: 1,
      invalid: 1,
      duplicates: 0,
      batch_size: 2,
    });

    const retried = await app.request(
      "/v1/telemetry/events",
      postJson(events, undefined, { "x-verqua-ingest-key": key }),
    );
    expect(await retried.json()).toMatchObject({ accepted: 0, duplicates: 1 });

    const metrics = await app.request(
      `/v1/telemetry/metrics/queries?project_id=${PROJECT_ID}&query=${encodeURIComponent("降噪耳机")}&from=2026-12-23T00:00:00.000Z&to=2026-12-24T00:00:00.000Z&granularity=day`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(metrics.status).toBe(200);
    const metricsBody = (await metrics.json()) as {
      items: Array<{ query_hash: string; known: boolean; buckets: Array<{ pv: number; source: string }>; provenance: { sources: string[] } }>;
    };
    expect(metricsBody.items[0]).toMatchObject({
      query_hash: queryHash("降噪耳机"),
      known: true,
      buckets: [{ pv: 1, source: "embedded" }],
      provenance: { sources: ["embedded"] },
    });

    const unknown = await app.request(
      `/v1/telemetry/metrics/queries?project_id=${PROJECT_ID}&query=不存在&from=2026-12-23T00:00:00.000Z&to=2026-12-24T00:00:00.000Z`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(((await unknown.json()) as { items: Array<{ known: boolean; buckets: unknown[] }> }).items[0]).toMatchObject({
      known: false,
      buckets: [],
    });

    const badHash = await app.request(
      `/v1/telemetry/metrics/queries?project_id=${PROJECT_ID}&query_hash=bad&from=2026-12-23T00:00:00.000Z&to=2026-12-24T00:00:00.000Z`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(badHash.status).toBe(400);

    const crossProject = await app.request(
      `/v1/telemetry/metrics/queries?project_id=${OTHER_PROJECT_ID}&query=降噪耳机&from=2026-12-23T00:00:00.000Z&to=2026-12-24T00:00:00.000Z`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(crossProject.status).toBe(404);

    const listKeys = await app.request(
      `/v1/telemetry/ingest-keys?project_id=${PROJECT_ID}`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    const keysBody = (await listKeys.json()) as { items: Array<{ id: string }> };
    expect(keysBody.items).toHaveLength(1);
    const revoked = await app.request(
      `/v1/telemetry/ingest-keys/${keysBody.items[0]!.id}`,
      { method: "DELETE", headers: { authorization: `Bearer ${token}` } },
    );
    expect(revoked.status).toBe(200);
    const afterRevoke = await app.request(
      "/v1/telemetry/events",
      postJson(events, undefined, { "x-verqua-ingest-key": key }),
    );
    expect(afterRevoke.status).toBe(401);

    const tooManyEvents = await app.request(
      "/v1/telemetry/events",
      postJson(
        { events: Array.from({ length: 101 }, (_, i) => ({ event_id: `e${i}` })) },
        undefined,
        { "x-verqua-ingest-key": key },
      ),
    );
    expect(tooManyEvents.status).toBe(401);

    const huge = await app.request("/v1/telemetry/events", {
      method: "POST",
      headers: { "content-type": "application/json", "x-verqua-ingest-key": key },
      body: "x".repeat(256 * 1024 + 1),
    });
    expect(huge.status).toBe(401);
  });

  it("rejects oversized or malformed ingest payloads with valid keys", async () => {
    const key = await createKey();
    const oversized = await app.request("/v1/telemetry/events", {
      method: "POST",
      headers: { "content-type": "application/json", "x-verqua-ingest-key": key },
      body: "x".repeat(256 * 1024 + 1),
    });
    expect(oversized.status).toBe(413);
    expect(await oversized.json()).toMatchObject({ error: "batch_too_large" });

    const badJson = await app.request("/v1/telemetry/events", {
      method: "POST",
      headers: { "content-type": "application/json", "x-verqua-ingest-key": key },
      body: "not-json",
    });
    expect(badJson.status).toBe(400);

    const tooMany = await app.request(
      "/v1/telemetry/events",
      postJson(
        {
          events: Array.from({ length: 101 }, (_, i) => ({
            event_id: `e${i}`,
            event_name: "search",
            occurred_at: "2026-12-23T00:00:00.000Z",
            unit_id: "u",
          })),
        },
        undefined,
        { "x-verqua-ingest-key": key },
      ),
    );
    expect(tooMany.status).toBe(413);
    expect(await tooMany.json()).toMatchObject({ error: "batch_too_large" });
  });

  it("creates draft sources and routes activation/update/disable/sync through pending change requests", async () => {
    const createdRes = await app.request(
      "/v1/telemetry/sources",
      postJson(
        {
          project_id: PROJECT_ID,
          name: "warehouse",
          kind: "http_pull",
          config: {
            url: "https://metrics.example.test/query",
            query: { from: "{{from}}", to: "{{to}}" },
          },
          secrets: { headers: { authorization: "Bearer old-secret" } },
        },
        token,
      ),
    );
    expect(createdRes.status).toBe(201);
    const source = (await createdRes.json()) as { id: string; status: string; has_secret: boolean };
    expect(source).toMatchObject({ status: "draft", has_secret: true });

    const list = await app.request(
      `/v1/telemetry/sources?project_id=${PROJECT_ID}`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(((await list.json()) as { items: unknown[] }).items).toHaveLength(1);

    const unsupported = await app.request(
      "/v1/telemetry/sources",
      postJson(
        {
          project_id: PROJECT_ID,
          name: "clickhouse",
          kind: "clickhouse",
          config: { url: "https://metrics.example.test" },
        },
        token,
      ),
    );
    expect(unsupported.status).toBe(422);

    const syncBeforeActive = await app.request(
      `/v1/telemetry/sources/${source.id}/sync`,
      postJson(
        {
          from: "2026-12-23T00:00:00.000Z",
          to: "2026-12-24T00:00:00.000Z",
        },
        token,
      ),
    );
    expect(syncBeforeActive.status).toBe(409);
    expect(await syncBeforeActive.json()).toMatchObject({ error: "source_not_active" });

    const activate = await app.request(
      `/v1/telemetry/sources/${source.id}/activate`,
      postJson({}, token),
    );
    expect(activate.status).toBe(201);
    const activateBody = (await activate.json()) as {
      change_request: { id: string; status: string; kind: string; proposer_type: string };
    };
    expect(activateBody.change_request).toMatchObject({
      status: "pending",
      kind: "telemetry.source.activate",
      proposer_type: "user",
    });
    expect(
      ((await (
        await app.request(`/v1/telemetry/sources/${source.id}`, {
          headers: { authorization: `Bearer ${token}` },
        })
      ).json()) as { status: string }).status,
    ).toBe("draft");
    expect(fetchCalls).toHaveLength(0);

    // Direct update while active is rejected after approval/apply activation.
    await changeRequests.approve(TENANT_ID, activateBody.change_request.id, ownerActor);
    await changeRequests.apply(TENANT_ID, activateBody.change_request.id, ownerActor);
    const activeSource = await app.request(`/v1/telemetry/sources/${source.id}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(((await activeSource.json()) as { status: string }).status).toBe("active");

    const directPatch = await app.request(
      `/v1/telemetry/sources/${source.id}`,
      patchJson({ name: "sneaky" }, token),
    );
    expect(directPatch.status).toBe(409);
    expect(await directPatch.json()).toMatchObject({ error: "change_request_required" });

    const updateRes = await app.request(
      `/v1/telemetry/sources/${source.id}/update`,
      postJson(
        {
          config: {
            url: "https://metrics.example.test/v2",
            query: { from: "{{from}}", to: "{{to}}" },
          },
          secrets: { headers: { authorization: "Bearer new-secret" } },
        },
        token,
      ),
    );
    expect(updateRes.status).toBe(201);
    const updateBody = (await updateRes.json()) as {
      change_request: { id: string; status: string; payload: { changes: Record<string, unknown> }; diff: Record<string, unknown> };
    };
    expect(updateBody.change_request.status).toBe("pending");
    expect(JSON.stringify(updateBody.change_request)).not.toContain("new-secret");
    expect(String(updateBody.change_request.payload.changes.secrets_encrypted)).toMatch(
      /^enc:v1:/u,
    );
    await changeRequests.approve(TENANT_ID, updateBody.change_request.id, ownerActor);
    await changeRequests.apply(TENANT_ID, updateBody.change_request.id, ownerActor);

    const syncRes = await app.request(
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
    const syncBody = (await syncRes.json()) as {
      change_request: { id: string; status: string; payload: Record<string, unknown> };
    };
    expect(syncBody.change_request).toMatchObject({
      status: "pending",
      payload: { granularity: "day" },
    });
    expect(fetchCalls).toHaveLength(0);
    await changeRequests.approve(TENANT_ID, syncBody.change_request.id, ownerActor);
    await changeRequests.apply(TENANT_ID, syncBody.change_request.id, ownerActor);
    expect(fetchCalls).toHaveLength(1);
    const headers = fetchCalls[0]!.init?.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer new-secret");

    const syncRuns = await app.request(
      `/v1/telemetry/sources/${source.id}/sync-runs`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(syncRuns.status).toBe(200);
    expect(((await syncRuns.json()) as { items: Array<{ status: string }> }).items[0]).toMatchObject({
      status: "success",
    });

    const disable = await app.request(
      `/v1/telemetry/sources/${source.id}/disable`,
      postJson({}, token),
    );
    expect(disable.status).toBe(201);
    const disableBody = (await disable.json()) as { change_request: { id: string } };
    await changeRequests.approve(TENANT_ID, disableBody.change_request.id, ownerActor);
    await changeRequests.apply(TENANT_ID, disableBody.change_request.id, ownerActor);
    const disabled = await app.request(`/v1/telemetry/sources/${source.id}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(((await disabled.json()) as { status: string }).status).toBe("disabled");

    const remove = await app.request(`/v1/telemetry/sources/${source.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(remove.status).toBe(200);
  });

  it("prunes raw events through the admin route while keeping rollups", async () => {
    const key = await createKey();
    const old = await app.request(
      "/v1/telemetry/events",
      postJson(
        {
          events: [
            {
              event_id: "evt_old",
              event_name: "search",
              occurred_at: "2026-12-01T10:00:00.000Z",
              unit_id: "u1",
              query: "降噪耳机",
              result_count: 5,
            },
          ],
        },
        undefined,
        { "x-verqua-ingest-key": key },
      ),
    );
    expect(old.status).toBe(200);
    const prune = await app.request(
      "/v1/telemetry/retention/prune",
      postJson({ retention_days: 7 }, token),
    );
    expect(prune.status).toBe(200);
    expect(await prune.json()).toMatchObject({ deleted: 1 });
    const metrics = await app.request(
      `/v1/telemetry/metrics/queries?project_id=${PROJECT_ID}&query=${encodeURIComponent("降噪耳机")}&from=2026-12-01T00:00:00.000Z&to=2026-12-02T00:00:00.000Z`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(((await metrics.json()) as { items: Array<{ known: boolean }> }).items[0]?.known).toBe(true);
  });
});
