import { beforeEach, describe, expect, it } from "vitest";
import type { PlatformDatabase } from "@verqua/platform";
import {
  computeExperimentReport,
  createExperiment,
  createExperimentRoutes,
  createLayer,
  getExperiment,
  ingestEvents,
} from "../src/index.js";
import {
  createExperimentTestDb,
  seedExperimentTenant,
  SESSION_SECRET,
  TENANT_ID,
} from "./helpers.js";

function auth(token: string) {
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

describe("extended experiment metrics, SRM and algorithm params", () => {
  let db: PlatformDatabase;
  let token: string;

  beforeEach(async () => {
    db = await createExperimentTestDb();
    const seeded = await seedExperimentTenant(db);
    token = seeded.token;
  });

  it("persists algorithm_params and computes MRR, rewrite rate, P95 latency, segments and SRM", async () => {
    const layer = await createLayer(db, { tenantId: TENANT_ID, name: "search" });
    const experiment = await createExperiment(db, {
      tenantId: TENANT_ID,
      layerId: layer.id,
      name: "Extended Metrics",
      status: "running",
      variants: [
        {
          variantKey: "control",
          weight: 50,
          isControl: true,
          algorithmParams: { ranking: "bm25", fusion: "rrf" },
        },
        {
          variantKey: "treatment",
          weight: 50,
          algorithmParams: { ranking: "vector", recall_k: 100 },
        },
      ],
    });

    const loaded = await getExperiment(db, TENANT_ID, experiment.id);
    expect(
      loaded!.variants.find((variant) => variant.variant_key === "control")
        ?.algorithm_params,
    ).toEqual({ ranking: "bm25", fusion: "rrf" });

    const events: Array<Record<string, unknown>> = [];
    const buckets = ["head", "torso", "tail"] as const;
    for (let index = 0; index < 40; index += 1) {
      events.push({
        event: "exposure",
        experiment_id: experiment.id,
        variant_key: "control",
        unit_id: `c_${index}`,
        rewritten: index < 10,
        latency_ms: 100 + index,
        query_bucket: buckets[index % 3],
      });
    }
    // Skewed treatment exposures trigger SRM against 50/50 weights.
    for (let index = 0; index < 5; index += 1) {
      events.push({
        event: "exposure",
        experiment_id: experiment.id,
        variant_key: "treatment",
        unit_id: `t_${index}`,
        rewritten: index < 4 ? 1 : 0,
        latency_ms: 200,
        query_bucket: "head",
      });
    }
    events.push(
      {
        event: "click",
        experiment_id: experiment.id,
        variant_key: "control",
        unit_id: "c_0",
        trace_id: "trace_c0",
        rank: 1,
        item_id: "sku_1",
        first_click_rank: 1,
        latency_ms: 150,
        query_bucket: "head",
      },
      {
        event: "click",
        experiment_id: experiment.id,
        variant_key: "control",
        unit_id: "c_1",
        trace_id: "trace_c1",
        rank: 2,
        item_id: "sku_2",
        first_click_rank: 2,
        latency_ms: 250,
        query_bucket: "torso",
      },
    );
    const ingested = await ingestEvents(db, {}, TENANT_ID, { events });
    expect(ingested.invalid).toBe(0);
    expect(ingested.accepted).toBe(47);

    const report = await computeExperimentReport(db, TENANT_ID, experiment.id);
    expect(report).not.toBeNull();
    expect(report!.srm.breached).toBe(true);
    expect(report!.srm.chi2).toBeGreaterThan(0);
    expect(report!.srm.p_value).toBeLessThan(0.01);

    const control = report!.variants.find((variant) => variant.variant_key === "control")!;
    expect(control.first_click_mrr).toBeCloseTo(0.75, 5);
    expect(control.rewrite_rate).toBeCloseTo(0.25, 5);
    expect(control.p95_latency_ms).toBe(139);
    expect(control.segments.head.exposures).toBeGreaterThan(0);
    expect(control.segments.torso.exposures).toBeGreaterThan(0);
    expect(control.segments.tail.exposures).toBeGreaterThan(0);
    expect(report!.segment_breakdown.some((row) => row.query_bucket === "tail")).toBe(true);

    const treatment = report!.variants.find((variant) => variant.variant_key === "treatment")!;
    expect(treatment.rewrite_rate).toBeCloseTo(0.8, 5);
    expect(treatment.p95_latency_ms).toBe(200);
  });

  it("propagates algorithm_params through assignment config and resolve", async () => {
    const app = createExperimentRoutes({ db, sessionSecret: SESSION_SECRET });
    const layerRes = await app.request("/layers", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ name: "algo-layer" }),
    });
    const layer = (await layerRes.json()) as { id: string };
    const expRes = await app.request("/experiments", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        layer_id: layer.id,
        name: "Algorithm params",
        status: "running",
        variants: [
          {
            variant_key: "control",
            weight: 50,
            is_control: true,
            algorithm_params: { mode: "baseline" },
          },
          {
            variant_key: "treatment",
            weight: 50,
            algorithm_params: { mode: "rerank", top_n: 20 },
          },
        ],
      }),
    });
    expect(expRes.status).toBe(201);
    const configRes = await app.request(
      `/assignment/config?capabilities=local_resolve&layer_id=${layer.id}`,
      { headers: auth(token) },
    );
    const config = (await configRes.json()) as {
      experiments: Array<{ variants: Array<{ variant_key: string; algorithm_params: unknown }> }>;
    };
    expect(
      config.experiments[0]!.variants.find((variant) => variant.variant_key === "treatment")
        ?.algorithm_params,
    ).toEqual({ mode: "rerank", top_n: 20 });

    const resolveRes = await app.request("/assignment/resolve", {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ layer_id: layer.id, experiment_id: config.experiments[0] ? undefined : undefined, user_id: "u_1" }),
    });
    expect(resolveRes.status).toBe(200);
    const resolved = (await resolveRes.json()) as {
      assignment: { variant_key: string; algorithm_params: unknown } | null;
    };
    expect(resolved.assignment).not.toBeNull();
    expect(resolved.assignment!.algorithm_params).toBeDefined();
  });
});
