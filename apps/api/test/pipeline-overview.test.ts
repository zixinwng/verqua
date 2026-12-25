import { describe, expect, it } from "vitest";
import { createApi } from "../src/index.js";
import {
  DEMO_ADMIN_EMAIL,
  DEMO_ADMIN_PASSWORD,
  DEMO_TENANT_SLUG,
  seedDemoData,
} from "../src/seed.js";
import { TEST_ENCRYPTION_KEY, TEST_SESSION_SECRET } from "./helpers.js";

const PROJECT_ID = "proj_demo_main";

async function setup() {
  const api = await createApi({
    sqlite: ":memory:",
    sessionSecret: TEST_SESSION_SECRET,
    encryptionKey: TEST_ENCRYPTION_KEY,
  });
  await seedDemoData(api.db, { now: () => new Date("2026-12-20T08:00:00.000Z") });
  const login = await api.app.request("/api/platform/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      email: DEMO_ADMIN_EMAIL,
      password: DEMO_ADMIN_PASSWORD,
      tenant_slug: DEMO_TENANT_SLUG,
    }),
  });
  const token = ((await login.json()) as { token: string }).token;
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  return { api, headers };
}

describe("pipeline overview read model", () => {
  it("aggregates traffic branches, experiment variants, resolved pipelines and hook rules", async () => {
    const { api, headers } = await setup();
    try {
      const unauth = await api.app.request("/api/rules/pipeline/overview");
      expect(unauth.status).toBe(401);

      const createProfile = await api.app.request("/v1/rules/pipeline/profiles", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: PROJECT_ID,
          slug: "rerank-v2",
          name: "重排实验管线",
        }),
      });
      expect(createProfile.status).toBe(201);
      const profile = (await createProfile.json()) as { id: string };
      const relRes = await api.app.request(
        `/v1/rules/pipeline/profiles/${profile.id}/releases`,
        { method: "POST", headers },
      );
      expect(relRes.status).toBe(201);
      const reviewerLogin = await api.app.request("/api/platform/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "reviewer@verqua.dev",
          password: DEMO_ADMIN_PASSWORD,
          tenant_slug: DEMO_TENANT_SLUG,
        }),
      });
      const reviewerToken = ((await reviewerLogin.json()) as { token: string }).token;
      const reviewerHeaders = {
        authorization: `Bearer ${reviewerToken}`,
        "content-type": "application/json",
      };
      const subRes = await api.app.request(
        "/v1/rules/pipeline/versions/pl-rerank-v2-v1/submit-approval",
        { method: "POST", headers: reviewerHeaders },
      );
      expect(subRes.status).toBe(200);
      const appRes = await api.app.request(
        "/v1/rules/pipeline/versions/pl-rerank-v2-v1/approve",
        { method: "POST", headers },
      );
      expect(appRes.status).toBe(200);
      const actRes = await api.app.request(
        "/v1/rules/pipeline/versions/pl-rerank-v2-v1/activate",
        { method: "POST", headers },
      );
      expect(actRes.status).toBe(200);

      // Publish v2 ruleset release so admission guard accepts it for the experiment branch
      await api.db.run(
        "UPDATE rule_releases SET status = 'published_experiment' WHERE ruleset_version = ?",
        ["rp-main-search-main-v2"],
      );
      const layerRes = await api.app.request("/v1/experiments/layers", {
        method: "POST",
        headers,
        body: JSON.stringify({ project_id: PROJECT_ID, name: "Overview Layer" }),
      });
      expect(layerRes.status).toBe(201);
      const layer = (await layerRes.json()) as { id: string };
      const expRes = await api.app.request("/v1/experiments/experiments", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: PROJECT_ID,
          layer_id: layer.id,
          name: "管线绑定实验",
          status: "running",
          variants: [
            {
              variant_key: "control",
              name: "对照组",
              weight: 50,
              is_control: true,
              ruleset_version: "rp-main-search-main-v1",
            },
            {
              variant_key: "treatment",
              name: "重排实验组",
              weight: 50,
              is_control: false,
              ruleset_version: "rp-main-search-main-v2",
              algorithm_params: { pipeline: { profile: "rerank-v2" } },
            },
          ],
        }),
      });
      expect(expRes.status).toBe(201);

      const response = await api.app.request(
        `/api/rules/pipeline/overview?project_id=${PROJECT_ID}`,
        { headers },
      );
      expect(response.status).toBe(200);
      const overview = (await response.json()) as any;

      expect(overview.project_id).toBe(PROJECT_ID);
      expect(overview.active_ruleset_version).toBe("rp-main-search-main-v1");
      expect(overview.default_pipeline).toMatchObject({
        slug: "semantic-rerank",
      });
      expect(overview.main_ruleset).toMatchObject({
        slug: "main",
        active_version: "rp-main-search-main-v1",
      });
      expect(overview.blocklist_summary).toMatchObject({
        total_entries: expect.any(Number),
      });

      const overviewLayer = overview.layers.find((entry: any) => entry.layer_id === layer.id);
      expect(overviewLayer).toBeTruthy();
      const treatment = overviewLayer.branches.find(
        (branch: any) => branch.variant_key === "treatment",
      );
      expect(treatment).toMatchObject({
        source: "experiment",
        experiment_name: "管线绑定实验",
        variant_key: "treatment",
        is_control: false,
        share_pct: 50,
        requested_profile: "rerank-v2",
        pipeline_profile: "rerank-v2",
        pipeline_version: "pl-rerank-v2-v1",
        pipeline_origin: "control_plane",
        reuses_default_pipeline: false,
        ruleset_version: "rp-main-search-main-v2",
        main_ruleset_version: "rp-main-search-main-v2",
        overlay_ruleset_version: null,
        ruleset_source: "variant",
      });
      expect(treatment.ruleset_rule_count).toBeGreaterThan(0);
      const control = overviewLayer.branches.find(
        (branch: any) => branch.variant_key === "control",
      );
      expect(control).toMatchObject({
        variant_key: "control",
        is_control: true,
        pipeline_profile: "semantic-rerank",
        reuses_default_pipeline: true,
        ruleset_source: "variant",
      });

      const rerank = overview.pipelines.find((pipeline: any) => pipeline.slug === "rerank-v2");
      expect(rerank).toMatchObject({
        name: "重排实验管线",
        origin: "control_plane",
        is_system_preset: false,
        pipeline_version: "pl-rerank-v2-v1",
        active_version: "pl-rerank-v2-v1",
        referenced_branches: 1,
        referenced_share_pct: 50,
      });
      expect(rerank.stages.length).toBeGreaterThan(0);
      expect(
        rerank.stages.some(
          (stage: any) => stage.kind === "rule_hook" && stage.rules.length > 0,
        ),
      ).toBe(true);

      const defaultPipeline = overview.pipelines.find(
        (pipeline: any) => pipeline.slug === "semantic-rerank",
      );
      expect(defaultPipeline).toMatchObject({
        is_default: true,
        is_system_preset: false,
      });
      expect(defaultPipeline.referenced_branches).toBeGreaterThan(0);
      expect(
        defaultPipeline.stages.some(
          (stage: any) =>
            stage.kind === "rule_hook" &&
            stage.rules.some(
              (group: any) => group.ruleset_version === "rp-main-search-main-v1",
            ),
        ),
      ).toBe(true);

      // Seed experiment layer (50/50 default pipeline split) is also present.
      const seededLayer = overview.layers.find(
        (entry: any) => entry.layer_id === "exp_layer_demo_main",
      );
      expect(seededLayer?.branches.map((branch: any) => branch.variant_key).sort()).toEqual([
        "control",
        "v2",
      ]);
    } finally {
      await api.close();
    }
  });

  it("marks a branch requesting an unknown profile as fallback to the default pipeline", async () => {
    const { api, headers } = await setup();
    try {
      // Publish v2 ruleset release so admission guard accepts it for the experiment branch
      await api.db.run(
        "UPDATE rule_releases SET status = 'published_experiment' WHERE ruleset_version = ?",
        ["rp-main-search-main-v2"],
      );
      const layerRes = await api.app.request("/v1/experiments/layers", {
        method: "POST",
        headers,
        body: JSON.stringify({ project_id: PROJECT_ID, name: "Fallback Layer" }),
      });
      const layer = (await layerRes.json()) as { id: string };
      const created = await api.app.request("/v1/experiments/experiments", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: PROJECT_ID,
          layer_id: layer.id,
          name: "未知管线实验",
          status: "running",
          variants: [
            {
              variant_key: "control",
              name: "对照",
              weight: 100,
              is_control: true,
              algorithm_params: { pipeline: { profile: "default" } },
            },
          ],
        }),
      });
      expect(created.status).toBe(201);
      const exp = (await created.json()) as { id: string };
      // Simulate a legacy/removed pipeline profile reference already persisted on the variant
      await api.db.run(
        "UPDATE exp_variants SET algorithm_params_json = ? WHERE experiment_id = ?",
        [JSON.stringify({ pipeline: { profile: "missing-profile" } }), exp.id],
      );
      const response = await api.app.request(
        `/api/rules/pipeline/overview?project_id=${PROJECT_ID}`,
        { headers },
      );
      const overview = (await response.json()) as any;
      const branch = overview.branches.find(
        (entry: any) => entry.layer_id === layer.id,
      );
      expect(branch).toMatchObject({
        requested_profile: "missing-profile",
        pipeline_profile: "semantic-rerank",
        reuses_default_pipeline: true,
      });
      expect(branch.fallback_reason).toContain("missing-profile");
    } finally {
      await api.close();
    }
  });
});
