import { beforeEach, describe, expect, it } from "vitest";
import type { PlatformDatabase } from "@verqua/platform";
import {
  authenticateIngestKey,
  createIngestKey,
  listIngestKeys,
  revokeIngestKey,
} from "../src/keys.js";
import { ingestTelemetryEvents, pruneTelemetryEvents } from "../src/ingest.js";
import { queryQueryMetrics } from "../src/metrics.js";
import { createDefaultTelemetryRegistry } from "../src/providers.js";
import { TelemetryError } from "../src/errors.js";
import { TELEMETRY_LIMITS, queryHash as importedQueryHash } from "@verqua/shared";
import {
  OWNER_ID,
  PROJECT_ID,
  TENANT_ID,
  ownerActor,
  searchEvent,
  setupTelemetryDb,
} from "./helpers.js";

describe("telemetry ingest, keys, rollups and retention", () => {
  let db: PlatformDatabase;
  const runtime = () => ({ db, now: () => new Date("2026-12-23T12:00:00.000Z") });

  beforeEach(async () => {
    db = await setupTelemetryDb();
  });

  it("hashes ingest keys, returns plaintext once, authenticates and revokes", async () => {
    const created = await createIngestKey(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      name: "web sdk",
      actor: ownerActor,
    });
    expect(created.key).toMatch(/^vtk_[a-f0-9]+$/u);
    expect(created.item).toMatchObject({
      tenant_id: TENANT_ID,
      project_id: PROJECT_ID,
      name: "web sdk",
      revoked_at: null,
    });
    const stored = await db.get<{ key_hash: string; key_prefix: string }>(
      "SELECT key_hash, key_prefix FROM tel_ingest_keys WHERE id = ?",
      [created.item.id],
    );
    expect(stored?.key_hash).not.toBe(created.key);
    expect(stored?.key_hash).toHaveLength(64);
    expect(stored?.key_prefix).toBe(created.key.slice(0, 12));

    expect(await authenticateIngestKey(runtime(), created.key)).toEqual({
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      keyId: created.item.id,
    });
    expect(await authenticateIngestKey(runtime(), "vtk_wrong")).toBeNull();

    expect((await listIngestKeys(runtime(), TENANT_ID, PROJECT_ID)).length).toBe(1);
    const revoked = await revokeIngestKey(runtime(), {
      tenantId: TENANT_ID,
      id: created.item.id,
      actor: ownerActor,
    });
    expect(revoked.revoked_at).toBeTruthy();
    expect(await authenticateIngestKey(runtime(), created.key)).toBeNull();
  });

  it("rejects non-admin actors from minting keys", async () => {
    await expect(
      createIngestKey(runtime(), {
        tenantId: TENANT_ID,
        projectId: PROJECT_ID,
        name: "token key",
        actor: { type: "token", id: "tok_1", tenantId: TENANT_ID, scopes: ["*"] },
      }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("partially accepts valid events and derives query_hash from raw query", async () => {
    const result = await ingestTelemetryEvents(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      body: {
        events: [
          searchEvent({ event_id: "evt_ok" }),
          searchEvent({ event_id: "evt_bad", event_name: "unknown" }),
        ],
      },
    });
    expect(result).toMatchObject({ accepted: 1, invalid: 1, duplicates: 0 });
    expect(result.invalid_samples).toHaveLength(1);
    const stored = await db.get<{ query: string; query_hash: string }>(
      "SELECT query, query_hash FROM tel_events WHERE event_id = 'evt_ok'",
    );
    expect(stored?.query).toBe("降噪耳机");
    expect(stored?.query_hash).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("deduplicates retried events without double counting rollups", async () => {
    const body = {
      events: [
        searchEvent({ event_id: "evt_1" }),
        searchEvent({ event_id: "evt_2" }),
      ],
    };
    const first = await ingestTelemetryEvents(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      body,
    });
    expect(first).toMatchObject({ accepted: 2, duplicates: 0 });
    const second = await ingestTelemetryEvents(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      body,
    });
    expect(second).toMatchObject({ accepted: 0, duplicates: 2 });
    const row = await db.get<{ pv: number }>(
      "SELECT pv FROM tel_query_metrics_daily WHERE tenant_id = ? AND project_id = ?",
      [TENANT_ID, PROJECT_ID],
    );
    expect(row?.pv).toBe(2);
  });

  it("persists rewrite counts from rewritten search events and derives rewrite rate", async () => {
    await ingestTelemetryEvents(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      body: {
        events: [
          ...Array.from({ length: 7 }, (_, index) =>
            searchEvent({ event_id: `plain_${index}` }),
          ),
          searchEvent({ event_id: "rw_1", props: { rewritten: true } }),
          searchEvent({ event_id: "rw_2", props: { rewrite_count: 2 } }),
          searchEvent({
            event_id: "rw_3",
            props: { rewritten: true },
            sample_weight: 2,
          }),
          searchEvent({
            event_id: "click_not_rewrite",
            event_name: "click",
            props: { rewritten: true },
          }),
        ],
      },
    });
    const result = await queryQueryMetrics(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      query: "降噪耳机",
      from: "2026-12-23T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      granularity: "day",
    });
    const bucket = result.items[0]?.buckets[0];
    expect(bucket).toMatchObject({
      pv: 11,
      rewrite_count: 4,
      rewrite_rate: 4 / 11,
    });
    const hourly = await queryQueryMetrics(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      query: "降噪耳机",
      from: "2026-12-23T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      granularity: "hour",
    });
    expect(hourly.items[0]?.buckets[0]).toMatchObject({ rewrite_count: 4 });
    const unknown = await queryQueryMetrics(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      query: "从未出现过的词",
      from: "2026-12-23T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      granularity: "day",
    });
    expect(unknown.items[0]).toMatchObject({ known: false, buckets: [] });
  });

  it("computes hourly and daily rollups and derived rates", async () => {
    await ingestTelemetryEvents(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      body: {
        events: [
          ...Array.from({ length: 10 }, (_, index) =>
            searchEvent({
              event_id: `search_${index}`,
              result_count: index < 2 ? 0 : 10,
            }),
          ),
          ...Array.from({ length: 3 }, (_, index) =>
            searchEvent({
              event_id: `click_${index}`,
              event_name: "click",
              rank: 1,
              item_id: "sku_1",
            }),
          ),
          searchEvent({
            event_id: "conv_1",
            event_name: "conversion",
            item_id: "sku_1",
            value: 99,
          }),
        ],
      },
    });
    const result = await queryQueryMetrics(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      query: "降噪耳机",
      from: "2026-12-23T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      granularity: "day",
    });
    expect(result.items[0]).toMatchObject({
      query: "降噪耳机",
      known: true,
      buckets: [
        {
          bucket_start: "2026-12-23T00:00:00.000Z",
          pv: 10,
          zero_result_count: 2,
          clicks: 3,
          conversions: 1,
          ctr: 0.3,
          cvr: 0.1,
          zero_result_rate: 0.2,
          source: "embedded",
        },
      ],
      provenance: { sources: ["embedded"] },
    });
    const hourly = await queryQueryMetrics(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      query: "降噪耳机",
      from: "2026-12-23T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      granularity: "hour",
    });
    expect(hourly.items[0]?.buckets[0]?.bucket_start).toBe("2026-12-23T10:00:00.000Z");
  });

  it("reports unknown queries explicitly without zero-filling", async () => {
    const result = await queryQueryMetrics(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      query: "从未出现过的词",
      from: "2026-12-23T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      granularity: "day",
    });
    expect(result.items).toEqual([
      expect.objectContaining({
        query: "从未出现过的词",
        known: false,
        buckets: [],
        provenance: { sources: [], updated_at: null },
      }),
    ]);
  });

  it("exposes the embedded MetricsReader provider and rejects unknown providers", async () => {
    await ingestTelemetryEvents(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      body: { events: [searchEvent()] },
    });
    const registry = createDefaultTelemetryRegistry(runtime());
    const embedded = registry.metricsProvider("embedded");
    expect(embedded.kind).toBe("embedded");
    const result = await embedded.reader.getQueryMetrics({
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      queryHashes: [await importedQueryHash("降噪耳机")],
      from: "2026-12-23T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      granularity: "day",
    });
    expect(result.items[0]).toMatchObject({ known: true, buckets: [{ pv: 1 }] });
    expect(() => registry.metricsProvider("clickhouse")).toThrow();
  });

  it("prunes old raw events while keeping rollups", async () => {
    await ingestTelemetryEvents(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      body: { events: [searchEvent({ occurred_at: "2026-12-01T10:00:00.000Z" })] },
    });
    const pruned = await pruneTelemetryEvents(runtime(), {
      tenantId: TENANT_ID,
      retentionDays: 7,
    });
    expect(pruned.deleted).toBe(1);
    expect(
      (await db.all("SELECT * FROM tel_events WHERE tenant_id = ?", [TENANT_ID])).length,
    ).toBe(0);
    const metrics = await queryQueryMetrics(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      query: "降噪耳机",
      from: "2026-12-01T00:00:00.000Z",
      to: "2026-12-02T00:00:00.000Z",
      granularity: "day",
    });
    expect(metrics.items[0]).toMatchObject({ known: true, buckets: [{ pv: 1 }] });
  });

  it("rejects oversized batches and malformed envelopes", async () => {
    await expect(
      ingestTelemetryEvents(runtime(), {
        tenantId: TENANT_ID,
        projectId: PROJECT_ID,
        body: { events: [] },
      }),
    ).resolves.toMatchObject({ accepted: 0, duplicates: 0 });
    await expect(
      ingestTelemetryEvents(runtime(), {
        tenantId: TENANT_ID,
        projectId: PROJECT_ID,
        body: { events: "nope" },
      }),
    ).rejects.toMatchObject({ status: 400 });
    const events = Array.from({ length: TELEMETRY_LIMITS.maxBatchEvents + 1 }, () =>
      searchEvent(),
    );
    await expect(
      ingestTelemetryEvents(runtime(), {
        tenantId: TENANT_ID,
        projectId: PROJECT_ID,
        body: { events },
      }),
    ).rejects.toBeInstanceOf(TelemetryError);
  });

  it("isolates metrics by tenant and project", async () => {
    await ingestTelemetryEvents(runtime(), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      body: { events: [searchEvent()] },
    });
    const result = await queryQueryMetrics(runtime(), {
      tenantId: TENANT_ID,
      projectId: "prj_missing",
      query: "降噪耳机",
      from: "2026-12-23T00:00:00.000Z",
      to: "2026-12-24T00:00:00.000Z",
      granularity: "day",
    });
    expect(result.items[0]?.known).toBe(false);
  });
});
