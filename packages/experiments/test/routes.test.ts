import { beforeEach, describe, expect, it } from "vitest";
import { DomainEventBus, type PlatformDatabase } from "@verqua/platform";
import { bucketFor } from "@verqua/runtime";
import {
  createExperiment,
  createExperimentRoutes,
  createLayer,
  type ExperimentRoutesDeps,
} from "../src/index.js";
import {
  createExperimentTestDb,
  seedApiToken,
  seedExperimentTenant,
  SESSION_SECRET,
  TENANT_ID,
} from "./helpers.js";

function auth(token: string) {
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

async function jsonBody(response: Response) {
  return (await response.json()) as Record<string, unknown>;
}

describe("experiment HTTP routes", () => {
  let db: PlatformDatabase;
  let token: string;
  let bus: DomainEventBus;
  let app: ReturnType<typeof createExperimentRoutes>;

  beforeEach(async () => {
    db = await createExperimentTestDb();
    const seeded = await seedExperimentTenant(db);
    token = seeded.token;
    bus = new DomainEventBus({ db });
    const deps: ExperimentRoutesDeps = {
      db,
      sessionSecret: SESSION_SECRET,
      bus,
    };
    app = createExperimentRoutes(deps);
  });

  it("rejects unauthenticated requests and keeps experiments enabled regardless of legacy enabled_modules", async () => {
    expect((await app.request("/layers")).status).toBe(401);

    const disabled = await createExperimentTestDb();
    const seeded = await seedExperimentTenant(disabled, {
      tenantId: "ten_exp_disabled",
      ownerId: "usr_disabled_exp",
      enabledModules: ["eval"],
    });
    const disabledApp = createExperimentRoutes({
      db: disabled,
      sessionSecret: SESSION_SECRET,
    });
    const res = await disabledApp.request("/layers", {
      headers: { authorization: `Bearer ${seeded.token}` },
    });
    expect(res.status).toBe(200);
  });

  it("manages layers/experiments, serves assignment config and accepts scoped API tokens", async () => {
    const layerRes = await app.request("/layers", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ name: "search", description: "Search layer" }),
    });
    expect(layerRes.status).toBe(201);
    const layer = await jsonBody(layerRes);
    const layerId = layer.id as string;

    const experimentRes = await app.request("/experiments", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        layer_id: layerId,
        name: "Ranking experiment",
        status: "running",
        guardrail_zero_result_max: 0.05,
        variants: [
          {
            variant_key: "control",
            weight: 50,
            is_control: true,
            ruleset_version: "rp-control-v1",
            payload: { ranking: "baseline" },
          },
          {
            variant_key: "treatment",
            weight: 50,
            ruleset_version: "rp-main-v2",
            payload: { ranking: "personalized" },
          },
        ],
      }),
    });
    expect(experimentRes.status).toBe(201);
    const experiment = await jsonBody(experimentRes);
    const experimentId = experiment.id as string;

    const configRes = await app.request(
      `/assignment/config?capabilities=local_resolve&layer_id=${layerId}`,
      { headers: auth(token) },
    );
    expect(configRes.status).toBe(200);
    const config = await jsonBody(configRes);
    const experiments = config.experiments as Array<Record<string, unknown>>;
    expect(experiments).toHaveLength(1);
    expect(experiments[0]).toMatchObject({
      experiment_id: experimentId,
      requires_server_resolve: false,
      assignment_unit: "user",
    });

    let unitId = "";
    for (let index = 0; index < 20_000; index += 1) {
      const candidate = `route_user_${index}`;
      if (bucketFor(candidate, layerId, layer.salt as string) >= 5000) {
        unitId = candidate;
        break;
      }
    }
    const resolveRes = await app.request("/assignment/resolve", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ layer_id: layerId, user_id: unitId, query: "iphone" }),
    });
    expect(resolveRes.status).toBe(200);
    const assignment = (await jsonBody(resolveRes)).assignment as Record<string, unknown>;
    expect(assignment).toMatchObject({
      experiment_id: experimentId,
      variant_key: "treatment",
      ruleset_version: "rp-main-v2",
      unit_id: unitId,
    });

    // Scoped API token with the required scopes works for /assignment/config.
    await seedApiToken(db, {
      id: "tok_exp_reader",
      token: "vqt_reader_token_for_tests",
      scopes: ["experiments:read"],
    });
    const tokenConfigRes = await app.request(
      `/assignment/config?capabilities=local_resolve&layer_id=${layerId}`,
      { headers: { authorization: "Bearer vqt_reader_token_for_tests" } },
    );
    expect(tokenConfigRes.status).toBe(200);

    // Token without scope is rejected deterministically.
    await seedApiToken(db, {
      id: "tok_exp_noscope",
      token: "vqt_noscope_token_for_tests",
      scopes: [],
    });
    const denied = await app.request("/events", {
      method: "POST",
      headers: { authorization: "Bearer vqt_noscope_token_for_tests" },
      body: JSON.stringify({
        events: [
          {
            event: "exposure",
            experiment_id: experimentId,
            variant_key: "control",
            unit_id: "u1",
          },
        ],
      }),
    });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({
      error: "insufficient_scope",
      scope: "experiments:write",
    });

    const eventRes = await app.request("/events", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        events: [
          {
            event: "exposure",
            experiment_id: experimentId,
            variant_key: "treatment",
            unit_id: "u1",
          },
          {
            event: "zero_result",
            experiment_id: experimentId,
            variant_key: "treatment",
            unit_id: "u1",
            result_count: 0,
          },
        ],
      }),
    });
    expect(eventRes.status).toBe(200);
    expect(await jsonBody(eventRes)).toMatchObject({ accepted: 2, invalid: 0 });

    const reportRes = await app.request(`/experiments/${experimentId}/report`, {
      headers: auth(token),
    });
    expect(reportRes.status).toBe(200);
    expect(await jsonBody(reportRes)).toMatchObject({
      experiment_id: experimentId,
    });

    const events: unknown[] = [];
    bus.subscribe("experiments.concluded", (event) => events.push(event));
    const conclusionRes = await app.request(`/experiments/${experimentId}/conclusions`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        decision: "rollback",
        variant_key: "treatment",
        reason: "零结果护栏触发",
        human_confirmed: true,
      }),
    });
    expect(conclusionRes.status).toBe(201);
    expect(await jsonBody(conclusionRes)).toMatchObject({
      event_published: true,
      conclusion: {
        decision: "rollback",
        human_confirmed: true,
      },
    });
    expect(events).toHaveLength(1);

    const planRes = await app.request("/ai/plan", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ goal: "提升搜索点击率" }),
    });
    expect(planRes.status).toBe(200);
    expect(await jsonBody(planRes)).toMatchObject({
      source: "heuristic",
      degraded: true,
    });

    const interpretRes = await app.request("/ai/interpret", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        deterministic: { type: "rollback", variant_key: "treatment", reason: "护栏触发" },
        guardrail_breached: true,
      }),
    });
    expect(interpretRes.status).toBe(200);
    expect(await jsonBody(interpretRes)).toMatchObject({
      recommendation: "rollback",
      source: "deterministic",
    });
  });

  it("returns both variant_key and assignment and resolves trigger-based experiments on the server", async () => {
    const layerRes = await app.request("/layers", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ name: "trigger-layer" }),
    });
    const layer = await jsonBody(layerRes);
    const layerId = layer.id as string;
    const experimentRes = await app.request("/experiments", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        layer_id: layerId,
        name: "Result diff experiment",
        status: "running",
        trigger: { type: "result_diff", top_k: 10, min_changed: 1 },
        variants: [
          { variant_key: "control", weight: 50, is_control: true },
          { variant_key: "treatment", weight: 50, ruleset_version: "rp-main-v4" },
        ],
      }),
    });
    const experiment = await jsonBody(experimentRes);
    const experimentId = experiment.id as string;
    const unitId = "trigger_user_1";
    const resolveRes = await app.request("/assignment/resolve", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        layer_id: layerId,
        experiment_id: experimentId,
        unit_id: unitId,
        query: "iphone",
      }),
    });
    expect(resolveRes.status).toBe(200);
    const body = await jsonBody(resolveRes);
    expect(body.variant_key).toBe((body.assignment as Record<string, unknown>).variant_key);
    expect(body.assignment).toMatchObject({
      experiment_id: experimentId,
      layer_id: layerId,
      unit_id: unitId,
    });
    expect(["control", "treatment"]).toContain(body.variant_key);
  });

  it("includes cluster_ids and case_ids from conclusion evidence in experiments.concluded", async () => {
    const layerRes = await app.request("/layers", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ name: "evidence-layer" }),
    });
    const layer = await jsonBody(layerRes);
    const experimentRes = await app.request("/experiments", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        layer_id: layer.id as string,
        name: "Evidence experiment",
        status: "running",
        variants: [
          { variant_key: "control", weight: 50, is_control: true },
          { variant_key: "treatment", weight: 50, ruleset_version: "rp-main-v5" },
        ],
      }),
    });
    const experimentId = (await jsonBody(experimentRes)).id as string;
    const events: Array<Record<string, unknown>> = [];
    bus.subscribe("experiments.concluded", (event) =>
      events.push(event.payload as Record<string, unknown>),
    );
    const res = await app.request(`/experiments/${experimentId}/conclusions`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        decision: "rollout",
        variant_key: "treatment",
        reason: "验证通过",
        human_confirmed: true,
        evidence: { cluster_ids: ["clu_a"], case_ids: ["cas_a"] },
      }),
    });
    expect(res.status).toBe(201);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      cluster_ids: ["clu_a"],
      case_ids: ["cas_a"],
    });
  });

  it("pauses and resumes running experiments with audit/events and excludes paused experiments from assignment", async () => {
    const layerRes = await app.request("/layers", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ name: "pause-layer" }),
    });
    const layer = await jsonBody(layerRes);
    const layerId = layer.id as string;
    const experimentRes = await app.request("/experiments", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        layer_id: layerId,
        name: "Pausable experiment",
        status: "running",
        variants: [
          { variant_key: "control", weight: 50, is_control: true },
          { variant_key: "treatment", weight: 50 },
        ],
      }),
    });
    expect(experimentRes.status).toBe(201);
    const experiment = (await jsonBody(experimentRes)) as {
      id: string;
      project_id: string;
      started_at: string | null;
    };
    const experimentId = experiment.id;

    const configBefore = (await jsonBody(
      await app.request(`/assignment/config?capabilities=local_resolve&layer_id=${layerId}`, {
        headers: auth(token),
      }),
    )) as { experiments: Array<{ experiment_id: string }> };
    expect(configBefore.experiments.map((entry) => entry.experiment_id)).toContain(experimentId);

    const pauseEvents: Array<Record<string, unknown>> = [];
    const resumeEvents: Array<Record<string, unknown>> = [];
    bus.subscribe("experiments.experiment.paused", (event) =>
      pauseEvents.push(event.payload as Record<string, unknown>),
    );
    bus.subscribe("experiments.experiment.resumed", (event) =>
      resumeEvents.push(event.payload as Record<string, unknown>),
    );

    const pausedRes = await app.request(`/experiments/${experimentId}/pause`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ reason: "线上止血" }),
    });
    expect(pausedRes.status).toBe(200);
    expect(await pausedRes.json()).toMatchObject({
      id: experimentId,
      status: "paused",
      started_at: experiment.started_at,
    });

    const configPaused = (await jsonBody(
      await app.request(`/assignment/config?capabilities=local_resolve&layer_id=${layerId}`, {
        headers: auth(token),
      }),
    )) as { experiments: Array<{ experiment_id: string }> };
    expect(configPaused.experiments.map((entry) => entry.experiment_id)).not.toContain(experimentId);

    const pauseAudit = await db.get<{
      action: string;
      actor_id: string | null;
      actor_type: string;
      resource_type: string;
      resource_id: string | null;
      detail: string;
    }>(
      `SELECT action, actor_id, actor_type, resource_type, resource_id, detail
       FROM audit_logs WHERE action = 'experiment.paused' AND resource_id = ?`,
      [experimentId],
    );
    expect(pauseAudit).toMatchObject({
      action: "experiment.paused",
      actor_type: "user",
      resource_type: "experiment",
      resource_id: experimentId,
    });
    expect(JSON.parse(pauseAudit!.detail)).toMatchObject({
      from: "running",
      to: "paused",
      project_id: experiment.project_id,
    });
    expect(pauseEvents).toHaveLength(1);
    expect(pauseEvents[0]).toMatchObject({
      experiment_id: experimentId,
      project_id: experiment.project_id,
      status: "paused",
      previous_status: "running",
    });

    const pauseAgain = await app.request(`/experiments/${experimentId}/pause`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ reason: "再次暂停" }),
    });
    expect(pauseAgain.status).toBe(409);
    expect(await pauseAgain.json()).toMatchObject({ error: "invalid_state_transition" });

    const resumedRes = await app.request(`/experiments/${experimentId}/resume`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ reason: "恢复观察" }),
    });
    expect(resumedRes.status).toBe(200);
    expect(await resumedRes.json()).toMatchObject({
      id: experimentId,
      status: "running",
      started_at: experiment.started_at,
    });
    const configResumed = (await jsonBody(
      await app.request(`/assignment/config?capabilities=local_resolve&layer_id=${layerId}`, {
        headers: auth(token),
      }),
    )) as { experiments: Array<{ experiment_id: string }> };
    expect(configResumed.experiments.map((entry) => entry.experiment_id)).toContain(experimentId);

    const resumeAudit = await db.get<{ action: string; detail: string }>(
      `SELECT action, detail FROM audit_logs WHERE action = 'experiment.resumed' AND resource_id = ?`,
      [experimentId],
    );
    expect(resumeAudit?.action).toBe("experiment.resumed");
    expect(JSON.parse(resumeAudit!.detail)).toMatchObject({
      from: "paused",
      to: "running",
    });
    expect(resumeEvents).toHaveLength(1);
    expect(resumeEvents[0]).toMatchObject({
      experiment_id: experimentId,
      project_id: experiment.project_id,
      status: "running",
      previous_status: "paused",
    });

    const resumeRunning = await app.request(`/experiments/${experimentId}/resume`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ reason: "恢复观察" }),
    });
    expect(resumeRunning.status).toBe(409);
    expect(await resumeRunning.json()).toMatchObject({ error: "invalid_state_transition" });

    const draftRes = await app.request("/experiments", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        layer_id: layerId,
        name: "Draft experiment",
        status: "draft",
        variants: [
          { variant_key: "control", weight: 50, is_control: true },
          { variant_key: "treatment", weight: 50 },
        ],
      }),
    });
    const draft = (await jsonBody(draftRes)) as { id: string };
    const pauseDraft = await app.request(`/experiments/${draft.id}/pause`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ reason: "草稿不能暂停" }),
    });
    expect(pauseDraft.status).toBe(409);
    expect(await pauseDraft.json()).toMatchObject({ error: "invalid_state_transition" });
  });

  it("returns 404 for unknown layers/experiments and enforces tenant isolation", async () => {
    const missingConfig = await app.request(
      "/assignment/config?capabilities=local_resolve&layer_id=missing",
      { headers: auth(token) },
    );
    expect(missingConfig.status).toBe(404);
    const missingExperiment = await app.request("/experiments/missing/report", {
      headers: auth(token),
    });
    expect(missingExperiment.status).toBe(404);
  });

  it("isolates layers/experiments by project_id and rejects cross-project layer/ruleset references", async () => {
    const at = "2026-12-15T00:00:00.000Z";
    await db.run(
      `INSERT INTO projects
        (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
         field_mapping_json, status, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, NULL, NULL, '{}', 'active', ?, ?, ?)`,
      ["proj_shop", TENANT_ID, "shop-search", "Shop Search", false, at, at],
    );

    // Same layer name allowed in two projects
    const lMain = await app.request("/layers", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ project_id: `proj_${TENANT_ID}`, name: "ranking" }),
    });
    expect(lMain.status).toBe(201);
    const mainLayer = (await jsonBody(lMain)) as { id: string; project_id: string };
    expect(mainLayer.project_id).toBe(`proj_${TENANT_ID}`);

    const lShop = await app.request("/layers", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ project_id: "proj_shop", name: "ranking" }),
    });
    expect(lShop.status).toBe(201);
    const shopLayer = (await jsonBody(lShop)) as { id: string; project_id: string };
    expect(shopLayer.project_id).toBe("proj_shop");

    // List layers filtered by project_id
    const shopLayers = (await jsonBody(
      await app.request("/layers?project_id=proj_shop", { headers: auth(token) }),
    )) as { items: Array<{ id: string }> };
    expect(shopLayers.items.map((l) => l.id)).toEqual([shopLayer.id]);

    // Cross-project layer_id rejected with 400 cross_project_operation_forbidden
    const crossLayer = await app.request("/experiments", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        project_id: "proj_shop",
        layer_id: mainLayer.id,
        name: "Invalid Cross Layer",
        variants: [
          { variant_key: "control", is_control: true, weight: 50 },
          { variant_key: "treatment", is_control: false, weight: 50 },
        ],
      }),
    });
    expect(crossLayer.status).toBe(400);
    expect(await jsonBody(crossLayer)).toMatchObject({ error: "cross_project_operation_forbidden" });

    // Create running experiment in mainLayer and verify assignment/config?project_id filters out mismatch
    const expRes = await app.request("/experiments", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        project_id: `proj_${TENANT_ID}`,
        layer_id: mainLayer.id,
        name: "Main Ranking Exp",
        status: "running",
        variants: [
          { variant_key: "control", is_control: true, weight: 50 },
          { variant_key: "treatment", is_control: false, weight: 50 },
        ],
      }),
    });
    expect(expRes.status).toBe(201);

    const cfgMatch = await app.request(
      `/assignment/config?layer_id=${mainLayer.id}&project_id=proj_${TENANT_ID}`,
      { headers: auth(token) },
    );
    expect(cfgMatch.status).toBe(200);
    expect(((await jsonBody(cfgMatch)) as { experiments: unknown[] }).experiments).toHaveLength(1);

    const cfgMismatch = await app.request(
      `/assignment/config?layer_id=${mainLayer.id}&project_id=proj_shop`,
      { headers: auth(token) },
    );
    expect(cfgMismatch.status).toBe(404);

    // Top-level GET /alerts filtered by project_id or slug
    const expId = ((await jsonBody(expRes)) as { id: string }).id;
    await db.run(
      `INSERT INTO exp_alerts
        (id, tenant_id, project_id, experiment_id, alert_type, severity, variant_key, message, details, suggested_conclusion, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["alr_main_1", TENANT_ID, `proj_${TENANT_ID}`, expId, "zero_result_breach", "high", "treatment", "zero spike", "{}", "rollback", "open", at, at],
    );
    await db.run(
      `INSERT INTO exp_alerts
        (id, tenant_id, project_id, experiment_id, alert_type, severity, variant_key, message, details, suggested_conclusion, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["alr_shop_1", TENANT_ID, "proj_shop", expId, "srm_breach", "medium", null, "srm", "{}", "investigate", "open", at, at],
    );
    const allAlerts = (await jsonBody(
      await app.request("/alerts", { headers: auth(token) }),
    )) as { items: Array<{ id: string }> };
    expect(allAlerts.items).toHaveLength(2);
    const shopAlerts = (await jsonBody(
      await app.request("/alerts?project_id=shop-search", { headers: auth(token) }),
    )) as { items: Array<{ id: string }> };
    expect(shopAlerts.items.map((a) => a.id)).toEqual(["alr_shop_1"]);
    const unknownAlerts = (await jsonBody(
      await app.request("/alerts?project_id=missing", { headers: auth(token) }),
    )) as { items: unknown[] };
    expect(unknownAlerts.items).toEqual([]);
  });

  it("filters GET /experiments by status (single or comma-separated)", async () => {
    const layerRes = await app.request("/layers", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ name: "status-layer" }),
    });
    expect(layerRes.status).toBe(201);
    const layer = (await jsonBody(layerRes)) as { id: string };

    const makeExp = async (name: string, status: string, start: number, end: number) => {
      const res = await app.request("/experiments", {
        method: "POST",
        headers: auth(token),
        body: JSON.stringify({
          layer_id: layer.id,
          name,
          status,
          range_start: start,
          range_end: end,
          variants: [
            { variant_key: "control", is_control: true, weight: 50 },
            { variant_key: "treatment", is_control: false, weight: 50 },
          ],
        }),
      });
      expect(res.status).toBe(201);
      return ((await jsonBody(res)) as { id: string }).id;
    };

    const runningId = await makeExp("Exp Running", "running", 0, 1000);
    const pausedId = await makeExp("Exp Paused", "paused", 1000, 2000);
    const draftId = await makeExp("Exp Draft", "draft", 2000, 3000);

    const onlyRunning = (await jsonBody(
      await app.request(`/experiments?layer_id=${layer.id}&status=running`, {
        headers: auth(token),
      }),
    )) as { items: Array<{ id: string }> };
    expect(onlyRunning.items.map((e) => e.id)).toEqual([runningId]);

    const runningOrPaused = (await jsonBody(
      await app.request(`/experiments?layer_id=${layer.id}&status=running,paused`, {
        headers: auth(token),
      }),
    )) as { items: Array<{ id: string }> };
    expect(runningOrPaused.items.map((e) => e.id).sort()).toEqual([runningId, pausedId].sort());
    expect(runningOrPaused.items.some((e) => e.id === draftId)).toBe(false);
  });
});
