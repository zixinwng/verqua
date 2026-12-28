import { beforeEach, describe, expect, it } from "vitest";
import type { PlatformDatabase } from "@verqua/platform";
import {
  computeExperimentReport,
  createExperiment,
  createLayer,
  ingestEvents,
  zTestTwoProps,
} from "../src/index.js";
import { applyTelemetryMigrations } from "../../telemetry/src/db/migrations.js";
import { createExperimentTestDb, seedExperimentTenant, TENANT_ID } from "./helpers.js";

async function setupExperiment(db: PlatformDatabase) {
  const layer = await createLayer(db, {
    tenantId: TENANT_ID,
    name: "telemetry-layer",
  });
  const experiment = await createExperiment(db, {
    tenantId: TENANT_ID,
    layerId: layer.id,
    name: "Telemetry experiment",
    status: "running",
    guardrailZeroResultMax: 0.05,
    variants: [
      {
        variantKey: "control",
        weight: 50,
        isControl: true,
        rulesetVersion: "rp-control-v1",
      },
      {
        variantKey: "treatment",
        weight: 50,
        rulesetVersion: "rp-main-v2",
      },
    ],
  });
  return { layer, experiment };
}

describe("experiment telemetry and guardrails", () => {
  let db: PlatformDatabase;

  beforeEach(async () => {
    db = await createExperimentTestDb();
    await seedExperimentTenant(db);
  });

  it("runs two-proportion significance tests", () => {
    const result = zTestTwoProps(0.1, 100, 0.25, 100);
    expect(result.z).toBeGreaterThan(2.5);
    expect(result.p).toBeLessThan(0.05);
    const same = zTestTwoProps(0.2, 100, 0.2, 100);
    expect(same.p).toBe(1);
  });

  it("ingests standard telemetry events and computes CTR/conversion significance", async () => {
    const { experiment } = await setupExperiment(db);
    const events: Array<Record<string, unknown>> = [];
    for (let index = 0; index < 20; index += 1) {
      events.push({
        event: "exposure",
        experiment_id: experiment.id,
        variant_key: "control",
        unit_id: `u_control_${index}`,
        trace_id: `trace_c_${index}`,
        query_hash: "a".repeat(64),
        result_count: 10,
      });
      events.push({
        event_name: "exposure",
        experiment_id: experiment.id,
        variant_id: "treatment",
        unit_id: `u_treatment_${index}`,
        ts: Date.parse("2026-12-15T01:00:00.000Z"),
      });
    }
    for (let index = 0; index < 2; index += 1) {
      events.push({
        event: "click",
        experiment_id: experiment.id,
        variant_key: "control",
        unit_id: `u_control_${index}`,
        trace_id: `trace_c_${index}`,
        rank: 1,
        item_id: "sku_1",
      });
      events.push({
        event: "conversion",
        experiment_id: experiment.id,
        variant_key: "control",
        unit_id: `u_control_${index}`,
        trace_id: `trace_c_${index}`,
        rank: 1,
        item_id: "sku_1",
      });
    }
    for (let index = 0; index < 10; index += 1) {
      events.push({
        event: "click",
        experiment_id: experiment.id,
        variant_key: "treatment",
        unit_id: `u_treatment_${index}`,
        trace_id: `trace_t_${index}`,
        rank: 1,
        item_id: "sku_1",
      });
      events.push({
        event: "conversion",
        experiment_id: experiment.id,
        variant_key: "treatment",
        unit_id: `u_treatment_${index}`,
        trace_id: `trace_t_${index}`,
        rank: 1,
        item_id: "sku_1",
      });
    }
    events.push({
      event: "exposure",
      experiment_id: "unknown_exp",
      variant_key: "control",
      unit_id: "u_bad",
    });

    const ingested = await ingestEvents(db, {}, TENANT_ID, { events });
    expect(ingested.accepted).toBe(64);
    expect(ingested.invalid).toBe(1);
    expect(ingested.invalid_samples[0]).toMatchObject({
      index: 64,
      reason: "unknown_experiment",
    });

    const report = await computeExperimentReport(db, TENANT_ID, experiment.id);
    const ctrTreatment = report.ctr.variants.find(
      (variant) => variant.variant_key === "treatment",
    )!;
    expect(ctrTreatment.is_control).toBe(false);
    expect(ctrTreatment.rate).toBeCloseTo(0.5, 5);
    expect(ctrTreatment.significant).toBe(true);
    expect(ctrTreatment.p_value).toBeLessThan(0.05);

    const cvrTreatment = report.conversion_rate.variants.find(
      (variant) => variant.variant_key === "treatment",
    )!;
    expect(cvrTreatment.rate).toBeCloseTo(0.5, 5);
    expect(cvrTreatment.significant).toBe(true);
    expect(report.suggested_conclusion.type).toBe("rollout");
    expect(report.suggested_conclusion.variant_key).toBe("treatment");
  });

  it("triggers the zero-result guardrail, writes exp_alerts and suggests rollback", async () => {
    const { experiment } = await setupExperiment(db);
    const events: Array<Record<string, unknown>> = [];
    for (let index = 0; index < 20; index += 1) {
      events.push({
        event: "exposure",
        experiment_id: experiment.id,
        variant_key: "control",
        unit_id: `c_${index}`,
      });
      events.push({
        event: "exposure",
        experiment_id: experiment.id,
        variant_key: "treatment",
        unit_id: `t_${index}`,
      });
    }
    for (let index = 0; index < 5; index += 1) {
      events.push({
        event: "zero_result",
        experiment_id: experiment.id,
        variant_key: "treatment",
        unit_id: `t_${index}`,
        query_hash: "b".repeat(64),
        result_count: 0,
      });
    }
    const ingested = await ingestEvents(db, {}, TENANT_ID, { events });
    expect(ingested.accepted).toBe(45);
    expect(ingested.alerts).toHaveLength(1);
    expect(ingested.alerts[0]).toMatchObject({
      experiment_id: experiment.id,
      alert_type: "zero_result_guardrail",
      variant_key: "treatment",
      suggested_conclusion: "rollback",
      status: "open",
    });

    const rows = await db.all<{
      alert_type: string;
      suggested_conclusion: string;
      variant_key: string;
      details: string;
    }>("SELECT alert_type, suggested_conclusion, variant_key, details FROM exp_alerts");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      alert_type: "zero_result_guardrail",
      suggested_conclusion: "rollback",
      variant_key: "treatment",
    });
    expect(JSON.parse(rows[0]!.details)).toMatchObject({ threshold: 0.05 });

    const report = await computeExperimentReport(db, TENANT_ID, experiment.id);
    expect(report.guardrail_zero_result).toMatchObject({
      threshold: 0.05,
      breached: true,
    });
    expect(report.guardrail_zero_result!.breaching_variants).toEqual(["treatment"]);
    expect(report.suggested_conclusion).toMatchObject({
      type: "rollback",
      variant_key: "treatment",
    });
    expect(report.alerts).toHaveLength(1);
  });

  it("persists ruleset_version from the top-level field or event props", async () => {
    const { experiment } = await setupExperiment(db);
    await ingestEvents(db, {}, TENANT_ID, {
      events: [
        {
          event: "exposure",
          experiment_id: experiment.id,
          variant_key: "control",
          unit_id: "u_top",
          ruleset_version: "rp-main-v12",
        },
        {
          event: "exposure",
          experiment_id: experiment.id,
          variant_key: "treatment",
          unit_id: "u_props",
          props: { ruleset_version: "rp-main-v13" },
        },
      ],
    });
    const rows = await db.all<{ unit_id: string; ruleset_version: string | null }>(
      "SELECT unit_id, ruleset_version FROM exp_events ORDER BY unit_id ASC",
    );
    expect(rows).toEqual([
      { unit_id: "u_props", ruleset_version: "rp-main-v13" },
      { unit_id: "u_top", ruleset_version: "rp-main-v12" },
    ]);
  });

  it("handles duplicate event ids without double counting", async () => {
    const { experiment } = await setupExperiment(db);
    const payload = {
      events: [
        {
          event: "exposure",
          event_id: "evt_dup_1",
          experiment_id: experiment.id,
          variant_key: "control",
          unit_id: "u1",
        },
        {
          event: "exposure",
          event_id: "evt_dup_1",
          experiment_id: experiment.id,
          variant_key: "control",
          unit_id: "u1",
        },
      ],
    };
    const result = await ingestEvents(db, {}, TENANT_ID, payload);
    expect(result.accepted).toBe(1);
    expect(result.duplicates).toBe(1);
    const count = await db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM exp_events WHERE experiment_id = ?",
      [experiment.id],
    );
    expect(count!.n).toBe(1);
  });

  it("invokes onTelemetryMirrored once per newly mirrored event (dedupe-safe)", async () => {
    await applyTelemetryMigrations(db);
    const { experiment } = await setupExperiment(db);
    const mirrored: Array<{ event: { event_name: string; unit_id: string } }> = [];
    const onTelemetryMirrored = async (payload: { event: { event_name: string; unit_id: string } }) => {
      mirrored.push(payload);
    };
    const payload = {
      events: [
        {
          event: "click",
          event_id: "exp-click-1",
          experiment_id: experiment.id,
          variant_key: "control",
          unit_id: "user_mirror_1",
          trace_id: "tr_m1",
          rank: 1,
          item_id: "sku_m1",
          props: { brand: "Asics" },
        },
      ],
    };
    await ingestEvents(db, { onTelemetryMirrored }, TENANT_ID, payload);
    await ingestEvents(db, { onTelemetryMirrored }, TENANT_ID, payload);
    expect(mirrored.length).toBe(1);
    expect(mirrored[0]?.event.unit_id).toBe("user_mirror_1");
    expect(mirrored[0]?.event.event_name).toBe("click");
  });

});
