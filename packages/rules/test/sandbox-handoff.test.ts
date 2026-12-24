import { beforeEach, describe, expect, it } from "vitest";
import { DomainEventBus } from "@verqua/platform";
import {
  createRulesRoutes,
  RulesService,
  type SandboxBatchResolver,
} from "../src/index.js";
import { PROJECT_ID, TENANT_ID, TEST_SESSION_SECRET, sessionToken, setupRulesDb } from "./helpers.js";

const token = sessionToken();

function headers() {
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

describe("POST /sandbox/release handoff", () => {
  let db: Awaited<ReturnType<typeof setupRulesDb>>;
  let bus: DomainEventBus;
  let service: RulesService;
  let app: ReturnType<typeof createRulesRoutes>;
  let rulesetId: string;
  let gateEvents: Array<Record<string, unknown>>;
  let resolver: SandboxBatchResolver;

  beforeEach(async () => {
    db = await setupRulesDb();
    bus = new DomainEventBus({ db });
    gateEvents = [];
    bus.on(
      "rules.gate.requested",
      (event) => {
        gateEvents.push({
          projectId: event.projectId,
          ...(event.payload as Record<string, unknown>),
        });
      },
      "rules",
    );
    service = new RulesService({ db, eventBus: bus });
    const ruleset = await service.createRuleset(TENANT_ID, { slug: "main", name: "主规则集" });
    rulesetId = ruleset.id;
    await service.addRule(TENANT_ID, ruleset.id, {
      type: "rewrite",
      match: { mode: "contains", pattern: "耳机" },
      priority: 100,
      payload: { target_query: "降噪耳机" },
    });
    resolver = {
      async resolveCluster({ clusterId }) {
        if (clusterId === "clu_missing") return null;
        return {
          projectId: clusterId === "clu_other" ? "proj_other" : PROJECT_ID,
          title: "耳机簇",
          queries: [{ query: "耳机" }, { query: "蓝牙耳机" }],
        };
      },
      async resolveQuerySet({ querySetId }) {
        if (querySetId === "qset_missing") return null;
        return {
          projectId: PROJECT_ID,
          name: "回归集合",
          slug: "regression",
          version: 3,
          queries: [{ query: "耳机" }, { query: "降噪耳机" }],
        };
      },
    };
    app = createRulesRoutes({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      eventBus: bus,
      service,
      sandboxBatchResolver: resolver,
    });
  });

  function post(body: unknown) {
    return app.request("/sandbox/release", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(body),
    });
  }

  it("creates a draft, requests the offline gate with cluster context, snapshot and audit", async () => {
    const res = await post({
      project_id: PROJECT_ID,
      ruleset_id: rulesetId,
      cluster_id: "clu_1",
      pipeline_profile_id: "rpp_1",
      pipeline_version: "pl-main-v2",
      pipeline_mode: "active",
      gate: { mode: "fast_llm" },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      release: {
        ruleset_version: string;
        status: string;
        preview_snapshot: Record<string, unknown>;
      };
      reused_release: boolean;
      gate_already_requested: boolean;
      source: Record<string, unknown>;
      event_id?: string;
    };
    expect(body.release.status).toBe("pending_gate");
    expect(body.release.ruleset_version).toMatch(/^rp-main-search-main-v1$/);
    expect(body.reused_release).toBe(false);
    expect(body.gate_already_requested).toBe(false);
    expect(body.event_id).toBeTruthy();
    expect(body.source).toMatchObject({
      cluster_id: "clu_1",
      query_count: 2,
      kind: "cluster",
    });
    expect(body.release.preview_snapshot).toMatchObject({
      source: { kind: "cluster", cluster_id: "clu_1", query_count: 2 },
      pipeline: { profile_id: "rpp_1", version: "pl-main-v2", mode: "active" },
      ruleset_id: rulesetId,
      env: "primary",
      top_k: 10,
    });
    expect(gateEvents).toHaveLength(1);
    expect(gateEvents[0]).toMatchObject({
      projectId: PROJECT_ID,
      project_id: PROJECT_ID,
      ruleset_version: "rp-main-search-main-v1",
      source_ref: {
        system: "rulepilot",
        ruleset_id: rulesetId,
        ruleset_version: "rp-main-search-main-v1",
      },
      request: {
        mode: "fast_llm",
        source_ref: {
          system: "rulepilot",
          ruleset_id: rulesetId,
          ruleset_version: "rp-main-search-main-v1",
        },
        queries: [
          { query: "耳机", role: "target", baseline_items: [], candidate_items: [] },
          { query: "蓝牙耳机", role: "target", baseline_items: [], candidate_items: [] },
        ],
      },
    });
    const audit = await db.get<{ action: string; detail: string }>(
      "SELECT action, detail FROM audit_logs WHERE tenant_id = ? AND action = 'rules.release.handoff' ORDER BY created_at DESC LIMIT 1",
      [TENANT_ID],
    );
    expect(audit?.action).toBe("rules.release.handoff");
    expect(JSON.parse(audit!.detail)).toMatchObject({
      project_id: PROJECT_ID,
      ruleset_id: rulesetId,
      ruleset_version: "rp-main-search-main-v1",
      source_kind: "cluster",
      cluster_id: "clu_1",
      query_count: 2,
    });
  });

  it("reuses an identical pending_gate release without duplicating the gate event", async () => {
    const first = await post({ project_id: PROJECT_ID, ruleset_id: rulesetId, cluster_id: "clu_1" });
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { release: { ruleset_version: string }; event_id?: string };
    expect(gateEvents).toHaveLength(1);

    const second = await post({ project_id: PROJECT_ID, ruleset_id: rulesetId, cluster_id: "clu_1" });
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as {
      release: { ruleset_version: string; status: string };
      reused_release: boolean;
      gate_already_requested: boolean;
      event_id?: string;
    };
    expect(secondBody.release.ruleset_version).toBe(firstBody.release.ruleset_version);
    expect(secondBody.reused_release).toBe(true);
    expect(secondBody.gate_already_requested).toBe(true);
    expect(secondBody.event_id).toBeUndefined();
    expect(gateEvents).toHaveLength(1);
    const count = await db.get<{ total: number }>(
      "SELECT COUNT(*) AS total FROM rule_releases WHERE tenant_id = ? AND ruleset_id = ?",
      [TENANT_ID, rulesetId],
    );
    expect(Number(count?.total)).toBe(1);
  });

  it("prefers explicit queries, supports query-set context, and falls back to rule patterns", async () => {
    const explicit = await post({
      project_id: PROJECT_ID,
      ruleset_id: rulesetId,
      cluster_id: "clu_1",
      queries: ["显式查询"],
    });
    expect(explicit.status).toBe(200);
    const explicitBody = (await explicit.json()) as { source: { kind: string; query_count: number } };
    expect(explicitBody.source).toMatchObject({ kind: "explicit", query_count: 1 });
    const explicitEvent = gateEvents.at(-1) as {
      request: { queries: Array<{ query: string }> };
    };
    expect(explicitEvent.request.queries.map((entry) => entry.query)).toEqual(["显式查询"]);

    // New rule content creates a new version for the query-set case.
    await service.addRule(TENANT_ID, rulesetId, {
      type: "synonym",
      match: { mode: "contains", pattern: "耳机" },
      priority: 50,
      payload: { direction: "two_way", terms: ["耳机", "耳麦"] },
    });
    const querySet = await post({
      project_id: PROJECT_ID,
      ruleset_id: rulesetId,
      query_set_id: "qset_1",
    });
    expect(querySet.status).toBe(200);
    const querySetBody = (await querySet.json()) as {
      release: { ruleset_version: string; preview_snapshot: { source: { kind: string; query_set_id: string } } };
      source: { kind: string; query_set_id: string };
    };
    expect(querySetBody.release.ruleset_version).toBe("rp-main-search-main-v2");
    expect(querySetBody.source).toMatchObject({ kind: "query_set", query_set_id: "qset_1" });
    const qsEvent = gateEvents.at(-1) as { request: Record<string, unknown> };
    expect(qsEvent.request.query_set_id).toBe("qset_1");
    expect(qsEvent.request.queries).toBeUndefined();

    // A ruleset whose query patterns are all `any` falls back to patterns (none => error),
    // so create a separate ruleset with a matched pattern.
    const fallbackRuleset = await service.createRuleset(TENANT_ID, {
      slug: "fallback",
      name: "兜底规则集",
    });
    await service.addRule(TENANT_ID, fallbackRuleset.id, {
      type: "rewrite",
      match: { mode: "exact", pattern: "旧词" },
      priority: 10,
      payload: { target_query: "新词" },
    });
    const patternRes = await post({
      project_id: PROJECT_ID,
      ruleset_id: fallbackRuleset.id,
    });
    expect(patternRes.status).toBe(200);
    const patternBody = (await patternRes.json()) as { source: { kind: string; query_count: number } };
    expect(patternBody.source).toMatchObject({ kind: "rule_patterns", query_count: 1 });
    const patternEvent = gateEvents.at(-1) as { request: { queries: Array<{ query: string }> } };
    expect(patternEvent.request.queries.map((entry) => entry.query)).toEqual(["旧词"]);
  });

  it("rejects invalid handoffs without creating releases or gate events", async () => {
    const releaseCount = async () =>
      Number(
        (
          await db.get<{ total: number }>(
            "SELECT COUNT(*) AS total FROM rule_releases WHERE tenant_id = ?",
            [TENANT_ID],
          )
        )?.total ?? 0,
      );

    const emptyRuleset = await service.createRuleset(TENANT_ID, {
      slug: "empty",
      name: "空规则集",
    });
    const emptyRes = await post({ project_id: PROJECT_ID, ruleset_id: emptyRuleset.id });
    expect(emptyRes.status).toBe(422);
    expect(await emptyRes.json()).toMatchObject({ error: "ruleset_empty" });
    expect(await releaseCount()).toBe(0);
    expect(gateEvents).toHaveLength(0);

    const conflictRuleset = await service.createRuleset(TENANT_ID, {
      slug: "conflict",
      name: "冲突规则集",
    });
    await service.addRule(TENANT_ID, conflictRuleset.id, {
      type: "rewrite",
      match: { mode: "exact", pattern: "同词" },
      priority: 10,
      payload: { target_query: "目标A" },
    });
    await service.addRule(TENANT_ID, conflictRuleset.id, {
      type: "rewrite",
      match: { mode: "exact", pattern: "同词" },
      priority: 5,
      payload: { target_query: "目标B" },
    });
    const conflictRes = await post({ project_id: PROJECT_ID, ruleset_id: conflictRuleset.id });
    expect(conflictRes.status).toBe(409);
    expect(await conflictRes.json()).toMatchObject({ error: "blocking_conflicts" });
    expect(await releaseCount()).toBe(0);
    expect(gateEvents).toHaveLength(0);

    const crossRes = await post({
      project_id: "proj_other",
      ruleset_id: rulesetId,
      cluster_id: "clu_1",
    });
    expect(crossRes.status).toBe(400);
    expect(await crossRes.json()).toMatchObject({ error: "cross_project_operation_forbidden" });

    const sourceCrossRes = await post({
      project_id: PROJECT_ID,
      ruleset_id: rulesetId,
      cluster_id: "clu_other",
    });
    expect(sourceCrossRes.status).toBe(400);

    const missingSource = await post({
      project_id: PROJECT_ID,
      ruleset_id: rulesetId,
      cluster_id: "clu_missing",
    });
    expect(missingSource.status).toBe(404);
    expect(await missingSource.json()).toMatchObject({ error: "sandbox_source_not_found" });

    const anyRuleset = await service.createRuleset(TENANT_ID, {
      slug: "anyrule",
      name: "任意匹配",
    });
    await service.addRule(TENANT_ID, anyRuleset.id, {
      type: "block",
      match: { mode: "any", pattern: "" },
      priority: 10,
      payload: { scope: "items", values: ["sku_bad"] },
    });
    const noQueries = await post({ project_id: PROJECT_ID, ruleset_id: anyRuleset.id });
    expect(noQueries.status).toBe(422);
    expect(await noQueries.json()).toMatchObject({ error: "gate_queries_required" });
    expect(await releaseCount()).toBe(0);
    expect(gateEvents).toHaveLength(0);
  });

  it("returns 503 when a source resolver is needed but not configured", async () => {
    const appNoResolver = createRulesRoutes({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      service,
    });
    const res = await appNoResolver.request("/sandbox/release", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ project_id: PROJECT_ID, ruleset_id: rulesetId, cluster_id: "clu_1" }),
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: "sandbox_batch_unavailable" });
  });
});
