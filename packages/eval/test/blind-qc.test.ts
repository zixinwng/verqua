import { describe, expect, it } from "vitest";
import type { PlatformDatabase } from "@verqua/platform";
import { createEvalRoutes, createProject, createRound, submitJudgment, resolveItemVotes } from "../src/index.js";
import {
  createEvalTestDb,
  SESSION_SECRET,
  seedEvalPlatformProject,
  seedEvalTenant,
} from "./helpers.js";

function auth(token: string) {
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

async function setup() {
  const db: PlatformDatabase = await createEvalTestDb();
  const seeded = await seedEvalTenant(db);
  const app = createEvalRoutes({ db, sessionSecret: SESSION_SECRET });
  await seedEvalPlatformProject(db, {
    tenantId: seeded.tenantId,
    projectId: "proj_blind_review",
    slug: "blind-review",
    name: "Blind Review Project",
  });
  const project = await createProject(db, {
    tenantId: seeded.tenantId,
    projectId: "proj_blind_review",
  });
  const baseline = await createRound(db, seeded.tenantId, project.id, {
    name: "Baseline",
    queries: [
      {
        query: "蓝牙耳机",
        items: [
          { item_id: "base_1", title: "基础耳机", rank: 1 },
          { item_id: "base_2", title: "基础耳机 2", rank: 2 },
        ],
      },
    ],
  });
  const candidate = await createRound(db, seeded.tenantId, project.id, {
    name: "Candidate",
    queries: [
      {
        query: "蓝牙耳机",
        items: [
          { item_id: "cand_1", title: "候选耳机", rank: 1 },
          { item_id: "cand_2", title: "候选耳机 2", rank: 2 },
        ],
      },
    ],
  });
  return {
    db,
    token: seeded.token,
    tenantId: seeded.tenantId,
    app,
    baseline,
    candidate,
  };
}

describe("side-by-side blind review and QC arbitration", () => {
  it("builds anonymized A/B pairs, records blind votes, summarizes QC and arbitrates", async () => {
    const ctx = await setup();
    const candidateRoundId = ctx.candidate.round.id;
    const baselineRoundId = ctx.baseline.round.id;
    const itemId = ctx.candidate.queries[0]!.items[0]!.id;

    const pairsRes = await ctx.app.request(
      `/rounds/${candidateRoundId}/blind-pairs?baseline_round_id=${baselineRoundId}`,
      { headers: auth(ctx.token) },
    );
    expect(pairsRes.status).toBe(200);
    const pairsBody = (await pairsRes.json()) as {
      pairs: Array<{
        pair_id: string;
        query_id: string;
        query: string;
        side_a: { items: Array<{ item_id: string; title: string }> };
        side_b: { items: Array<{ item_id: string; title: string }> };
      }>;
    };
    expect(pairsBody.pairs).toHaveLength(1);
    const pair = pairsBody.pairs[0]!;
    expect(pair.query).toBe("蓝牙耳机");
    const sideAIds = pair.side_a.items.map((item) => item.item_id);
    const sideBIds = pair.side_b.items.map((item) => item.item_id);
    expect([...sideAIds, ...sideBIds].sort()).toEqual([
      "base_1",
      "base_2",
      "cand_1",
      "cand_2",
    ]);

    const voteRes = await ctx.app.request(`/rounds/${candidateRoundId}/blind-votes`, {
      method: "POST",
      headers: auth(ctx.token),
      body: JSON.stringify({ pair_id: pair.pair_id, vote: "A" }),
    });
    expect(voteRes.status).toBe(201);
    const voteBody = (await voteRes.json()) as { vote: { vote: string; preferred?: string } };
    expect(voteBody.vote).toMatchObject({ vote: "A" });
    expect(voteBody.vote.preferred).toBeUndefined();

    const roundRow = await ctx.db.get<{ config: string }>(
      "SELECT config FROM eval_rounds WHERE id = ?",
      [candidateRoundId],
    );
    const config = JSON.parse(roundRow!.config) as {
      blind_votes: Array<{ vote: string; preferred: string }>;
    };
    expect(config.blind_votes).toHaveLength(1);
    expect(["baseline", "candidate"]).toContain(config.blind_votes[0]!.preferred);

    await submitJudgment(ctx.db, {
      tenantId: ctx.tenantId,
      roundId: candidateRoundId,
      itemRowId: itemId,
      grade: 2,
      reason: "人工认为一般",
      source: "human",
      annotatorId: "rater_1",
    });
    await submitJudgment(ctx.db, {
      tenantId: ctx.tenantId,
      roundId: candidateRoundId,
      itemRowId: itemId,
      grade: 0,
      reason: "质检认为不相关",
      source: "resample",
      annotatorId: "qc_1",
    });

    const qcRes = await ctx.app.request(`/rounds/${candidateRoundId}/qc-summary`, {
      headers: auth(ctx.token),
    });
    expect(qcRes.status).toBe(200);
    const qc = (await qcRes.json()) as {
      total_qc_items: number;
      agreed_count: number;
      agreement_rate: number;
      disagreements: Array<{ item_row_id: string; human_grade: number; qc_grade: number }>;
    };
    expect(qc).toMatchObject({
      total_qc_items: 1,
      agreed_count: 0,
      agreement_rate: 0,
    });
    expect(qc.disagreements[0]).toMatchObject({
      item_row_id: itemId,
      human_grade: 2,
      qc_grade: 0,
    });

    const arbitrateRes = await ctx.app.request(`/rounds/${candidateRoundId}/arbitrate`, {
      method: "POST",
      headers: auth(ctx.token),
      body: JSON.stringify({
        item_row_id: itemId,
        grade: 1,
        reason: "仲裁折中",
        annotator_id: "arbiter_1",
      }),
    });
    expect(arbitrateRes.status).toBe(201);
    expect(await arbitrateRes.json()).toMatchObject({
      item_row_id: itemId,
      source: "arbitration",
      grade: 1,
      reason: "仲裁折中",
    });

    const resolution = await resolveItemVotes(ctx.db, candidateRoundId, itemId);
    expect(resolution).toMatchObject({ status: "arbitrated", grade: 1, source: "arbitration" });
  });

  it("rejects cross-project blind-pair comparisons", async () => {
    const ctx = await setup();
    await seedEvalPlatformProject(ctx.db, {
      tenantId: ctx.tenantId,
      projectId: "proj_blind_other",
      slug: "blind-other",
      name: "Other Project",
      isDefault: false,
    });
    const otherRound = await createRound(ctx.db, ctx.tenantId, "proj_blind_other", {
      name: "Other Round",
      queries: [{ query: "蓝牙耳机", items: [{ item_id: "o1", title: "他项耳机", rank: 1 }] }],
    });
    const res = await ctx.app.request(
      `/rounds/${ctx.candidate.round.id}/blind-pairs?baseline_round_id=${otherRound.round.id}`,
      { headers: auth(ctx.token) },
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "cross_project_operation_forbidden" });
  });
});
