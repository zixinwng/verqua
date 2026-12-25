import { describe, expect, it } from "vitest";
import { createApi } from "../src/index.js";
import { buildHeuristicWorkbenchDiagnosis } from "../src/workbench.js";
import {
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
  seedTenant,
} from "./helpers.js";

type Api = Awaited<ReturnType<typeof createApi>>;

async function setupProject(
  api: Api,
  token: string,
  options: { name?: string; slug?: string } = {},
) {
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
      name: options.name ?? "Main Search",
      slug: options.slug ?? "main-search",
      primary_connector_id: connector.id,
      is_default: true,
    }),
  });
  expect(projectRes.status).toBe(201);
  return {
    headers,
    project: ((await projectRes.json()) as { item: { id: string; slug: string } }).item,
  };
}

async function createRuleset(
  api: Api,
  headers: Record<string, string>,
  projectId: string,
  slug = "main",
) {
  const res = await api.app.request("/v1/rules/rulesets", {
    method: "POST",
    headers,
    body: JSON.stringify({ project_id: projectId, slug, name: `${slug} rules` }),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; slug: string };
}

async function addRule(
  api: Api,
  headers: Record<string, string>,
  rulesetId: string,
  body: Record<string, unknown>,
) {
  const res = await api.app.request(`/v1/rules/rulesets/${rulesetId}/rules`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string };
}

async function getJson(
  api: Api,
  path: string,
  headers: Record<string, string>,
): Promise<{ status: number; body: any }> {
  const res = await api.app.request(path, { headers });
  return { status: res.status, body: await res.json() };
}

async function postJson(
  api: Api,
  path: string,
  headers: Record<string, string>,
  body: unknown,
): Promise<{ status: number; body: any }> {
  const res = await api.app.request(path, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

describe("diagnostic workbench structured SERP diff and version selection", () => {
  it("returns structured serp_diff, rule attribution details and online selection", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    try {
      const seeded = await seedTenant(api.db);
      const { headers, project } = await setupProject(api, seeded.token);
      const ruleset = await createRuleset(api, headers, project.id);
      const synonym = await addRule(api, headers, ruleset.id, {
        type: "synonym",
        match: { mode: "contains", pattern: "耳机" },
        priority: 100,
        payload: { direction: "two_way", terms: ["耳机", "耳麦"] },
      });
      const boost = await addRule(api, headers, ruleset.id, {
        type: "boost",
        match: { mode: "contains", pattern: "耳机" },
        priority: 50,
        payload: { scope: "categories", values: ["耳机"], mode: "multiply", weight: 1.5 },
      });
      await api.db.run("UPDATE rule_sets SET active_ruleset_version = ? WHERE id = ?", [
        "rp-main-search-main-v1",
        ruleset.id,
      ]);

      const res = await getJson(
        api,
        `/v1/platform/workbench/query?project_id=${project.id}&query=${encodeURIComponent("蓝牙耳机")}`,
        headers,
      );
      expect(res.status).toBe(200);
      expect(res.body.engine.error).toBeUndefined();
      expect(res.body.engine.selection).toMatchObject({
        mode: "online",
        pipeline: { source: "default" },
        ruleset: {
          ruleset_id: ruleset.id,
          version: "rp-main-search-main-v1",
          source: "online",
        },
      });
      expect(res.body.selection).toEqual(res.body.engine.selection);
      expect(res.body.engine.serp_diff).toBeTruthy();
      expect(res.body.engine.serp_diff.items.length).toBeGreaterThan(0);
      expect(res.body.engine.rule_details).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            rule_id: synonym.id,
            type: "synonym",
            payload: expect.objectContaining({ terms: ["耳机", "耳麦"] }),
            ruleset_id: ruleset.id,
            ruleset_version: "rp-main-search-main-v1",
          }),
          expect.objectContaining({
            rule_id: boost.id,
            type: "boost",
            payload: expect.objectContaining({ weight: 1.5, scope: "categories" }),
          }),
        ]),
      );
      expect(res.body.engine.matched_rules[0]).toMatchObject({
        id: synonym.id,
        payload: expect.objectContaining({ direction: "two_way" }),
        ruleset_version: "rp-main-search-main-v1",
      });
      expect(res.body.engine.applied_rulesets).toEqual([
        expect.objectContaining({
          ruleset_id: ruleset.id,
          ruleset_version: "rp-main-search-main-v1",
        }),
      ]);
      expect(
        res.body.engine.serp_diff.items.some((item: any) =>
          item.matched_rules.some((hit: any) => hit.rule_id === synonym.id),
        ),
      ).toBe(true);

      const options = await getJson(
        api,
        `/v1/platform/workbench/options?project_id=${project.id}`,
        headers,
      );
      expect(options.status).toBe(200);
      expect(options.body.online.ruleset).toMatchObject({
        ruleset_id: ruleset.id,
        version: "rp-main-search-main-v1",
      });
      expect(options.body.rulesets).toEqual([
        expect.objectContaining({
          ruleset_id: ruleset.id,
          active_ruleset_version: "rp-main-search-main-v1",
        }),
      ]);
    } finally {
      await api.close();
    }
  });

  it("defaults to the active online pipeline when the project has one", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    try {
      const seeded = await seedTenant(api.db);
      const { headers, project } = await setupProject(api, seeded.token);
      const ruleset = await createRuleset(api, headers, project.id);
      const rule = await addRule(api, headers, ruleset.id, {
        type: "synonym",
        match: { mode: "contains", pattern: "耳机" },
        priority: 100,
        payload: { direction: "two_way", terms: ["耳机", "耳麦"] },
      });
      const profileRes = await postJson(api, "/v1/rules/pipeline/profiles", headers, {
        project_id: project.id,
        slug: "online-pipeline",
        name: "Online Pipeline",
        ruleset_ids: [ruleset.id],
      });
      expect(profileRes.status).toBe(201);
      const profile = profileRes.body as { id: string };
      const releaseRes = await postJson(
        api,
        `/v1/rules/pipeline/profiles/${profile.id}/releases`,
        headers,
        {},
      );
      expect(releaseRes.status).toBe(201);
      const version = releaseRes.body.version.pipeline_version as string;
      await api.db.run("UPDATE rule_pipeline_versions SET status = 'active' WHERE pipeline_version = ?", [
        version,
      ]);
      await api.db.run("UPDATE rule_pipeline_profiles SET active_version = ? WHERE id = ?", [
        version,
        profile.id,
      ]);

      const res = await getJson(
        api,
        `/v1/platform/workbench/query?project_id=${project.id}&query=${encodeURIComponent("蓝牙耳机")}`,
        headers,
      );
      expect(res.status).toBe(200);
      expect(res.body.engine.selection).toMatchObject({
        mode: "online",
        pipeline: {
          profile_id: profile.id,
          profile_slug: "online-pipeline",
          version,
          status: "active",
          source: "online",
        },
        ruleset: { ruleset_id: ruleset.id, version: "draft:main", source: "draft" },
      });
      expect(res.body.engine.rule_details.map((entry: any) => entry.rule_id)).toEqual([rule.id]);
      expect(res.body.engine.ruleset_version).toBe("draft:main");
    } finally {
      await api.close();
    }
  });

  it("selects pipeline draft/version and ruleset draft/release versions with project isolation", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    try {
      const seeded = await seedTenant(api.db);
      const { headers, project } = await setupProject(api, seeded.token);
      const ruleset = await createRuleset(api, headers, project.id);
      const ruleA = await addRule(api, headers, ruleset.id, {
        type: "synonym",
        match: { mode: "contains", pattern: "耳机" },
        priority: 100,
        payload: { direction: "two_way", terms: ["耳机", "耳麦"] },
      });
      // Snapshot the ruleset as a draft release (v1) before adding rule B.
      const releaseRes = await postJson(
        api,
        `/v1/rules/rulesets/${ruleset.id}/releases`,
        headers,
        { target: "production" },
      );
      expect(releaseRes.status).toBe(201);
      const releaseVersion = releaseRes.body.ruleset_version as string;
      expect(releaseVersion).toBe("rp-main-search-main-v1");
      const ruleB = await addRule(api, headers, ruleset.id, {
        type: "boost",
        match: { mode: "contains", pattern: "耳机" },
        priority: 80,
        payload: { scope: "categories", values: ["耳机"], mode: "multiply", weight: 1.2 },
      });

      const profileRes = await postJson(api, "/v1/rules/pipeline/profiles", headers, {
        project_id: project.id,
        slug: "candidate",
        name: "Candidate Pipeline",
        ruleset_ids: [ruleset.id],
      });
      expect(profileRes.status).toBe(201);
      const profile = profileRes.body as { id: string; draft_version: string };
      const pipelineRelease = await postJson(
        api,
        `/v1/rules/pipeline/profiles/${profile.id}/releases`,
        headers,
        {},
      );
      expect(pipelineRelease.status).toBe(201);
      const pipelineVersion = pipelineRelease.body.version.pipeline_version as string;
      expect(pipelineVersion).toBe("pl-candidate-v1");

      const options = await getJson(
        api,
        `/v1/platform/workbench/options?project_id=${project.id}`,
        headers,
      );
      expect(options.status).toBe(200);
      const draftProfile = options.body.pipelines[0] as {
        draft_version: string;
      };
      expect(draftProfile.draft_version).toBe("pl-candidate-v2");
      expect(draftProfile.draft_version).not.toBe(pipelineVersion);
      expect(draftProfile.versions).toEqual([
        expect.objectContaining({ version: pipelineVersion, status: "draft" }),
      ]);
      expect(options.body.rulesets[0].versions).toEqual([
        expect.objectContaining({ version: releaseVersion, status: "draft" }),
      ]);

      const queryPath = (extra: string) =>
        `/v1/platform/workbench/query?project_id=${project.id}&query=${encodeURIComponent("蓝牙耳机")}&${extra}`;

      // Pipeline draft applies bound ruleset draft items (A + B).
      const draftPipeline = await getJson(
        api,
        queryPath(`pipeline_profile_id=${profile.id}&pipeline_mode=draft`),
        headers,
      );
      expect(draftPipeline.status).toBe(200);
      expect(draftPipeline.body.engine.selection).toMatchObject({
        mode: "custom",
        pipeline: {
          profile_id: profile.id,
          source: "draft",
          version: draftProfile.draft_version,
        },
        ruleset: { ruleset_id: ruleset.id, source: "draft", version: "draft:main" },
      });
      expect(
        draftPipeline.body.engine.rule_details.map((rule: any) => rule.rule_id).sort(),
      ).toEqual([ruleA.id, ruleB.id].sort());

      // Explicit pipeline version.
      const versionPipeline = await getJson(
        api,
        queryPath(`pipeline_version=${pipelineVersion}`),
        headers,
      );
      expect(versionPipeline.status).toBe(200);
      expect(versionPipeline.body.engine.selection.pipeline).toMatchObject({
        profile_id: profile.id,
        version: pipelineVersion,
        source: "version",
        status: "draft",
      });
      expect(
        versionPipeline.body.engine.rule_details.map((rule: any) => rule.rule_id).sort(),
      ).toEqual([ruleA.id, ruleB.id].sort());

      // Ruleset draft override.
      const draftRuleset = await getJson(
        api,
        queryPath(`ruleset_id=${ruleset.id}&ruleset_mode=draft`),
        headers,
      );
      expect(draftRuleset.status).toBe(200);
      expect(draftRuleset.body.engine.selection).toMatchObject({
        mode: "custom",
        pipeline: { source: "default" },
        ruleset: { ruleset_id: ruleset.id, version: "draft:main", source: "draft" },
      });
      expect(
        draftRuleset.body.engine.rule_details.map((rule: any) => rule.rule_id).sort(),
      ).toEqual([ruleA.id, ruleB.id].sort());

      // Specific released version only contains rule A (snapshot at release time).
      const releaseRuleset = await getJson(
        api,
        queryPath(`ruleset_version=${releaseVersion}`),
        headers,
      );
      expect(releaseRuleset.status).toBe(200);
      expect(releaseRuleset.body.engine.selection.ruleset).toMatchObject({
        ruleset_id: ruleset.id,
        version: releaseVersion,
        source: "version",
        status: "draft",
      });
      expect(
        releaseRuleset.body.engine.rule_details.map((rule: any) => rule.rule_id),
      ).toEqual([ruleA.id]);

      // Combined pipeline + released ruleset version.
      const combined = await getJson(
        api,
        queryPath(
          `pipeline_profile_id=${profile.id}&pipeline_mode=draft&ruleset_id=${ruleset.id}&ruleset_version=${releaseVersion}`,
        ),
        headers,
      );
      expect(combined.status).toBe(200);
      expect(combined.body.engine.selection).toMatchObject({
        mode: "custom",
        pipeline: { profile_id: profile.id, source: "draft" },
        ruleset: { ruleset_id: ruleset.id, version: releaseVersion, source: "version" },
      });
      expect(
        combined.body.engine.rule_details.map((rule: any) => rule.rule_id),
      ).toEqual([ruleA.id]);

      // Cross-project and missing selections are rejected.
      const other = await setupProject(api, seeded.token, {
        name: "Other",
        slug: "other",
      });
      const otherRuleset = await createRuleset(api, headers, other.project.id);
      const crossRuleset = await getJson(
        api,
        `/v1/platform/workbench/query?project_id=${project.id}&query=${encodeURIComponent("蓝牙耳机")}&ruleset_id=${otherRuleset.id}`,
        headers,
      );
      expect(crossRuleset.status).toBe(400);
      expect(crossRuleset.body.error).toBe("cross_project_operation_forbidden");

      const missingPipeline = await getJson(
        api,
        queryPath("pipeline_version=pl-missing-v9"),
        headers,
      );
      expect(missingPipeline.status).toBe(404);
      expect(missingPipeline.body.error).toBe("pipeline_version_not_found");

      const missingRuleset = await getJson(
        api,
        queryPath("ruleset_id=rs_missing"),
        headers,
      );
      expect(missingRuleset.status).toBe(404);
      expect(missingRuleset.body.error).toBe("ruleset_not_found");

      const invalidMode = await getJson(
        api,
        queryPath(`ruleset_id=${ruleset.id}&ruleset_mode=latest`),
        headers,
      );
      expect(invalidMode.status).toBe(400);
      expect(invalidMode.body.error).toBe("invalid_request");
    } finally {
      await api.close();
    }
  });
});

describe("diagnostic workbench AI diagnosis", () => {
  it("falls back to deterministic heuristic diagnosis when LLM is unavailable", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    try {
      const seeded = await seedTenant(api.db);
      const { headers, project } = await setupProject(api, seeded.token);
      const res = await postJson(api, "/v1/platform/workbench/ai-diagnose", headers, {
        project_id: project.id,
        query: "完全不存在zzzz",
        env: "primary",
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        project_id: project.id,
        query: "完全不存在zzzz",
        source: "heuristic",
        fallback: true,
        llm_available: false,
        llm_error: "llm_not_configured",
      });
      expect(res.body.diagnosis.root_cause).toBe("zero_result");
      expect(res.body.diagnosis.root_cause_inclination).toBe("recall");
      expect(res.body.diagnosis.issues).toContain("zero_result");
      expect(res.body.diagnosis.summary).toContain("零结果");
      expect(res.body.diagnosis.suggested_tags).toEqual(
        expect.arrayContaining(["ai_diagnosed", "zero_result"]),
      );
      expect(res.body.diagnosis.suggested_signal_type).toBe("zero_result");
      expect(res.body.diagnosis.suggested_rule).toMatchObject({
        type: "fallback",
        match: { mode: "contains", pattern: "完全不存在zzzz" },
      });
      expect(res.body.engine.error).toBeUndefined();
      expect(res.body.selection.mode).toBe("online");
    } finally {
      await api.close();
    }
  });

  it("uses the configured LLM provider and falls back on invalid LLM output", async () => {
    const makeApi = (generate: () => unknown) =>
      createApi({
        sqlite: ":memory:",
        sessionSecret: TEST_SESSION_SECRET,
        encryptionKey: TEST_ENCRYPTION_KEY,
        llmClient: {
          provider: "openai_compatible",
          model: "fake-workbench",
          async generateStructured<T>(request: {
            system: string;
            user: string;
            parse?: (value: unknown) => T;
          }) {
            const raw = JSON.stringify(generate());
            return {
              data: request.parse ? request.parse(JSON.parse(raw)) : (JSON.parse(raw) as T),
              raw,
              provider: "openai_compatible",
              model: "fake-workbench",
              latencyMs: 1,
            };
          },
        },
      });

    const api = await makeApi(() => ({
      summary: "LLM 判断：查询命中黑名单导致零结果。",
      root_cause: "zero_result",
      root_cause_inclination: "blocklist",
      issues: ["zero_result", "rule_false_positive"],
      evidence: ["干预后结果为空"],
      suggested_tags: ["llm_checked"],
      suggested_signal_type: "zero_result",
      suggested_severity: "high",
      suggested_rule: {
        type: "fallback",
        match: { mode: "contains", pattern: "完全不存在zzzz" },
        priority: 90,
        payload: {
          min_results: 3,
          strategy: "fallback_query",
          fallback_query: "完全不存在zzzz 推荐",
        },
        reason: "LLM 建议兜底",
      },
    }));
    try {
      const seeded = await seedTenant(api.db);
      const { headers, project } = await setupProject(api, seeded.token);
      const res = await postJson(api, "/v1/platform/workbench/ai-diagnose", headers, {
        project_id: project.id,
        query: "完全不存在zzzz",
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        source: "llm",
        fallback: false,
        llm_available: true,
      });
      expect(res.body.diagnosis.summary).toBe("LLM 判断：查询命中黑名单导致零结果。");
      expect(res.body.diagnosis.root_cause_inclination).toBe("blocklist");
      expect(res.body.diagnosis.suggested_tags).toEqual(
        expect.arrayContaining(["ai_diagnosed", "llm_checked", "zero_result"]),
      );
      expect(res.body.diagnosis.suggested_rule.priority).toBe(90);
    } finally {
      await api.close();
    }

    const brokenApi = await makeApi(() => ({ summary: "" }));
    try {
      const seeded = await seedTenant(brokenApi.db);
      const { headers, project } = await setupProject(brokenApi, seeded.token);
      const res = await postJson(brokenApi, "/v1/platform/workbench/ai-diagnose", headers, {
        project_id: project.id,
        query: "完全不存在zzzz",
      });
      expect(res.status).toBe(200);
      expect(res.body.source).toBe("heuristic");
      expect(res.body.fallback).toBe(true);
      expect(res.body.llm_available).toBe(true);
      expect(typeof res.body.llm_error).toBe("string");
    } finally {
      await brokenApi.close();
    }
  });

  it("reports engine errors gracefully", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    try {
      const seeded = await seedTenant(api.db);
      const { headers, project } = await setupProject(api, seeded.token);
      const otherRes = await api.app.request("/v1/platform/projects", {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "No Connector", slug: "no-connector" }),
      });
      const other = ((await otherRes.json()) as { item: { id: string } }).item;
      const res = await postJson(api, "/v1/platform/workbench/ai-diagnose", headers, {
        project_id: other.id,
        query: "蓝牙耳机",
      });
      expect(res.status).toBe(502);
      expect(res.body.error).toBe("engine_error");
      expect(res.body.engine_error).toBe("project_connector_not_configured");

      const missingQuery = await postJson(api, "/v1/platform/workbench/ai-diagnose", headers, {
        project_id: project.id,
        query: "  ",
      });
      expect(missingQuery.status).toBe(400);
    } finally {
      await api.close();
    }
  });
});

describe("workbench heuristic diagnosis signals", () => {
  const item = (
    id: string,
    rank: number,
    title: string,
    category: string,
  ) => ({
    item_id: id,
    title,
    rank,
    score: 1 - rank * 0.1,
    category,
  });

  it("detects category drift and data inclination", () => {
    const result = buildHeuristicWorkbenchDiagnosis({
      query: "蓝牙耳机",
      before_items: [
        item("a", 1, "蓝牙耳机 Pro", "耳机"),
        item("b", 2, "蓝牙耳机 Lite", "耳机"),
        item("c", 3, "蓝牙耳机 Max", "耳机"),
      ],
      after_items: [
        item("x", 1, "蓝牙耳机 保护套", "配件"),
        item("y", 2, "蓝牙耳机 收纳盒", "配件"),
        item("z", 3, "蓝牙耳机 数据线", "配件"),
      ],
    });
    expect(result.root_cause).toBe("category_drift");
    expect(result.issues).toContain("category_drift");
    expect(result.root_cause_inclination).toBe("data");
    expect(result.suggested_rule).toMatchObject({
      type: "boost",
      payload: expect.objectContaining({ scope: "categories", values: ["耳机"] }),
    });
  });

  it("detects relevance drift caused by rewrite/synonym rules", () => {
    const result = buildHeuristicWorkbenchDiagnosis({
      query: "蓝牙耳机",
      effective_query: "蓝牙耳机 配件",
      expanded_queries: ["配件"],
      before_items: [
        item("a", 1, "蓝牙耳机 Pro", "耳机"),
        item("b", 2, "蓝牙耳机 Lite", "耳机"),
        item("c", 3, "蓝牙耳机 Max", "耳机"),
      ],
      after_items: [
        item("x", 1, "手机壳", "配件"),
        item("y", 2, "充电线", "配件"),
        item("z", 3, "贴膜", "配件"),
      ],
      matched_rules: [
        {
          id: "rul_syn",
          type: "synonym",
          match_mode: "contains",
          match_pattern: "蓝牙耳机",
          priority: 100,
          payload: { direction: "two_way", terms: ["蓝牙耳机", "配件"] },
          group_name: null,
          ruleset_id: "rs_1",
          ruleset_slug: "main",
          ruleset_version: "rp-v1",
        },
      ],
    });
    expect(result.root_cause).toBe("relevance_drift");
    expect(result.issues).toContain("relevance_drift");
    expect(result.root_cause_inclination).toBe("rule");
    expect(result.suggested_rule.type).toBe("rewrite");
  });

  it("detects ranking anomalies and blocklist/rule false positives", () => {
    const ranking = buildHeuristicWorkbenchDiagnosis({
      query: "蓝牙耳机",
      before_items: [
        item("a", 1, "蓝牙耳机 A", "耳机"),
        item("b", 2, "蓝牙耳机 B", "耳机"),
        item("c", 3, "蓝牙耳机 C", "耳机"),
      ],
      after_items: [
        item("a", 1, "蓝牙耳机 A", "耳机"),
        item("b", 2, "蓝牙耳机 B", "耳机"),
        item("c", 3, "蓝牙耳机 C", "耳机"),
      ],
      serp_diff: {
        query: "蓝牙耳机",
        effective_query: "蓝牙耳机",
        expanded_queries: [],
        items: [
          {
            item_id: "c",
            title: "蓝牙耳机 C",
            category: "耳机",
            brand: "",
            shop_id: "",
            price: 0,
            image_url: "",
            before_rank: 5,
            after_rank: 1,
            movement: "up",
            rank_delta: 4,
            before_score: 0.5,
            after_score: 1,
            score_delta: 0.5,
            matched_rules: [],
          },
        ],
        blocked_items: [],
        matched_rules: [],
        conflicts: { blocking: [], warnings: [], conflicts: [] },
        warnings: [],
        policy_blocked: false,
      },
    });
    expect(ranking.root_cause).toBe("ranking_anomaly");
    expect(ranking.root_cause_inclination).toBe("ranking");
    expect(ranking.suggested_rule).toMatchObject({ type: "boost" });

    const blocked = buildHeuristicWorkbenchDiagnosis({
      query: "蓝牙耳机",
      before_items: [
        item("a", 1, "蓝牙耳机 A", "耳机"),
        item("b", 2, "蓝牙耳机 B", "耳机"),
      ],
      after_items: [item("b", 1, "蓝牙耳机 B", "耳机")],
      blocked_item_ids: ["a"],
      policy_blocked: false,
      rule_details: [
        {
          rule_id: "rul_block",
          type: "block",
          match_mode: "contains",
          match_pattern: "蓝牙耳机",
          priority: 100,
          payload: { scope: "items", values: ["a"] },
          group_name: null,
          ruleset_id: "rs_1",
          ruleset_slug: "main",
          ruleset_version: "rp-v1",
        },
      ],
    });
    expect(blocked.root_cause).toBe("rule_false_positive");
    expect(blocked.root_cause_inclination).toBe("rule");

    const policyBlocked = buildHeuristicWorkbenchDiagnosis({
      query: "违禁测试词",
      before_items: [item("a", 1, "商品 A", "耳机")],
      after_items: [],
      policy_blocked: true,
    });
    expect(policyBlocked.root_cause).toBe("zero_result");
    expect(policyBlocked.issues).toEqual(
      expect.arrayContaining(["zero_result", "rule_false_positive"]),
    );
    expect(policyBlocked.root_cause_inclination).toBe("blocklist");
  });

  it("supports dual-version baseline vs candidate comparison including bare engine", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    try {
      const seeded = await seedTenant(api.db);
      const { headers, project } = await setupProject(api, seeded.token);
      const ruleset = await createRuleset(api, headers, project.id);
      await addRule(api, headers, ruleset.id, {
        type: "synonym",
        match: { mode: "contains", pattern: "耳机" },
        priority: 100,
        payload: { direction: "two_way", terms: ["耳机", "耳麦"] },
      });

      const res = await getJson(
        api,
        `/v1/platform/workbench/query?project_id=${project.id}&query=${encodeURIComponent("蓝牙耳机")}&baseline_bare=true&candidate_ruleset_id=${ruleset.id}&candidate_ruleset_mode=draft`,
        headers,
      );
      expect(res.status).toBe(200);
      expect(res.body.comparison).toBeTruthy();
      expect(res.body.comparison.baseline.selection.ruleset).toMatchObject({
        version: null,
        source: "none",
      });
      expect(res.body.comparison.baseline.matched_rules).toEqual([]);
      expect(res.body.comparison.candidate.selection.ruleset).toMatchObject({
        ruleset_id: ruleset.id,
        source: "draft",
      });
      expect(res.body.comparison.candidate.matched_rules.length).toBeGreaterThan(0);
      expect(res.body.engine.baseline_selection).toEqual(
        res.body.comparison.baseline.selection,
      );
      expect(res.body.engine.candidate_selection).toEqual(
        res.body.comparison.candidate.selection,
      );
      expect(res.body.engine.serp_diff).toBeTruthy();
    } finally {
      await api.close();
    }
  });
});
