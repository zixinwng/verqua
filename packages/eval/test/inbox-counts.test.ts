import { beforeEach, describe, expect, it } from "vitest";
import type { PlatformDatabase } from "@verqua/platform";
import { getEvalPendingCounts } from "../src/workbench.js";
import { createEvalTestDb, seedEvalPlatformProject, seedEvalTenant, TENANT_ID } from "./helpers.js";

const AT = "2026-12-20T00:00:00.000Z";

describe("getEvalPendingCounts", () => {
  let db: PlatformDatabase;
  let projectId: string;
  let ownerId: string;

  beforeEach(async () => {
    db = await createEvalTestDb();
    const seeded = await seedEvalTenant(db);
    ownerId = seeded.ownerId;
    const project = await seedEvalPlatformProject(db, { projectId: "proj_counts" });
    projectId = project.id;
    await db.run(
      `INSERT INTO eval_rounds (id, tenant_id, project_id, name, status, mode, source_mode, config, created_at, completed_at)
       VALUES ('rnd_1', ?, ?, 'Round', 'rating', 'human', 'none', '{}', ?, NULL)`,
      [TENANT_ID, projectId, AT],
    );
    for (const [id, text] of [["q1", "蓝牙耳机"], ["q2", "降噪耳机"]] as const) {
      await db.run(
        `INSERT INTO eval_queries (id, tenant_id, project_id, text, query_hash, category, daily_pv, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`,
        [id, TENANT_ID, projectId, text, id.repeat(5).padEnd(64, "0"), AT],
      );
      await db.run(
        `INSERT INTO eval_items (id, tenant_id, round_id, query_id, item_id, title, category, image_url, price, attrs, rank, fingerprint, created_at)
         VALUES (?, ?, 'rnd_1', ?, ?, ?, NULL, NULL, NULL, NULL, 1, ?, ?)`,
        [`i_${id}`, TENANT_ID, id, `item_${id}`, `Item ${id}`, `fp_${id}`, AT],
      );
    }
  });

  it("counts pending arbitration disagreements and regular rating items without side effects", async () => {
    // Item q1 has two disagreeing human judgments -> arbitration pending.
    await db.run(
      `INSERT INTO eval_judgments (id, tenant_id, round_id, query_id, item_row_id, source, grade, reason, confidence, symptom_tags, annotator_id, llm_config_id, created_at)
       VALUES ('j1', ?, 'rnd_1', 'q1', 'i_q1', 'human', 1, NULL, NULL, '[]', 'u1', NULL, ?)`,
      [TENANT_ID, AT],
    );
    await db.run(
      `INSERT INTO eval_judgments (id, tenant_id, round_id, query_id, item_row_id, source, grade, reason, confidence, symptom_tags, annotator_id, llm_config_id, created_at)
       VALUES ('j2', ?, 'rnd_1', 'q1', 'i_q1', 'human', 3, NULL, NULL, '[]', 'u2', NULL, ?)`,
      [TENANT_ID, AT],
    );
    // Item q2 still needs one human judgment (human mode requires 2).
    const beforeCalls = await db.all<{ total: number }>(
      "SELECT COUNT(*) AS total FROM eval_golden_assignments",
    );
    const counts = await getEvalPendingCounts(db, TENANT_ID, projectId, ownerId);
    expect(counts.arbitration_pending).toBeGreaterThanOrEqual(1);
    expect(counts.manual_review_pending).toBeGreaterThanOrEqual(1);
    const afterCalls = await db.all<{ total: number }>(
      "SELECT COUNT(*) AS total FROM eval_golden_assignments",
    );
    expect(afterCalls[0]!.total).toBe(beforeCalls[0]!.total);
  });

  it("returns zeros for another project", async () => {
    const other = await getEvalPendingCounts(db, TENANT_ID, "proj_other", ownerId);
    expect(other).toEqual({ arbitration_pending: 0, manual_review_pending: 0 });
  });
});
