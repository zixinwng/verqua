import { beforeEach, describe, expect, it } from "vitest";
import { queryHash } from "@verqua/shared";
import { bucketFor } from "@verqua/runtime";
import type { PlatformDatabase } from "@verqua/platform";
import {
  compileAssignmentConfig,
  createExperiment,
  createLayer,
  resolveAssignment,
} from "../src/index.js";
import { createExperimentTestDb, seedExperimentTenant, TENANT_ID } from "./helpers.js";

function findUnitForBucket(
  layerId: string,
  salt: string,
  predicate: (bucket: number) => boolean,
  prefix = "user",
): string {
  for (let index = 0; index < 20_000; index += 1) {
    const id = `${prefix}_${index}`;
    if (predicate(bucketFor(id, layerId, salt))) return id;
  }
  throw new Error("no unit found for bucket");
}

describe("experiment assignment config and bucketing", () => {
  let db: PlatformDatabase;

  beforeEach(async () => {
    db = await createExperimentTestDb();
    await seedExperimentTenant(db);
  });

  it("compiles local_resolve config and assigns variants with runtime bucketing", async () => {
    const layer = await createLayer(db, {
      tenantId: TENANT_ID,
      name: "search-layer",
    });
    const experiment = await createExperiment(db, {
      tenantId: TENANT_ID,
      layerId: layer.id,
      name: "Ranking v2",
      status: "running",
      guardrailZeroResultMax: 0.05,
      variants: [
        {
          variantKey: "control",
          name: "Control",
          weight: 50,
          isControl: true,
          rulesetVersion: "rp-control-v1",
          payload: { ranking: "baseline" },
        },
        {
          variantKey: "treatment",
          name: "Treatment",
          weight: 50,
          isControl: false,
          rulesetVersion: "rp-main-v2",
          payload: { ranking: "personalized" },
        },
      ],
    });
    expect(experiment.id).toBeTruthy();
    expect(experiment.variants.map((variant) => variant.variant_key)).toEqual([
      "control",
      "treatment",
    ]);

    const localConfig = await compileAssignmentConfig(db, TENANT_ID, layer.id, {
      localResolve: true,
    });
    expect(localConfig).not.toBeNull();
    expect(localConfig!.salt).toBe(layer.salt);
    expect(localConfig!.experiments).toHaveLength(1);
    const compiled = localConfig!.experiments[0]!;
    expect(compiled).toMatchObject({
      experiment_id: experiment.id,
      layer_id: layer.id,
      assignment_unit: "user",
      requires_server_resolve: false,
    });
    expect(compiled.variants[1]).toMatchObject({
      variant_key: "treatment",
      ruleset_version: "rp-main-v2",
      payload: { ranking: "personalized" },
    });

    const legacyConfig = await compileAssignmentConfig(db, TENANT_ID, layer.id, {
      localResolve: false,
    });
    expect(legacyConfig!.experiments[0]!.requires_server_resolve).toBe(true);

    const treatmentUnit = findUnitForBucket(
      layer.id,
      layer.salt,
      (bucket) => bucket >= 5000,
    );
    const treatment = resolveAssignment(localConfig!, {
      userId: treatmentUnit,
      query: "iPhone 16 Pro",
      traceId: "trace_1",
    });
    expect(treatment).toMatchObject({
      experiment_id: experiment.id,
      variant_key: "treatment",
      ruleset_version: "rp-main-v2",
      unit_id: treatmentUnit,
      bucket: bucketFor(treatmentUnit, layer.id, layer.salt),
    });

    const controlUnit = findUnitForBucket(
      layer.id,
      layer.salt,
      (bucket) => bucket < 5000,
    );
    const control = resolveAssignment(localConfig!, {
      userId: controlUnit,
      query: "iPhone 16 Pro",
      traceId: "trace_2",
    });
    expect(control).toMatchObject({
      variant_key: "control",
      ruleset_version: "rp-control-v1",
    });
  });

  it("evaluates query_match targeting and query-level assignment units", async () => {
    const layer = await createLayer(db, {
      tenantId: TENANT_ID,
      name: "query-layer",
    });
    const experiment = await createExperiment(db, {
      tenantId: TENANT_ID,
      layerId: layer.id,
      name: "Query targeting",
      status: "running",
      assignmentUnit: "query",
      targeting: {
        query_match: {
          mode: "contains",
          patterns: ["iphone"],
        },
      },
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
          rulesetVersion: "rp-main-v3",
        },
      ],
    });
    const config = await compileAssignmentConfig(db, TENANT_ID, layer.id, {
      localResolve: true,
    });
    const match = resolveAssignment(config!, { query: "  IPHONE   16 Pro " });
    expect(match).not.toBeNull();
    expect(match!.experiment_id).toBe(experiment.id);
    expect(match!.unit_id).toBe(queryHash("  IPHONE   16 Pro "));
    expect(match!.bucket).toBe(
      bucketFor(queryHash("  IPHONE   16 Pro "), layer.id, layer.salt),
    );
    expect(resolveAssignment(config!, { query: "跑步鞋" })).toBeNull();
  });

  it("marks server-only triggers as requires_server_resolve under local_resolve", async () => {
    const layer = await createLayer(db, {
      tenantId: TENANT_ID,
      name: "server-layer",
    });
    await createExperiment(db, {
      tenantId: TENANT_ID,
      layerId: layer.id,
      name: "Result diff experiment",
      status: "running",
      trigger: { type: "result_diff", top_k: 10, min_changed: 1 },
      variants: [
        { variantKey: "control", weight: 50, isControl: true },
        { variantKey: "treatment", weight: 50, rulesetVersion: "rp-main-v4" },
      ],
    });
    const config = await compileAssignmentConfig(db, TENANT_ID, layer.id, {
      localResolve: true,
    });
    expect(config!.experiments[0]!.requires_server_resolve).toBe(true);
    expect(config!.experiments[0]!.trigger).toEqual({
      type: "result_diff",
      top_k: 10,
      min_changed: 1,
    });
  });
});
