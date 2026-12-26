import { beforeEach, describe, expect, it } from "vitest";
import {
  applyMigrations,
  createSqliteDatabase,
  type PlatformDatabase,
} from "@verqua/platform";
import {
  applyExperimentMigrations,
  createExperiment,
  createExperimentRoutes,
  createLayer,
  createProjectMetric,
  computeExperimentReport,
  ingestEvents,
  requiredSamplePerArmMean,
  welchTTest,
} from "../src/index.js";
import {
  createExperimentTestDb,
  seedExperimentTenant,
  SESSION_SECRET,
  TENANT_ID,
} from "./helpers.js";

const MINIMAL_TEL_EVENTS_SQL = `
CREATE TABLE IF NOT EXISTS "tel_events" (
  "id" text PRIMARY KEY NOT NULL,
  "tenant_id" text NOT NULL,
  "project_id" text NOT NULL,
  "event_id" text NOT NULL,
  "event_name" text NOT NULL,
  "occurred_at" text NOT NULL,
  "received_at" text NOT NULL,
  "unit_id" text NOT NULL,
  "session_id" text,
  "query" text,
  "query_hash" text,
  "trace_id" text,
  "result_count" integer,
  "rank" integer,
  "item_id" text,
  "dwell_ms" integer,
  "latency_ms" real,
  "value" real,
  "experiment_id" text,
  "variant_key" text,
  "ruleset_version" text,
  "props_json" text,
  "context_json" text,
  "sample_weight" real NOT NULL DEFAULT 1,
  "source" text NOT NULL DEFAULT 'sdk'
);
CREATE UNIQUE INDEX IF NOT EXISTS "tel_events_tenant_project_event_unique"
  ON "tel_events" ("tenant_id", "project_id", "event_id");`;

function auth(token: string) {
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

async function createTelTelemetryDb(): Promise<PlatformDatabase> {
  const db = await createSqliteDatabase();
  await applyMigrations(db);
  await db.exec(MINIMAL_TEL_EVENTS_SQL);
  await applyExperimentMigrations(db);
  return db;
}

let telSeq = 0;
async function insertTelEvent(
  db: PlatformDatabase,
  input: {
    tenantId?: string;
    projectId: string;
    experimentId: string;
    variantKey: string;
    eventName: string;
    unitId?: string;
    sessionId?: string | null;
    occurredAt?: string;
    rank?: number | null;
    resultCount?: number | null;
    value?: number | null;
    dwellMs?: number | null;
    latencyMs?: number | null;
    props?: Record<string, unknown>;
  },
): Promise<string> {
  telSeq += 1;
  const id = `tev_engine_${telSeq}`;
  await db.run(
    `INSERT INTO tel_events
      (id, tenant_id, project_id, event_id, event_name, occurred_at, received_at,
       unit_id, session_id, query, query_hash, trace_id, result_count, rank, item_id,
       dwell_ms, latency_ms, value, experiment_id, variant_key, ruleset_version,
       props_json, context_json, sample_weight, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'sdk')`,
    [
      id,
      input.tenantId ?? TENANT_ID,
      input.projectId,
      `evt_${id}`,
      input.eventName,
      input.occurredAt ?? "2026-12-20T10:00:00.000Z",
      input.occurredAt ?? "2026-12-20T10:00:00.000Z",
      input.unitId ?? `${input.variantKey}_u_${telSeq}`,
      input.sessionId ?? null,
      null,
      "a".repeat(64),
      null,
      input.resultCount ?? null,
      input.rank ?? null,
      null,
      input.dwellMs ?? null,
      input.latencyMs ?? null,
      input.value ?? null,
      input.experimentId,
      input.variantKey,
      null,
      JSON.stringify(input.props ?? {}),
      "{}",
    ],
  );
  return id;
}

async function setSearchAiAnswer(db: PlatformDatabase, tenantId: string, projectId: string) {
  await db.run(
    "UPDATE projects SET ai_capabilities_json = ? WHERE id = ? AND tenant_id = ?",
    [JSON.stringify({ enabled: true, search_ai_answer: true }), projectId, tenantId],
  );
}

describe("continuous statistics engine", () => {
  it("computes Welch t-test, confidence intervals, relative lift and mean sample size", () => {
    const result = welchTTest(10, 4, 50, 12, 4, 50);
    expect(result.diff).toBeCloseTo(2, 6);
    expect(result.t).toBeCloseTo(5, 6);
    expect(result.df).toBeCloseTo(98, 4);
    expect(result.p).toBeLessThan(0.0001);
    expect(result.ci_low).toBeCloseTo(2 - 1.984467 * 0.4, 3);
    expect(result.ci_high).toBeCloseTo(2 + 1.984467 * 0.4, 3);
    expect(result.relative_lift).toBeCloseTo(0.2, 6);
    expect(result.relative_lift_ci_low).toBeGreaterThan(0);
    expect(result.relative_lift_ci_high).toBeLessThan(0.4);

    const degenerate = welchTTest(10, 0, 50, 10, 0, 50);
    expect(degenerate.p).toBe(1);
    expect(degenerate.diff).toBe(0);

    const required = requiredSamplePerArmMean(50, 10, 0.05, 0.05, 0.8);
    expect(required).not.toBeNull();
    expect(Number.isInteger(required)).toBe(true);
    expect(required!).toBeGreaterThan(100);
    expect(requiredSamplePerArmMean(0, 10, 0.05, 0.05, 0.8)).toBeNull();
    expect(requiredSamplePerArmMean(50, 0, 0.05, 0.05, 0.8)).toBeNull();
  });
});

describe("experiment metrics engine integration", () => {
  let db: PlatformDatabase;
  let token: string;
  let projectId: string;
  let layerId: string;

  beforeEach(async () => {
    db = await createTelTelemetryDb();
    const seeded = await seedExperimentTenant(db);
    token = seeded.token;
    projectId = `proj_${seeded.tenantId}`;
    const layer = await createLayer(db, {
      tenantId: TENANT_ID,
      projectId,
      name: "engine-layer",
    });
    layerId = layer.id;
  });

  it("computes custom proportion, mean and custom-event metrics from tel_events", async () => {
    await createProjectMetric(db, {
      tenantId: TENANT_ID,
      projectId,
      metric_key: "top3_ctr",
      name: "Top3 点击率",
      category: "quality",
      stat_type: "proportion",
      direction: "higher_is_better",
      value_format: "percent",
      definition: {
        numerator_event: "click",
        numerator_filters: [{ field: "rank", op: "lte", value: 3 }],
        aggregation: "count",
        denominator_mode: "exposures",
      },
    });
    await createProjectMetric(db, {
      tenantId: TENANT_ID,
      projectId,
      metric_key: "aov",
      name: "客单价 AOV",
      category: "business",
      stat_type: "mean",
      direction: "higher_is_better",
      value_format: "currency_usd",
      definition: {
        numerator_event: "conversion",
        aggregation: "avg",
        value_field: "value",
        denominator_mode: "event_count",
      },
    });
    await createProjectMetric(db, {
      tenantId: TENANT_ID,
      projectId,
      metric_key: "add_to_cart_rate",
      name: "加购率",
      category: "business",
      stat_type: "proportion",
      direction: "higher_is_better",
      value_format: "percent",
      definition: {
        numerator_event: "custom",
        numerator_custom_event_name: "add_to_cart",
        aggregation: "distinct_unit",
        denominator_mode: "units",
      },
    });

    const experiment = await createExperiment(db, {
      tenantId: TENANT_ID,
      projectId,
      layerId,
      name: "Custom metric experiment",
      status: "running",
      primaryMetricId: "top3_ctr",
      secondaryMetricIds: ["aov", "add_to_cart_rate"],
      variants: [
        { variantKey: "control", weight: 50, isControl: true },
        { variantKey: "treatment", weight: 50 },
      ],
    });

    for (const variantKey of ["control", "treatment"]) {
      for (let i = 0; i < 100; i += 1) {
        await insertTelEvent(db, {
          projectId,
          experimentId: experiment.id,
          variantKey,
          eventName: "search",
          unitId: `${variantKey}_u_${i}`,
          resultCount: 10,
        });
      }
      for (let i = 0; i < 10; i += 1) {
        await insertTelEvent(db, {
          projectId,
          experimentId: experiment.id,
          variantKey,
          eventName: "conversion",
          unitId: `${variantKey}_u_${i}`,
          value: variantKey === "control" ? 100 : 150,
        });
      }
    }
    // Top3 clicks: control 15, treatment 30; remaining clicks rank 4 don't count.
    for (let i = 0; i < 15; i += 1) {
      await insertTelEvent(db, {
        projectId,
        experimentId: experiment.id,
        variantKey: "control",
        eventName: "click",
        unitId: `control_u_${i}`,
        rank: 1 + (i % 3),
      });
    }
    for (let i = 0; i < 5; i += 1) {
      await insertTelEvent(db, {
        projectId,
        experimentId: experiment.id,
        variantKey: "control",
        eventName: "click",
        unitId: `control_u_${30 + i}`,
        rank: 4,
      });
    }
    for (let i = 0; i < 30; i += 1) {
      await insertTelEvent(db, {
        projectId,
        experimentId: experiment.id,
        variantKey: "treatment",
        eventName: "click",
        unitId: `treatment_u_${i}`,
        rank: 1 + (i % 3),
      });
    }
    for (let i = 0; i < 5; i += 1) {
      await insertTelEvent(db, {
        projectId,
        experimentId: experiment.id,
        variantKey: "control",
        eventName: "custom",
        unitId: `control_cart_${i}`,
        props: { custom_event_name: "add_to_cart" },
      });
    }
    for (let i = 0; i < 10; i += 1) {
      await insertTelEvent(db, {
        projectId,
        experimentId: experiment.id,
        variantKey: "treatment",
        eventName: "custom",
        unitId: `treatment_cart_${i}`,
        props: { custom_event_name: "add_to_cart" },
      });
    }

    const report = await computeExperimentReport(db, TENANT_ID, experiment.id);
    expect(report).not.toBeNull();
    expect(report!.primary_metric_id).toBe("top3_ctr");
    expect(report!.secondary_metric_ids).toEqual(["aov", "add_to_cart_rate"]);

    const top3 = report!.metrics.find((metric) => metric.metric_key === "top3_ctr")!;
    expect(top3.role).toBe("primary");
    expect(top3.variants.find((v) => v.variant_key === "control")?.value).toBeCloseTo(0.15, 6);
    const top3Treatment = top3.variants.find((v) => v.variant_key === "treatment")!;
    expect(top3Treatment.value).toBeCloseTo(0.3, 6);
    expect(top3Treatment.lift).toBeCloseTo(0.15, 6);
    expect(top3Treatment.relative_lift).toBeCloseTo(1, 6);
    expect(top3Treatment.significance).toBe("significant_positive");
    expect(top3Treatment.p_value).toBeLessThan(0.05);

    const aov = report!.metrics.find((metric) => metric.metric_key === "aov")!;
    expect(aov.role).toBe("secondary");
    expect(aov.variants.find((v) => v.variant_key === "control")?.value).toBeCloseTo(100, 6);
    expect(aov.variants.find((v) => v.variant_key === "treatment")?.value).toBeCloseTo(150, 6);

    const cart = report!.metrics.find((metric) => metric.metric_key === "add_to_cart_rate")!;
    expect(cart.variants.find((v) => v.variant_key === "control")?.value).toBeCloseTo(0.05, 6);
    expect(cart.variants.find((v) => v.variant_key === "treatment")?.value).toBeCloseTo(0.1, 6);

    expect(report!.suggested_conclusion.type).toBe("rollout");
    expect(report!.suggested_conclusion.variant_key).toBe("treatment");
  });

  it("resolves the AI Answer anti-siphoning conflict without a pure-search CTR hard guardrail", async () => {
    await setSearchAiAnswer(db, TENANT_ID, projectId);
    const experiment = await createExperiment(db, {
      tenantId: TENANT_ID,
      projectId,
      layerId,
      name: "AI Answer conflict resolution",
      status: "running",
      experimentProfile: "ai_answer",
      primaryMetricId: "session_resolution_rate",
      secondaryMetricIds: ["gmv_per_search", "ai_p95_ttft_ms", "ai_avg_cost_usd"],
      guardrailConfigs: [
        {
          metric_key: "anti_siphoning_health",
          operator: "anti_siphoning",
          threshold: null,
          severity: "critical",
          min_sample_per_arm: 100,
        },
      ],
      variants: [
        {
          variantKey: "control",
          weight: 50,
          isControl: true,
          algorithmParams: { ai_answer_version: "aap-v1" },
        },
        {
          variantKey: "treatment",
          weight: 50,
          algorithmParams: { ai_answer_version: "aap-v2" },
        },
      ],
    });
    expect(experiment.guardrail_configs[0]?.operator).toBe("anti_siphoning");

    const N = 200;
    for (let i = 0; i < N; i += 1) {
      const occurredAt = new Date(
        Date.parse("2026-12-20T10:00:00.000Z") + i * 1000,
      ).toISOString();
      for (const variantKey of ["control", "treatment"]) {
        const sessionId = `${variantKey}_sess_${i}`;
        const unitId = `${variantKey}_usr_${i}`;
        await insertTelEvent(db, {
          projectId,
          experimentId: experiment.id,
          variantKey,
          eventName: "search",
          unitId,
          sessionId,
          occurredAt,
          resultCount: 10,
          ...(i < 20 ? { props: { rewritten: true } } : {}),
        });
        const solvedThreshold = variantKey === "control" ? 40 : 100;
        await insertTelEvent(db, {
          projectId,
          experimentId: experiment.id,
          variantKey,
          eventName: "ai_answer_impression",
          unitId,
          sessionId,
          occurredAt,
          dwellMs: i < solvedThreshold ? 9000 : 1000,
          latencyMs: variantKey === "control" ? 500 : 320,
          props: { ttft_ms: variantKey === "control" ? 500 : 320, cost_usd: variantKey === "control" ? 0.012 : 0.009 },
        });
        // SERP CTR: control 10%, treatment 8% (lower zero-click CTR).
        if (i < (variantKey === "control" ? 20 : 16)) {
          await insertTelEvent(db, {
            projectId,
            experimentId: experiment.id,
            variantKey,
            eventName: "click",
            unitId,
            sessionId,
            occurredAt,
          });
        }
        // Overall CVR/GMV significantly higher on treatment.
        if (i < (variantKey === "control" ? 10 : 40)) {
          await insertTelEvent(db, {
            projectId,
            experimentId: experiment.id,
            variantKey,
            eventName: "conversion",
            unitId,
            sessionId,
            occurredAt,
            value: 100,
          });
        }
      }
    }

    const report = await computeExperimentReport(db, TENANT_ID, experiment.id);
    expect(report).not.toBeNull();
    expect(report!.experiment_profile).toBe("ai_answer");
    expect(report!.primary_metric_id).toBe("session_resolution_rate");
    expect(report!.guardrail_configs).toHaveLength(1);
    expect(report!.guardrail_configs[0]!.metric_key).toBe("anti_siphoning_health");

    const aiReport = report!.ai_answer_report;
    expect(aiReport).toBeDefined();
    expect(aiReport!.anti_siphoning.verdict).toBe("net_positive_zero_click");
    expect(aiReport!.anti_siphoning.serp_ctr_delta).toBeLessThan(0);
    expect(aiReport!.anti_siphoning.overall_cvr_delta).toBeGreaterThan(0);

    const antiSiphoning = report!.guardrail_results.find(
      (result) => result.metric_key === "anti_siphoning_health",
    )!;
    expect(antiSiphoning.breached).toBe(false);
    expect(antiSiphoning.severity).toBe("critical");
    expect(antiSiphoning.insufficient_sample).toBe(false);
    expect(report!.guardrails.breached).toBe(false);
    expect(report!.suggested_conclusion.type).toBe("rollout");
    expect(report!.suggested_conclusion.variant_key).toBe("treatment");

    const primaryResult = report!.metrics.find(
      (metric) => metric.metric_key === "session_resolution_rate",
    )!;
    expect(primaryResult.role).toBe("primary");
    expect(primaryResult.stat_type).toBe("proportion");
    expect(primaryResult.variants.find((v) => v.variant_key === "control")?.value).toBeCloseTo(
      0.2,
      6,
    );
    expect(primaryResult.variants.find((v) => v.variant_key === "treatment")?.value).toBeCloseTo(
      0.5,
      6,
    );
    expect(
      primaryResult.variants.find((v) => v.variant_key === "treatment")?.significance,
    ).toBe("significant_positive");

    const aiStateSlices = report!.diagnostic_slices.ai_answer_state;
    expect(aiStateSlices).toBeDefined();
    expect(aiStateSlices!.some((row) => row.slice === "triggered")).toBe(true);
    expect(report!.diagnostic_slices.qu_state).toBeDefined();
    expect(report!.diagnostic_slices.query_bucket).toBeDefined();

    const aiCost = report!.metrics.find((metric) => metric.metric_key === "ai_avg_cost_usd")!;
    expect(aiCost.variants.find((v) => v.variant_key === "control")?.value).toBeCloseTo(0.012, 6);
    expect(aiCost.variants.find((v) => v.variant_key === "treatment")?.value).toBeCloseTo(0.009, 6);

    const gmvMetric = report!.metrics.find((metric) => metric.metric_key === "gmv_per_search")!;
    expect(gmvMetric.variants.find((v) => v.variant_key === "control")?.value).toBeCloseTo(5, 6);
    expect(gmvMetric.variants.find((v) => v.variant_key === "treatment")?.value).toBeCloseTo(20, 6);
  });

  it("gates structured guardrails and auto-pause behind min_sample_per_arm", async () => {
    const experiment = await createExperiment(db, {
      tenantId: TENANT_ID,
      projectId,
      layerId,
      name: "Min sample guardrail",
      status: "running",
      guardrailAutoPause: true,
      guardrailConfigs: [
        {
          metric_key: "zero_result_rate",
          operator: "max",
          threshold: 0.05,
          severity: "critical",
          min_sample_per_arm: 50,
        },
        {
          metric_key: "error_rate",
          operator: "max",
          threshold: 0.01,
          severity: "critical",
          min_sample_per_arm: 50,
        },
      ],
      variants: [
        { variantKey: "control", weight: 50, isControl: true },
        { variantKey: "treatment", weight: 50 },
      ],
    });

    const lowSampleEvents: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 10; i += 1) {
      lowSampleEvents.push({
        event: "exposure",
        experiment_id: experiment.id,
        variant_key: "control",
        unit_id: `c_${i}`,
      });
      lowSampleEvents.push({
        event: "exposure",
        experiment_id: experiment.id,
        variant_key: "treatment",
        unit_id: `t_${i}`,
      });
    }
    for (let i = 0; i < 5; i += 1) {
      lowSampleEvents.push({
        event: "zero_result",
        experiment_id: experiment.id,
        variant_key: "treatment",
        unit_id: `tz_${i}`,
        result_count: 0,
      });
      lowSampleEvents.push({
        event: "error",
        experiment_id: experiment.id,
        variant_key: "treatment",
        unit_id: `te_${i}`,
      });
    }
    const lowIngest = await ingestEvents(db, {}, TENANT_ID, { events: lowSampleEvents });
    expect(lowIngest.alerts).toHaveLength(0);
    expect(lowIngest.auto_paused_experiments).toEqual([]);
    const lowReport = await computeExperimentReport(db, TENANT_ID, experiment.id);
    expect(lowReport!.guardrail_results.every((result) => result.breached === false)).toBe(true);
    expect(
      lowReport!.guardrail_results.find((result) => result.metric_key === "zero_result_rate")
        ?.insufficient_sample,
    ).toBe(true);
    expect(lowReport!.suggested_conclusion.type).not.toBe("rollback");
    const midExperiment = (await db.get<{ status: string }>(
      "SELECT status FROM exp_experiments WHERE id = ?",
      [experiment.id],
    ))!;
    expect(midExperiment.status).toBe("running");

    // Cross the 50-per-arm threshold; the same breach rates now trigger alerts + auto pause.
    const highSampleEvents: Array<Record<string, unknown>> = [];
    for (let i = 10; i < 55; i += 1) {
      highSampleEvents.push({
        event: "exposure",
        experiment_id: experiment.id,
        variant_key: "control",
        unit_id: `c_${i}`,
      });
      highSampleEvents.push({
        event: "exposure",
        experiment_id: experiment.id,
        variant_key: "treatment",
        unit_id: `t_${i}`,
      });
    }
    const highIngest = await ingestEvents(db, {}, TENANT_ID, { events: highSampleEvents });
    expect(highIngest.auto_paused_experiments).toEqual([experiment.id]);
    expect(highIngest.alerts.map((alert) => alert.alert_type).sort()).toEqual([
      "error_rate_guardrail",
      "zero_result_guardrail",
    ]);
    expect(highIngest.alerts.every((alert) => alert.severity === "critical")).toBe(true);
    const paused = await db.get<{ status: string }>(
      "SELECT status FROM exp_experiments WHERE id = ?",
      [experiment.id],
    );
    expect(paused?.status).toBe("paused");
  });

  it("drives conclusion from primary_metric_id instead of CTR fallback", async () => {
    const experiment = await createExperiment(db, {
      tenantId: TENANT_ID,
      projectId,
      layerId,
      name: "Primary metric driven",
      status: "running",
      primaryMetricId: "conversion_rate",
      secondaryMetricIds: ["ctr"],
      variants: [
        { variantKey: "control", weight: 50, isControl: true },
        { variantKey: "treatment", weight: 50 },
      ],
    });
    const events: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 100; i += 1) {
      events.push({
        event: "exposure",
        experiment_id: experiment.id,
        variant_key: "control",
        unit_id: `c_${i}`,
      });
      events.push({
        event: "exposure",
        experiment_id: experiment.id,
        variant_key: "treatment",
        unit_id: `t_${i}`,
      });
    }
    for (let i = 0; i < 30; i += 1) {
      events.push({
        event: "click",
        experiment_id: experiment.id,
        variant_key: "treatment",
        unit_id: `t_${i}`,
        trace_id: `tt_${i}`,
        rank: 1,
        item_id: "sku_1",
      });
    }
    for (let i = 0; i < 10; i += 1) {
      events.push({
        event: "click",
        experiment_id: experiment.id,
        variant_key: "control",
        unit_id: `c_${i}`,
        trace_id: `ct_${i}`,
        rank: 1,
        item_id: "sku_1",
      });
    }
    for (let i = 0; i < 2; i += 1) {
      events.push({
        event: "conversion",
        experiment_id: experiment.id,
        variant_key: "control",
        unit_id: `c_${i}`,
        trace_id: `ct_${i}`,
        rank: 1,
        item_id: "sku_1",
      });
    }
    for (let i = 0; i < 3; i += 1) {
      events.push({
        event: "conversion",
        experiment_id: experiment.id,
        variant_key: "treatment",
        unit_id: `t_${i}`,
        trace_id: `tt_${i}`,
        rank: 1,
        item_id: "sku_1",
      });
    }
    const ingested = await ingestEvents(db, {}, TENANT_ID, { events });
    expect(ingested.invalid).toBe(0);
    const report = await computeExperimentReport(db, TENANT_ID, experiment.id);
    expect(report!.primary_metric_id).toBe("conversion_rate");
    const ctrResult = report!.metrics.find((metric) => metric.metric_key === "ctr")!;
    expect(
      ctrResult.variants.find((variant) => variant.variant_key === "treatment")?.significance,
    ).toBe("significant_positive");
    const cvrResult = report!.metrics.find(
      (metric) => metric.metric_key === "conversion_rate",
    )!;
    expect(
      cvrResult.variants.find((variant) => variant.variant_key === "treatment")?.significance,
    ).toBe("not_significant");
    expect(report!.suggested_conclusion.type).toBe("extend");
  });

  it("dually writes exp API events to tel_events with source exp_api and prefers tel_events in reports", async () => {
    const experiment = await createExperiment(db, {
      tenantId: TENANT_ID,
      projectId,
      layerId,
      name: "Unified spine",
      status: "running",
      variants: [
        { variantKey: "control", weight: 50, isControl: true },
        { variantKey: "treatment", weight: 50 },
      ],
    });
    const events: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 25; i += 1) {
      events.push({
        event: "exposure",
        experiment_id: experiment.id,
        variant_key: "control",
        unit_id: `c_${i}`,
        rewritten: i < 5,
        query_bucket: "head",
      });
      events.push({
        event: "exposure",
        experiment_id: experiment.id,
        variant_key: "treatment",
        unit_id: `t_${i}`,
        rewritten: i < 10,
        query_bucket: "head",
      });
    }
    for (let i = 0; i < 5; i += 1) {
      events.push({
        event: "click",
        experiment_id: experiment.id,
        variant_key: "control",
        unit_id: `c_${i}`,
        trace_id: `ct_${i}`,
        rank: 1,
        item_id: "sku_1",
      });
    }
    for (let i = 0; i < 10; i += 1) {
      events.push({
        event: "click",
        experiment_id: experiment.id,
        variant_key: "treatment",
        unit_id: `t_${i}`,
        trace_id: `tt_${i}`,
        rank: 1,
        item_id: "sku_1",
      });
    }
    const eventsWithIds = events.map((event, index) => ({
      ...event,
      event_id: `evt_unified_${index}`,
    }));
    const ingested = await ingestEvents(db, {}, TENANT_ID, { events: eventsWithIds });
    expect(ingested.accepted).toBe(events.length);
    const telRows = await db.all<{
      event_name: string;
      source: string;
      props_json: string;
      experiment_id: string;
    }>("SELECT event_name, source, props_json, experiment_id FROM tel_events WHERE experiment_id = ?", [
      experiment.id,
    ]);
    expect(telRows).toHaveLength(events.length);
    expect(telRows.every((row) => row.source === "exp_api")).toBe(true);
    expect(telRows.filter((row) => row.event_name === "search")).toHaveLength(50);
    const searchRow = telRows.find((row) => row.event_name === "search")!;
    expect(JSON.parse(searchRow.props_json)).toMatchObject({ query_bucket: "head" });

    // Duplicate event_id re-delivery is deduped.
    const duplicate = await ingestEvents(db, {}, TENANT_ID, {
      events: eventsWithIds.slice(0, 2),
    });
    expect(duplicate.accepted).toBe(0);
    expect(duplicate.duplicates).toBe(2);

    // Even after deleting exp_events, the report reads tel_events.
    await db.run("DELETE FROM exp_events WHERE experiment_id = ?", [experiment.id]);
    const report = await computeExperimentReport(db, TENANT_ID, experiment.id);
    expect(report!.variants.find((v) => v.variant_key === "control")?.rewrite_rate).toBeCloseTo(0.2, 6);
    expect(report!.summary.exposures).toBe(50);
    expect(
      report!.segment_breakdown.find(
        (row) => row.variant_key === "treatment" && row.query_bucket === "head",
      )?.exposures,
    ).toBe(25);
  });
});
