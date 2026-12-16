import { beforeEach, describe, expect, it } from "vitest";
import { signSessionToken, type PlatformDatabase, DomainEventBus } from "@verqua/platform";
import { createRulesRoutes, RulesService } from "../src/index.js";
import {
  APPROVER_ID,
  OWNER_ID,
  PROJECT_ID,
  TENANT_ID,
  TEST_SESSION_SECRET,
  postJson,
  seedRulesToken,
  sessionToken,
  setupRulesDb,
} from "./helpers.js";

async function createRulesetWithRule(service: RulesService, slug = "main") {
  const ruleset = await service.createRuleset(TENANT_ID, { slug, name: slug });
  const rule = await service.addRule(TENANT_ID, ruleset.id, {
    type: "rewrite",
    match: { mode: "contains", pattern: "iphone16pro" },
    priority: 100,
    payload: { target_query: "苹果16 pro" },
    source_cluster_id: "clu_01",
    source_case_id: "cas_01",
  });
  return { ruleset, rule };
}

async function publishRelease(
  service: RulesService,
  options: { requester?: string; approver?: string } = {},
) {
  const { ruleset, rule } = await createRulesetWithRule(service);
  const draft = await service.createReleaseDraft(TENANT_ID, ruleset.id);
  await service.requestGate(TENANT_ID, draft.ruleset_version, options.requester ?? OWNER_ID);
  await service.handleEvalGateCompleted({
    id: "evt_gate_pub",
    type: "eval.gate.completed",
    tenantId: TENANT_ID,
    occurredAt: "2026-12-15T00:00:00.000Z",
    source: "test",
    payload: {
      gate_run_id: "gate_pub",
      verdict: "pass",
      ruleset_version: draft.ruleset_version,
      mode: "fast_llm",
    },
  });
  const approved = await service.approveRelease(
    TENANT_ID,
    draft.ruleset_version,
    options.approver ?? APPROVER_ID,
  );
  return { ruleset, rule, release: approved.release };
}

describe("rules release state machine and dual approval", () => {
  let db: PlatformDatabase;
  let bus: DomainEventBus;
  let service: RulesService;

  beforeEach(async () => {
    db = await setupRulesDb();
    bus = new DomainEventBus({ db });
    service = new RulesService({ db, eventBus: bus });
  });

  it("keeps immutable versions with rp-<slug>-v<seq> and snapshot payloads", async () => {
    const { ruleset } = await createRulesetWithRule(service);
    const v1 = await service.createReleaseDraft(TENANT_ID, ruleset.id);
    const v2 = await service.createReleaseDraft(TENANT_ID, ruleset.id);
    expect(v1.ruleset_version).toBe("rp-main-search-main-v1");
    expect(v2.ruleset_version).toBe("rp-main-search-main-v2");
    expect(v1.status).toBe("draft");
    expect((v1.compiled_payload as { schema_version: string }).schema_version).toBe("2.0");
    await service.addRule(TENANT_ID, ruleset.id, {
      type: "block",
      match: { mode: "any", pattern: "" },
      priority: 10,
      payload: { scope: "items", values: ["sku_bad"] },
    });
    const v1Again = await service.getRelease(TENANT_ID, "rp-main-search-main-v1");
    expect((v1Again.compiled_payload as { rules: unknown[] }).rules).toHaveLength(1);
    const v3 = await service.createReleaseDraft(TENANT_ID, ruleset.id);
    expect(v3.ruleset_version).toBe("rp-main-search-main-v3");
    expect((v3.compiled_payload as { rules: unknown[] }).rules).toHaveLength(2);
  });

  it("walks draft -> pending_gate -> pending_approval -> published_experiment -> active with events", async () => {
    const gateEvents: unknown[] = [];
    const publishedEvents: unknown[] = [];
    bus.on("rules.gate.requested", (event) => gateEvents.push(event.payload));
    bus.on("rules.ruleset.published", (event) => publishedEvents.push(event.payload));

    const { ruleset } = await createRulesetWithRule(service);
    const draft = await service.createReleaseDraft(TENANT_ID, ruleset.id);
    const requested = await service.requestGate(TENANT_ID, draft.ruleset_version, OWNER_ID);
    expect(requested.release.status).toBe("pending_gate");
    expect(gateEvents).toHaveLength(1);
    expect(gateEvents[0]).toMatchObject({
      ruleset_id: ruleset.id,
      ruleset_version: "rp-main-search-main-v1",
      source_ref: { system: "rulepilot", ruleset_version: "rp-main-search-main-v1" },
    });

    await bus.publish({
      type: "eval.gate.completed",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "eval",
      payload: {
        gate_run_id: "gate_01",
        status: "completed",
        mode: "fast_llm",
        verdict: "pass",
        ruleset_version: "rp-main-search-main-v1",
        metrics: { ndcg_delta: 0.02 },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const awaiting = await service.getRelease(TENANT_ID, "rp-main-search-main-v1");
    expect(awaiting.status).toBe("pending_approval");
    expect(awaiting.gate_run_id).toBe("gate_01");
    expect(awaiting.gate_verdict).toBe("pass");
    expect(awaiting.approval_status).toBe("pending");

    await expect(
      service.approveRelease(TENANT_ID, "rp-main-search-main-v1", OWNER_ID),
    ).rejects.toMatchObject({ code: "dual_approval_required", status: 409 });

    const approved = await service.approveRelease(TENANT_ID, "rp-main-search-main-v1", APPROVER_ID);
    expect(approved.release.status).toBe("published_experiment");
    expect(approved.release.approved_by).toBe(APPROVER_ID);
    expect(publishedEvents).toHaveLength(1);
    expect(publishedEvents[0]).toMatchObject({
      ruleset_id: ruleset.id,
      ruleset_version: "rp-main-search-main-v1",
      cluster_ids: ["clu_01"],
      case_ids: ["cas_01"],
    });

    const active = await service.activateRelease(TENANT_ID, "rp-main-search-main-v1");
    expect(active.status).toBe("active");
    const rulesetRow = await db.get<{ active_ruleset_version: string }>(
      "SELECT active_ruleset_version FROM rule_sets WHERE id = ?",
      [ruleset.id],
    );
    expect(rulesetRow?.active_ruleset_version).toBe("rp-main-search-main-v1");
  });

  it("returns to draft on gate failure and supports rejection", async () => {
    const { ruleset } = await createRulesetWithRule(service);
    const draft = await service.createReleaseDraft(TENANT_ID, ruleset.id);
    await service.requestGate(TENANT_ID, draft.ruleset_version, OWNER_ID);
    await bus.publish({
      type: "eval.gate.completed",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "eval",
      payload: { gate_run_id: "gate_fail", verdict: "fail", ruleset_version: "rp-main-search-main-v1" },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const failed = await service.getRelease(TENANT_ID, "rp-main-search-main-v1");
    expect(failed.status).toBe("draft");
    expect(failed.gate_verdict).toBe("fail");

    await service.requestGate(TENANT_ID, "rp-main-search-main-v1", OWNER_ID);
    await bus.publish({
      type: "eval.gate.completed",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "eval",
      payload: { gate_run_id: "gate_ok", verdict: "pass", ruleset_version: "rp-main-search-main-v1" },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const rejected = await service.rejectRelease(TENANT_ID, "rp-main-search-main-v1", APPROVER_ID, "nope");
    expect(rejected.status).toBe("draft");
    expect(rejected.approval_status).toBe("rejected");
  });

  it("rolls back to the previous stable release and publishes rolled_back", async () => {
    const rolled: unknown[] = [];
    bus.on("rules.ruleset.rolled_back", (event) => rolled.push(event.payload));
    const first = await publishRelease(service);
    await service.activateRelease(TENANT_ID, first.release.ruleset_version);

    const secondDraft = await service.createReleaseDraft(TENANT_ID, first.ruleset.id);
    await service.requestGate(TENANT_ID, secondDraft.ruleset_version, OWNER_ID);
    await bus.publish({
      type: "eval.gate.completed",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "eval",
      payload: {
        gate_run_id: "gate_02",
        verdict: "pass",
        ruleset_version: secondDraft.ruleset_version,
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    await service.approveRelease(TENANT_ID, secondDraft.ruleset_version, APPROVER_ID);
    await service.activateRelease(TENANT_ID, secondDraft.ruleset_version);
    const rolledBack = await service.rollbackRelease(
      TENANT_ID,
      secondDraft.ruleset_version,
      "CTR drop",
    );
    expect(rolledBack.release.status).toBe("rolled_back");
    expect(rolledBack.reverted_to).toBe("rp-main-search-main-v1");
    expect(rolled).toHaveLength(1);
    expect(rolled[0]).toMatchObject({
      ruleset_version: "rp-main-search-main-v2",
      reason: "CTR drop",
      reverted_to: "rp-main-search-main-v1",
    });
    const ruleset = await service.getRuleset(TENANT_ID, first.ruleset.id);
    expect(ruleset.active_ruleset_version).toBe("rp-main-search-main-v1");
  });

  it("handles experiments.concluded rollout and rollback events", async () => {
    const first = await publishRelease(service);
    await bus.publish({
      type: "experiments.concluded",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "experiments",
      payload: {
        experiment_id: "exp_101",
        decision: "rollout",
        ruleset_version: first.release.ruleset_version,
        human_confirmed: true,
      },
    });
    const active = await service.getRelease(TENANT_ID, first.release.ruleset_version);
    expect(active.status).toBe("active");

    await bus.publish({
      type: "experiments.concluded",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "experiments",
      payload: {
        experiment_id: "exp_101",
        decision: "rollback",
        ruleset_version: first.release.ruleset_version,
      },
    });
    const rolled = await service.getRelease(TENANT_ID, first.release.ruleset_version);
    expect(rolled.status).toBe("rolled_back");
  });
});

describe("rules Delivery API", () => {
  let db: PlatformDatabase;
  let service: RulesService;
  let app: ReturnType<typeof createRulesRoutes>;

  beforeEach(async () => {
    db = await setupRulesDb();
    service = new RulesService({ db });
    app = createRulesRoutes({ db, sessionSecret: TEST_SESSION_SECRET, service });
  });

  it("serves immutable ruleset versions with ETag, 304 and active pointer", async () => {
    const { ruleset, release } = await publishRelease(service);
    await service.activateRelease(TENANT_ID, release.ruleset_version);
    const token = sessionToken();
    const headers = { authorization: `Bearer ${token}` };

    const versionRes = await app.request(`/delivery/rulesets/${release.ruleset_version}`, { headers });
    expect(versionRes.status).toBe(200);
    const etag = versionRes.headers.get("etag")!;
    expect(etag).toBe('"rp-main-search-main-v1"');
    expect(versionRes.headers.get("cache-control")).toContain("immutable");
    expect(versionRes.headers.get("cache-control")).toContain("max-age=31536000");
    expect(versionRes.headers.get("vary")).toBe("Authorization");
    const envelope = (await versionRes.json()) as { ruleset_version: string; rules: unknown[] };
    expect(envelope.ruleset_version).toBe("rp-main-search-main-v1");
    expect(envelope.rules).toHaveLength(1);

    const cached = await app.request(`/delivery/rulesets/${release.ruleset_version}`, {
      headers: { ...headers, "if-none-match": etag },
    });
    expect(cached.status).toBe(304);

    const activeById = await app.request(
      `/delivery/rulesets/active?ruleset_id=${ruleset.id}`,
      { headers },
    );
    expect(activeById.status).toBe(200);
    expect(activeById.headers.get("cache-control")).toBe("private, max-age=60");
    expect(((await activeById.json()) as { ruleset_version: string }).ruleset_version).toBe(
      "rp-main-search-main-v1",
    );
    const activeBySlug = await app.request("/delivery/rulesets/active?ruleset_slug=main", {
      headers,
    });
    expect(activeBySlug.status).toBe(200);

    const list = await app.request(`/delivery/rulesets?status=active`, { headers });
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as { items: Array<Record<string, unknown>> };
    expect(listBody.items).toHaveLength(1);
    expect(listBody.items[0]).toMatchObject({
      ruleset_id: ruleset.id,
      ruleset_slug: "main",
      ruleset_version: "rp-main-search-main-v1",
      status: "active",
    });

    const draftRelease = await service.createReleaseDraft(TENANT_ID, ruleset.id);
    const hidden = await app.request(`/delivery/rulesets/${draftRelease.ruleset_version}`, {
      headers,
    });
    expect(hidden.status).toBe(404);
  });

  it("serves active blocklist with short cache and supports immutable blocklist versions", async () => {
    const created = await service.addBlocklistEntries(TENANT_ID, {
      entries: [
        { dimension: "blocked_query", value: "违禁测试词", match_mode: "contains", reason: "policy" },
        { dimension: "blocked_item", value: "sku_bad", reason: "policy" },
      ],
      created_by: OWNER_ID,
    });
    expect(created.blocklist_version).toBe("gb-v1");
    const next = await service.addBlocklistEntries(TENANT_ID, {
      entries: [{ dimension: "blocked_category", value: "违禁类目" }],
      created_by: OWNER_ID,
    });
    expect(next.blocklist_version).toBe("gb-v2");
    const token = sessionToken();
    const response = await app.request("/delivery/blocklist/active", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("etag")).toBe('"gb-v2"');
    expect(response.headers.get("cache-control")).toBe("private, max-age=5");
    const body = (await response.json()) as {
      blocklist_version: string;
      blocked_queries: unknown[];
      blocked_items: string[];
      blocked_categories: string[];
    };
    expect(body.blocklist_version).toBe("gb-v2");
    expect(body.blocked_queries).toHaveLength(1);
    expect(body.blocked_items).toEqual(["sku_bad"]);
    expect(body.blocked_categories).toEqual(["违禁类目"]);
    const notModified = await app.request("/delivery/blocklist/active", {
      headers: {
        authorization: `Bearer ${token}`,
        "if-none-match": '"gb-v2"',
      },
    });
    expect(notModified.status).toBe(304);
  });

  it("enforces auth, module switch and delivery:read token scope", async () => {
    const { release } = await publishRelease(service);
    await service.activateRelease(TENANT_ID, release.ruleset_version);

    expect((await app.request("/delivery/rulesets/active")).status).toBe(401);
    const userToken = sessionToken();
    const userRes = await app.request("/delivery/rulesets/active", {
      headers: { authorization: `Bearer ${userToken}` },
    });
    expect(userRes.status).toBe(200);

    const noScope = await seedRulesToken(db, ["rules:write"]);
    const denied = await app.request("/delivery/rulesets/active", {
      headers: { authorization: `Bearer ${noScope}` },
    });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({
      error: "insufficient_scope",
      scope: "delivery:read",
    });

    const deliveryToken = await seedRulesToken(db, ["delivery:read"]);
    const allowed = await app.request("/delivery/rulesets/active", {
      headers: { authorization: `Bearer ${deliveryToken}` },
    });
    expect(allowed.status).toBe(200);

    const disabledDb = await setupRulesDb({ enabledModules: ["eval", "cases", "experiments"] });
    const disabledApp = createRulesRoutes({ db: disabledDb, sessionSecret: TEST_SESSION_SECRET });
    const disabled = await disabledApp.request(
      "/delivery/rulesets/active",
      { headers: { authorization: `Bearer ${userToken}` } },
    );
    expect(disabled.status).toBe(403);
    expect(await disabled.json()).toMatchObject({ error: "module_disabled", module: "rules" });
  });

  it("rejects gate requests when blocking conflicts exist and exposes CRUD/sandbox routes", async () => {
    const token = sessionToken();
    const headers = { authorization: `Bearer ${token}` };
    const created = await app.request(
      "/rulesets",
      postJson({ slug: "conflict", name: "Conflict" }, token),
    );
    expect(created.status).toBe(201);
    const ruleset = (await created.json()) as { id: string };
    for (const [id, target] of [
      ["r1", "a"],
      ["r2", "b"],
    ] as const) {
      const added = await app.request(
        `/rulesets/${ruleset.id}/rules`,
        postJson(
          {
            id,
            type: "rewrite",
            match: { mode: "exact", pattern: "foo" },
            priority: 10,
            payload: { target_query: target },
          },
          token,
        ),
      );
      expect(added.status).toBe(201);
    }
    const rules = await app.request(`/rulesets/${ruleset.id}/rules`, { headers });
    expect(((await rules.json()) as { items: unknown[] }).items).toHaveLength(2);

    const releaseRes = await app.request(`/rulesets/${ruleset.id}/releases`, postJson({}, token));
    expect(releaseRes.status).toBe(201);
    const release = (await releaseRes.json()) as { ruleset_version: string };
    const blockedGate = await app.request(
      `/releases/${release.ruleset_version}/gate/request`,
      postJson({}, token),
    );
    expect(blockedGate.status).toBe(409);
    expect(await blockedGate.json()).toMatchObject({ error: "blocking_conflicts" });

    const preview = await app.request(
      "/sandbox/preview",
      postJson(
        {
          query: "iphone16pro",
          ruleset_id: ruleset.id,
          rules: [
            {
              id: "rul_1",
              type: "rewrite",
              match_mode: "contains",
              match_pattern: "iphone16pro",
              priority: 10,
              payload: { target_query: "苹果16 pro" },
              starts_at: null,
              expires_at: null,
              enabled: true,
            },
          ],
        },
        token,
      ),
    );
    expect(preview.status).toBe(200);
    type PreviewBody = { result: { effective_query: string }; ruleset: { schema_version: string } };
    const previewBody = (await preview.json()) as PreviewBody;
    expect(previewBody.ruleset.schema_version).toBe("2.0");
    expect(previewBody.result.effective_query).toBe("苹果16 pro");
  });

  it("isolates ruleset slugs across projects, rejects cross-project references, and merges two-tier blocklists", async () => {
    const at = "2026-12-15T00:00:00.000Z";
    await db.run(
      `INSERT INTO projects
        (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
         field_mapping_json, status, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, NULL, NULL, '{}', 'active', ?, ?, ?)`,
      ["proj_shop", TENANT_ID, "shop-search", "Shop Search", false, at, at],
    );
    await db.run(
      "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
      ["usr_editor", "editor@rules.test", "Editor", "unused", at],
    );
    await db.run(
      "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
      ["mem_editor", TENANT_ID, "usr_editor", "editor", at],
    );

    const adminToken = sessionToken();
    const editorToken = signSessionToken(
      { userId: "usr_editor", tenantId: TENANT_ID, role: "editor" },
      TEST_SESSION_SECRET,
    );

    // Same ruleset slug "default" in two projects without collision
    const rsMain = await app.request(
      "/rulesets",
      postJson({ project_id: PROJECT_ID, slug: "default", name: "Main Default" }, adminToken),
    );
    expect(rsMain.status).toBe(201);
    const rsMainBody = (await rsMain.json()) as { id: string };

    const rsShop = await app.request(
      "/rulesets",
      postJson({ project_id: "proj_shop", slug: "default", name: "Shop Default" }, adminToken),
    );
    expect(rsShop.status).toBe(201);
    const rsShopBody = (await rsShop.json()) as { id: string };

    const relMain = await app.request(`/rulesets/${rsMainBody.id}/releases`, postJson({}, adminToken));
    const relShop = await app.request(`/rulesets/${rsShopBody.id}/releases`, postJson({}, adminToken));
    expect(((await relMain.json()) as { ruleset_version: string }).ruleset_version).toBe(
      "rp-main-search-default-v1",
    );
    expect(((await relShop.json()) as { ruleset_version: string }).ruleset_version).toBe(
      "rp-shop-search-default-v1",
    );

    // Cross-project ruleset reference rejected
    const crossAutopilot = await app.request(
      "/autopilot/runs",
      postJson({ project_id: "proj_shop", ruleset_id: rsMainBody.id, query: "test" }, adminToken),
    );
    expect(crossAutopilot.status).toBe(400);
    expect(await crossAutopilot.json()).toMatchObject({ error: "cross_project_operation_forbidden" });

    // Non-admin cannot write org-level blocklist
    const forbiddenOrg = await app.request(
      "/blocklist/entries",
      postJson(
        {
          scope: "org",
          entries: [{ dimension: "blocked_query", value: "违禁词", match_mode: "exact", reason: "compliance" }],
        },
        editorToken,
      ),
    );
    expect(forbiddenOrg.status).toBe(403);

    // Admin adds org-level entry, editor adds main-search project-level entry
    const orgAdd = await app.request(
      "/blocklist/entries",
      postJson(
        {
          scope: "org",
          entries: [{ dimension: "blocked_query", value: "违禁词", match_mode: "exact", reason: "compliance" }],
        },
        adminToken,
      ),
    );
    expect(orgAdd.status).toBe(201);

    const projAdd = await app.request(
      "/blocklist/entries",
      postJson(
        {
          project_id: PROJECT_ID,
          entries: [{ dimension: "blocked_query", value: "主搜屏蔽词", match_mode: "exact", reason: "ops" }],
        },
        editorToken,
      ),
    );
    expect(projAdd.status).toBe(201);

    // Delivery for main-search merges org + main-search
    const mainBlocklist = (await (
      await app.request(`/delivery/blocklist/active?project_id=${PROJECT_ID}`, {
        headers: { authorization: `Bearer ${adminToken}` },
      })
    ).json()) as { blocked_queries: Array<{ pattern: string }> };
    expect(mainBlocklist.blocked_queries.map((e) => e.pattern).sort()).toEqual(["主搜屏蔽词", "违禁词"]);

    // Delivery for shop-search includes org entry only, excluding main-search entry
    const shopBlocklist = (await (
      await app.request("/delivery/blocklist/active?project_id=proj_shop", {
        headers: { authorization: `Bearer ${adminToken}` },
      })
    ).json()) as { blocked_queries: Array<{ pattern: string }> };
    expect(shopBlocklist.blocked_queries.map((e) => e.pattern)).toEqual(["违禁词"]);
  });
});
