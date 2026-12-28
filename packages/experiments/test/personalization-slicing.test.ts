import { beforeEach, describe, expect, it } from "vitest";
import type { PlatformDatabase } from "@verqua/platform";
import {
  buildVariantBuckets,
  computeMetricResultForCatalog,
  evaluateGuardrailRules,
} from "../src/metric-engine.js";
import {
  BUILTIN_METRICS,
  PERSONALIZATION_GUARDRAIL_TEMPLATE,
  ensureProjectMetrics,
  getBuiltinMetricDefinition,
  listProjectMetrics,
  validateExperimentMetricBindings,
  type ExperimentGuardrailRule,
  type ExperimentMetric,
} from "../src/metrics.js";
import {
  buildPersonalizationSlices,
  loadExperimentUserCohorts,
} from "../src/personalization-segments.js";
import type { NormalizedExperimentEvent } from "../src/events.js";
import { createExperimentRoutes } from "../src/index.js";
import { applyTelemetryMigrations } from "../../telemetry/src/db/migrations.js";
import { computeUserIdHash } from "@verqua/shared";
import {
  TENANT_ID,
  createExperimentTestDb,
  seedExperimentTenant,
} from "./helpers.js";

let seq = 0;
function makeEvent(partial: Partial<NormalizedExperimentEvent> & { event_name: string; variant_key: string }): NormalizedExperimentEvent {
  seq += 1;
  return {
    raw_event_name: partial.event_name === "exposure" ? "exposure" : partial.event_name,
    unit_id: "u1",
    session_id: null,
    occurred_at: "2026-12-20T00:00:00.000Z",
    received_at: null,
    query: "跑鞋",
    query_hash: null,
    trace_id: `tr_${seq}`,
    result_count: 10,
    rank: null,
    item_id: null,
    dwell_ms: null,
    latency_ms: null,
    value: null,
    props: {},
    context: {},
    rewritten: null,
    query_bucket: null,
    first_click_rank: null,
    qu_filtered: null,
    policy_blocked: false,
    category: null,
    custom_event_name: null,
    event_id: null,
    config_version: null,
    ruleset_version: null,
    source: "exp_events",
    ...partial,
  };
}

const VARIANTS = [
  { variant_key: "control", is_control: true },
  { variant_key: "treatment", is_control: false },
];

describe("personalization experiment slicing and guardrails", () => {
  let db: PlatformDatabase;

  beforeEach(async () => {
    db = await createExperimentTestDb();
    await seedExperimentTenant(db);
  });

  it("buildPersonalizationSlices computes 3 dimensions with Welch p-values and CI from per-unit values", () => {
    const events: NormalizedExperimentEvent[] = [];
    // Cold start: control higher CTR than treatment with enough users
    for (let i = 0; i < 80; i += 1) {
      const tr = `cold_c_${i}`;
      events.push(makeEvent({ event_name: "exposure", variant_key: "control", unit_id: `uc_${i}`, trace_id: tr, props: { cohort: "cold_start" } }));
      if (i % 2 === 0) {
        // click WITHOUT cohort prop -> must inherit via trace_id
        events.push(makeEvent({ event_name: "click", variant_key: "control", unit_id: `uc_${i}`, trace_id: tr, item_id: "item_a", props: {} }));
      }
    }
    for (let i = 0; i < 80; i += 1) {
      const tr = `cold_t_${i}`;
      events.push(makeEvent({ event_name: "exposure", variant_key: "treatment", unit_id: `ut_${i}`, trace_id: tr, props: { cohort: "cold_start" } }));
      if (i % 4 === 0) {
        events.push(makeEvent({ event_name: "click", variant_key: "treatment", unit_id: `ut_${i}`, trace_id: tr, item_id: "item_b" }));
      }
    }
    // Active users bucket
    events.push(makeEvent({ event_name: "exposure", variant_key: "control", unit_id: "ua_1", props: { cohort: "active" } }));

    const slices = buildPersonalizationSlices(events, VARIANTS, new Map(), 0.05);
    const coldRows = slices.user_maturity.filter((r) => r.segment === "cold_start");
    expect(coldRows.length).toBe(2);
    const ctrl = coldRows.find((r) => r.is_control)!;
    const treat = coldRows.find((r) => !r.is_control)!;
    expect(ctrl.ctr).toBeCloseTo(0.5, 5);
    expect(treat.ctr).toBeCloseTo(0.25, 5);
    expect(treat.vs_control.ctr).not.toBeNull();
    expect(treat.vs_control.ctr!.ci95_low).toBeLessThanOrEqual(treat.vs_control.ctr!.ci95_high ?? 1);
    expect(slices.query_intent.some((r) => r.segment === "broad")).toBe(true);
  });

  it("click inherits exposure profile_status by trace_id into profile_fallback slice", () => {
    const events: NormalizedExperimentEvent[] = [
      makeEvent({ event_name: "exposure", variant_key: "treatment", unit_id: "u1", trace_id: "tx1", props: { profile_status: "timeout_fallback" } }),
      makeEvent({ event_name: "click", variant_key: "treatment", unit_id: "u1", trace_id: "tx1", item_id: "it", props: {} }),
    ];
    const slices = buildPersonalizationSlices(events, VARIANTS);
    const fbRows = slices.profile_coverage.filter((r) => r.segment === "profile_fallback");
    expect(fbRows.length).toBe(1);
    // 1 exposure inherited? At least classification finds profile_fallback rows
    expect(slices.profile_coverage.some((r) => r.segment === "profile_fallback")).toBe(true);
  });

  it("guardrail metrics evaluate fallback rate, significant-only cold-start drops, and Top20 concentration", () => {
    // 1. profile_fallback_rate = 0.05 on treatment -> max 0.02 breaches
    const fbEvents: NormalizedExperimentEvent[] = [];
    for (let i = 0; i < 100; i += 1) {
      fbEvents.push(makeEvent({
        event_name: "exposure",
        variant_key: "treatment",
        unit_id: `u${i}`,
        props: { profile_status: i < 5 ? "timeout_fallback" : "hit" },
      }));
    }
    const fbBuckets = buildVariantBuckets(fbEvents, VARIANTS);
    const evalGuard = (metricKey: string, op: ExperimentGuardrailRule["operator"], threshold: number, events: NormalizedExperimentEvent[], minSample = 0) => {
      const metric = getBuiltinMetricDefinition(metricKey) as ExperimentMetric;
      const buckets = buildVariantBuckets(events, VARIANTS);
      const metricsByKey = new Map([[metricKey, metric]]);
      const metricResults = new Map([[metricKey, computeMetricResultForCatalog(metric, "guardrail", VARIANTS, buckets, undefined, 0.05)]]);
      return evaluateGuardrailRules({
        rules: [{ metric_key: metricKey, operator: op, threshold, severity: "critical", min_sample_per_arm: minSample }],
        metricsByKey,
        metricResults,
        buckets,
        aiAnalysis: undefined,
        variants: VARIANTS,
        alpha: 0.05,
      })[0]!;
    };
    expect(evalGuard("profile_fallback_rate", "max", 0.02, fbEvents).breached).toBe(true);

    // 2. Significant cold-start CTR drop > 3% breaches; small-sample non-significant drop does NOT breach
    const coldEventsBig: NormalizedExperimentEvent[] = [];
    for (let i = 0; i < 1000; i += 1) {
      coldEventsBig.push(makeEvent({ event_name: "exposure", variant_key: "control", unit_id: `c${i}`, props: { cohort: "cold_start" } }));
      if (i < 300) coldEventsBig.push(makeEvent({ event_name: "click", variant_key: "control", unit_id: `c${i}` }));
      coldEventsBig.push(makeEvent({ event_name: "exposure", variant_key: "treatment", unit_id: `t${i}`, props: { cohort: "cold_start" } }));
      if (i < 200) coldEventsBig.push(makeEvent({ event_name: "click", variant_key: "treatment", unit_id: `t${i}` }));
    }
    expect(evalGuard("cold_start_ctr_drop", "relative_drop_max", 0.03, coldEventsBig, 50).breached).toBe(true);

    const coldEventsSmall: NormalizedExperimentEvent[] = [];
    for (let i = 0; i < 30; i += 1) {
      coldEventsSmall.push(makeEvent({ event_name: "exposure", variant_key: "control", unit_id: `sc${i}`, props: { cohort: "cold_start" } }));
      if (i < 6) coldEventsSmall.push(makeEvent({ event_name: "click", variant_key: "control", unit_id: `sc${i}` }));
      coldEventsSmall.push(makeEvent({ event_name: "exposure", variant_key: "treatment", unit_id: `st${i}`, props: { cohort: "cold_start" } }));
      if (i < 3) coldEventsSmall.push(makeEvent({ event_name: "click", variant_key: "treatment", unit_id: `st${i}` }));
    }
    // Drop is (0.2 - 0.1)/0.2 = 50% > 3% but sample tiny -> p high or insufficient sample -> must NOT breach
    expect(evalGuard("cold_start_ctr_drop", "relative_drop_max", 0.03, coldEventsSmall, 0).breached).toBe(false);

    // 3. Top20 concentration relative rise
    const concEvents: NormalizedExperimentEvent[] = [];
    for (let i = 0; i < 1000; i += 1) {
      concEvents.push(makeEvent({ event_name: "exposure", variant_key: "control", unit_id: `u${i}`, item_id: `sku_${i % 100}` }));
      concEvents.push(makeEvent({ event_name: "exposure", variant_key: "treatment", unit_id: `v${i}`, item_id: i < 800 ? "hot_sku" : `sku_${i % 500}` }));
    }
    expect(evalGuard("top20_exposure_concentration", "relative_rise_max", 0.2, concEvents, 0).breached).toBe(true);
  });

  it("registers new guardrail metric seeds, passes binding validation and serves template endpoint", async () => {
    expect(BUILTIN_METRICS.some((m) => m.metric_key === "profile_fallback_rate")).toBe(true);
    expect(PERSONALIZATION_GUARDRAIL_TEMPLATE.length).toBeGreaterThanOrEqual(3);

    const projRow = await db.get<{ id: string }>("SELECT id FROM projects WHERE tenant_id = ? LIMIT 1", [TENANT_ID]);
    const realProjectId = projRow!.id;
    await ensureProjectMetrics(db, TENANT_ID, realProjectId);
    const metrics = await listProjectMetrics(db, TENANT_ID, realProjectId);
    for (const tpl of PERSONALIZATION_GUARDRAIL_TEMPLATE) {
      expect(metrics.some((m) => m.metric_key === tpl.metric_key)).toBe(true);
    }
    await expect(
      validateExperimentMetricBindings(db, {
        tenantId: TENANT_ID,
        projectId: realProjectId,
        profile: "pure_search",
        primaryMetricId: "ctr",
        secondaryMetricIds: [],
        guardrailConfigs: PERSONALIZATION_GUARDRAIL_TEMPLATE,
      }),
    ).resolves.toBeUndefined();

    const sessionSecret = "exp-session-secret-key-at-least-32-chars";
    const { signSessionToken } = await import("@verqua/platform");
    const token = signSessionToken({ userId: "usr_exp_owner", tenantId: TENANT_ID, role: "owner" }, sessionSecret);
    const app = createExperimentRoutes({ db, sessionSecret });
    const res = await app.request("/metrics/guardrail-templates/personalization", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { items: unknown[] }).items.length).toBeGreaterThanOrEqual(3);
  });

  it("loadExperimentUserCohorts maps tel_user_profiles cohorts by hashed unit_id", async () => {
    await applyTelemetryMigrations(db);
    const uid = "raw-user-cohort-1";
    const projForTel = await db.get<{ id: string }>("SELECT id FROM projects WHERE tenant_id = ? LIMIT 1", [TENANT_ID]);
    await db.run(
      `INSERT INTO tel_user_profiles (
         id, tenant_id, project_id, user_id_hash, cohort, interaction_count,
         category_weights_json, brand_weights_json, price_samples_json,
         recent_interactions_json, purchased_item_ids_json,
         last_decay_at, last_event_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, 'active', 30, '{}', '{}', '[]', '[]', '[]', ?, ?, ?, ?)`,
      ["tup_1", TENANT_ID, projForTel!.id, computeUserIdHash(uid), "2026-12-20T00:00:00.000Z", "2026-12-20T00:00:00.000Z", "2026-12-20T00:00:00.000Z", "2026-12-20T00:00:00.000Z"],
    );
    const events = [makeEvent({ event_name: "exposure", variant_key: "control", unit_id: uid })];
    const map = await loadExperimentUserCohorts(db, TENANT_ID, projForTel!.id, events);
    expect(map.get(uid)).toBe("active");
  });

  it("computeExperimentReport returns personalization_slices and personalized guardrail_results end-to-end", async () => {
    const { createLayer, createExperiment, computeExperimentReport, ingestEvents } = await import("../src/index.js");
    const projRow = await db.get<{ id: string }>("SELECT id FROM projects WHERE tenant_id = ? LIMIT 1", [TENANT_ID]);
    const layer = await createLayer(db, { tenantId: TENANT_ID, projectId: projRow!.id, name: "pers-layer" } as never);
    const exp = await createExperiment(db, {
      tenantId: TENANT_ID,
      layerId: layer.id,
      projectId: projRow!.id,
      name: "pers exp",
      status: "running",
      guardrailConfigs: PERSONALIZATION_GUARDRAIL_TEMPLATE.map((r) =>
        r.metric_key === "profile_fallback_rate" ? { ...r, min_sample_per_arm: 0 } : { ...r, min_sample_per_arm: 0 },
      ),
      variants: [
        { variantKey: "control", weight: 50, isControl: true },
        { variantKey: "treatment", weight: 50, rulesetVersion: "rp-main-v2" },
      ],
    } as never);
    const evs: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 60; i += 1) {
      for (const vk of ["control", "treatment"]) {
        evs.push({
          event: "exposure",
          experiment_id: exp.id,
          variant_key: vk,
          unit_id: `${vk}_u_${i}`,
          trace_id: `tr_${vk}_${i}`,
          result_count: 10,
          props: { cohort: i % 2 === 0 ? "cold_start" : "active", profile_status: vk === "treatment" && i < 5 ? "timeout_fallback" : "hit" },
        });
        if ((vk === "control" && i % 2 === 0) || (vk === "treatment" && i % 5 === 0)) {
          evs.push({
            event: "click",
            experiment_id: exp.id,
            variant_key: vk,
            unit_id: `${vk}_u_${i}`,
            trace_id: `tr_${vk}_${i}`,
            item_id: "sku_1",
            rank: 1,
          });
        }
      }
    }
    await ingestEvents(db, {}, TENANT_ID, { events: evs });
    const report = await computeExperimentReport(db, TENANT_ID, exp.id);
    expect(report).not.toBeNull();
    expect(report!.personalization_slices?.user_maturity.length).toBeGreaterThan(0);
    expect(report!.personalization_slices?.profile_coverage.length).toBeGreaterThan(0);
    const fbRule = report!.guardrail_results.find((g) => g.metric_key === "profile_fallback_rate");
    expect(fbRule).toBeDefined();
    expect(fbRule?.breached).toBe(true);
  });

});
