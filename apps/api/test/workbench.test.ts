import { describe, expect, it } from "vitest";
import { createRound, submitJudgment } from "@verqua/eval";
import { createApi } from "../src/index.js";
import {
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
  seedTenant,
} from "./helpers.js";

async function setupProject(api: Awaited<ReturnType<typeof createApi>>, token: string) {
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const connectorRes = await api.app.request("/v1/platform/connectors", {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "Demo", type: "demo", is_default: true }),
  });
  const connector = ((await connectorRes.json()) as { item: { id: string } }).item;
  const projectRes = await api.app.request("/v1/platform/projects", {
    method: "POST",
    headers,
    body: JSON.stringify({
      name: "Main Search",
      slug: "main-search",
      primary_connector_id: connector.id,
      is_default: true,
    }),
  });
  expect(projectRes.status).toBe(201);
  return { headers, project: ((await projectRes.json()) as { item: { id: string } }).item };
}

describe("diagnostic workbench", () => {
  it("aggregates engine, cases, experiments and eval for a query within a project", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    try {
      const seeded = await seedTenant(api.db);
      const { headers, project } = await setupProject(api, seeded.token);

      // Cases
      const ingest = await api.app.request("/v1/cases/ingest/badcases", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          items: [{ query: "蓝牙耳机", affected_pv: 100, symptom_tags: ["category_mismatch"] }],
        }),
      });
      expect(ingest.status).toBe(200);

      // Experiments
      const layerRes = await api.app.request("/v1/experiments/layers", {
        method: "POST",
        headers,
        body: JSON.stringify({ project_id: project.id, name: "Search Layer" }),
      });
      const layer = ((await layerRes.json()) as { id: string });
      const expRes = await api.app.request("/v1/experiments/experiments", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          layer_id: layer.id,
          name: "Ranking Test",
          status: "running",
          variants: [
            { variant_key: "control", name: "Control", is_control: true },
            { variant_key: "treatment", name: "Treatment" },
          ],
        }),
      });
      expect(expRes.status).toBe(201);

      // Eval
      const round = await createRound(api.db, seeded.tenantId, project.id, {
        name: "Baseline",
        queries: [
          {
            query: "蓝牙耳机",
            items: [{ item_id: "sku_1", title: "蓝牙耳机 Pro", rank: 1 }],
          },
        ],
      });
      await submitJudgment(api.db, {
        tenantId: seeded.tenantId,
        roundId: round.round.id,
        itemRowId: round.queries[0]!.items[0]!.id,
        grade: 1,
        reason: "类目偏离",
        source: "human",
      });

      // Rules: active ruleset with a matching rule
      const rulesetRes = await api.app.request("/v1/rules/rulesets", {
        method: "POST",
        headers,
        body: JSON.stringify({ project_id: project.id, slug: "main", name: "Main Rules" }),
      });
      const ruleset = ((await rulesetRes.json()) as { id: string });
      const ruleRes = await api.app.request(`/v1/rules/rulesets/${ruleset.id}/rules`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          type: "synonym",
          match: { mode: "contains", pattern: "耳机" },
          priority: 10,
          payload: { direction: "two_way", terms: ["耳机", "耳麦"] },
        }),
      });
      expect(ruleRes.status).toBe(201);
      await api.db.run("UPDATE rule_sets SET active_ruleset_version = ? WHERE id = ?", [
        "rp-main-search-main-v1",
        ruleset.id,
      ]);

      const res = await api.app.request(
        `/v1/platform/workbench/query?project_id=${project.id}&query=${encodeURIComponent("蓝牙耳机")}`,
        { headers },
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        project_id: string;
        engine: Record<string, unknown>;
        cases: { items: unknown[]; clusters: unknown[] };
        experiments: { items: Array<{ name: string }> };
        eval: { queries: unknown[]; judgments: unknown[] };
      };
      expect(body.project_id).toBe(project.id);
      expect(body.engine.error).toBeUndefined();
      expect(body.engine.connector).toMatchObject({ type: "demo" });
      expect(Array.isArray(body.engine.before_items)).toBe(true);
      expect(Array.isArray(body.engine.after_items)).toBe(true);
      expect((body.engine.matched_rules as unknown[]).length).toBe(1);

      expect(body.cases.items.length).toBe(1);
      expect(body.cases.clusters.length).toBe(1);
      expect(body.experiments.items[0]?.name).toBe("Ranking Test");
      expect(body.eval.queries.length).toBe(1);
      expect(body.eval.judgments.length).toBe(1);
    } finally {
      await api.close();
    }
  });

  it("isolates projects and filters disabled modules", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    try {
      const seeded = await seedTenant(api.db);
      const { headers, project } = await setupProject(api, seeded.token);
      await api.app.request("/v1/cases/ingest/badcases", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          items: [{ query: "蓝牙耳机", affected_pv: 100 }],
        }),
      });

      const otherProjectRes = await api.app.request("/v1/platform/projects", {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "Other", slug: "other" }),
      });
      const otherProject = ((await otherProjectRes.json()) as { item: { id: string } }).item;

      const other = await api.app.request(
        `/v1/platform/workbench/query?project_id=${otherProject.id}&query=${encodeURIComponent("蓝牙耳机")}`,
        { headers },
      );
      expect(other.status).toBe(200);
      const otherBody = (await other.json()) as {
        engine: Record<string, unknown>;
        cases: { items: unknown[] };
      };
      expect(otherBody.engine.error).toBe("project_connector_not_configured");
      expect(otherBody.cases.items).toEqual([]);

      await api.db.run("UPDATE tenants SET enabled_modules = ? WHERE id = ?", [
        JSON.stringify(["eval"]),
        seeded.tenantId,
      ]);
      const filtered = await api.app.request(
        `/v1/platform/workbench/query?project_id=${project.id}&query=${encodeURIComponent("蓝牙耳机")}`,
        { headers },
      );
      const filteredBody = (await filtered.json()) as {
        cases: { enabled: boolean; items: unknown[]; clusters: unknown[] };
        experiments: { enabled: boolean; items: unknown[] };
      };
      // Core modules remain enabled even when legacy enabled_modules omits them.
      expect(filteredBody.cases.enabled).toBe(true);
      expect(filteredBody.experiments.enabled).toBe(true);

      // Guard POST /v1/platform/workbench/ai-diagnose by project diagnosis capability.
      await api.db.run("UPDATE projects SET ai_capabilities_json = ? WHERE id = ?", [
        JSON.stringify({ enabled: true, diagnosis: false }),
        project.id,
      ]);
      const diagDenied = await api.app.request("/v1/platform/workbench/ai-diagnose", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ project_id: project.id, query: "蓝牙耳机" }),
      });
      expect(diagDenied.status).toBe(403);
      expect(await diagDenied.json()).toEqual({
        error: "ai_capability_disabled",
        project_id: project.id,
        capability: "diagnosis",
        master_disabled: false,
      });

      await api.db.run("UPDATE projects SET ai_capabilities_json = ? WHERE id = ?", [
        JSON.stringify({ enabled: false }),
        project.id,
      ]);
      const masterDenied = await api.app.request("/v1/platform/workbench/ai-diagnose", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ project_id: project.id, query: "蓝牙耳机" }),
      });
      expect(masterDenied.status).toBe(403);
      expect(await masterDenied.json()).toEqual({
        error: "ai_capability_disabled",
        project_id: project.id,
        capability: "diagnosis",
        master_disabled: true,
      });
    } finally {
      await api.close();
    }
  });
});
