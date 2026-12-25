import { describe, expect, it } from "vitest";
import { DomainEventBus } from "@verqua/platform";
import { createRulesRoutes, RulesService } from "../src/index.js";
import {
  APPROVER_ID,
  OWNER_ID,
  PROJECT_ID,
  seedRulesToken,
  sessionToken,
  setupRulesDb,
  TEST_SESSION_SECRET,
} from "./helpers.js";

const PROJECT_ID_2 = "proj_rules_second";
const TEST_KEY = "test-enc-key-0123456789abcdef0123456789abcdef";

function headers(userId = OWNER_ID): Record<string, string> {
  return {
    authorization: `Bearer ${sessionToken(userId)}`,
    "content-type": "application/json",
  };
}

async function createSecondProject(db: Awaited<ReturnType<typeof setupRulesDb>>) {
  const at = "2026-12-15T00:00:00.000Z";
  await db.run(
    `INSERT INTO projects
      (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
       field_mapping_json, status, is_default, created_at, updated_at)
     VALUES (?, ?, ?, ?, NULL, NULL, NULL, '{}', 'active', ?, ?, ?)`,
    [PROJECT_ID_2, "ten_rules", "second-search", "Second Search", false, at, at],
  );
}

async function seedRulesetWithRule(
  app: ReturnType<typeof createRulesRoutes>,
  slug: string,
  name: string,
  rule: Record<string, unknown>,
  projectId = PROJECT_ID,
) {
  const createRes = await app.request("/rulesets", {
    method: "POST",
    headers: headers(OWNER_ID),
    body: JSON.stringify({ project_id: projectId, slug, name }),
  });
  expect(createRes.status).toBe(201);
  const rs = (await createRes.json()) as any;
  const addRuleRes = await app.request(`/rulesets/${rs.id}/rules`, {
    method: "POST",
    headers: headers(OWNER_ID),
    body: JSON.stringify(rule),
  });
  expect(addRuleRes.status).toBe(201);
  const relRes = await app.request(`/rulesets/${rs.id}/releases`, {
    method: "POST",
    headers: headers(OWNER_ID),
    body: JSON.stringify({}),
  });
  expect(relRes.status).toBe(201);
  const rel = (await relRes.json()) as any;
  const actRes = await app.request(`/releases/${rel.ruleset_version}/activate`, {
    method: "POST",
    headers: headers(OWNER_ID),
  });
  expect(actRes.status).toBe(200);
  return { ruleset: rs, version: rel.ruleset_version as string };
}

describe("decoupled pipelines and default selection", () => {
  it("stores pipelines without ruleset_bindings, rejects removed bindings endpoint, and enforces unique project default", async () => {
    const db = await setupRulesDb();
    const app = createRulesRoutes({ db, sessionSecret: TEST_SESSION_SECRET });
    await createSecondProject(db);

    const { ruleset: rsA } = await seedRulesetWithRule(app, "base", "Base Rules", {
      type: "rewrite",
      match: { mode: "exact", pattern: "耳机" },
      priority: 10,
      payload: { target_query: "降噪耳机" },
    });

    const createMain = await app.request("/pipeline/profiles", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        project_id: PROJECT_ID,
        slug: "main",
        name: "Main Pipeline",
        ruleset_ids: [rsA.id],
      }),
    });
    expect(createMain.status).toBe(201);
    const plMain = (await createMain.json()) as any;
    expect(plMain.ruleset_bindings).toBeUndefined();

    // Removed bindings endpoint returns 404
    const removedPut = await app.request(`/pipeline/profiles/${plMain.id}/rulesets`, {
      method: "PUT",
      headers: headers(),
      body: JSON.stringify({ ruleset_ids: [rsA.id] }),
    });
    expect(removedPut.status).toBe(404);

    // No referencing_pipelines on GET /rulesets/:id
    const rsADetailRes = await app.request(`/rulesets/${rsA.id}`, { headers: headers() });
    expect(rsADetailRes.status).toBe(200);
    const rsADetail = (await rsADetailRes.json()) as any;
    expect(rsADetail.referencing_pipelines).toBeUndefined();

    // Create second pipeline & verify version snapshot excludes ruleset_bindings
    const createPromo = await app.request("/pipeline/profiles", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        project_id: PROJECT_ID,
        slug: "promo",
        name: "Promo Pipeline",
      }),
    });
    expect(createPromo.status).toBe(201);
    const plPromo = (await createPromo.json()) as any;

    const relRes = await app.request(`/pipeline/profiles/${plMain.id}/releases`, {
      method: "POST",
      headers: headers(OWNER_ID),
    });
    expect(relRes.status).toBe(201);
    const rel = (await relRes.json()) as any;
    expect(rel.version.definition.ruleset_bindings).toBeUndefined();

    // Set default switches uniquely within project
    const def1 = await app.request(`/pipeline/profiles/${plMain.id}/set-default`, {
      method: "POST",
      headers: headers(OWNER_ID),
    });
    expect(def1.status).toBe(200);
    expect(((await def1.json()) as any).is_default).toBe(true);

    const def2 = await app.request(`/pipeline/profiles/${plPromo.id}/set-default`, {
      method: "POST",
      headers: headers(OWNER_ID),
    });
    expect(def2.status).toBe(200);
    expect(((await def2.json()) as any).is_default).toBe(true);

    const listRes = await app.request(`/pipeline/profiles?project_id=${PROJECT_ID}`, {
      headers: headers(),
    });
    const listBody = (await listRes.json()) as { items: Array<{ id: string; is_default: boolean }> };
    expect(listBody.items.find((p) => p.id === plMain.id)?.is_default).toBe(false);
    expect(listBody.items.find((p) => p.id === plPromo.id)?.is_default).toBe(true);
  });
});

describe("pipeline approval lifecycle, delivery, events & eligible options", () => {
  it("enforces dual approval, emits events, delivers experiment_versions, handles rollback & experiment conclusion", async () => {
    const db = await setupRulesDb();
    const bus = new DomainEventBus({ db, encryptionKey: TEST_KEY });
    const publishedEvents: string[] = [];
    const rolledBackEvents: string[] = [];
    bus.on("rules.pipeline.published", (e) => {
      publishedEvents.push((e.payload as any).pipeline_version);
    }, "rules");
    bus.on("rules.pipeline.rolled_back", (e) => {
      rolledBackEvents.push((e.payload as any).pipeline_version);
    }, "rules");

    const service = new RulesService({ db, eventBus: bus });
    const app = createRulesRoutes({ db, sessionSecret: TEST_SESSION_SECRET, eventBus: bus, service });

    const { version: rsVersion } = await seedRulesetWithRule(app, "main", "Main Rules", {
      type: "rewrite",
      match: { mode: "exact", pattern: "foo" },
      priority: 10,
      payload: { target_query: "bar" },
    });

    const createRes = await app.request("/pipeline/profiles", {
      method: "POST",
      headers: headers(OWNER_ID),
      body: JSON.stringify({ project_id: PROJECT_ID, slug: "default", name: "Default Override" }),
    });
    expect(createRes.status).toBe(201);
    const profile = (await createRes.json()) as any;

    // Create v1 draft
    const relV1 = (await (
      await app.request(`/pipeline/profiles/${profile.id}/releases`, {
        method: "POST",
        headers: headers(OWNER_ID),
      })
    ).json()) as any;
    expect(relV1.version.status).toBe("draft");
    expect(relV1.version.pipeline_version).toBe("pl-default-v1");

    // Cannot activate draft directly
    const badAct = await app.request("/pipeline/versions/pl-default-v1/activate", {
      method: "POST",
      headers: headers(APPROVER_ID),
    });
    expect(badAct.status).toBe(409);

    // Submit approval
    const subV1 = await app.request("/pipeline/versions/pl-default-v1/submit-approval", {
      method: "POST",
      headers: headers(OWNER_ID),
    });
    expect(subV1.status).toBe(200);
    expect(((await subV1.json()) as any).version.status).toBe("pending_approval");

    // Self-approval blocked
    const selfApprove = await app.request("/pipeline/versions/pl-default-v1/approve", {
      method: "POST",
      headers: headers(OWNER_ID),
      body: JSON.stringify({ comment: "self" }),
    });
    expect(selfApprove.status).toBe(409);
    expect(((await selfApprove.json()) as any).error).toBe("dual_approval_required");

    // Dual approval passes -> published_experiment
    const okApprove = await app.request("/pipeline/versions/pl-default-v1/approve", {
      method: "POST",
      headers: headers(APPROVER_ID),
      body: JSON.stringify({ comment: "lgtm" }),
    });
    expect(okApprove.status).toBe(200);
    expect(((await okApprove.json()) as any).version.status).toBe("published_experiment");
    expect(publishedEvents).toContain("pl-default-v1");

    // Delivery exposes published_experiment in experiment_versions
    const deliveryToken = await seedRulesToken(db, ["delivery:read"]);
    const del1 = (await (
      await app.request(`/delivery/pipelines/active?project_id=${PROJECT_ID}`, {
        headers: { authorization: `Bearer ${deliveryToken}` },
      })
    ).json()) as any;
    expect(del1.profiles).toEqual([]);
    expect(del1.experiment_versions["pl-default-v1"]?.pipeline_version).toBe("pl-default-v1");

    // Eligible options lists published versions
    const elig = (await (
      await app.request(`/eligible-options?project_id=${PROJECT_ID}`, { headers: headers() })
    ).json()) as any;
    expect(elig.rulesets.map((r: any) => r.ruleset_version)).toContain(rsVersion);
    expect(elig.pipelines.map((p: any) => p.version)).toContain("pl-default-v1");

    // Activate v1
    const actV1 = await app.request("/pipeline/versions/pl-default-v1/activate", {
      method: "POST",
      headers: headers(APPROVER_ID),
    });
    expect(actV1.status).toBe(200);
    expect(((await actV1.json()) as any).version.status).toBe("active");

    // Create v2, submit, approve, activate via experiments.concluded
    await app.request(`/pipeline/profiles/${profile.id}/releases`, {
      method: "POST",
      headers: headers(OWNER_ID),
    });
    await app.request("/pipeline/versions/pl-default-v2/submit-approval", {
      method: "POST",
      headers: headers(OWNER_ID),
    });
    await app.request("/pipeline/versions/pl-default-v2/approve", {
      method: "POST",
      headers: headers(APPROVER_ID),
    });

    await bus.publish({
      type: "experiments.concluded",
      tenantId: "ten_rules",
      projectId: PROJECT_ID,
      source: "experiments",
      payload: {
        experiment_id: "exp_1",
        decision: "rollout",
        pipeline_version: "pl-default-v2",
      },
    });
    const listRes = (await (
      await app.request(`/pipeline/releases?project_id=${PROJECT_ID}`, { headers: headers() })
    ).json()) as any;
    const statusMap = new Map(listRes.items.map((v: any) => [v.pipeline_version, v.status]));
    expect(statusMap.get("pl-default-v2")).toBe("active");
    expect(statusMap.get("pl-default-v1")).toBe("superseded");

    // Rollback v2 restores v1
    const rbRes = await app.request("/pipeline/versions/pl-default-v2/rollback", {
      method: "POST",
      headers: headers(APPROVER_ID),
      body: JSON.stringify({ reason: "latency regression" }),
    });
    expect(rbRes.status).toBe(200);
    const rb = (await rbRes.json()) as any;
    expect(rb.reverted_to).toBe("pl-default-v1");
    expect(rb.version.status).toBe("rolled_back");
    expect(rolledBackEvents).toContain("pl-default-v2");
  });
});

describe("sandbox preview with selected pipeline", () => {
  it("runs pipeline-only with no implicit rules and composes explicitly supplied rulesets", async () => {
    const db = await setupRulesDb();
    const app = createRulesRoutes({ db, sessionSecret: TEST_SESSION_SECRET });

    const { ruleset: rsA, version: vA } = await seedRulesetWithRule(app, "base", "Base", {
      type: "rewrite",
      match: { mode: "exact", pattern: "耳机" },
      priority: 10,
      payload: { target_query: "降噪耳机" },
    });
    const { ruleset: rsB, version: vB } = await seedRulesetWithRule(app, "boost", "Boost", {
      type: "pin",
      match: { mode: "any", pattern: "" },
      priority: 5,
      payload: { pins: [{ item_id: "item-1", position: 1 }] },
    });

    const pl = (await (
      await app.request("/pipeline/profiles", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({
          project_id: PROJECT_ID,
          slug: "test-pl",
          name: "Test Pipeline",
          stages: [
            { stage_id: "q_rules", kind: "rule_hook", hook: "pre_recall" },
            { stage_id: "recall", kind: "recall", provider: "adapter" },
            { stage_id: "fin", kind: "rule_hook", hook: "finalize" },
          ],
        }),
      })
    ).json()) as any;

    const bareRes = await app.request("/sandbox/preview", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        project_id: PROJECT_ID,
        pipeline_profile_id: pl.id,
        pipeline_mode: "draft",
        query: "耳机",
        top_k: 5,
      }),
    });
    expect(bareRes.status).toBe(200);
    const barePreview = (await bareRes.json()) as any;
    expect(barePreview.result.pipeline_id).toBe("test-pl");
    expect(barePreview.result.stage_traces.map((s: any) => s.stage_id)).toEqual([
      "q_rules",
      "recall",
      "fin",
    ]);
    expect(barePreview.applied_rulesets).toEqual([]);

    const explicitRes = await app.request("/sandbox/preview", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        project_id: PROJECT_ID,
        pipeline_profile_id: pl.id,
        pipeline_mode: "draft",
        ruleset_ids: [rsA.id, rsB.id],
        query: "耳机",
        top_k: 5,
      }),
    });
    expect(explicitRes.status).toBe(200);
    const preview = (await explicitRes.json()) as any;
    expect(preview.result.pipeline_id).toBe("test-pl");
    expect(preview.applied_rulesets.map((r: any) => r.ruleset_version)).toEqual([vA, vB]);
  });

  it("accepts pipeline_id as an alias for pipeline_profile_id", async () => {
    const db = await setupRulesDb();
    const app = createRulesRoutes({ db, sessionSecret: TEST_SESSION_SECRET });

    const { ruleset } = await seedRulesetWithRule(app, "alias-base", "Alias Base", {
      type: "rewrite",
      match: { mode: "exact", pattern: "耳机" },
      priority: 10,
      payload: { target_query: "降噪耳机" },
    });

    const pl = (await (
      await app.request("/pipeline/profiles", {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({
          project_id: PROJECT_ID,
          slug: "alias-pl",
          name: "Alias Pipeline",
          ruleset_ids: [ruleset.id],
          stages: [
            { stage_id: "q_rules", kind: "rule_hook", hook: "pre_recall" },
            { stage_id: "recall", kind: "recall", provider: "adapter" },
            { stage_id: "fin", kind: "rule_hook", hook: "finalize" },
          ],
        }),
      })
    ).json()) as any;

    const previewRes = await app.request("/sandbox/preview", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        project_id: PROJECT_ID,
        pipeline_id: pl.id,
        query: "耳机",
        top_k: 5,
      }),
    });
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()) as any;
    expect(preview.result.pipeline_id).toBe("alias-pl");

    const bySlugRes = await app.request("/sandbox/preview", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        project_id: PROJECT_ID,
        pipeline_id: "alias-pl",
        query: "耳机",
        top_k: 5,
      }),
    });
    expect(bySlugRes.status).toBe(200);
    expect(((await bySlugRes.json()) as any).result.pipeline_id).toBe("alias-pl");
  });
});
