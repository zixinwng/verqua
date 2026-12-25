import { describe, expect, it } from "vitest";
import { DomainEventBus } from "@verqua/platform";
import { createRulesRoutes, RulesService } from "../src/index.js";
import {
  APPROVER_ID,
  OWNER_ID,
  PROJECT_ID,
  sessionToken,
  setupRulesDb,
  TEST_SESSION_SECRET,
} from "./helpers.js";

const TEST_KEY = "test-enc-key-0123456789abcdef0123456789abcdef";

function headers(userId = OWNER_ID): Record<string, string> {
  return {
    authorization: `Bearer ${sessionToken(userId)}`,
    "content-type": "application/json",
  };
}

async function createAndActivateMain(app: ReturnType<typeof createRulesRoutes>) {
  const rsRes = await app.request("/rulesets", {
    method: "POST",
    headers: headers(OWNER_ID),
    body: JSON.stringify({ project_id: PROJECT_ID, slug: "main", name: "Main", kind: "main" }),
  });
  expect(rsRes.status).toBe(201);
  const main = (await rsRes.json()) as any;

  const r1Res = await app.request(`/rulesets/${main.id}/rules`, {
    method: "POST",
    headers: headers(OWNER_ID),
    body: JSON.stringify({
      type: "boost",
      match: { mode: "contains", pattern: "耳机" },
      priority: 50,
      payload: { scope: "categories", values: ["数码"], mode: "multiply", weight: 1.5 },
    }),
  });
  expect(r1Res.status).toBe(201);
  const r1 = (await r1Res.json()) as any;

  const r2Res = await app.request(`/rulesets/${main.id}/rules`, {
    method: "POST",
    headers: headers(OWNER_ID),
    body: JSON.stringify({
      type: "synonym",
      match: { mode: "exact", pattern: "旧词" },
      priority: 40,
      payload: { direction: "two_way", terms: ["旧词", "同义词"] },
    }),
  });
  expect(r2Res.status).toBe(201);
  const r2 = (await r2Res.json()) as any;

  const relRes = await app.request(`/rulesets/${main.id}/releases`, {
    method: "POST",
    headers: headers(OWNER_ID),
    body: JSON.stringify({}),
  });
  expect(relRes.status).toBe(201);
  const rel = (await relRes.json()) as any;
  const actRes = await app.request(`/releases/${rel.ruleset_version}/activate`, {
    method: "POST",
    headers: headers(APPROVER_ID),
  });
  expect(actRes.status).toBe(200);
  return { main, r1, r2, v1: rel.ruleset_version as string };
}

describe("git-style ruleset architecture (Main + Overlay + Merge Batches)", () => {
  it("enforces unique Main ruleset per project and validates overlay patch ops", async () => {
    const db = await setupRulesDb();
    const app = createRulesRoutes({ db, sessionSecret: TEST_SESSION_SECRET });
    const { main, r1, r2 } = await createAndActivateMain(app);

    // Duplicate main rejected
    const dupMain = await app.request("/rulesets", {
      method: "POST",
      headers: headers(OWNER_ID),
      body: JSON.stringify({ project_id: PROJECT_ID, slug: "main-2", name: "Main 2", kind: "main" }),
    });
    expect(dupMain.status).toBe(409);
    expect(((await dupMain.json()) as any).error).toBe("main_ruleset_exists");

    // Overlay with add + override + minimal disable
    const ovRes = await app.request("/rulesets", {
      method: "POST",
      headers: headers(OWNER_ID),
      body: JSON.stringify({ project_id: PROJECT_ID, slug: "ov-ops", name: "Ops Overlay", kind: "overlay" }),
    });
    expect(ovRes.status).toBe(201);
    const ov = (await ovRes.json()) as any;
    expect(ov.base_main_version).toBe("rp-main-search-main-v1");

    // Override invalid target rejected
    const badOverride = await app.request(`/rulesets/${ov.id}/rules`, {
      method: "POST",
      headers: headers(OWNER_ID),
      body: JSON.stringify({
        type: "boost",
        match: { mode: "contains", pattern: "耳机" },
        priority: 60,
        op: "override",
        target_main_rule_id: "rul_missing",
        payload: { scope: "categories", values: ["数码"], mode: "multiply", weight: 2.0 },
      }),
    });
    expect(badOverride.status).toBeGreaterThanOrEqual(400);

    // Valid add that stacks with Main r1 boost -> diagnoseRuleset surfaces boost_bury_stacking
    const addRes = await app.request(`/rulesets/${ov.id}/rules`, {
      method: "POST",
      headers: headers(OWNER_ID),
      body: JSON.stringify({
        type: "boost",
        match: { mode: "contains", pattern: "耳机" },
        priority: 55,
        op: "add",
        payload: { scope: "categories", values: ["数码"], mode: "multiply", weight: 1.4 },
      }),
    });
    expect(addRes.status).toBe(201);

    const overrideRes = await app.request(`/rulesets/${ov.id}/rules`, {
      method: "POST",
      headers: headers(OWNER_ID),
      body: JSON.stringify({
        type: "boost",
        match: { mode: "contains", pattern: "耳机" },
        priority: 70,
        op: "override",
        target_main_rule_id: r1.id,
        payload: { scope: "categories", values: ["数码"], mode: "multiply", weight: 2.2 },
      }),
    });
    expect(overrideRes.status).toBe(201);

    const disableRes = await app.request(`/rulesets/${ov.id}/rules`, {
      method: "POST",
      headers: headers(OWNER_ID),
      body: JSON.stringify({
        op: "disable",
        target_main_rule_id: r2.id,
      }),
    });
    expect(disableRes.status).toBe(201);

    const diagRes = await app.request(`/rulesets/${ov.id}/diagnostics`, { headers: headers(OWNER_ID) });
    expect(diagRes.status).toBe(200);
    const diag = (await diagRes.json()) as any;
    expect(diag.conflicts.warnings.map((w: any) => w.code)).toContain("boost_bury_stacking");
    expect(main.id).toBeTruthy();
  });

  it("handles ephemeral archival, read-only guards, and experiment conclusion auto-absorb behavior", async () => {
    const db = await setupRulesDb();
    const bus = new DomainEventBus({ db, encryptionKey: TEST_KEY });
    const service = new RulesService({ db, eventBus: bus });
    const app = createRulesRoutes({ db, sessionSecret: TEST_SESSION_SECRET, eventBus: bus, service });
    const { main } = await createAndActivateMain(app);

    // Ephemeral campaign overlay
    const campRes = await app.request("/rulesets", {
      method: "POST",
      headers: headers(OWNER_ID),
      body: JSON.stringify({
        project_id: PROJECT_ID,
        slug: "ov-campaign",
        name: "Campaign",
        kind: "overlay",
        is_ephemeral: true,
        expires_at: "2026-12-31T23:59:59.000Z",
      }),
    });
    expect(campRes.status).toBe(201);
    const camp = (await campRes.json()) as any;
    await app.request(`/rulesets/${camp.id}/rules`, {
      method: "POST",
      headers: headers(OWNER_ID),
      body: JSON.stringify({
        type: "rewrite",
        match: { mode: "exact", pattern: "大促" },
        priority: 10,
        payload: { target_query: "年终大促" },
      }),
    });
    const campRel = (await (
      await app.request(`/rulesets/${camp.id}/releases`, { method: "POST", headers: headers(OWNER_ID), body: JSON.stringify({}) })
    ).json()) as any;
    await app.request(`/releases/${campRel.ruleset_version}/submit-approval`, { method: "POST", headers: headers(OWNER_ID) });
    await app.request(`/releases/${campRel.ruleset_version}/approve`, { method: "POST", headers: headers(APPROVER_ID) });

    // Concluded rollout on ephemeral pack MUST NOT auto-draft Main absorb release
    await bus.publish({
      type: "experiments.concluded",
      tenantId: "ten_rules",
      projectId: PROJECT_ID,
      source: "experiments",
      payload: {
        experiment_id: "exp_camp",
        decision: "rollout",
        overlay_ruleset_version: campRel.ruleset_version,
      },
    });
    const mainRelsAfterCamp = ((await (await app.request(`/releases?project_id=${PROJECT_ID}&ruleset_id=${main.id}`, { headers: headers() })).json()) as any).items;
    expect(mainRelsAfterCamp).toHaveLength(1);

    // Archive ephemeral overlay -> read-only guard + excluded from eligible-options
    const archRes = await app.request(`/rulesets/${camp.id}/archive`, { method: "POST", headers: headers(OWNER_ID) });
    expect(archRes.status).toBe(200);
    expect(((await archRes.json()) as any).lifecycle_status).toBe("archived");

    const editArchived = await app.request(`/rulesets/${camp.id}/rules`, {
      method: "POST",
      headers: headers(OWNER_ID),
      body: JSON.stringify({
        type: "rewrite",
        match: { mode: "exact", pattern: "x" },
        priority: 1,
        payload: { target_query: "y" },
      }),
    });
    expect(editArchived.status).toBe(409);
    expect(((await editArchived.json()) as any).error).toBe("ruleset_readonly");

    const eligAfterArch = (await (await app.request(`/eligible-options?project_id=${PROJECT_ID}`, { headers: headers() })).json()) as any;
    expect(eligAfterArch.rulesets.map((r: any) => r.ruleset_version)).not.toContain(campRel.ruleset_version);

    // Non-ephemeral overlay -> concluded rollout DOES draft Main absorb candidate
    const permRes = await app.request("/rulesets", {
      method: "POST",
      headers: headers(OWNER_ID),
      body: JSON.stringify({ project_id: PROJECT_ID, slug: "ov-perm", name: "Perm Overlay", kind: "overlay" }),
    });
    const perm = (await permRes.json()) as any;
    await app.request(`/rulesets/${perm.id}/rules`, {
      method: "POST",
      headers: headers(OWNER_ID),
      body: JSON.stringify({
        type: "rewrite",
        match: { mode: "exact", pattern: "长期" },
        priority: 10,
        payload: { target_query: "长期优化" },
      }),
    });
    const permRel = (await (
      await app.request(`/rulesets/${perm.id}/releases`, { method: "POST", headers: headers(OWNER_ID), body: JSON.stringify({}) })
    ).json()) as any;
    await app.request(`/releases/${permRel.ruleset_version}/submit-approval`, { method: "POST", headers: headers(OWNER_ID) });
    await app.request(`/releases/${permRel.ruleset_version}/approve`, { method: "POST", headers: headers(APPROVER_ID) });

    await bus.publish({
      type: "experiments.concluded",
      tenantId: "ten_rules",
      projectId: PROJECT_ID,
      source: "experiments",
      payload: {
        experiment_id: "exp_perm",
        decision: "rollout",
        overlay_ruleset_version: permRel.ruleset_version,
      },
    });
    const mainRelsAfterPerm = ((await (await app.request(`/releases?project_id=${PROJECT_ID}&ruleset_id=${main.id}`, { headers: headers() })).json()) as any).items;
    expect(mainRelsAfterPerm.length).toBeGreaterThanOrEqual(2);
    expect(mainRelsAfterPerm.some((r: any) => r.merge_plan?.action_type === "absorb")).toBe(true);
  });

  it("supports absorb with drift detection, revert with subsequent-batch conflict resolution, and cherry-pick split", async () => {
    const db = await setupRulesDb();
    const app = createRulesRoutes({ db, sessionSecret: TEST_SESSION_SECRET });
    const { main, r1 } = await createAndActivateMain(app);

    // Create overlay A based on v1 overriding r1
    const ovARes = await app.request("/rulesets", {
      method: "POST",
      headers: headers(OWNER_ID),
      body: JSON.stringify({ project_id: PROJECT_ID, slug: "ov-a", name: "Overlay A", kind: "overlay" }),
    });
    const ovA = (await ovARes.json()) as any;
    await app.request(`/rulesets/${ovA.id}/rules`, {
      method: "POST",
      headers: headers(OWNER_ID),
      body: JSON.stringify({
        type: "boost",
        match: { mode: "contains", pattern: "耳机" },
        priority: 60,
        op: "override",
        target_main_rule_id: r1.id,
        payload: { scope: "categories", values: ["数码"], mode: "multiply", weight: 2.0 },
      }),
    });

    // Advance Main to v2 before absorbing ovA (creates drift)
    await app.request(`/rulesets/${main.id}/rules`, {
      method: "POST",
      headers: headers(OWNER_ID),
      body: JSON.stringify({
        type: "rewrite",
        match: { mode: "exact", pattern: "漂移词" },
        priority: 30,
        payload: { target_query: "新词" },
      }),
    });
    const v2Rel = (await (
      await app.request(`/rulesets/${main.id}/releases`, { method: "POST", headers: headers(OWNER_ID), body: JSON.stringify({}) })
    ).json()) as any;
    await app.request(`/releases/${v2Rel.ruleset_version}/activate`, { method: "POST", headers: headers(APPROVER_ID) });

    // Preview absorb shows drift + overridden rule
    const prevRes = await app.request(`/rulesets/${ovA.id}/absorb/preview`, { method: "POST", headers: headers(OWNER_ID) });
    expect(prevRes.status).toBe(200);
    const prev = (await prevRes.json()) as any;
    expect(prev.drifted).toBe(true);
    expect(prev.diff_summary.overridden).toHaveLength(1);

    // Submit absorb -> approve -> activate
    const absRes = await app.request(`/rulesets/${ovA.id}/absorb`, {
      method: "POST",
      headers: headers(OWNER_ID),
      body: JSON.stringify({ submit_approval: true }),
    });
    expect(absRes.status).toBe(201);
    const abs = (await absRes.json()) as any;
    const absVersion = abs.release.ruleset_version as string;
    const absApprove = await app.request(`/releases/${absVersion}/approve`, { method: "POST", headers: headers(APPROVER_ID) });
    expect(absApprove.status).toBe(200);
    const absActivate = await app.request(`/releases/${absVersion}/activate`, { method: "POST", headers: headers(APPROVER_ID) });
    expect(absActivate.status).toBe(200);

    // Overlay A is now absorbed & read-only
    const ovAAfter = (await (await app.request(`/rulesets/${ovA.id}`, { headers: headers(OWNER_ID) })).json()) as any;
    expect(ovAAfter.lifecycle_status).toBe("absorbed");
    expect(ovAAfter.absorbed_into_version).toBe(absVersion);

    // Merge batch created for Main
    const batches1 = ((await (await app.request(`/rulesets/${main.id}/merge-batches`, { headers: headers(OWNER_ID) })).json()) as any).items;
    expect(batches1).toHaveLength(1);
    const batchA = batches1[0];
    expect(batchA.action_type).toBe("absorb");

    // Snapshot of v2 remains immutable
    const v2SnapshotBefore = (await (await app.request(`/releases/${v2Rel.ruleset_version}`, { headers: headers(OWNER_ID) })).json()) as any;

    // Create Overlay B that modifies the same r1 AND adds rule rB
    const ovBRes = await app.request("/rulesets", {
      method: "POST",
      headers: headers(OWNER_ID),
      body: JSON.stringify({ project_id: PROJECT_ID, slug: "ov-b", name: "Overlay B", kind: "overlay" }),
    });
    const ovB = (await ovBRes.json()) as any;
    await app.request(`/rulesets/${ovB.id}/rules`, {
      method: "POST",
      headers: headers(OWNER_ID),
      body: JSON.stringify({
        type: "boost",
        match: { mode: "contains", pattern: "耳机" },
        priority: 80,
        op: "override",
        target_main_rule_id: r1.id,
        payload: { scope: "categories", values: ["数码"], mode: "multiply", weight: 2.5 },
      }),
    });
    const addB = (await (
      await app.request(`/rulesets/${ovB.id}/rules`, {
        method: "POST",
        headers: headers(OWNER_ID),
        body: JSON.stringify({
          type: "rewrite",
          match: { mode: "exact", pattern: "B词" },
          priority: 25,
          payload: { target_query: "B目标" },
        }),
      })
    ).json()) as any;
    const absBRes = await app.request(`/rulesets/${ovB.id}/absorb`, {
      method: "POST",
      headers: headers(OWNER_ID),
      body: JSON.stringify({ submit_approval: true }),
    });
    expect(absBRes.status).toBe(201);
    const absB = (await absBRes.json()) as any;
    const absBApprove = await app.request(`/releases/${absB.release.ruleset_version}/approve`, { method: "POST", headers: headers(APPROVER_ID) });
    expect(absBApprove.status).toBe(200);
    const absBActivate = await app.request(`/releases/${absB.release.ruleset_version}/activate`, { method: "POST", headers: headers(APPROVER_ID) });
    expect(absBActivate.status).toBe(200);

    // Revert Batch A detects subsequent conflict on r1
    const revPrevRes = await app.request(`/rulesets/${main.id}/merge-batches/${batchA.id}/revert/preview`, {
      method: "POST",
      headers: headers(OWNER_ID),
    });
    expect(revPrevRes.status).toBe(200);
    const revPrev = (await revPrevRes.json()) as any;
    expect(revPrev.subsequent_conflicts.map((c: any) => c.rule_id)).toContain(r1.id);

    // Unresolved revert rejected with 409 merge_conflict
    const revFail = await app.request(`/rulesets/${main.id}/merge-batches/${batchA.id}/revert`, {
      method: "POST",
      headers: headers(OWNER_ID),
      body: JSON.stringify({}),
    });
    expect(revFail.status).toBe(409);
    expect(((await revFail.json()) as any).error).toBe("merge_conflict");

    // Resolved revert succeeds
    const revOk = await app.request(`/rulesets/${main.id}/merge-batches/${batchA.id}/revert`, {
      method: "POST",
      headers: headers(OWNER_ID),
      body: JSON.stringify({
        conflict_resolutions: { [r1.id]: "keep_current" },
        submit_approval: true,
      }),
    });
    expect(revOk.status).toBe(201);
    const revVer = ((await revOk.json()) as any).release.ruleset_version as string;
    await app.request(`/releases/${revVer}/approve`, { method: "POST", headers: headers(APPROVER_ID) });
    await app.request(`/releases/${revVer}/activate`, { method: "POST", headers: headers(APPROVER_ID) });

    // Cherry-pick split on Batch B drops addB.id into a new Main release
    const batches2 = ((await (await app.request(`/rulesets/${main.id}/merge-batches`, { headers: headers(OWNER_ID) })).json()) as any).items;
    const batchB = batches2.find((b: any) => b.source_overlay_ruleset_id === ovB.id);
    expect(batchB).toBeTruthy();

    const splitRes = await app.request(`/rulesets/${main.id}/merge-batches/${batchB.id}/split`, {
      method: "POST",
      headers: headers(OWNER_ID),
      body: JSON.stringify({
        drop_rule_ids: [batchB.diff_summary.added[0].rule_id],
        submit_approval: true,
      }),
    });
    expect(splitRes.status).toBe(201);
    const splitVer = ((await splitRes.json()) as any).release.ruleset_version as string;
    await app.request(`/releases/${splitVer}/approve`, { method: "POST", headers: headers(APPROVER_ID) });
    await app.request(`/releases/${splitVer}/activate`, { method: "POST", headers: headers(APPROVER_ID) });

    const finalMainRules = ((await (await app.request(`/rulesets/${main.id}/rules`, { headers: headers(OWNER_ID) })).json()) as any).items;
    expect(finalMainRules.some((r: any) => r.match?.pattern === "B词")).toBe(false);
    expect(addB.id).toBeTruthy();

    // Historical v2 snapshot stayed completely untouched
    const v2SnapshotAfter = (await (await app.request(`/releases/${v2Rel.ruleset_version}`, { headers: headers(OWNER_ID) })).json()) as any;
    expect(v2SnapshotAfter.compiled_payload).toEqual(v2SnapshotBefore.compiled_payload);
  });
});
