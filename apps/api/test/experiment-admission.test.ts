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
  const layerRes = await api.app.request("/v1/experiments/layers", {
    method: "POST",
    headers,
    body: JSON.stringify({ project_id: PROJECT_ID, name: "Admission Layer" }),
  });
  const layer = (await layerRes.json()) as { id: string };
  return { api, headers, layerId: layer.id };
}

describe("experiment admission guard", () => {
  it("rejects draft/unknown ruleset versions and unpublished pipelines while allowing default and published versions", async () => {
    const { api, headers, layerId } = await setup();
    try {
      // Seed draft ruleset release is rp-main-search-main-v2 -> rejected
      const draftRuleset = await api.app.request("/v1/experiments/experiments", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: PROJECT_ID,
          layer_id: layerId,
          name: "Bad Draft Ruleset",
          variants: [
            { variant_key: "control", name: "Control", weight: 50, is_control: true },
            {
              variant_key: "treatment",
              name: "Treatment",
              weight: 50,
              is_control: false,
              ruleset_version: "rp-main-search-main-v2",
            },
          ],
        }),
      });
      expect(draftRuleset.status).toBe(422);
      expect(((await draftRuleset.json()) as any).error).toBe("ruleset_not_published");

      // Create draft pipeline profile (unpublished) -> rejected
      const plRes = await api.app.request("/v1/rules/pipeline/profiles", {
        method: "POST",
        headers,
        body: JSON.stringify({ project_id: PROJECT_ID, slug: "draft-pl", name: "Draft PL" }),
      });
      const pl = (await plRes.json()) as { id: string };
      await api.app.request(`/v1/rules/pipeline/profiles/${pl.id}/releases`, {
        method: "POST",
        headers,
      });

      const draftPipeline = await api.app.request("/v1/experiments/experiments", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: PROJECT_ID,
          layer_id: layerId,
          name: "Bad Draft Pipeline",
          variants: [
            { variant_key: "control", name: "Control", weight: 50, is_control: true },
            {
              variant_key: "treatment",
              name: "Treatment",
              weight: 50,
              is_control: false,
              algorithm_params: { pipeline: { profile: "draft-pl", version: "pl-draft-pl-v1" } },
            },
          ],
        }),
      });
      expect(draftPipeline.status).toBe(422);
      expect(((await draftPipeline.json()) as any).error).toBe("pipeline_not_published");

      // Unknown profile -> rejected
      const unknownPl = await api.app.request("/v1/experiments/experiments", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: PROJECT_ID,
          layer_id: layerId,
          name: "Bad Unknown Pipeline",
          variants: [
            { variant_key: "control", name: "Control", weight: 50, is_control: true },
            {
              variant_key: "treatment",
              name: "Treatment",
              weight: 50,
              is_control: false,
              algorithm_params: { pipeline: { profile: "ghost-profile" } },
            },
          ],
        }),
      });
      expect(unknownPl.status).toBe(422);
      expect(((await unknownPl.json()) as any).error).toBe("pipeline_not_published");

      // System preset default + active ruleset rp-main-search-main-v1 -> allowed
      const valid = await api.app.request("/v1/experiments/experiments", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: PROJECT_ID,
          layer_id: layerId,
          name: "Valid Experiment",
          variants: [
            {
              variant_key: "control",
              name: "Control",
              weight: 50,
              is_control: true,
              algorithm_params: { pipeline: { profile: "default" } },
            },
            {
              variant_key: "treatment",
              name: "Treatment",
              weight: 50,
              is_control: false,
              ruleset_version: "rp-main-search-main-v1",
            },
          ],
        }),
      });
      expect(valid.status).toBe(201);
    } finally {
      await api.close();
    }
  });
});
