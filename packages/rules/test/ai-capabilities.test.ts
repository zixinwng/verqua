import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainEventBus, type LlmClient, type PlatformDatabase } from "@verqua/platform";
import { createRulesRoutes, type AutopilotClusterContext } from "../src/index.js";
import {
  OWNER_ID,
  PROJECT_ID,
  TENANT_ID,
  TEST_SESSION_SECRET,
  postJson,
  sessionToken,
  setupRulesDb,
} from "./helpers.js";

const PROJECT_B_ID = "proj_rules_b";

const defaultCluster: AutopilotClusterContext = {
  cluster_id: "clu_ai_cap",
  title: "降噪耳机同义词缺失",
  status: "attributed",
  root_cause_category: "synonym",
  root_cause_summary: "缺少双向同义词",
  affected_pv: 1200,
  case_count: 2,
  representative_queries: [{ query: "降噪耳机" }],
};

function makeSpyLlm() {
  const generateStructured = vi.fn(async <T>() => {
    const raw = {
      rules: [
        {
          type: "synonym",
          match: { mode: "contains", pattern: "降噪耳机" },
          priority: 100,
          payload: { direction: "two_way", terms: ["降噪耳机", "主动降噪耳机"] },
          confidence: 0.9,
          reason: "同义词补全",
        },
      ],
    };
    return {
      data: raw as T,
      raw: JSON.stringify(raw),
      provider: "openai_compatible",
      model: "spy-model",
      latencyMs: 1,
    };
  });
  const llmClient: LlmClient = {
    provider: "openai_compatible",
    model: "spy-model",
    generateStructured,
  };
  return { llmClient, generateStructured };
}

async function setProjectAiCapabilities(
  db: PlatformDatabase,
  projectId: string,
  capabilities: Record<string, boolean>,
) {
  await db.run(
    "UPDATE projects SET ai_capabilities_json = ? WHERE id = ? AND tenant_id = ?",
    [JSON.stringify(capabilities), projectId, TENANT_ID],
  );
}

describe("rules AI capability guards (autopilot)", () => {
  let db: PlatformDatabase;
  let token: string;
  let llmSpy: ReturnType<typeof makeSpyLlm>;
  let app: ReturnType<typeof createRulesRoutes>;

  beforeEach(async () => {
    db = await setupRulesDb();
    const at = "2026-12-15T00:00:00.000Z";
    await db.run(
      `INSERT INTO projects
        (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
         field_mapping_json, status, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, NULL, NULL, '{}', 'active', ?, ?, ?)`,
      [PROJECT_B_ID, TENANT_ID, "secondary-search", "Secondary Search", false, at, at],
    );
    token = sessionToken(OWNER_ID, TENANT_ID);
    llmSpy = makeSpyLlm();
    app = createRulesRoutes({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      eventBus: new DomainEventBus({ db }),
      llmClient: llmSpy.llmClient,
      autopilotPorts: {
        listActiveClusters: async () => [defaultCluster],
        getCluster: async (_tenantId, _projectId, clusterId) =>
          clusterId === defaultCluster.cluster_id ? defaultCluster : null,
      },
    });
  });

  async function seedRunAndSuggestion(projectId = PROJECT_ID) {
    const sugRes = await app.request(
      "/ai/suggestions",
      postJson({ project_id: projectId, query: "降噪耳机" }, token),
    );
    expect(sugRes.status).toBe(201);
    const suggestion = (await sugRes.json()) as { suggestion_id: string };

    const runRes = await app.request(
      "/autopilot/runs",
      postJson(
        {
          project_id: projectId,
          source_cluster_id: defaultCluster.cluster_id,
          query: "降噪耳机",
          mode: "suggest",
        },
        token,
      ),
    );
    expect(runRes.status).toBe(201);
    const run = (await runRes.json()) as { run_id: string; ruleset_id: string };
    return { suggestionId: suggestion.suggestion_id, runId: run.run_id, rulesetId: run.ruleset_id };
  }

  for (const mode of [
    {
      label: "autopilot=false",
      caps: { enabled: true, autopilot: false },
      expectedMasterDisabled: false,
    },
    {
      label: "master enabled=false",
      caps: { enabled: false, autopilot: true },
      expectedMasterDisabled: true,
    },
  ]) {
    it(`blocks all 5 AI endpoints with 403 and 0 LLM calls when ${mode.label}`, async () => {
      const { runId, rulesetId, suggestionId } = await seedRunAndSuggestion(PROJECT_ID);
      llmSpy.generateStructured.mockClear();

      await setProjectAiCapabilities(db, PROJECT_ID, mode.caps);

      const expectedBody = {
        error: "ai_capability_disabled",
        project_id: PROJECT_ID,
        capability: "autopilot",
        master_disabled: mode.expectedMasterDisabled,
      };

      const patrolRes = await app.request(
        "/autopilot/patrol",
        postJson({ project_id: PROJECT_ID }, token),
      );
      expect(patrolRes.status).toBe(403);
      expect(await patrolRes.json()).toEqual(expectedBody);

      const runsByProjectRes = await app.request(
        "/autopilot/runs",
        postJson({ project_id: PROJECT_ID, query: "蓝牙耳机" }, token),
      );
      expect(runsByProjectRes.status).toBe(403);
      expect(await runsByProjectRes.json()).toEqual(expectedBody);

      const runsByRulesetRes = await app.request(
        "/autopilot/runs",
        postJson({ ruleset_id: rulesetId, query: "蓝牙耳机" }, token),
      );
      expect(runsByRulesetRes.status).toBe(403);
      expect(await runsByRulesetRes.json()).toEqual(expectedBody);

      const runsBySuggestionRes = await app.request(
        "/autopilot/runs",
        postJson({ suggestion_id: suggestionId, query: "蓝牙耳机" }, token),
      );
      expect(runsBySuggestionRes.status).toBe(403);
      expect(await runsBySuggestionRes.json()).toEqual(expectedBody);

      const resumeRes = await app.request(
        `/autopilot/runs/${runId}/resume`,
        postJson({}, token),
      );
      expect(resumeRes.status).toBe(403);
      expect(await resumeRes.json()).toEqual(expectedBody);

      const tuneRes = await app.request(
        `/autopilot/runs/${runId}/tune`,
        postJson({ rules: [{ index: 0, priority: 200 }] }, token),
      );
      expect(tuneRes.status).toBe(403);
      expect(await tuneRes.json()).toEqual(expectedBody);

      const suggestByProjectRes = await app.request(
        "/ai/suggestions",
        postJson({ project_id: PROJECT_ID, query: "蓝牙耳机" }, token),
      );
      expect(suggestByProjectRes.status).toBe(403);
      expect(await suggestByProjectRes.json()).toEqual(expectedBody);

      const suggestByRulesetRes = await app.request(
        "/ai/suggestions",
        postJson({ ruleset_id: rulesetId, query: "蓝牙耳机" }, token),
      );
      expect(suggestByRulesetRes.status).toBe(403);
      expect(await suggestByRulesetRes.json()).toEqual(expectedBody);

      const suggestDefaultRes = await app.request(
        "/ai/suggestions",
        postJson({ query: "蓝牙耳机" }, token),
      );
      expect(suggestDefaultRes.status).toBe(403);
      expect(await suggestDefaultRes.json()).toEqual(expectedBody);

      expect(llmSpy.generateStructured).toHaveBeenCalledTimes(0);
    });
  }

  it("isolates capabilities per project (project A disabled, project B allowed)", async () => {
    await setProjectAiCapabilities(db, PROJECT_ID, { enabled: true, autopilot: false });
    await setProjectAiCapabilities(db, PROJECT_B_ID, { enabled: true, autopilot: true });

    const blockedRes = await app.request(
      "/ai/suggestions",
      postJson({ project_id: PROJECT_ID, query: "降噪耳机" }, token),
    );
    expect(blockedRes.status).toBe(403);
    expect(llmSpy.generateStructured).toHaveBeenCalledTimes(0);

    const allowedRes = await app.request(
      "/ai/suggestions",
      postJson({ project_id: PROJECT_B_ID, query: "降噪耳机" }, token),
    );
    expect(allowedRes.status).toBe(201);
    expect(llmSpy.generateStructured).toHaveBeenCalledTimes(1);

    const allowedRunRes = await app.request(
      "/autopilot/runs",
      postJson({ project_id: PROJECT_B_ID, query: "降噪耳机", mode: "suggest" }, token),
    );
    expect(allowedRunRes.status).toBe(201);
    expect(llmSpy.generateStructured).toHaveBeenCalledTimes(2);
  });

  it("returns 404 rather than 403 for nonexistent run/ruleset/suggestion IDs even when disabled", async () => {
    await setProjectAiCapabilities(db, PROJECT_ID, { enabled: false, autopilot: false });

    const resumeMissing = await app.request(
      "/autopilot/runs/run_missing/resume",
      postJson({}, token),
    );
    expect(resumeMissing.status).toBe(404);

    const tuneMissing = await app.request(
      "/autopilot/runs/run_missing/tune",
      postJson({ rules: [] }, token),
    );
    expect(tuneMissing.status).toBe(404);

    const runMissingRuleset = await app.request(
      "/autopilot/runs",
      postJson({ ruleset_id: "rs_missing", query: "降噪耳机" }, token),
    );
    expect(runMissingRuleset.status).toBe(404);

    const runMissingSuggestion = await app.request(
      "/autopilot/runs",
      postJson({ suggestion_id: "sug_missing", query: "降噪耳机" }, token),
    );
    expect(runMissingSuggestion.status).toBe(404);
  });

  it("allows list, adopt, cancel, and dismiss when autopilot is disabled", async () => {
    const { runId, suggestionId } = await seedRunAndSuggestion(PROJECT_ID);
    await setProjectAiCapabilities(db, PROJECT_ID, { enabled: true, autopilot: false });
    llmSpy.generateStructured.mockClear();

    const listRes = await app.request(`/autopilot/runs?project_id=${PROJECT_ID}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(listRes.status).toBe(200);

    const adoptRes = await app.request(
      `/autopilot/runs/${runId}/adopt`,
      postJson({ request_gate: false }, token),
    );
    expect(adoptRes.status).toBe(200);

    const dismissSugRes = await app.request(
      `/ai/suggestions/${suggestionId}/dismiss`,
      postJson({}, token),
    );
    expect(dismissSugRes.status).toBe(200);

    const dismissRunRes = await app.request(
      `/autopilot/runs/${runId}/dismiss`,
      postJson({ reason: "not needed" }, token),
    );
    expect([200, 409]).toContain(dismissRunRes.status);

    expect(llmSpy.generateStructured).toHaveBeenCalledTimes(0);
  });

  it("filters GET /rulesets by status alias matching lifecycle_status", async () => {
    const createRes = await app.request(
      "/rulesets",
      postJson(
        { project_id: PROJECT_ID, slug: "rs-active", name: "Active RS", kind: "overlay" },
        token,
      ),
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { id: string };
    await db.run("UPDATE rule_sets SET lifecycle_status = 'archived' WHERE id = ?", [created.id]);

    const archivedRes = await app.request(
      `/rulesets?project_id=${PROJECT_ID}&status=archived`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect(archivedRes.status).toBe(200);
    const archivedBody = (await archivedRes.json()) as { items: Array<{ id: string }> };
    expect(archivedBody.items.map((item) => item.id)).toEqual([created.id]);

    const activeRes = await app.request(
      `/rulesets?project_id=${PROJECT_ID}&status=active`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    const activeBody = (await activeRes.json()) as { items: Array<{ id: string }> };
    expect(activeBody.items.some((item) => item.id === created.id)).toBe(false);
  });
});
