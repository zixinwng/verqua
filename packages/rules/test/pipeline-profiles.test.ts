import { describe, expect, it } from "vitest";
import { createRulesRoutes } from "../src/index.js";
import {
  APPROVER_ID,
  OWNER_ID,
  PROJECT_ID,
  seedRulesToken,
  sessionToken,
  setupRulesDb,
  TEST_SESSION_SECRET,
} from "./helpers.js";

const PROJECT_ID_2 = "proj_rules_second";

function headers(userId = OWNER_ID): Record<string, string> {
  return {
    authorization: `Bearer ${sessionToken(userId)}`,
    "content-type": "application/json",
  };
}

async function createSecondProject(db: Awaited<ReturnType<typeof setupRulesDb>>) {
  const at = "2026-12-15T00:00:00.000Z";
  await db.run(
    `INSERT INTO projects
      (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
       field_mapping_json, status, is_default, created_at, updated_at)
     VALUES (?, ?, ?, ?, NULL, NULL, NULL, '{}', 'active', ?, ?, ?)`,
    [PROJECT_ID_2, "ten_rules", "second-search", "Second Search", false, at, at],
  );
}

const customStages = [
  { stage_id: "query_rules", kind: "rule_hook", hook: "pre_recall" },
  { stage_id: "recall", kind: "recall", provider: "adapter" },
  {
    stage_id: "rerank",
    kind: "rerank",
    provider: "model_rerank",
    failure_policy: "fail_open",
    tunables: { top_n: { type: "number", default: 20, min: 1, max: 100 } },
  },
  { stage_id: "finalize", kind: "rule_hook", hook: "finalize" },
];

describe("pipeline profile control plane routes", () => {
  it("supports draft CRUD, immutable publish, delivery ETag and rollback", async () => {
    const db = await setupRulesDb();
    const app = createRulesRoutes({ db, sessionSecret: TEST_SESSION_SECRET });
    await createSecondProject(db);

    const createRes = await app.request("/pipeline/profiles", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ project_id: PROJECT_ID, slug: "rerank-v2", name: "Rerank V2" }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as any;
    expect(created).toMatchObject({
      slug: "rerank-v2",
      name: "Rerank V2",
      active_version: null,
      draft_version: "pl-rerank-v2-v1",
    });
    expect(created.draft.stages).toHaveLength(6);
    const profileId = created.id as string;

    const patchRes = await app.request(`/pipeline/profiles/${profileId}`, {
      method: "PATCH",
      headers: headers(),
      body: JSON.stringify({ stages: customStages }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as any;
    expect(patched.draft.stages).toHaveLength(4);

    const deliveryToken = await seedRulesToken(db, ["delivery:read"]);
    const delivery = (query = `?project_id=${PROJECT_ID}`, extraHeaders: Record<string, string> = {}) =>
      app.request(`/delivery/pipelines/active${query}`, {
        headers: {
          authorization: `Bearer ${deliveryToken}`,
          ...extraHeaders,
        },
      });

    const beforePublish = await delivery();
    expect(beforePublish.status).toBe(200);
    expect(((await beforePublish.json()) as any).profiles).toEqual([]);

    const releaseV1 = await app.request(`/pipeline/profiles/${profileId}/releases`, {
      method: "POST",
      headers: headers(OWNER_ID),
    });
    expect(releaseV1.status).toBe(201);
    const v1Draft = (await releaseV1.json()) as any;
    expect(v1Draft.version.pipeline_version).toBe("pl-rerank-v2-v1");
    expect(v1Draft.version.status).toBe("draft");
    expect(v1Draft.profile.draft_version).toBe("pl-rerank-v2-v2");
    await app.request("/pipeline/versions/pl-rerank-v2-v1/submit-approval", {
      method: "POST",
      headers: headers(OWNER_ID),
    });
    await app.request("/pipeline/versions/pl-rerank-v2-v1/approve", {
      method: "POST",
      headers: headers(APPROVER_ID),
    });
    const activateV1 = await app.request("/pipeline/versions/pl-rerank-v2-v1/activate", {
      method: "POST",
      headers: headers(APPROVER_ID),
    });
    expect(activateV1.status).toBe(200);
    const v1 = (await activateV1.json()) as any;
    expect(v1.profile.active_version).toBe("pl-rerank-v2-v1");

    const delivered = await delivery();
    expect(delivered.status).toBe(200);
    const etag = delivered.headers.get("etag");
    expect(etag).toMatch(/^"pls-[0-9a-f]{16}"$/u);
    const deliveredBody = (await delivered.json()) as any;
    expect(deliveredBody.profiles).toHaveLength(1);
    expect(deliveredBody.profiles[0]).toMatchObject({
      pipeline_id: "rerank-v2",
      pipeline_version: "pl-rerank-v2-v1",
    });
    expect(deliveredBody.profiles[0].stages.map((stage: any) => stage.stage_id)).toEqual([
      "query_rules",
      "recall",
      "rerank",
      "finalize",
    ]);

    const notModified = await delivery(`?project_id=${PROJECT_ID}`, {
      "if-none-match": etag!,
    });
    expect(notModified.status).toBe(304);

    const editedDraft = await app.request(`/pipeline/profiles/${profileId}`, {
      method: "PATCH",
      headers: headers(),
      body: JSON.stringify({
        stages: customStages.map((stage) => ({ ...stage })),
        description: "draft edit",
      }),
    });
    expect(editedDraft.status).toBe(200);
    const stillV1 = (await (await delivery()).json()) as any;
    expect(stillV1.profiles[0].pipeline_version).toBe("pl-rerank-v2-v1");

    const releaseV2 = await app.request(`/pipeline/profiles/${profileId}/releases`, {
      method: "POST",
      headers: headers(OWNER_ID),
    });
    expect(releaseV2.status).toBe(201);
    expect(((await releaseV2.json()) as any).version.pipeline_version).toBe("pl-rerank-v2-v2");
    await app.request("/pipeline/versions/pl-rerank-v2-v2/submit-approval", {
      method: "POST",
      headers: headers(OWNER_ID),
    });
    await app.request("/pipeline/versions/pl-rerank-v2-v2/approve", {
      method: "POST",
      headers: headers(APPROVER_ID),
    });
    await app.request("/pipeline/versions/pl-rerank-v2-v2/activate", {
      method: "POST",
      headers: headers(APPROVER_ID),
    });

    const versionsRes = await app.request(`/pipeline/profiles/${profileId}/versions`, {
      headers: headers(),
    });
    expect(versionsRes.status).toBe(200);
    const versions = ((await versionsRes.json()) as any).items as any[];
    expect(versions.map((version) => [version.pipeline_version, version.status])).toEqual([
      ["pl-rerank-v2-v2", "active"],
      ["pl-rerank-v2-v1", "superseded"],
    ]);

    const rollbackRes = await app.request(
      `/pipeline/profiles/${profileId}/versions/pl-rerank-v2-v1/activate`,
      { method: "POST", headers: headers() },
    );
    expect(rollbackRes.status).toBe(200);
    const rollback = (await rollbackRes.json()) as any;
    expect(rollback.profile.active_version).toBe("pl-rerank-v2-v1");

    const rolled = (await (await delivery()).json()) as any;
    expect(rolled.profiles[0].pipeline_version).toBe("pl-rerank-v2-v1");
  });

  it("rejects invalid drafts without mutating stored state and enforces project isolation", async () => {
    const db = await setupRulesDb();
    const app = createRulesRoutes({ db, sessionSecret: TEST_SESSION_SECRET });
    await createSecondProject(db);

    const createRes = await app.request("/pipeline/profiles", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ project_id: PROJECT_ID, slug: "main", name: "Main" }),
    });
    const profile = (await createRes.json()) as any;

    const invalid = await app.request(`/pipeline/profiles/${profile.id}`, {
      method: "PATCH",
      headers: headers(),
      body: JSON.stringify({
        stages: [
          { stage_id: "same", kind: "recall", provider: "adapter" },
          { stage_id: "same", kind: "recall", provider: "adapter" },
        ],
      }),
    });
    expect(invalid.status).toBe(422);
    expect(((await invalid.json()) as any).error).toBe("invalid_pipeline");

    const afterInvalid = (await (
      await app.request(`/pipeline/profiles/${profile.id}`, { headers: headers() })
    ).json()) as any;
    expect(afterInvalid.draft.stages).toHaveLength(6);

    const second = await app.request("/pipeline/profiles", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ project_id: PROJECT_ID_2, slug: "second", name: "Second" }),
    });
    expect(second.status).toBe(201);

    const listFirst = (await (
      await app.request(`/pipeline/profiles?project_id=${PROJECT_ID}`, { headers: headers() })
    ).json()) as any;
    expect(listFirst.items.map((entry: any) => entry.slug)).toEqual(["main"]);
    const listSecond = (await (
      await app.request(`/pipeline/profiles?project_id=${PROJECT_ID_2}`, { headers: headers() })
    ).json()) as any;
    expect(listSecond.items.map((entry: any) => entry.slug)).toEqual(["second"]);

    const del = await app.request(`/pipeline/profiles/${profile.id}`, {
      method: "DELETE",
      headers: headers(),
    });
    expect(del.status).toBe(200);
    const missing = await app.request(`/pipeline/profiles/${profile.id}`, { headers: headers() });
    expect(missing.status).toBe(404);
  });
});
