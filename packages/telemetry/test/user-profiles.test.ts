import { beforeEach, describe, expect, it } from "vitest";
import type { PlatformDatabase } from "@verqua/platform";
import { sha256Hex } from "@verqua/shared";
import { ingestTelemetryEvents } from "../src/ingest.js";
import {
  cleanupExpiredUserProfiles,
  getTelemetryUserProfile,
  getUserProfileStats,
  sampleTelemetryUserProfiles,
} from "../src/user-profiles.js";
import { PROJECT_ID, TENANT_ID, setupTelemetryDb } from "./helpers.js";

const NOW_ISO = "2026-12-23T12:00:00.000Z";
const runtime = (db: PlatformDatabase) => ({
  db,
  now: () => new Date(NOW_ISO),
});

function click(overrides: Record<string, unknown> = {}) {
  return {
    event_id: `evt_${Math.random().toString(36).slice(2)}`,
    event_name: "click",
    occurred_at: NOW_ISO,
    unit_id: "user-alice-raw",
    item_id: "sku_1",
    ...overrides,
  };
}

describe("telemetry user profile aggregation", () => {
  let db: PlatformDatabase;

  beforeEach(async () => {
    db = await setupTelemetryDb();
  });

  it("aggregates clicks and conversion into a warm hashed profile with price quantiles and recent items", async () => {
    await ingestTelemetryEvents(runtime(db), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      body: {
        events: [
          click({
            event_id: "e1",
            props: { category: "running_shoes", brand: "Asics", price: 800 },
            occurred_at: "2026-12-23T10:00:00.000Z",
          }),
          click({
            event_id: "e2",
            props: { category: "running_shoes", brand: "Asics", price: 780 },
            occurred_at: "2026-12-23T10:10:00.000Z",
          }),
          click({
            event_id: "e3",
            props: { category: "running_shoes", brand: "Nike", price: 900 },
            occurred_at: "2026-12-23T10:20:00.000Z",
          }),
          click({
            event_id: "e4",
            event_name: "conversion",
            item_id: "sku_2",
            props: { category: "running_shoes", brand: "Asics", price: 790 },
            occurred_at: "2026-12-23T10:30:00.000Z",
          }),
        ],
      },
    });

    const snapshot = await getTelemetryUserProfile(db, {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      userIdHash: sha256Hex("user-alice-raw"),
      now: new Date(NOW_ISO),
    });
    expect(snapshot).not.toBeNull();
    expect(snapshot!.cohort).toBe("warm");
    expect(snapshot!.interaction_count).toBe(4);
    expect(snapshot!.profile.source).toBe("telemetry_builtin");
    expect(snapshot!.profile.preferred_brands[0]?.key).toBe("Asics");
    expect(snapshot!.profile.preferred_brands[0]?.weight).toBe(1);
    expect(snapshot!.profile.preferred_categories[0]?.key).toBe("running_shoes");
    expect(snapshot!.profile.price_band).toMatchObject({
      min: 780,
      max: 900,
      median: 795,
    });
    expect(snapshot!.recent_interactions.length).toBe(4);
    expect(snapshot!.purchased_item_ids).toContain("sku_2");
    expect(snapshot!.user_id_hash).toHaveLength(64);
    expect(snapshot!.user_id_hash).not.toContain("alice");

    const rawRow = await db.get<{ user_id_hash: string }>(
      "SELECT user_id_hash FROM tel_user_profiles WHERE project_id = ?",
      [PROJECT_ID],
    );
    expect(rawRow?.user_id_hash).toBe(sha256Hex("user-alice-raw"));
  });

  it("weights conversion higher than long-dwell click and long-dwell click higher than normal click", async () => {
    await ingestTelemetryEvents(runtime(db), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      body: {
        events: [
          click({
            event_id: "w1",
            props: { brand: "NormalBrand", category: "c1" },
            occurred_at: "2026-12-23T09:00:00.000Z",
          }),
          click({
            event_id: "w2",
            dwell_ms: 60_000,
            props: { brand: "LongDwellBrand", category: "c2" },
            occurred_at: "2026-12-23T09:05:00.000Z",
          }),
          click({
            event_id: "w3",
            event_name: "conversion",
            props: { brand: "ConvBrand", category: "c3" },
            occurred_at: "2026-12-23T09:10:00.000Z",
          }),
        ],
      },
    });
    const snap = await getTelemetryUserProfile(db, {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      userIdHash: "user-alice-raw",
      now: new Date(NOW_ISO),
    });
    const brands = snap!.profile.preferred_brands;
    const weightOf = (k: string) => brands.find((b) => b.key === k)?.weight ?? 0;
    expect(weightOf("ConvBrand")).toBeGreaterThan(weightOf("LongDwellBrand"));
    expect(weightOf("LongDwellBrand")).toBeGreaterThan(weightOf("NormalBrand"));
  });

  it("applies 7-day half-life time decay on read", async () => {
    await ingestTelemetryEvents(runtime(db), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      body: {
        events: [
          click({
            event_id: "d1",
            props: { brand: "OldBrand", category: "c_old" },
            occurred_at: "2026-12-16T12:00:00.000Z",
          }),
          click({
            event_id: "d2",
            unit_id: "user-alice-raw",
            props: { brand: "FreshBrand", category: "c_new" },
            occurred_at: "2026-12-23T12:00:00.000Z",
          }),
        ],
      },
    });
    const snap = await getTelemetryUserProfile(db, {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      userIdHash: "user-alice-raw",
      now: new Date("2026-12-23T12:00:00.000Z"),
    });
    const oldWeight =
      snap!.profile.preferred_brands.find((b) => b.key === "OldBrand")?.weight ?? 0;
    expect(oldWeight).toBeGreaterThan(0.4);
    expect(oldWeight).toBeLessThan(0.6);
  });

  it("classifies cohorts by interaction count thresholds (cold_start <3, warm 3-19, active >=20)", async () => {
    for (const [unitId, count] of [
      ["cold-user", 2],
      ["warm-user", 3],
      ["active-user", 20],
    ] as const) {
      const events = Array.from({ length: count }, (_, i) =>
        click({
          event_id: `${unitId}-${i}`,
          unit_id: unitId,
          props: { brand: "B", category: "C" },
          occurred_at: `2026-12-23T08:00:${String(i).padStart(2, "0")}.000Z`,
        }),
      );
      await ingestTelemetryEvents(runtime(db), {
        tenantId: TENANT_ID,
        projectId: PROJECT_ID,
        body: { events },
      });
    }
    const getCohort = async (u: string) =>
      (await getTelemetryUserProfile(db, { tenantId: TENANT_ID, projectId: PROJECT_ID, userIdHash: u }))?.cohort;
    expect(await getCohort("cold-user")).toBe("cold_start");
    expect(await getCohort("warm-user")).toBe("warm");
    expect(await getCohort("active-user")).toBe("active");

    const stats = await getUserProfileStats(db, {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      now: new Date(NOW_ISO),
    });
    expect(stats.known).toBe(true);
    expect(stats.total_profiles).toBe(3);
    expect(stats.cold_start_count).toBe(1);
    expect(stats.cold_start_ratio).toBeCloseTo(1 / 3, 4);

    const sampled = await sampleTelemetryUserProfiles(db, {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      cohort: "active",
      limit: 5,
    });
    expect(sampled.length).toBe(1);
    expect(sampled[0]?.cohort).toBe("active");
  });

  it("is idempotent for duplicate event_ids via ingestTelemetryEvents and hashes raw unit_id", async () => {
    const payload = {
      events: [
        click({ event_id: "dup-1", unit_id: "13800009999" }),
        click({ event_id: "dup-2", unit_id: "13800009999" }),
      ],
    };
    const first = await ingestTelemetryEvents(runtime(db), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      body: payload,
    });
    const second = await ingestTelemetryEvents(runtime(db), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      body: payload,
    });
    expect(first.accepted).toBe(2);
    expect(second.duplicates).toBe(2);
    const snap = await getTelemetryUserProfile(db, {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      userIdHash: "13800009999",
    });
    expect(snap?.interaction_count).toBe(2);
  });

  it("reports known:false without zero-filling when no profiles exist", async () => {
    const stats = await getUserProfileStats(db, {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
    });
    expect(stats.known).toBe(false);
    expect(stats.source).toBe("tel_user_profiles");
    expect(stats.updated_at).toBeNull();
    expect(stats.cold_start_ratio).toBeNull();
    expect(stats.profile_coverage).toBeNull();
  });

  it("cleans up profiles inactive beyond TTL while keeping fresh ones", async () => {
    await ingestTelemetryEvents(runtime(db), {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      body: {
        events: [
          click({
            event_id: "stale-1",
            unit_id: "stale-user",
            occurred_at: "2026-11-01T00:00:00.000Z",
          }),
          click({ event_id: "fresh-1", unit_id: "fresh-user", occurred_at: NOW_ISO }),
        ],
      },
    });
    const result = await cleanupExpiredUserProfiles(db, {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      ttlDays: 30,
      now: new Date(NOW_ISO),
    });
    expect(result.deleted).toBe(1);
    expect(
      await getTelemetryUserProfile(db, {
        tenantId: TENANT_ID,
        projectId: PROJECT_ID,
        userIdHash: "stale-user",
      }),
    ).toBeNull();
    expect(
      await getTelemetryUserProfile(db, {
        tenantId: TENANT_ID,
        projectId: PROJECT_ID,
        userIdHash: "fresh-user",
      }),
    ).not.toBeNull();
  });
});
