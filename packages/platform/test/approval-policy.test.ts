import { beforeEach, describe, expect, it } from "vitest";
import {
  createPlatformRoutes,
  getProjectApprovalPolicy,
  normalizeProjectApprovalPolicy,
  signSessionToken,
  type PlatformDatabase,
} from "../src/index.js";
import {
  addMember,
  createTestDb,
  seedTenant,
  TENANT_ID,
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
} from "./helpers.js";

async function setup() {
  const db = await createTestDb();
  await seedTenant(db);
  await addMember(db, {
    id: "usr_editor",
    email: "editor@example.com",
    role: "editor",
    passwordHash: "unused",
  });
  const app = createPlatformRoutes({
    db,
    sessionSecret: TEST_SESSION_SECRET,
    encryptionKey: TEST_ENCRYPTION_KEY,
  });
  const owner = signSessionToken(
    { userId: "usr_owner", tenantId: TENANT_ID, role: "owner" },
    TEST_SESSION_SECRET,
  );
  const editor = signSessionToken(
    { userId: "usr_editor", tenantId: TENANT_ID, role: "editor" },
    TEST_SESSION_SECRET,
  );
  return { db, app, owner, editor };
}

function auth(token: string): { authorization: string; "content-type": string } {
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

describe("project approval policy", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;

  beforeEach(async () => {
    ctx = await setup();
  });

  it("normalizes unknown or empty policies to dual_review", () => {
    expect(normalizeProjectApprovalPolicy("{}")).toEqual({ mode: "dual_review" });
    expect(normalizeProjectApprovalPolicy(null)).toEqual({ mode: "dual_review" });
    expect(normalizeProjectApprovalPolicy("not-json")).toEqual({ mode: "dual_review" });
    expect(normalizeProjectApprovalPolicy('{"mode":"self_review"}')).toEqual({
      mode: "self_review",
    });
    expect(normalizeProjectApprovalPolicy('{"mode":"bogus"}')).toEqual({
      mode: "dual_review",
    });
  });

  it("defaults created projects to dual_review and exposes approval_policy in list/detail", async () => {
    const created = await ctx.app.request("/projects", {
      method: "POST",
      headers: auth(ctx.owner),
      body: JSON.stringify({ slug: "main", name: "Main Search" }),
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as {
      item: { id: string; approval_policy: { mode: string } };
    };
    expect(createdBody.item.approval_policy).toEqual({ mode: "dual_review" });

    const projectId = createdBody.item.id;
    expect(await getProjectApprovalPolicy(ctx.db, TENANT_ID, projectId)).toEqual({
      mode: "dual_review",
    });

    const patched = await ctx.app.request(`/projects/${projectId}`, {
      method: "PATCH",
      headers: auth(ctx.owner),
      body: JSON.stringify({ approval_policy: { mode: "self_review" } }),
    });
    expect(patched.status).toBe(200);
    const patchedBody = (await patched.json()) as {
      item: { approval_policy: { mode: string } };
    };
    expect(patchedBody.item.approval_policy).toEqual({ mode: "self_review" });

    const detail = await ctx.app.request(`/projects/${projectId}`, {
      headers: { authorization: `Bearer ${ctx.owner}` },
    });
    expect(((await detail.json()) as { item: { approval_policy: { mode: string } } }).item.approval_policy)
      .toEqual({ mode: "self_review" });

    const list = await ctx.app.request("/projects", {
      headers: { authorization: `Bearer ${ctx.owner}` },
    });
    const listBody = (await list.json()) as {
      items: Array<{ id: string; approval_policy: { mode: string } }>;
    };
    expect(listBody.items.find((item) => item.id === projectId)?.approval_policy).toEqual({
      mode: "self_review",
    });

    const audit = await ctx.db.get<{ action: string; detail: string }>(
      "SELECT action, detail FROM audit_logs WHERE tenant_id = ? AND action = 'project.approval_policy_updated' AND resource_id = ? ORDER BY created_at DESC LIMIT 1",
      [TENANT_ID, projectId],
    );
    expect(audit?.action).toBe("project.approval_policy_updated");
    expect(JSON.parse(audit!.detail)).toMatchObject({
      project_id: projectId,
      before: "dual_review",
      after: "self_review",
    });
  });

  it("rejects invalid policy modes and non-admin updates while keeping policy isolated per project", async () => {
    const first = (await (
      await ctx.app.request("/projects", {
        method: "POST",
        headers: auth(ctx.owner),
        body: JSON.stringify({ slug: "search-a", name: "Search A", is_default: true }),
      })
    ).json()) as { item: { id: string } };
    const second = (await (
      await ctx.app.request("/projects", {
        method: "POST",
        headers: auth(ctx.owner),
        body: JSON.stringify({ slug: "search-b", name: "Search B" }),
      })
    ).json()) as { item: { id: string } };

    const invalid = await ctx.app.request(`/projects/${first.item.id}`, {
      method: "PATCH",
      headers: auth(ctx.owner),
      body: JSON.stringify({ approval_policy: { mode: "chaos" } }),
    });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({
      error: "invalid_request",
      field: "approval_policy",
    });

    const malformed = await ctx.app.request(`/projects/${first.item.id}`, {
      method: "PATCH",
      headers: auth(ctx.owner),
      body: JSON.stringify({ approval_policy: "self_review" }),
    });
    expect(malformed.status).toBe(400);

    const forbidden = await ctx.app.request(`/projects/${first.item.id}`, {
      method: "PATCH",
      headers: auth(ctx.editor),
      body: JSON.stringify({ approval_policy: { mode: "self_review" } }),
    });
    expect(forbidden.status).toBe(403);

    const updateFirst = await ctx.app.request(`/projects/${first.item.id}`, {
      method: "PATCH",
      headers: auth(ctx.owner),
      body: JSON.stringify({ approval_policy: { mode: "gate_auto_admit" } }),
    });
    expect(updateFirst.status).toBe(200);
    expect(await getProjectApprovalPolicy(ctx.db, TENANT_ID, first.item.id)).toEqual({
      mode: "gate_auto_admit",
    });
    expect(await getProjectApprovalPolicy(ctx.db, TENANT_ID, second.item.id)).toEqual({
      mode: "dual_review",
    });
    expect(await getProjectApprovalPolicy(ctx.db, TENANT_ID, "missing-project")).toEqual({
      mode: "dual_review",
    });
  });
});
