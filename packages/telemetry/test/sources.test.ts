import { beforeEach, describe, expect, it } from "vitest";
import type { PlatformDatabase } from "@verqua/platform";
import { queryHash } from "@verqua/shared";
import { queryQueryMetrics } from "../src/metrics.js";
import { createDefaultTelemetryRegistry } from "../src/providers.js";
import {
  applySourceActivation,
  createTelemetrySource,
  deleteDraftTelemetrySource,
  getTelemetrySource,
  listTelemetrySources,
  listTelemetrySyncRuns,
  syncTelemetrySource,
  updateDraftTelemetrySource,
} from "../src/sources.js";
import {
  OWNER_ID,
  PROJECT_ID,
  TENANT_ID,
  TEST_ENCRYPTION_KEY,
  ownerActor,
  setupTelemetryDb,
} from "./helpers.js";

interface FetchCall {
  url: string;
  init?: RequestInit;
}

describe("telemetry sources, http_pull provider and sync", () => {
  let db: PlatformDatabase;
  let fetchCalls: FetchCall[];
  let fetchImpl: typeof fetch;
  let nextResponse: () => Response | Promise<Response>;

  const runtime = () => ({
    db,
    encryptionKey: TEST_ENCRYPTION_KEY,
    fetchImpl,
    now: () => new Date("2026-12-23T12:00:00.000Z"),
  });

  beforeEach(async () => {
    db = await setupTelemetryDb();
    fetchCalls = [];
    nextResponse = () =>
      new Response(
        JSON.stringify({
          data: {
            rows: [
              {
                query: "降噪耳机",
                bucket_start: "2026-12-23T00:00:00.000Z",
                page_views: 100,
                zero_result_count: 5,
                clicks: 30,
                conversions: 3,
              },
            ],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    fetchImpl = async (input, init) => {
      fetchCalls.push({ url: String(input), ...(init ? { init } : {}) });
      return nextResponse();
    };
  });

  async function createDraft(overrides: Record<string, unknown> = {}) {
    const registry = createDefaultTelemetryRegistry(runtime());
    return createTelemetrySource(runtime(), registry, {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      name: "warehouse pull",
      kind: "http_pull",
      config: {
        url: "https://metrics.example.test/query",
        method: "POST",
        query: { window_from: "{{from}}", window_to: "{{to}}" },
        body: { granularity: "{{granularity}}", from: "{{from}}", to: "{{to}}" },
        headers: { "x-source": "verqua" },
        response: { items_path: "data.rows", mapping: { pv: "page_views" } },
      },
      secrets: { headers: { authorization: "Bearer secret-token" } },
      actor: ownerActor,
      ...overrides,
    });
  }

  it("creates draft sources, validates config/kind, encrypts secrets and supports draft CRUD", async () => {
    const registry = createDefaultTelemetryRegistry(runtime());
    const created = await createDraft();
    expect(created).toMatchObject({
      status: "draft",
      kind: "http_pull",
      has_secret: true,
      project_id: PROJECT_ID,
    });
    const stored = await db.get<{ encrypted_secrets: string }>(
      "SELECT encrypted_secrets FROM tel_metrics_sources WHERE id = ?",
      [created.id],
    );
    expect(stored?.encrypted_secrets).toMatch(/^enc:v1:/u);
    expect(stored?.encrypted_secrets).not.toContain("secret-token");

    const listed = await listTelemetrySources(runtime(), TENANT_ID, PROJECT_ID);
    expect(listed.map((item) => item.id)).toEqual([created.id]);
    await expect(createDraft()).rejects.toMatchObject({
      status: 409,
      code: "source_name_conflict",
    });

    const updated = await updateDraftTelemetrySource(runtime(), registry, {
      tenantId: TENANT_ID,
      sourceId: created.id,
      name: "warehouse pull v2",
      actor: ownerActor,
    });
    expect(updated.name).toBe("warehouse pull v2");
    expect((await getTelemetrySource(runtime(), TENANT_ID, created.id)).name).toBe(
      "warehouse pull v2",
    );

    await deleteDraftTelemetrySource(runtime(), {
      tenantId: TENANT_ID,
      sourceId: created.id,
      actor: ownerActor,
    });
    expect(await listTelemetrySources(runtime(), TENANT_ID)).toEqual([]);

    await expect(
      createDraft({ name: "bad driver", kind: "clickhouse" }),
    ).rejects.toMatchObject({ status: 422, code: "unsupported_telemetry_driver" });
    await expect(
      createDraft({
        name: "bad config",
        config: { url: "ftp://invalid" },
      }),
    ).rejects.toMatchObject({ status: 422, code: "invalid_telemetry_source_config" });
  });

  it("blocks direct edits once a source is active", async () => {
    const registry = createDefaultTelemetryRegistry(runtime());
    const created = await createDraft();
    const activated = await applySourceActivation(runtime(), registry, {
      tenantId: TENANT_ID,
      sourceId: created.id,
      actorId: OWNER_ID,
    });
    expect(activated.status).toBe("active");
    await expect(
      updateDraftTelemetrySource(runtime(), registry, {
        tenantId: TENANT_ID,
        sourceId: created.id,
        name: "edited",
        actor: ownerActor,
      }),
    ).rejects.toMatchObject({ status: 409, code: "change_request_required" });
    await expect(
      deleteDraftTelemetrySource(runtime(), {
        tenantId: TENANT_ID,
        sourceId: created.id,
        actor: ownerActor,
      }),
    ).rejects.toMatchObject({ status: 409, code: "change_request_required" });
  });

  it("pulls external metrics with placeholder substitution, secrets and idempotent replace", async () => {
    nextResponse = () =>
      new Response(
        JSON.stringify({
          data: {
            rows: [
              {
                query: "降噪耳机",
                bucket_start: "2026-12-23T00:00:00.000Z",
                page_views: 100,
                zero_result_count: 5,
                clicks: 30,
                conversions: 3,
              },
              {
                query_hash: queryHash("机械键盘"),
                bucket_start: "2026-12-23T00:00:00.000Z",
                page_views: 40,
                zero_result_count: 1,
                clicks: 4,
                conversions: 0,
              },
            ],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    const registry = createDefaultTelemetryRegistry(runtime());
    const source = await createDraft();
    await applySourceActivation(runtime(), registry, {
      tenantId: TENANT_ID,
      sourceId: source.id,
      actorId: OWNER_ID,
    });
    const first = await syncTelemetrySource(runtime(), registry, {
      tenantId: TENANT_ID,
      sourceId: source.id,
      from: "2026-12-23T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      granularity: "day",
    });
    expect(first.rows_upserted).toBe(2);
    expect(first.run.status).toBe("success");
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]!.url).toContain(
      "window_from=2026-12-23T00%3A00%3A00.000Z",
    );
    expect(fetchCalls[0]!.init?.method).toBe("POST");
    const headers = fetchCalls[0]!.init?.headers as Record<string, string>;
    expect(headers["x-source"]).toBe("verqua");
    expect(headers.authorization).toBe("Bearer secret-token");
    expect(JSON.parse(String(fetchCalls[0]!.init?.body))).toMatchObject({
      granularity: "day",
      from: "2026-12-23T00:00:00.000Z",
    });

    const metrics = await queryQueryMetrics(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      query: "降噪耳机",
      from: "2026-12-23T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      granularity: "day",
    });
    expect(metrics.items[0]).toMatchObject({
      known: true,
      buckets: [
        {
          pv: 100,
          zero_result_count: 5,
          clicks: 30,
          conversions: 3,
          ctr: 0.3,
          cvr: 0.03,
          zero_result_rate: 0.05,
          source: `pull:${source.id}`,
        },
      ],
      provenance: { sources: [`pull:${source.id}`] },
    });

    // Same window synced again with identical rows replaces rather than adds.
    nextResponse = () =>
      new Response(
        JSON.stringify({
          data: {
            rows: [
              {
                query: "降噪耳机",
                bucket_start: "2026-12-23T00:00:00.000Z",
                page_views: 120,
                zero_result_count: 6,
                clicks: 36,
                conversions: 6,
              },
            ],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    await syncTelemetrySource(runtime(), registry, {
      tenantId: TENANT_ID,
      sourceId: source.id,
      from: "2026-12-23T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      granularity: "day",
    });
    const replaced = await queryQueryMetrics(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      query: "降噪耳机",
      from: "2026-12-23T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      granularity: "day",
    });
    expect(replaced.items[0]?.buckets).toHaveLength(1);
    expect(replaced.items[0]?.buckets[0]).toMatchObject({ pv: 120, clicks: 36 });
    const runs = await listTelemetrySyncRuns(runtime(), TENANT_ID, source.id);
    expect(runs).toHaveLength(2);
    // Old query row from the previous snapshot was removed with the window.
    const removed = await queryQueryMetrics(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      query: "机械键盘",
      from: "2026-12-23T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      granularity: "day",
    });
    expect(removed.items[0]?.known).toBe(false);
  });

  it("records failed sync runs without corrupting existing rollups", async () => {
    const registry = createDefaultTelemetryRegistry(runtime());
    const source = await createDraft();
    await applySourceActivation(runtime(), registry, {
      tenantId: TENANT_ID,
      sourceId: source.id,
      actorId: OWNER_ID,
    });
    await syncTelemetrySource(runtime(), registry, {
      tenantId: TENANT_ID,
      sourceId: source.id,
      from: "2026-12-23T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      granularity: "day",
    });
    nextResponse = () => new Response("down", { status: 503 });
    await expect(
      syncTelemetrySource(runtime(), registry, {
        tenantId: TENANT_ID,
        sourceId: source.id,
        from: "2026-12-23T00:00:00.000Z",
        to: "2026-12-24T00:00:00.000Z",
        granularity: "day",
      }),
    ).rejects.toMatchObject({ status: 502, code: "pull_request_failed" });
    const runs = await listTelemetrySyncRuns(runtime(), TENANT_ID, source.id);
    expect(runs.find((run) => run.status === "failed")).toMatchObject({
      status: "failed",
      error: "Pull endpoint returned HTTP 503",
    });
    const metrics = await queryQueryMetrics(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      query: "降噪耳机",
      from: "2026-12-23T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      granularity: "day",
    });
    expect(metrics.items[0]?.buckets[0]).toMatchObject({ pv: 100 });

    // Invalid JSON payload also records a failed run.
    nextResponse = () => new Response("not-json", { status: 200 });
    await expect(
      syncTelemetrySource(runtime(), registry, {
        tenantId: TENANT_ID,
        sourceId: source.id,
        from: "2026-12-23T00:00:00.000Z",
        to: "2026-12-24T00:00:00.000Z",
        granularity: "day",
      }),
    ).rejects.toMatchObject({ code: "pull_invalid_payload" });
  });

  it("rejects sync for non-active or invalid windows and merges multi-source reads", async () => {
    const registry = createDefaultTelemetryRegistry(runtime());
    const source = await createDraft();
    await expect(
      syncTelemetrySource(runtime(), registry, {
        tenantId: TENANT_ID,
        sourceId: source.id,
        from: "2026-12-23T00:00:00.000Z",
        to: "2026-12-24T00:00:00.000Z",
        granularity: "day",
      }),
    ).rejects.toMatchObject({ status: 409, code: "source_not_active" });
    await applySourceActivation(runtime(), registry, {
      tenantId: TENANT_ID,
      sourceId: source.id,
      actorId: OWNER_ID,
    });
    await expect(
      syncTelemetrySource(runtime(), registry, {
        tenantId: TENANT_ID,
        sourceId: source.id,
        from: "2026-12-24T00:00:00.000Z",
        to: "2026-12-23T00:00:00.000Z",
        granularity: "day",
      }),
    ).rejects.toMatchObject({ status: 422 });

    // Seed embedded row for same query, then pull another source row.
    const { ingestTelemetryEvents } = await import("../src/ingest.js");
    await ingestTelemetryEvents(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      body: {
        events: [
          {
            event_id: "evt_multi",
            event_name: "search",
            occurred_at: "2026-12-23T09:00:00.000Z",
            unit_id: "u1",
            query: "降噪耳机",
            result_count: 5,
          },
        ],
      },
    });
    await syncTelemetrySource(runtime(), registry, {
      tenantId: TENANT_ID,
      sourceId: source.id,
      from: "2026-12-23T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      granularity: "day",
    });
    const multi = await queryQueryMetrics(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      query: "降噪耳机",
      from: "2026-12-23T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      granularity: "day",
    });
    expect(multi.items[0]?.buckets.map((bucket) => bucket.source).sort()).toEqual(
      ["embedded", `pull:${source.id}`].sort(),
    );
    expect(multi.items[0]?.provenance.sources.sort()).toEqual(
      ["embedded", `pull:${source.id}`].sort(),
    );
  });
});
