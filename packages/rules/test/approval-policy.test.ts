import { beforeEach, describe, expect, it } from "vitest";
import { DomainEventBus } from "@verqua/platform";
import { createRulesRoutes, RulesService } from "../src/index.js";
import {
  APPROVER_ID,
  OWNER_ID,
  PROJECT_ID,
  TENANT_ID,
  TEST_SESSION_SECRET,
  seedRulesToken,
  sessionToken,
  setupRulesDb,
} from "./helpers.js";

async function setPolicy(
  db: Awaited<ReturnType<typeof setupRulesDb>>,
  mode: string,
  projectId = PROJECT_ID,
) {
  await db.run(
    "UPDATE projects SET approval_policy_json = ? WHERE id = ? AND tenant_id = ?",
    [JSON.stringify({ mode }), projectId, TENANT_ID],
  );
}

describe("project approval policy enforcement", () => {
  let db: Awaited<ReturnType<typeof setupRulesDb>>;
  let bus: DomainEventBus;
  let service: RulesService;
  let app: ReturnType<typeof createRulesRoutes>;
  let published: Array<{ projectId?: string; payload: Record<string, unknown> }>;
  let gateSeq = 0;

  beforeEach(async () => {
    db = await setupRulesDb();
    bus = new DomainEventBus({ db });
    published = [];
    bus.on(
      "rules.ruleset.published",
      (event) => {
        published.push({
          ...(event.projectId ? { projectId: event.projectId } : {}),
          payload: event.payload as Record<string, unknown>,
        });
      },
      "rules",
    );
    service = new RulesService({ db, eventBus: bus });
    app = createRulesRoutes({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      eventBus: bus,
      service,
    });
  });

  async function createRulesetWithRule(slug = "main", rule?: Record<string, unknown>) {
    const ruleset = await service.createRuleset(TENANT_ID, { slug, name: slug });
    await service.addRule(
      TENANT_ID,
      ruleset.id,
      rule ?? {
        type: "rewrite",
        match: { mode: "contains", pattern: "iphone" },
        priority: 100,
        payload: { target_query: "苹果手机" },
      },
    );
    return ruleset;
  }

  async function driveGate(
    version: string,
    verdict: "pass" | "fail" | "inconclusive" = "pass",
    requestEventId = `evt_gate_${++gateSeq}`,
  ) {
    await service.requestGate(TENANT_ID, version, OWNER_ID);
    const result = await service.handleEvalGateCompleted({
      id: requestEventId,
      type: "eval.gate.completed",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      occurredAt: "2026-12-15T00:00:00.000Z",
      source: "test",
      payload: {
        gate_run_id: `gate_${gateSeq}`,
        verdict,
        ruleset_version: version,
        mode: "fast_llm",
      },
    });
    return result;
  }

  async function pendingRelease(slug = "main") {
    const ruleset = await createRulesetWithRule(slug);
    const draft = await service.createReleaseDraft(TENANT_ID, ruleset.id);
    await driveGate(draft.ruleset_version, "pass");
    const release = await service.getRelease(TENANT_ID, draft.ruleset_version);
    expect(release.status).toBe("pending_approval");
    return { ruleset, version: draft.ruleset_version };
  }

  function auth(token: string) {
    return { authorization: `Bearer ${token}`, "content-type": "application/json" };
  }

  it("keeps 409 dual_approval_required under default dual_review", async () => {
    const { version } = await pendingRelease();
    await expect(
      service.approveRelease(TENANT_ID, version, OWNER_ID),
    ).rejects.toMatchObject({ code: "dual_approval_required", status: 409 });
    const approved = await service.approveRelease(TENANT_ID, version, APPROVER_ID);
    expect(approved.release.status).toBe("published_experiment");
    expect(published).toHaveLength(1);
    const audit = await db.get<{ action: string }>(
      "SELECT action FROM audit_logs WHERE tenant_id = ? AND action = 'rules.release.approved' AND resource_id = ?",
      [TENANT_ID, version],
    );
    expect(audit?.action).toBe("rules.release.approved");
  });

  it("allows requester self-approval for ruleset releases under self_review with audit", async () => {
    await setPolicy(db, "self_review");
    const { version } = await pendingRelease();
    const approved = await service.approveRelease(TENANT_ID, version, OWNER_ID, "self ok");
    expect(approved.release.status).toBe("published_experiment");
    expect(approved.release.approved_by).toBe(OWNER_ID);
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      projectId: PROJECT_ID,
      payload: { ruleset_version: version },
    });
    const audit = await db.get<{ action: string; detail: string }>(
      "SELECT action, detail FROM audit_logs WHERE tenant_id = ? AND action = 'rules.release.self_approved' AND resource_id = ?",
      [TENANT_ID, version],
    );
    expect(audit?.action).toBe("rules.release.self_approved");
    expect(JSON.parse(audit!.detail)).toMatchObject({
      project_id: PROJECT_ID,
      ruleset_version: version,
      policy_mode: "self_review",
      self_approved: true,
    });
  });

  it("rejects API token approvals even under self_review", async () => {
    await setPolicy(db, "self_review");
    const { version } = await pendingRelease();
    const token = await seedRulesToken(db, ["*"]);
    const res = await app.request(`/releases/${version}/approve`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ comment: "token" }),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "human_approval_required" });
    await expect(
      service.approveRelease(TENANT_ID, version, OWNER_ID, "ai", { actorType: "ai" }),
    ).rejects.toMatchObject({ code: "human_approval_required", status: 403 });
    expect((await service.getRelease(TENANT_ID, version)).status).toBe("pending_approval");
  });

  it("auto-admits gate-passed zero-conflict ruleset releases under gate_auto_admit", async () => {
    await setPolicy(db, "gate_auto_admit");
    const ruleset = await createRulesetWithRule("auto");
    const draft = await service.createReleaseDraft(TENANT_ID, ruleset.id);
    const result = await driveGate(draft.ruleset_version, "pass");
    expect(result.auto_admitted).toBe(true);
    expect(result.event_id).toBeTruthy();
    const release = await service.getRelease(TENANT_ID, draft.ruleset_version);
    expect(release.status).toBe("published_experiment");
    expect(release.auto_admitted).toBe(true);
    expect(release.approval_status).toBe("auto_admitted");
    expect(release.approved_by).toBeNull();
    expect(release.published_at).toBeTruthy();
    expect(published.filter((entry) => entry.payload.ruleset_version === draft.ruleset_version)).toHaveLength(1);
    expect(published[0]).toMatchObject({
      projectId: PROJECT_ID,
      payload: {
        ruleset_version: draft.ruleset_version,
        auto_admitted: true,
        policy_mode: "gate_auto_admit",
      },
    });
    const audit = await db.get<{ action: string; detail: string }>(
      "SELECT action, detail FROM audit_logs WHERE tenant_id = ? AND action = 'rules.release.auto_admitted' AND resource_id = ?",
      [TENANT_ID, draft.ruleset_version],
    );
    expect(audit?.action).toBe("rules.release.auto_admitted");
    expect(JSON.parse(audit!.detail)).toMatchObject({
      project_id: PROJECT_ID,
      policy_mode: "gate_auto_admit",
      ruleset_version: draft.ruleset_version,
    });
    const listed = await service.listReleases(TENANT_ID, { project_id: PROJECT_ID });
    expect(listed.find((entry) => entry.ruleset_version === draft.ruleset_version)?.auto_admitted).toBe(true);
    await expect(
      service.approveRelease(TENANT_ID, draft.ruleset_version, APPROVER_ID),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("does not auto-admit when warnings exist, gate fails, or verdict is inconclusive", async () => {
    await setPolicy(db, "gate_auto_admit");
    const ruleset = await service.createRuleset(TENANT_ID, { slug: "warn", name: "warn" });
    await service.addRule(TENANT_ID, ruleset.id, {
      type: "boost",
      match: { mode: "contains", pattern: "耳机" },
      priority: 100,
      payload: { scope: "categories", values: ["数码"], mode: "multiply", weight: 1.5 },
    });
    await service.addRule(TENANT_ID, ruleset.id, {
      type: "boost",
      match: { mode: "contains", pattern: "耳机" },
      priority: 90,
      payload: { scope: "categories", values: ["数码"], mode: "multiply", weight: 1.2 },
    });
    const warnDraft = await service.createReleaseDraft(TENANT_ID, ruleset.id);
    const warnResult = await driveGate(warnDraft.ruleset_version, "pass");
    expect(warnResult.auto_admitted).toBeUndefined();
    const warnRelease = await service.getRelease(TENANT_ID, warnDraft.ruleset_version);
    expect(warnRelease.status).toBe("pending_approval");
    expect(warnRelease.auto_admitted).toBe(false);
    expect(published).toHaveLength(0);

    const failSet = await createRulesetWithRule("failcase");
    const failDraft = await service.createReleaseDraft(TENANT_ID, failSet.id);
    const failResult = await driveGate(failDraft.ruleset_version, "fail");
    expect(failResult.auto_admitted).toBeUndefined();
    expect((await service.getRelease(TENANT_ID, failDraft.ruleset_version)).status).toBe("draft");

    const inconclusiveSet = await createRulesetWithRule("inconclusive");
    const incDraft = await service.createReleaseDraft(TENANT_ID, inconclusiveSet.id);
    await service.requestGate(TENANT_ID, incDraft.ruleset_version, OWNER_ID);
    const incResult = await service.handleEvalGateCompleted({
      id: "evt_inc",
      type: "eval.gate.completed",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      occurredAt: "2026-12-15T00:00:00.000Z",
      source: "test",
      payload: {
        gate_run_id: "gate_inc",
        verdict: "inconclusive",
        ruleset_version: incDraft.ruleset_version,
      },
    });
    expect(incResult.auto_admitted).toBeUndefined();
    const incRelease = await service.getRelease(TENANT_ID, incDraft.ruleset_version);
    expect(incRelease.status).toBe("pending_gate");
    expect(published).toHaveLength(0);
  });

  it("supports self_review for pipeline versions while gate_auto_admit still requires approval", async () => {
    const ownerHeaders = auth(sessionToken(OWNER_ID));
    const approverHeaders = auth(sessionToken(APPROVER_ID));

    const createPipelineVersion = async (slug: string) => {
      const profileRes = await app.request("/pipeline/profiles", {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({ project_id: PROJECT_ID, slug, name: slug }),
      });
      expect(profileRes.status).toBe(201);
      const profile = (await profileRes.json()) as { id: string };
      const releaseRes = await app.request(`/pipeline/profiles/${profile.id}/releases`, {
        method: "POST",
        headers: ownerHeaders,
      });
      expect(releaseRes.status).toBe(201);
      const release = (await releaseRes.json()) as { version: { pipeline_version: string } };
      const version = release.version.pipeline_version;
      const submitRes = await app.request(`/pipeline/versions/${version}/submit-approval`, {
        method: "POST",
        headers: ownerHeaders,
      });
      expect(submitRes.status).toBe(200);
      return version;
    };

    // Default dual review blocks self-approval.
    const v1 = await createPipelineVersion("default-pl");
    const selfBlocked = await app.request(`/pipeline/versions/${v1}/approve`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({}),
    });
    expect(selfBlocked.status).toBe(409);
    expect(await selfBlocked.json()).toMatchObject({ error: "dual_approval_required" });

    await setPolicy(db, "self_review");
    const selfAllowed = await app.request(`/pipeline/versions/${v1}/approve`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ comment: "self" }),
    });
    expect(selfAllowed.status).toBe(200);
    expect(((await selfAllowed.json()) as { version: { status: string } }).version.status).toBe(
      "published_experiment",
    );
    const audit = await db.get<{ action: string }>(
      "SELECT action FROM audit_logs WHERE tenant_id = ? AND action = 'rules.pipeline.self_approved' AND resource_id = ?",
      [TENANT_ID, v1],
    );
    expect(audit?.action).toBe("rules.pipeline.self_approved");

    await setPolicy(db, "gate_auto_admit");
    const v2 = await createPipelineVersion("gated-pl");
    const selfUnderAuto = await app.request(`/pipeline/versions/${v2}/approve`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({}),
    });
    expect(selfUnderAuto.status).toBe(409);
    const token = await seedRulesToken(db, ["*"]);
    const tokenApprove = await app.request(`/pipeline/versions/${v2}/approve`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({}),
    });
    expect(tokenApprove.status).toBe(403);
    expect(await tokenApprove.json()).toMatchObject({ error: "human_approval_required" });
    const otherApproved = await app.request(`/pipeline/versions/${v2}/approve`, {
      method: "POST",
      headers: approverHeaders,
      body: JSON.stringify({ comment: "lgtm" }),
    });
    expect(otherApproved.status).toBe(200);
    expect(((await otherApproved.json()) as { version: { status: string } }).version.status).toBe(
      "published_experiment",
    );
  });
});
