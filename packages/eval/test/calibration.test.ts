import { describe, expect, it } from "vitest";
import type { PlatformDatabase } from "@verqua/platform";
import { createEvalRoutes } from "../src/index.js";
import {
  createEvalTestDb,
  makeFakeLlmClient,
  SESSION_SECRET,
  seedEvalTenant,
} from "./helpers.js";

function auth(token: string) {
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

async function setup() {
  const db: PlatformDatabase = await createEvalTestDb();
  const seeded = await seedEvalTenant(db);
  const llmClient = makeFakeLlmClient((_system, user) => {
    const payload = JSON.parse(user) as { item?: { item_id?: string; title?: string } };
    const key = payload.item?.item_id ?? payload.item?.title ?? "";
    if (key.includes("sku_2")) {
      return { grade: 0, reason: "低质", confidence: 0.9, symptom_tags: [] };
    }
    return { grade: 3, reason: "相关", confidence: 0.9, symptom_tags: [] };
  });
  const app = createEvalRoutes({
    db,
    sessionSecret: SESSION_SECRET,
    llmClient,
  });
  return { db, token: seeded.token, app };
}

describe("gold labels and LLM calibration", () => {
  it("manages gold labels and persists calibration metrics against gold labels", async () => {
    const ctx = await setup();
    const projectRes = await ctx.app.request("/projects", {
      method: "POST",
      headers: auth(ctx.token),
      body: JSON.stringify({ name: "Calibration Project", grading_levels: 4 }),
    });
    const project = (await projectRes.json()) as { id: string };
    const projectId = project.id;

    const emptyCalibration = await ctx.app.request(`/projects/${projectId}/calibrations`, {
      method: "POST",
      headers: auth(ctx.token),
      body: JSON.stringify({}),
    });
    expect(emptyCalibration.status).toBe(422);
    expect(await emptyCalibration.json()).toEqual({ error: "gold_labels_empty" });

    const createLabels = await ctx.app.request(`/projects/${projectId}/gold-labels`, {
      method: "POST",
      headers: auth(ctx.token),
      body: JSON.stringify({
        labels: [
          { query: "蓝牙耳机", item_id: "sku_1", title: "蓝牙耳机 Pro", grade: 3 },
          { query: "蓝牙耳机", item_id: "sku_2", title: "低质配件", grade: 0, symptom_tags: ["category_mismatch"] },
        ],
      }),
    });
    expect(createLabels.status).toBe(201);
    const labelsBody = (await createLabels.json()) as {
      upserted: number;
      items: Array<{ id: string; item_id: string; grade: number; query: string }>;
    };
    expect(labelsBody.upserted).toBe(2);
    expect(labelsBody.items).toHaveLength(2);
    expect(labelsBody.items.find((item) => item.item_id === "sku_1")).toMatchObject({
      grade: 3,
      query: "蓝牙耳机",
    });

    const listed = await ctx.app.request(`/projects/${projectId}/gold-labels`, {
      headers: auth(ctx.token),
    });
    expect(listed.status).toBe(200);
    expect(((await listed.json()) as { items: unknown[] }).items).toHaveLength(2);

    const calibrationRes = await ctx.app.request(`/projects/${projectId}/calibrations`, {
      method: "POST",
      headers: auth(ctx.token),
      body: JSON.stringify({ kappa_threshold: 0.5 }),
    });
    expect(calibrationRes.status).toBe(201);
    const calibration = (await calibrationRes.json()) as Record<string, unknown>;
    expect(calibration).toMatchObject({
      status: "done",
      kappa: 1,
      accuracy: 1,
      passed: true,
      sample_count: 2,
      kappa_threshold: 0.5,
    });
    expect(typeof calibration.ece).toBe("number");
    const matrix = calibration.confusion_matrix as number[][];
    expect(matrix).toHaveLength(4);
    expect(matrix[0]?.[0]).toBe(1);
    expect(matrix[3]?.[3]).toBe(1);

    const runsRes = await ctx.app.request(`/projects/${projectId}/calibrations`, {
      headers: auth(ctx.token),
    });
    expect(runsRes.status).toBe(200);
    const runs = (await runsRes.json()) as { items: Array<{ id: string }> };
    expect(runs.items).toHaveLength(1);
    expect(runs.items[0]!.id).toBe(calibration.id);

    const labelId = labelsBody.items.find((item) => item.item_id === "sku_2")!.id;
    const removed = await ctx.app.request(
      `/projects/${projectId}/gold-labels/${labelId}`,
      { method: "DELETE", headers: auth(ctx.token) },
    );
    expect(removed.status).toBe(200);
    const afterDelete = await ctx.app.request(`/projects/${projectId}/gold-labels`, {
      headers: auth(ctx.token),
    });
    expect(((await afterDelete.json()) as { items: unknown[] }).items).toHaveLength(1);
  });
});
