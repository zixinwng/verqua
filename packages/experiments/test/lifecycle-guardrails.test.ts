import { beforeEach, describe, expect, it } from "vitest";
import {
  DomainEventBus,
  signSessionToken,
  type PlatformDatabase,
} from "@verqua/platform";
import {
  computeExperimentReport,
  createExperiment,
  createExperimentRoutes,
  createLayer,
  getExperiment,
  ingestEvents,
  listExperimentSummaries,
  listLifecycleEvents,
  updateAlertStatus,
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

describe("experiment lifecycle, occupancy and closure contracts", () => {
  let db: PlatformDatabase;
  let token: string;
  let bus: DomainEventBus;
  let app: ReturnType<typeof createExperimentRoutes>;

  beforeEach(async () => {
    db = await createExperimentTestDb();
    const seeded = await seedExperimentTenant(db);
    token = seeded.token;
    bus = new DomainEventBus({ db });
    app = createExperimentRoutes({ db, sessionSecret: SESSION_SECRET, bus });
  });

  it("persists multi-guardrail config, analysis params and linked context on creation", async () => {
    const layerRes = await app.request("/layers", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ name: "lifecycle-layer" }),
    });
    const layer = (await jsonBody(layerRes)) as { id: string };
    const res = await app.request("/experiments", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        layer_id: layer.id,
        name: "Rich config",
        status: "running",
        range_start: 0,
        range_end: 2000,
        guardrail_zero_result_max: 0.05,
        guardrail_p95_latency_max_ms: 500,
        guardrail_ctr_drop_max_rel: 0.1,
        guardrail_error_rate_max: 0.02,
        guardrail_auto_pause: true,
        analysis_params: {
          alpha: 0.05,
          power: 0.8,
          mde_rel: 0.05,
          primary_metric_id: "ctr",
        },
        query_set_id: "qs_1",
        cluster_ids: ["clu_1", "clu_1", "clu_2"],
        variants: [
          { variant_key: "control", weight: 50, is_control: true },
          { variant_key: "treatment", weight: 50 },
        ],
      }),
    });
    expect(res.status).toBe(201);
    const body = await jsonBody(res);
    expect(body).toMatchObject({
      guardrail_zero_result_max: 0.05,
      guardrail_p95_latency_max_ms: 500,
      guardrail_ctr_drop_max_rel: 0.1,
      guardrail_error_rate_max: 0.02,
      guardrail_auto_pause: true,
      query_set_id: "qs_1",
      linked_cluster_ids: ["clu_1", "clu_2"],
      analysis_params: {
        alpha: 0.05,
        power: 0.8,
        mde_rel: 0.05,
        primary_metric_id: "ctr",
      },
    });

    const bad = await app.request("/experiments", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        layer_id: layer.id,
        name: "Bad guardrails",
        guardrail_p95_latency_max_ms: 0,
        variants: [{ variant_key: "control", weight: 100, is_control: true }],
      }),
    });
    expect(bad.status).toBe(400);
  });

  it("reports occupancy, rejects collisions, ramps traffic and records lifecycle events", async () => {
    const layerRes = await app.request("/layers", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ name: "occupancy-layer" }),
    });
    const layer = (await jsonBody(layerRes)) as { id: string; salt: string };

    const first = await createExperiment(db, {
      tenantId: TENANT_ID,
      layerId: layer.id,
      name: "Exp A",
      status: "running",
      rangeStart: 0,
      rangeEnd: 2000,
      variants: [
        { variantKey: "control", weight: 50, isControl: true },
        { variantKey: "treatment", weight: 50 },
      ],
    });
    const paused = await createExperiment(db, {
      tenantId: TENANT_ID,
      layerId: layer.id,
      name: "Exp B",
      status: "running",
      rangeStart: 4000,
      rangeEnd: 5000,
      variants: [
        { variantKey: "control", weight: 50, isControl: true },
        { variantKey: "treatment", weight: 50 },
      ],
    });
    const overlap = await app.request("/experiments", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        layer_id: layer.id,
        name: "Overlapping",
        status: "running",
        range_start: 1000,
        range_end: 3000,
        variants: [
          { variant_key: "control", weight: 50, is_control: true },
          { variant_key: "treatment", weight: 50 },
        ],
      }),
    });
    expect(overlap.status).toBe(409);
    expect(await overlap.json()).toMatchObject({
      error: "bucket_conflict",
      details: { conflicting_experiment_ids: [first.id] },
    });

    const pauseRes = await app.request(`/experiments/${paused.id}/pause`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ reason: "紧急止血" }),
    });
    expect(pauseRes.status).toBe(200);
    const occupancyRes = await app.request(
      `/layers/${layer.id}/occupancy?width=2500`,
      { headers: auth(token) },
    );
    expect(occupancyRes.status).toBe(200);
    const occupancy = await jsonBody(occupancyRes);
    expect(occupancy).toMatchObject({
      total_buckets: 10000,
      free_ranges: [
        { start: 2000, end: 4000 },
        { start: 5000, end: 10000 },
      ],
      suggested_range: { start: 5000, end: 10000 },
    });
    expect(
      (occupancy.segments as Array<{ start: number; end: number; kind: string }>).map(
        (segment) => [segment.start, segment.end, segment.kind],
      ),
    ).toEqual([
      [0, 2000, "occupied"],
      [2000, 4000, "free"],
      [4000, 5000, "occupied"],
      [5000, 10000, "free"],
    ]);

    const beforeRamp = (await getExperiment(db, TENANT_ID, first.id))!;
    const rampConflict = await app.request(`/experiments/${first.id}/ramp`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ traffic_pct: 50, reason: "扩大流量" }),
    });
    expect(rampConflict.status).toBe(409);
    expect(await rampConflict.json()).toMatchObject({ error: "bucket_conflict" });

    const rampRes = await app.request(`/experiments/${first.id}/ramp`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ traffic_pct: 30, reason: "扩大流量" }),
    });
    expect(rampRes.status).toBe(200);
    const ramp = await jsonBody(rampRes);
    expect(ramp).toMatchObject({
      event_published: true,
      experiment: {
        id: first.id,
        range_start: 0,
        range_end: 3000,
        config_version: beforeRamp.config_version + 1,
      },
    });
    const updated = (await getExperiment(db, TENANT_ID, first.id))!;
    expect(updated.variants.map((variant) => [variant.sub_start, variant.sub_end])).toEqual([
      [0, 1500],
      [1500, 3000],
    ]);
    const lifecycleRes = await app.request(
      `/experiments/${first.id}/lifecycle-events`,
      { headers: auth(token) },
    );
    const lifecycle = await jsonBody(lifecycleRes);
    const events = lifecycle.items as Array<{ event_type: string; reason: string }>;
    expect(events.map((event) => event.event_type)).toEqual(["ramped"]);
    expect(events[0]).toMatchObject({ reason: "扩大流量" });

    const resumed = await app.request(`/experiments/${paused.id}/resume`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ reason: "恢复" }),
    });
    expect(resumed.status).toBe(200);
    const pausedAgain = await app.request(`/experiments/${paused.id}/pause`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ reason: "再次暂停" }),
    });
    expect(pausedAgain.status).toBe(200);
    await db.run("UPDATE exp_experiments SET range_start = 2000, range_end = 2500 WHERE id = ?", [
      paused.id,
    ]);
    const resumeConflict = await app.request(`/experiments/${paused.id}/resume`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ reason: "恢复冲突" }),
    });
    expect(resumeConflict.status).toBe(409);
    expect(await resumeConflict.json()).toMatchObject({ error: "bucket_conflict" });

    const draft = await createExperiment(db, {
      tenantId: TENANT_ID,
      layerId: layer.id,
      name: "Draft",
      status: "draft",
      rangeStart: 2000,
      rangeEnd: 4000,
      variants: [
        { variantKey: "control", weight: 50, isControl: true },
        { variantKey: "treatment", weight: 50 },
      ],
    });
    const startConflict = await app.request(`/experiments/${draft.id}/start`, {
      method: "POST",
      headers: auth(token),
    });
    expect(startConflict.status).toBe(409);
    expect(await startConflict.json()).toMatchObject({ error: "bucket_conflict" });
  });

  it("enforces control permissions and lifecycle event ordering", async () => {
    const editorId = "usr_editor";
    const viewerId = "usr_viewer";
    const at = "2026-12-15T00:00:00.000Z";
    for (const [id, role] of [
      [editorId, "editor"],
      [viewerId, "viewer"],
    ] as const) {
      await db.run(
        "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
        [id, `${id}@example.com`, role, "unused", at],
      );
      await db.run(
        "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
        [`mem_${id}`, TENANT_ID, id, role, at],
      );
    }
    const viewerToken = signSessionToken(
      { userId: viewerId, tenantId: TENANT_ID, role: "viewer" },
      SESSION_SECRET,
    );
    const editorToken = signSessionToken(
      { userId: editorId, tenantId: TENANT_ID, role: "editor" },
      SESSION_SECRET,
    );
    const layerRes = await app.request("/layers", {
      method: "POST",
      headers: auth(editorToken),
      body: JSON.stringify({ name: "perm-layer" }),
    });
    expect(layerRes.status).toBe(201);
    const layer = (await jsonBody(layerRes)) as { id: string };
    const experiment = await createExperiment(db, {
      tenantId: TENANT_ID,
      layerId: layer.id,
      name: "Perm experiment",
      status: "draft",
      rangeStart: 0,
      rangeEnd: 1000,
      variants: [
        { variantKey: "control", weight: 50, isControl: true },
        { variantKey: "treatment", weight: 50 },
      ],
    });
    const viewerCreate = await app.request("/experiments", {
      method: "POST",
      headers: auth(viewerToken),
      body: JSON.stringify({
        layer_id: layer.id,
        name: "Forbidden",
        variants: [{ variant_key: "control", weight: 100, is_control: true }],
      }),
    });
    expect(viewerCreate.status).toBe(403);
    const start = await app.request(`/experiments/${experiment.id}/start`, {
      method: "POST",
      headers: auth(editorToken),
    });
    expect(start.status).toBe(200);
    const viewerPause = await app.request(`/experiments/${experiment.id}/pause`, {
      method: "POST",
      headers: auth(viewerToken),
      body: JSON.stringify({ reason: "no" }),
    });
    expect(viewerPause.status).toBe(403);

    await seedApiToken(db, {
      id: "tok_read",
      token: "vqt_read_only_token",
      scopes: ["experiments:read"],
    });
    await seedApiToken(db, {
      id: "tok_write",
      token: "vqt_write_token",
      scopes: ["experiments:write"],
    });
    const denied = await app.request(`/experiments/${experiment.id}/pause`, {
      method: "POST",
      headers: auth("vqt_read_only_token"),
      body: JSON.stringify({ reason: "denied" }),
    });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: "insufficient_scope" });
    const allowed = await app.request(`/experiments/${experiment.id}/pause`, {
      method: "POST",
      headers: auth("vqt_write_token"),
      body: JSON.stringify({ reason: "token pause" }),
    });
    expect(allowed.status).toBe(200);
    const resumed = await app.request(`/experiments/${experiment.id}/resume`, {
      method: "POST",
      headers: auth(editorToken),
      body: JSON.stringify({ reason: "resume" }),
    });
    expect(resumed.status).toBe(200);
    const events = await listLifecycleEvents(db, TENANT_ID, experiment.id);
    expect(events.map((event) => event.event_type)).toEqual([
      "resumed",
      "paused",
      "started",
    ]);
  });

  it("computes confidence intervals, pooled summary, sample size, trend series and multi-guardrails", async () => {
    const layer = await createLayer(db, { tenantId: TENANT_ID, name: "stats-layer" });
    const experiment = await createExperiment(db, {
      tenantId: TENANT_ID,
      layerId: layer.id,
      name: "Stats experiment",
      status: "running",
      guardrailZeroResultMax: 0.0005,
      guardrailP95LatencyMaxMs: 500,
      guardrailCtrDropMaxRel: 0.1,
      guardrailErrorRateMax: 0.001,
      analysisParams: { alpha: 0.05, power: 0.8, mde_rel: 0.05, primary_metric_id: "ctr" },
      variants: [
        { variantKey: "control", weight: 50, isControl: true },
        { variantKey: "treatment", weight: 50 },
      ],
    });
    const events: Array<Record<string, unknown>> = [];
    for (let index = 0; index < 1000; index += 1) {
      events.push({
        event: "exposure",
        experiment_id: experiment.id,
        variant_key: "control",
        unit_id: `c_${index}`,
        occurred_at: "2026-12-15T10:15:00.000Z",
        latency_ms: 100,
        rewritten: index < 250,
      });
      events.push({
        event: "exposure",
        experiment_id: experiment.id,
        variant_key: "treatment",
        unit_id: `t_${index}`,
        occurred_at: "2026-12-15T10:45:00.000Z",
        latency_ms: index < 150 ? 900 : 100,
      });
    }
    for (let index = 0; index < 100; index += 1) {
      events.push({
        event: "click",
        experiment_id: experiment.id,
        variant_key: "control",
        unit_id: `c_${index}`,
        trace_id: `ct_${index}`,
        rank: 1,
        item_id: "sku_1",
        occurred_at: "2026-12-15T10:15:00.000Z",
        first_click_rank: 2,
      });
    }
    for (let index = 0; index < 150; index += 1) {
      events.push({
        event: "click",
        experiment_id: experiment.id,
        variant_key: "treatment",
        unit_id: `t_${index}`,
        trace_id: `tt_${index}`,
        rank: 1,
        item_id: "sku_1",
        occurred_at: "2026-12-15T10:45:00.000Z",
        first_click_rank: 1,
      });
    }
    events.push(
      { event: "error", experiment_id: experiment.id, variant_key: "treatment", unit_id: "t_err_1", occurred_at: "2026-12-15T10:15:00.000Z" },
      { event: "error", experiment_id: experiment.id, variant_key: "treatment", unit_id: "t_err_2", occurred_at: "2026-12-15T10:15:00.000Z" },
      { event: "zero_result", experiment_id: experiment.id, variant_key: "treatment", unit_id: "z1", result_count: 0, occurred_at: "2026-12-15T10:15:00.000Z" },
    );
    const ingested = await ingestEvents(db, {}, TENANT_ID, { events });
    expect(ingested.invalid).toBe(0);
    expect(ingested.auto_paused_experiments).toEqual([]);
    expect(ingested.alerts.map((alert) => alert.alert_type).sort()).toEqual([
      "error_rate_guardrail",
      "p95_latency_guardrail",
      "zero_result_guardrail",
    ]);

    const report = await computeExperimentReport(db, TENANT_ID, experiment.id);
    expect(report).not.toBeNull();
    const treatment = report!.ctr.variants.find((v) => v.variant_key === "treatment")!;
    expect(treatment.relative_lift).toBeCloseTo(0.5, 5);
    expect(treatment.p_value).toBeLessThan(0.05);
    expect(treatment.significance).toBe("significant_positive");
    expect(treatment.absolute_lift_ci_low).toBeCloseTo(0.05 - 1.959963984540054 * Math.sqrt((0.1 * 0.9) / 1000 + (0.15 * 0.85) / 1000), 5);
    expect(treatment.relative_lift_ci_low).toBeCloseTo(treatment.absolute_lift_ci_low! / 0.1, 5);

    expect(report!.summary).toMatchObject({
      exposures: 2000,
      clicks: 250,
      ctr: 0.125,
      rewrite_rate: 0.125,
      p95_latency_ms: 900,
      error_rate: 0.001,
    });
    expect(report!.summary.first_click_mrr).toBeCloseTo((100 * 0.5 + 150 * 1) / 250, 5);
    expect(report!.sample_size).toMatchObject({
      primary_metric: "ctr",
      source: "planner",
      alpha: 0.05,
      power: 0.8,
      mde_rel: 0.05,
      baseline_rate: 0.1,
      current_total: 2000,
    });
    expect(report!.sample_size.required_per_arm).toBeGreaterThan(0);
    expect(report!.sample_size.required_total).toBe(report!.sample_size.required_per_arm! * 2);
    expect(report!.sample_size.progress).toBeCloseTo(
      Math.min(1, 2000 / report!.sample_size.required_total!),
      5,
    );

    expect(report!.trend_series.granularity).toBe("day");
    expect(report!.trend_series.points).toHaveLength(2);
    const hourly = await computeExperimentReport(db, TENANT_ID, experiment.id, new Date(), {
      granularity: "hour",
    });
    expect(hourly!.trend_series.granularity).toBe("hour");
    expect(hourly!.trend_series.points.map((point) => point.bucket_start)).toEqual([
      "2026-12-15T10:00:00.000Z",
      "2026-12-15T10:00:00.000Z",
    ]);
    expect(hourly!.trend_series.points.find((p) => p.variant_key === "treatment")).toMatchObject({
      errors: 2,
      exposures: 1000,
    });
    expect(report!.guardrails.p95_latency?.breached).toBe(true);
    expect(report!.guardrails.error_rate?.breached).toBe(true);
    expect(report!.guardrails.ctr_drop?.breached).toBe(false);

    const invalidGranularity = await app.request(
      `/experiments/${experiment.id}/report?granularity=week`,
      { headers: auth(token) },
    );
    expect(invalidGranularity.status).toBe(400);

    const list = await app.request("/summaries", { headers: auth(token) });
    expect(list.status).toBe(200);
    const summaries = (await jsonBody(list)).items as Array<Record<string, unknown>>;
    const summary = summaries.find((item) => item.experiment_id === experiment.id)!;
    expect(summary).toMatchObject({
      primary_metric: "ctr",
      guardrail_health: "critical",
      open_alert_count: 3,
    });
    expect(summary.lift_preview).toMatchObject({
      metric: "ctr",
      variant_key: "treatment",
      significance: "significant_positive",
    });
    expect((summary.lift_preview as { relative_lift: number }).relative_lift).toBeCloseTo(0.5, 5);
  });

  it("auto-pauses on critical breaches and manages alert lifecycle transitions", async () => {
    const layer = await createLayer(db, { tenantId: TENANT_ID, name: "auto-pause-layer" });
    const experiment = await createExperiment(db, {
      tenantId: TENANT_ID,
      layerId: layer.id,
      name: "Auto pause",
      status: "running",
      guardrailErrorRateMax: 0.05,
      guardrailAutoPause: true,
      variants: [
        { variantKey: "control", weight: 50, isControl: true },
        { variantKey: "treatment", weight: 50 },
      ],
    });
    const events: Array<Record<string, unknown>> = [];
    for (let index = 0; index < 20; index += 1) {
      events.push({
        event: "exposure",
        experiment_id: experiment.id,
        variant_key: "treatment",
        unit_id: `t_${index}`,
      });
    }
    events.push(
      { event: "error", experiment_id: experiment.id, variant_key: "treatment", unit_id: "e1" },
      { event: "error", experiment_id: experiment.id, variant_key: "treatment", unit_id: "e2" },
    );
    const autoEvents: Array<Record<string, unknown>> = [];
    bus.subscribe("experiments.experiment.auto_paused", (event) =>
      autoEvents.push(event.payload as Record<string, unknown>),
    );
    const evaluated = await ingestEvents(db, { bus }, TENANT_ID, { events });
    expect(evaluated.auto_paused_experiments).toEqual([experiment.id]);
    expect(evaluated.alerts).toHaveLength(1);
    expect(autoEvents).toHaveLength(1);
    expect(autoEvents[0]).toMatchObject({
      experiment_id: experiment.id,
      previous_status: "running",
      status: "paused",
      reason: expect.stringContaining("error_rate_guardrail"),
    });
    const paused = (await getExperiment(db, TENANT_ID, experiment.id))!;
    expect(paused.status).toBe("paused");
    const lifecycle = await listLifecycleEvents(db, TENANT_ID, experiment.id);
    expect(lifecycle[0]).toMatchObject({ event_type: "auto_paused" });

    // Repeated ingestion while already paused does not auto-pause again.
    const again = await ingestEvents(db, { bus }, TENANT_ID, {
      events: [{ event: "error", experiment_id: experiment.id, variant_key: "treatment", unit_id: "e2" }],
    });
    expect(again.auto_paused_experiments).toEqual([]);

    const alert = evaluated.alerts[0]!;
    const ack = await app.request(`/alerts/${alert.id}`, {
      method: "PATCH",
      headers: auth(token),
      body: JSON.stringify({ status: "acknowledged", note: "已确认" }),
    });
    expect(ack.status).toBe(200);
    expect(await ack.json()).toMatchObject({
      alert: { status: "acknowledged", acknowledged_by: "usr_exp_owner" },
      event_published: true,
    });
    const resolved = await app.request(`/alerts/${alert.id}`, {
      method: "PATCH",
      headers: auth(token),
      body: JSON.stringify({ status: "resolved", note: "已恢复" }),
    });
    expect(resolved.status).toBe(200);
    const resolvedBody = await jsonBody(resolved);
    expect(resolvedBody.alert).toMatchObject({
      status: "resolved",
      resolution_note: "已恢复",
    });
    const reopen = await app.request(`/alerts/${alert.id}`, {
      method: "PATCH",
      headers: auth(token),
      body: JSON.stringify({ status: "open" }),
    });
    expect(reopen.status).toBe(409);
    const same = await app.request(`/alerts/${alert.id}`, {
      method: "PATCH",
      headers: auth(token),
      body: JSON.stringify({ status: "resolved" }),
    });
    expect(same.status).toBe(200);
    expect((await jsonBody(same)).event_published).toBe(false);

    const filtered = await app.request(
      `/alerts?status=resolved&severity=critical`,
      { headers: auth(token) },
    );
    const filteredItems = (await jsonBody(filtered)).items as Array<{ id: string }>;
    expect(filteredItems.map((item) => item.id)).toEqual([alert.id]);
    const none = await app.request(`/alerts?status=open`, { headers: auth(token) });
    expect(((await jsonBody(none)).items as unknown[]).length).toBe(0);
  });

  it("pauses linked experiments from alerts and handles conclusion closure summaries", async () => {
    const layer = await createLayer(db, { tenantId: TENANT_ID, name: "closure-layer" });
    const experiment = await createExperiment(db, {
      tenantId: TENANT_ID,
      layerId: layer.id,
      name: "Closure experiment",
      status: "running",
      clusterIds: ["clu_stored"],
      variants: [
        { variantKey: "control", weight: 50, isControl: true },
        { variantKey: "treatment", weight: 50, rulesetVersion: "rp-main-v9" },
      ],
    });
    const stopped = await app.request(`/experiments/${experiment.id}/pause`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ reason: "stop" }),
    });
    expect(stopped.status).toBe(200);
    let closureEvent: Record<string, unknown> | null = null;
    bus.subscribe("experiments.concluded", (event) => {
      closureEvent = event.payload as Record<string, unknown>;
    });
    const conclusion = await app.request(
      `/experiments/${experiment.id}/conclusions`,
      {
        method: "POST",
        headers: auth(token),
        body: JSON.stringify({
          decision: "rollout",
          variant_key: "treatment",
          reason: "胜出",
          human_confirmed: true,
          cluster_ids: ["clu_top"],
          activate_winner: false,
        }),
      },
    );
    expect(conclusion.status).toBe(201);
    const conclusionBody = await jsonBody(conclusion);
    expect(conclusionBody.closure).toEqual({
      variant_key: "treatment",
      ruleset_version: "rp-main-v9",
      pipeline_version: null,
      cluster_ids: ["clu_top"],
      activate_winner: false,
    });
    expect(closureEvent).toMatchObject({
      activate_winner: false,
      cluster_ids: ["clu_top"],
      ruleset_version: "rp-main-v9",
    });
    const lifecycle = await listLifecycleEvents(db, TENANT_ID, experiment.id);
    expect(lifecycle[0]).toMatchObject({ event_type: "concluded", reason: "胜出" });

    // Alert pause endpoint
    const exp2 = await createExperiment(db, {
      tenantId: TENANT_ID,
      layerId: layer.id,
      name: "Alert pause",
      status: "running",
      rangeStart: 5000,
      rangeEnd: 6000,
      variants: [
        { variantKey: "control", weight: 50, isControl: true },
        { variantKey: "treatment", weight: 50 },
      ],
    });
    await db.run(
      `INSERT INTO exp_alerts
        (id, tenant_id, project_id, experiment_id, alert_type, severity, variant_key, message, details, suggested_conclusion, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        "alr_pause_1",
        TENANT_ID,
        experiment.project_id,
        exp2.id,
        "zero_result_guardrail",
        "critical",
        "treatment",
        "zero spike",
        "{}",
        "rollback",
        "open",
        "2026-12-15T00:00:00.000Z",
        "2026-12-15T00:00:00.000Z",
      ],
    );
    const pauseAlert = await app.request("/alerts/alr_pause_1/pause-experiment", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ reason: "护栏严重越界" }),
    });
    expect(pauseAlert.status).toBe(200);
    const pauseAlertBody = await jsonBody(pauseAlert);
    expect(pauseAlertBody).toMatchObject({
      paused: true,
      alert: { status: "acknowledged" },
      experiment: { status: "paused" },
    });
    const pauseAgain = await app.request("/alerts/alr_pause_1/pause-experiment", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ reason: "重复点击" }),
    });
    expect(pauseAgain.status).toBe(200);
    expect((await jsonBody(pauseAgain)).paused).toBe(false);

    const update = await updateAlertStatus(
      db,
      TENANT_ID,
      "alr_pause_1",
      { status: "resolved", note: "done" },
      { actor: { type: "user", id: "usr_exp_owner" } },
    );
    expect(update.alert.status).toBe("resolved");

    const summaries = await listExperimentSummaries(db, TENANT_ID, {
      projectId: experiment.project_id,
    });
    expect(summaries.length).toBeGreaterThanOrEqual(2);
  });
});
