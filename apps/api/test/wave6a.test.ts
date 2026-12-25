import { describe, expect, it } from "vitest";
import {
  completeRound,
  createProject,
  createRound,
  submitJudgment,
} from "@verqua/eval";
import { createApi } from "../src/index.js";
import { TEST_ENCRYPTION_KEY, TEST_SESSION_SECRET, seedTenant } from "./helpers.js";

async function seedLowScoreRound(api: Awaited<ReturnType<typeof createApi>>, tenantId: string) {
  const at = "2026-12-15T00:00:00.000Z";
  await api.db.run(
    `INSERT INTO projects
      (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
       field_mapping_json, status, is_default, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ["proj_wave6a", tenantId, "wave6a", "Wave6A", null, null, null, "{}", "active", true, at, at],
  );
  const project = await createProject(api.db, { tenantId, projectId: "proj_wave6a" });
  const round = await createRound(api.db, tenantId, project.id, {
    name: "Low score round",
    queries: [
      {
        query: "蓝牙耳机",
        items: [{ item_id: "sku_case", title: "手机壳", rank: 1 }],
      },
    ],
  });
  const item = round.queries[0]!.items[0]!;
  await submitJudgment(api.db, {
    tenantId,
    roundId: round.round.id,
    itemRowId: item.id,
    grade: 0,
    reason: "配件不符",
    annotatorId: "rater",
  });
  return { project, roundId: round.round.id };
}

describe("Wave 6A cross-module API seams", () => {
  it("pushes low-score queries explicitly into Cases and returns cluster ids", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    try {
      const seeded = await seedTenant(api.db);
      const { roundId } = await seedLowScoreRound(api, seeded.tenantId);
      expect(await api.services.cases.listCases(seeded.tenantId)).toHaveLength(0);

      const response = await api.app.request(
        `/api/eval/rounds/${roundId}/push-to-cases`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${seeded.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ queries: ["蓝牙耳机"], max_score: 1.5 }),
        },
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        pushed: number;
        cluster_ids: string[];
      };
      expect(body.pushed).toBe(1);
      expect(body.cluster_ids).toHaveLength(1);
      const cases = await api.services.cases.listCases(seeded.tenantId);
      expect(cases).toHaveLength(1);
      expect(cases[0]).toMatchObject({
        query: "蓝牙耳机",
        source: "queryjudge",
        source_round_id: roundId,
      });
    } finally {
      await api.close();
    }
  });

  it("keeps the Cases subscriber active regardless of legacy enabled_modules", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    try {
      const seeded = await seedTenant(api.db, { enabledModules: ["eval"] });
      const { roundId } = await seedLowScoreRound(api, seeded.tenantId);
      const completed = await completeRound(
        api.db,
        { bus: api.bus },
        seeded.tenantId,
        roundId,
      );
      expect(completed.event?.skipped).toBe(false);
      expect(await api.services.cases.listCases(seeded.tenantId)).toHaveLength(1);
    } finally {
      await api.close();
    }
  });
});
