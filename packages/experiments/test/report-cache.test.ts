import { describe, expect, it } from "vitest";
import type { PlatformDatabase } from "@verqua/platform";
import {
  createExperiment,
  createExperimentReportCache,
  createExperimentRoutes,
  createLayer,
} from "../src/index.js";
import {
  createExperimentTestDb,
  seedExperimentTenant,
  SESSION_SECRET,
  TENANT_ID,
} from "./helpers.js";

async function setupExperiment(db: PlatformDatabase) {
  const layer = await createLayer(db, {
    tenantId: TENANT_ID,
    name: "report-cache-layer",
  });
  const experiment = await createExperiment(db, {
    tenantId: TENANT_ID,
    layerId: layer.id,
    name: "Report cache experiment",
    variants: [
      { variantKey: "control", weight: 50, isControl: true },
      { variantKey: "treatment", weight: 50 },
    ],
  });
  return experiment;
}

function countExpEventQueries(db: PlatformDatabase) {
  const originalAll = db.all.bind(db);
  let count = 0;
  db.all = async (query, params) => {
    if (/FROM\s+exp_events\b/iu.test(query)) count += 1;
    return originalAll(query, params);
  };
  return () => count;
}

describe("experiment report cache", () => {
  it("reuses reports within the TTL and refreshes after expiry or invalidation", async () => {
    const db = await createExperimentTestDb();
    try {
      await seedExperimentTenant(db);
      const experiment = await setupExperiment(db);
      const expEventQueries = countExpEventQueries(db);
      const cache = createExperimentReportCache({ ttlMs: 30_000 });
      const now = new Date("2026-12-24T12:00:00.000Z");

      const first = await cache.getOrCompute(db, TENANT_ID, experiment.id, now);
      expect(first).not.toBeNull();
      expect(expEventQueries()).toBe(1);

      const second = await cache.getOrCompute(
        db,
        TENANT_ID,
        experiment.id,
        new Date(now.getTime() + 1_000),
      );
      expect(second).toBe(first);
      expect(expEventQueries()).toBe(1);

      const expired = await cache.getOrCompute(
        db,
        TENANT_ID,
        experiment.id,
        new Date(now.getTime() + 31_000),
      );
      expect(expired).not.toBeNull();
      expect(expired).not.toBe(first);
      expect(expEventQueries()).toBe(2);

      cache.invalidate(TENANT_ID, experiment.id);
      await cache.getOrCompute(db, TENANT_ID, experiment.id, now);
      expect(expEventQueries()).toBe(3);
    } finally {
      await db.close();
    }
  });

  it("caches the report route and invalidates after a successful mutation", async () => {
    const db = await createExperimentTestDb();
    try {
      const seeded = await seedExperimentTenant(db);
      const experiment = await setupExperiment(db);
      const expEventQueries = countExpEventQueries(db);
      const cache = createExperimentReportCache();
      const now = new Date("2026-12-24T12:00:00.000Z");
      const app = createExperimentRoutes({
        db,
        sessionSecret: SESSION_SECRET,
        reportCache: cache,
        now: () => now,
      });
      const headers = { authorization: `Bearer ${seeded.token}` };

      const first = await app.request(`/experiments/${experiment.id}/report`, { headers });
      expect(first.status).toBe(200);
      expect(expEventQueries()).toBe(1);

      const second = await app.request(`/experiments/${experiment.id}/report`, { headers });
      expect(second.status).toBe(200);
      expect(expEventQueries()).toBe(1);

      const started = await app.request(`/experiments/${experiment.id}/start`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(started.status).toBe(200);

      const third = await app.request(`/experiments/${experiment.id}/report`, { headers });
      expect(third.status).toBe(200);
      expect(expEventQueries()).toBe(2);
    } finally {
      await db.close();
    }
  });
});
