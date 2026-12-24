import { beforeEach, describe, expect, it } from "vitest";
import type { PlatformDatabase } from "@verqua/platform";
import { getCasesLoopFunnel } from "../src/funnel.js";
import { PROJECT_ID, TENANT_ID, setupCasesDb } from "./helpers.js";

const NOW = new Date("2026-12-24T12:00:00.000Z");

async function insertCluster(
  db: PlatformDatabase,
  input: {
    id: string;
    status: string;
    category: string | null;
    affectedPv?: number;
    updatedAt?: string;
    projectId?: string;
  },
) {
  const at = input.updatedAt ?? "2026-12-23T00:00:00.000Z";
  await db.run(
    `INSERT INTO case_clusters (
       id, tenant_id, project_id, cluster_key, title, status, signal_bucket,
       root_cause_category, root_cause_summary, confidence, recommendation,
       affected_pv, case_count, centroid_embedding_json, assignee_id,
       linked_ruleset_version, linked_experiment_id, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, 'zero_result', ?, NULL, NULL, NULL, ?, 1, NULL, NULL, NULL, NULL, ?, ?)`,
    [
      input.id,
      TENANT_ID,
      input.projectId ?? PROJECT_ID,
      `ck_${input.id}`,
      input.id,
      input.status,
      input.category,
      input.affectedPv ?? 100,
      at,
      at,
    ],
  );
}

describe("cases loop funnel", () => {
  let db: PlatformDatabase;
  beforeEach(async () => {
    db = await setupCasesDb();
  });

  it("counts pending governance, attributed tracks and recent closed recovered PV", async () => {
    await insertCluster(db, { id: "open", status: "open", category: null });
    await insertCluster(db, { id: "syn", status: "attributed", category: "synonym" });
    await insertCluster(db, { id: "rank", status: "attributed", category: "ranking" });
    await insertCluster(db, { id: "data", status: "attributed", category: "data" });
    await insertCluster(db, {
      id: "recent_closed",
      status: "closed",
      category: "synonym",
      affectedPv: 420,
      updatedAt: "2026-12-22T00:00:00.000Z",
    });
    await insertCluster(db, {
      id: "old_closed",
      status: "closed",
      category: "synonym",
      affectedPv: 999,
      updatedAt: "2026-11-01T00:00:00.000Z",
    });
    const funnel = await getCasesLoopFunnel({ db }, TENANT_ID, PROJECT_ID, {
      days: 7,
      now: NOW,
    });
    expect(funnel.pending_governance).toBe(1);
    expect(funnel.attributed_pending).toBe(3);
    expect(funnel.attributed_rule_track).toBe(1);
    expect(funnel.attributed_model_track).toBe(2);
    expect(funnel.closed_recent).toBe(1);
    expect(funnel.recovered_pv).toBe(420);
  });

  it("isolates project scope", async () => {
    await insertCluster(db, { id: "open", status: "open", category: null });
    const other = await getCasesLoopFunnel({ db }, TENANT_ID, "proj_other", { now: NOW });
    expect(other.pending_governance).toBe(0);
  });
});
