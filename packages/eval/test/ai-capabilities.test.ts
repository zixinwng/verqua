import { describe, expect, it, vi } from "vitest";
import type { PlatformDatabase } from "@verqua/platform";
import { createEvalRoutes } from "../src/index.js";
import {
  createEvalTestDb,
  SESSION_SECRET,
  seedEvalPlatformProject,
  seedEvalTenant,
} from "./helpers.js";

function auth(token: string) {
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

async function setAiCapabilities(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  capabilities: Record<string, boolean>,
) {
  await db.run(
    "UPDATE projects SET ai_capabilities_json = ? WHERE id = ? AND tenant_id = ?",
    [JSON.stringify(capabilities), projectId, tenantId],
  );
}

function makeSpiedLlmClient() {
  const generateStructured = vi.fn(async (request: {
    system: string;
    user: string;
    parse?: (value: unknown) => unknown;
  }) => {
    const isInsights = request.system.toLowerCase().includes("insight") || request.user.includes("low_score");
    const answer = isInsights
      ? {
          summary: "Summary",
          root_causes: ["cause"],
          recommendations: ["rec"],
        }
      : {
          grade: 3,
          reason: "relevant",
          confidence: 0.95,
          symptom_tags: [],
        };
    const raw = JSON.stringify(answer);
    const data = request.parse ? request.parse(JSON.parse(raw)) : answer;
    return {
      data,
      raw,
      provider: "openai_compatible" as const,
      model: "fake-judge",
      latencyMs: 1,
    };
  });
  return {
    client: {
      provider: "openai_compatible" as const,
      model: "fake-judge",
      generateStructured,
    },
    generateStructured,
  };
}

async function setup() {
  const db = await createEvalTestDb();
  const { tenantId, token } = await seedEvalTenant(db);
  const projectA = await seedEvalPlatformProject(db, {
    projectId: "proj_eval_ai_a",
    slug: "eval-ai-a",
    name: "Eval AI A",
    isDefault: true,
  });
  const projectB = await seedEvalPlatformProject(db, {
    projectId: "proj_eval_ai_b",
    slug: "eval-ai-b",
    name: "Eval AI B",
    isDefault: false,
  });
  const llm = makeSpiedLlmClient();
  const app = createEvalRoutes({
    db,
    sessionSecret: SESSION_SECRET,
    llmClient: llm.client,
  });

  const createSampleRound = async (projectId: string, name: string) => {
    const res = await app.request(`/projects/${projectId}/rounds`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        name,
        mode: "human",
        queries: [
          {
            query: "蓝牙耳机",
            items: [{ item_id: "sku_1", title: "蓝牙耳机 Pro", rank: 1 }],
          },
        ],
      }),
    });
    expect(res.status).toBe(201);
    return (await res.json()) as {
      round: { id: string };
      queries: Array<{ id: string; items: Array<{ id: string }> }>;
    };
  };

  const seedGoldLabel = async (projectId: string) => {
    const res = await app.request(`/projects/${projectId}/gold-labels`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        labels: [{ query: "蓝牙耳机", item_id: "sku_1", title: "蓝牙耳机 Pro", grade: 3 }],
      }),
    });
    expect(res.status).toBe(201);
  };

  const roundA = await createSampleRound(projectA.id, "Round A");
  const roundB = await createSampleRound(projectB.id, "Round B");
  await seedGoldLabel(projectA.id);
  await seedGoldLabel(projectB.id);

  return { db, tenantId, token, app, projectA, projectB, roundA, roundB, llm };
}

describe("eval_assist AI capability guard", () => {
  it.each([
    {
      label: "eval_assist disabled",
      caps: { enabled: true, eval_assist: false },
      expectedMasterDisabled: false,
    },
    {
      label: "master switch disabled",
      caps: { enabled: false, eval_assist: true },
      expectedMasterDisabled: true,
    },
  ])(
    "blocks all 4 AI endpoints with 403 and 0 LLM calls when $label",
    async ({ caps, expectedMasterDisabled }) => {
      const ctx = await setup();
      await setAiCapabilities(ctx.db, ctx.tenantId, ctx.projectA.id, caps);

      const expectedBody = {
        error: "ai_capability_disabled",
        project_id: ctx.projectA.id,
        capability: "eval_assist",
        master_disabled: expectedMasterDisabled,
      };

      const roundFast = await ctx.app.request(`/projects/${ctx.projectA.id}/rounds`, {
        method: "POST",
        headers: auth(ctx.token),
        body: JSON.stringify({
          name: "Fast LLM Round",
          mode: "fast_llm",
          queries: [{ query: "耳机", items: [{ item_id: "sku_1", title: "耳机", rank: 1 }] }],
        }),
      });
      expect(roundFast.status).toBe(403);
      expect(await roundFast.json()).toEqual(expectedBody);

      const roundHybrid = await ctx.app.request(`/projects/${ctx.projectA.id}/rounds`, {
        method: "POST",
        headers: auth(ctx.token),
        body: JSON.stringify({
          name: "Hybrid Async Round",
          mode: "hybrid_async",
          queries: [{ query: "耳机", items: [{ item_id: "sku_1", title: "耳机", rank: 1 }] }],
        }),
      });
      expect(roundHybrid.status).toBe(403);
      expect(await roundHybrid.json()).toEqual(expectedBody);

      const preannotate = await ctx.app.request(`/rounds/${ctx.roundA.round.id}/preannotate`, {
        method: "POST",
        headers: auth(ctx.token),
        body: JSON.stringify({}),
      });
      expect(preannotate.status).toBe(403);
      expect(await preannotate.json()).toEqual(expectedBody);

      const insights = await ctx.app.request(`/rounds/${ctx.roundA.round.id}/ai-insights`, {
        method: "POST",
        headers: auth(ctx.token),
        body: JSON.stringify({}),
      });
      expect(insights.status).toBe(403);
      expect(await insights.json()).toEqual(expectedBody);

      const calibration = await ctx.app.request(`/projects/${ctx.projectA.id}/calibrations`, {
        method: "POST",
        headers: auth(ctx.token),
        body: JSON.stringify({ kappa_threshold: 0.5 }),
      });
      expect(calibration.status).toBe(403);
      expect(await calibration.json()).toEqual(expectedBody);

      expect(ctx.llm.generateStructured).toHaveBeenCalledTimes(0);

      // Non-AI endpoints remain allowed
      const manualRound = await ctx.app.request(`/projects/${ctx.projectA.id}/rounds`, {
        method: "POST",
        headers: auth(ctx.token),
        body: JSON.stringify({
          name: "Manual Round",
          mode: "human",
          queries: [{ query: "耳机", items: [{ item_id: "sku_1", title: "耳机", rank: 1 }] }],
        }),
      });
      expect(manualRound.status).toBe(201);

      const omittedModeRound = await ctx.app.request(`/projects/${ctx.projectA.id}/rounds`, {
        method: "POST",
        headers: auth(ctx.token),
        body: JSON.stringify({
          name: "Omitted Mode Round",
          queries: [{ query: "耳机", items: [{ item_id: "sku_1", title: "耳机", rank: 1 }] }],
        }),
      });
      expect(omittedModeRound.status).toBe(201);

      const listRounds = await ctx.app.request(`/rounds?project_id=${ctx.projectA.id}`, {
        headers: auth(ctx.token),
      });
      expect(listRounds.status).toBe(200);

      const listCalibrations = await ctx.app.request(
        `/projects/${ctx.projectA.id}/calibrations`,
        { headers: auth(ctx.token) },
      );
      expect(listCalibrations.status).toBe(200);

      const judgment = await ctx.app.request("/judgments", {
        method: "POST",
        headers: auth(ctx.token),
        body: JSON.stringify({
          round_id: ctx.roundA.round.id,
          item_row_id: ctx.roundA.queries[0]!.items[0]!.id,
          grade: 2,
          source: "human",
        }),
      });
      expect(judgment.status).toBe(201);

      await ctx.db.close();
    },
  );

  it("returns 404 for unknown project/round rather than 403", async () => {
    const ctx = await setup();
    await setAiCapabilities(ctx.db, ctx.tenantId, ctx.projectA.id, {
      enabled: false,
      eval_assist: false,
    });

    const missingRoundProject = await ctx.app.request("/projects/missing_proj/rounds", {
      method: "POST",
      headers: auth(ctx.token),
      body: JSON.stringify({
        name: "Fast LLM",
        mode: "fast_llm",
        queries: [{ query: "耳机", items: [{ item_id: "sku_1", title: "耳机", rank: 1 }] }],
      }),
    });
    expect(missingRoundProject.status).toBe(404);

    const missingPreannotate = await ctx.app.request("/rounds/missing_round/preannotate", {
      method: "POST",
      headers: auth(ctx.token),
      body: JSON.stringify({}),
    });
    expect(missingPreannotate.status).toBe(404);

    const missingInsights = await ctx.app.request("/rounds/missing_round/ai-insights", {
      method: "POST",
      headers: auth(ctx.token),
      body: JSON.stringify({}),
    });
    expect(missingInsights.status).toBe(404);

    const missingCalib = await ctx.app.request("/projects/missing_proj/calibrations", {
      method: "POST",
      headers: auth(ctx.token),
      body: JSON.stringify({}),
    });
    expect(missingCalib.status).toBe(404);

    await ctx.db.close();
  });

  it("isolates eval_assist settings per project", async () => {
    const ctx = await setup();
    await setAiCapabilities(ctx.db, ctx.tenantId, ctx.projectA.id, {
      enabled: true,
      eval_assist: false,
    });
    await setAiCapabilities(ctx.db, ctx.tenantId, ctx.projectB.id, {
      enabled: true,
      eval_assist: true,
    });

    // Project A is blocked
    const blockedA = await ctx.app.request(`/rounds/${ctx.roundA.round.id}/preannotate`, {
      method: "POST",
      headers: auth(ctx.token),
      body: JSON.stringify({}),
    });
    expect(blockedA.status).toBe(403);
    expect(await blockedA.json()).toEqual({
      error: "ai_capability_disabled",
      project_id: ctx.projectA.id,
      capability: "eval_assist",
      master_disabled: false,
    });
    expect(ctx.llm.generateStructured).toHaveBeenCalledTimes(0);

    // Project B remains allowed for all 4 endpoints
    const roundB = await ctx.app.request(`/projects/${ctx.projectB.id}/rounds`, {
      method: "POST",
      headers: auth(ctx.token),
      body: JSON.stringify({
        name: "B Fast LLM",
        mode: "fast_llm",
        queries: [{ query: "耳机", items: [{ item_id: "sku_1", title: "耳机", rank: 1 }] }],
      }),
    });
    expect(roundB.status).toBe(201);

    const preannotateB = await ctx.app.request(`/rounds/${ctx.roundB.round.id}/preannotate`, {
      method: "POST",
      headers: auth(ctx.token),
      body: JSON.stringify({}),
    });
    expect(preannotateB.status).toBe(200);
    expect(ctx.llm.generateStructured).toHaveBeenCalled();

    const calibB = await ctx.app.request(`/projects/${ctx.projectB.id}/calibrations`, {
      method: "POST",
      headers: auth(ctx.token),
      body: JSON.stringify({ kappa_threshold: 0.5 }),
    });
    expect(calibB.status).toBe(201);

    const insightsB = await ctx.app.request(`/rounds/${ctx.roundB.round.id}/ai-insights`, {
      method: "POST",
      headers: auth(ctx.token),
      body: JSON.stringify({}),
    });
    expect(insightsB.status).toBe(200);

    await ctx.db.close();
  });
});
