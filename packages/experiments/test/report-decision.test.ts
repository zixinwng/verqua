import { beforeEach, describe, expect, it } from "vitest";
import type { PlatformDatabase } from "@verqua/platform";
import {
  computeExperimentReport,
  createExperiment,
  createLayer,
  ingestEvents,
} from "../src/index.js";
import {
  createExperimentTestDb,
  seedExperimentTenant,
  TENANT_ID,
} from "./helpers.js";

async function createRunningExperiment(
  db: PlatformDatabase,
  variants: Array<{ variantKey: string; weight: number; isControl?: boolean }>,
  name = "Decision report",
) {
  const layer = await createLayer(db, {
    tenantId: TENANT_ID,
    name: `${name} layer`,
  });
  return createExperiment(db, {
    tenantId: TENANT_ID,
    layerId: layer.id,
    name,
    status: "running",
    variants,
  });
}

function exposure(
  experimentId: string,
  variantKey: string,
  index: number,
  occurredAt?: string,
) {
  return {
    event: "exposure",
    experiment_id: experimentId,
    variant_key: variantKey,
    unit_id: `${variantKey}_u_${index}`,
    ...(occurredAt ? { occurred_at: occurredAt } : {}),
  };
}

function click(
  experimentId: string,
  variantKey: string,
  index: number,
  occurredAt?: string,
) {
  return {
    event: "click",
    experiment_id: experimentId,
    variant_key: variantKey,
    unit_id: `${variantKey}_u_${index}`,
    trace_id: `${variantKey}_trace_${index}`,
    rank: 1,
    item_id: "sku_1",
    ...(occurredAt ? { occurred_at: occurredAt } : {}),
  };
}

function conversion(
  experimentId: string,
  variantKey: string,
  index: number,
) {
  return {
    event: "conversion",
    experiment_id: experimentId,
    variant_key: variantKey,
    unit_id: `${variantKey}_u_${index}`,
    trace_id: `${variantKey}_c_trace_${index}`,
    rank: 1,
    item_id: "sku_1",
  };
}

describe("experiment decision report metrics", () => {
  let db: PlatformDatabase;

  beforeEach(async () => {
    db = await createExperimentTestDb();
    await seedExperimentTenant(db);
  });

  it("classifies significant positive, significant negative, not significant and insufficient samples", async () => {
    const experiment = await createRunningExperiment(db, [
      { variantKey: "control", weight: 34, isControl: true },
      { variantKey: "treatment", weight: 33 },
      { variantKey: "flat", weight: 33 },
    ]);
    const events: Array<Record<string, unknown>> = [];
    for (let index = 0; index < 100; index += 1) {
      events.push(exposure(experiment.id, "control", index));
      events.push(exposure(experiment.id, "treatment", index));
      events.push(exposure(experiment.id, "flat", index));
    }
    // CTR: control 10/100, treatment 30/100 (significant up), flat 10/100.
    // CVR: control 20/100, treatment 2/100 (significant down), flat 20/100.
    for (let index = 0; index < 30; index += 1) {
      events.push(click(experiment.id, "treatment", index));
    }
    for (let index = 0; index < 10; index += 1) {
      events.push(click(experiment.id, "control", index));
      events.push(click(experiment.id, "flat", index));
    }
    for (let index = 0; index < 20; index += 1) {
      events.push(conversion(experiment.id, "control", index));
      events.push(conversion(experiment.id, "flat", index));
    }
    for (let index = 0; index < 2; index += 1) {
      events.push(conversion(experiment.id, "treatment", index));
    }
    const ingested = await ingestEvents(db, {}, TENANT_ID, { events });
    expect(ingested.invalid).toBe(0);

    const report = await computeExperimentReport(db, TENANT_ID, experiment.id);
    expect(report).not.toBeNull();

    const ctrControl = report!.ctr.variants.find((entry) => entry.variant_key === "control")!;
    expect(ctrControl.significance).toBe("control");
    expect(ctrControl.relative_lift).toBe(0);

    const ctrTreatment = report!.ctr.variants.find((entry) => entry.variant_key === "treatment")!;
    expect(ctrTreatment.relative_lift).toBeCloseTo(2, 5);
    expect(ctrTreatment.p_value).toBeLessThan(0.05);
    expect(ctrTreatment.significant).toBe(true);
    expect(ctrTreatment.significance).toBe("significant_positive");

    const ctrFlat = report!.ctr.variants.find((entry) => entry.variant_key === "flat")!;
    expect(ctrFlat.direction).toBe("flat");
    expect(ctrFlat.significance).toBe("not_significant");

    const cvrTreatment = report!.conversion_rate.variants.find(
      (entry) => entry.variant_key === "treatment",
    )!;
    expect(cvrTreatment.relative_lift).toBeCloseTo(-0.9, 5);
    expect(cvrTreatment.p_value).toBeLessThan(0.05);
    expect(cvrTreatment.significant).toBe(true);
    expect(cvrTreatment.significance).toBe("significant_negative");

    const small = await createRunningExperiment(
      db,
      [
        { variantKey: "control", weight: 50, isControl: true },
        { variantKey: "treatment", weight: 50 },
      ],
      "Small sample",
    );
    const smallEvents: Array<Record<string, unknown>> = [];
    for (let index = 0; index < 10; index += 1) {
      smallEvents.push(exposure(small.id, "control", index));
    }
    for (let index = 0; index < 3; index += 1) {
      smallEvents.push(exposure(small.id, "treatment", index));
    }
    smallEvents.push(click(small.id, "control", 0), click(small.id, "treatment", 0));
    const smallIngest = await ingestEvents(db, {}, TENANT_ID, { events: smallEvents });
    expect(smallIngest.invalid).toBe(0);
    const smallReport = await computeExperimentReport(db, TENANT_ID, small.id);
    const smallTreatment = smallReport!.ctr.variants.find(
      (entry) => entry.variant_key === "treatment",
    )!;
    expect(smallTreatment.significance).toBe("insufficient_sample");
    expect(smallTreatment.z).toBeNull();
    expect(smallTreatment.p_value).toBeNull();
    expect(smallTreatment.significant).toBe(false);
  });

  it("aggregates daily_series by UTC day for all variants and excludes policy-blocked zero results", async () => {
    const experiment = await createRunningExperiment(db, [
      { variantKey: "control", weight: 50, isControl: true },
      { variantKey: "treatment", weight: 50 },
    ]);
    const day1 = "2026-12-15T10:00:00.000Z";
    const day2 = "2026-12-16T23:30:00.000Z";
    const day3 = "2026-12-17T00:05:00.000Z";
    const events: Array<Record<string, unknown>> = [
      exposure(experiment.id, "control", 1, day1),
      exposure(experiment.id, "control", 2, day1),
      click(experiment.id, "control", 1, day1),
      {
        event: "zero_result",
        experiment_id: experiment.id,
        variant_key: "control",
        unit_id: "z_control_1",
        result_count: 0,
        occurred_at: day1,
      },
      {
        event: "zero_result",
        experiment_id: experiment.id,
        variant_key: "control",
        unit_id: "z_control_blocked",
        result_count: 0,
        policy_blocked: true,
        occurred_at: day1,
      },
      exposure(experiment.id, "treatment", 1, day1),
      exposure(experiment.id, "control", 3, day2),
      click(experiment.id, "control", 2, day2),
      exposure(experiment.id, "treatment", 2, day2),
      exposure(experiment.id, "treatment", 3, day2),
      click(experiment.id, "treatment", 1, day2),
      click(experiment.id, "treatment", 2, day2),
      {
        event: "zero_result",
        experiment_id: experiment.id,
        variant_key: "treatment",
        unit_id: "z_treatment_1",
        result_count: 0,
        occurred_at: day2,
      },
      exposure(experiment.id, "control", 4, day3),
    ];
    const ingested = await ingestEvents(db, {}, TENANT_ID, { events });
    expect(ingested.invalid).toBe(0);

    const report = await computeExperimentReport(db, TENANT_ID, experiment.id);
    expect(report).not.toBeNull();
    expect(report!.daily_series.map((point) => point.date)).toEqual([
      "2026-12-15",
      "2026-12-16",
      "2026-12-17",
    ]);

    const first = report!.daily_series[0]!;
    expect(first.variants.map((entry) => entry.variant_key)).toEqual(["control", "treatment"]);
    expect(first.variants[0]).toMatchObject({
      variant_key: "control",
      is_control: true,
      exposures: 2,
      clicks: 1,
      conversions: 0,
      zero_results: 1,
      ctr: 0.5,
      cvr: 0,
      zero_result_rate: 0.5,
    });
    expect(first.variants[1]).toMatchObject({
      variant_key: "treatment",
      is_control: false,
      exposures: 1,
      clicks: 0,
      zero_results: 0,
      ctr: 0,
      zero_result_rate: 0,
    });

    const second = report!.daily_series[1]!;
    expect(second.variants[0]).toMatchObject({
      variant_key: "control",
      exposures: 1,
      clicks: 1,
      conversions: 0,
      zero_results: 0,
      ctr: 1,
      zero_result_rate: 0,
    });
    expect(second.variants[1]).toMatchObject({
      variant_key: "treatment",
      exposures: 2,
      clicks: 2,
      zero_results: 1,
      ctr: 1,
      zero_result_rate: 0.5,
    });

    const third = report!.daily_series[2]!;
    expect(third.variants[0]).toMatchObject({
      variant_key: "control",
      exposures: 1,
      clicks: 0,
      ctr: 0,
    });
    expect(third.variants[1]).toMatchObject({
      variant_key: "treatment",
      exposures: 0,
      clicks: 0,
      conversions: 0,
      zero_results: 0,
      ctr: 0,
      cvr: 0,
      zero_result_rate: 0,
    });
  });
});
