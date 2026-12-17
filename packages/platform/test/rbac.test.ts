import { beforeEach, describe, expect, it } from "vitest";
import {
  createPlatformRoutes,
  hashPassword,
  resolveProjectRole,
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
  OWNER_ID,
} from "./helpers.js";

async function setup() {
  const db = await createTestDb();
  await seedTenant(db);
  const password = await hashPassword("pass-123");
  await db.run("UPDATE users SET password_hash = ? WHERE id = ?", [password, OWNER_ID]);
  await addMember(db, {
    id: "usr_admin",
    email: "admin@example.com",
    role: "admin",
    passwordHash: password,
  });
  await addMember(db, {
    id: "usr_other",
    email: "other@example.com",
    role: "editor",
    passwordHash: password,
  });
  const at = "2026-12-16T00:00:00.000Z";
  await db.run(
    `INSERT INTO projects (id, tenant_id, slug, name, field_mapping_json, status, is_default, created_at, updated_at)
     VALUES (?, ?, ?, ?, '{}', 'active', 1, ?, ?)`,
    ["proj_main", TENANT_ID, "main", "Main", at, at],
  );
  const app = createPlatformRoutes({
    db,
    sessionSecret: TEST_SESSION_SECRET,
    encryptionKey: TEST_ENCRYPTION_KEY,
  });
  const ownerToken = signSessionToken(
    { userId: OWNER_ID, tenantId: TENANT_ID, role: "owner" },
    TEST_SESSION_SECRET,
  );
  const adminToken = signSessionToken(
    { userId: "usr_admin", tenantId: TENANT_ID, role: "admin" },
    TEST_SESSION_SECRET,
  );
  const ownerHeaders = {
    authorization: `Bearer ${ownerToken}`,
    "content-type": "application/json",
  };
  const adminHeaders = {
    authorization: `Bearer ${adminToken}`,
    "content-type": "application/json",
  };
  return { db, app, ownerHeaders, adminHeaders };
}

describe("platform member RBAC", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    ctx = await setup();
  });

  it("lists, creates, updates and removes tenant members with last-owner protection", async () => {
    const list = await ctx.app.request("/members", { headers: ctx.ownerHeaders });
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as { items: Array<{ user_id: string; role: string }> };
    expect(listBody.items.map((item) => item.user_id)).toEqual(
      expect.arrayContaining([OWNER_ID, "usr_admin", "usr_other"]),
    );

    const create = await ctx.app.request("/members", {
      method: "POST",
      headers: ctx.ownerHeaders,
      body: JSON.stringify({
        email: "new@example.com",
        name: "New Member",
        role: "editor",
        password: "secret-pass",
      }),
    });
    expect(create.status).toBe(201);
    const created = (await create.json()) as {
      item: { user_id: string; email: string; role: string };
    };
    expect(created.item).toMatchObject({ email: "new@example.com", role: "editor" });

    const duplicate = await ctx.app.request("/members", {
      method: "POST",
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ email: "new@example.com", role: "editor" }),
    });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toEqual({ error: "member_exists" });

    const promote = await ctx.app.request(`/members/${created.item.user_id}`, {
      method: "PATCH",
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ role: "admin" }),
    });
    expect(promote.status).toBe(200);
    expect(await promote.json()).toMatchObject({ item: { role: "admin" } });

    // Admin cannot promote to owner.
    const forbidden = await ctx.app.request(`/members/${created.item.user_id}`, {
      method: "PATCH",
      headers: ctx.adminHeaders,
      body: JSON.stringify({ role: "owner" }),
    });
    expect(forbidden.status).toBe(403);

    const demoteLastOwner = await ctx.app.request(`/members/${OWNER_ID}`, {
      method: "PATCH",
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ role: "editor" }),
    });
    expect(demoteLastOwner.status).toBe(409);
    expect(await demoteLastOwner.json()).toEqual({ error: "last_owner_protected" });

    const deleteLastOwner = await ctx.app.request(`/members/${OWNER_ID}`, {
      method: "DELETE",
      headers: ctx.ownerHeaders,
    });
    expect(deleteLastOwner.status).toBe(409);

    const remove = await ctx.app.request(`/members/${created.item.user_id}`, {
      method: "DELETE",
      headers: ctx.ownerHeaders,
    });
    expect(remove.status).toBe(200);
    const after = (await (await ctx.app.request("/members", { headers: ctx.ownerHeaders })).json()) as {
      items: Array<{ user_id: string }>;
    };
    expect(after.items.some((item) => item.user_id === created.item.user_id)).toBe(false);
  });

  it("assigns project-level roles and resolves effective role", async () => {
    const assign = await ctx.app.request("/projects/proj_main/members", {
      method: "POST",
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ user_id: "usr_other", role: "annotator" }),
    });
    expect(assign.status).toBe(201);
    expect(await assign.json()).toMatchObject({ item: { role: "annotator" } });

    expect(
      await resolveProjectRole(ctx.db, TENANT_ID, "proj_main", "usr_other", "editor"),
    ).toBe("annotator");
    expect(
      await resolveProjectRole(ctx.db, TENANT_ID, "proj_main", OWNER_ID, "owner"),
    ).toBe("project_admin");
    expect(
      await resolveProjectRole(ctx.db, TENANT_ID, "proj_main", "usr_admin", "admin"),
    ).toBe("project_admin");

    const upsert = await ctx.app.request("/projects/proj_main/members", {
      method: "POST",
      headers: ctx.ownerHeaders,
      body: JSON.stringify({ user_id: "usr_other", role: "viewer" }),
    });
    expect(upsert.status).toBe(200);
    expect(
      await resolveProjectRole(ctx.db, TENANT_ID, "proj_main", "usr_other", "viewer"),
    ).toBe("viewer");

    const list = await ctx.app.request("/projects/proj_main/members", {
      headers: ctx.ownerHeaders,
    });
    const listBody = (await list.json()) as { items: Array<{ user_id: string; role: string }> };
    expect(listBody.items).toEqual([
      expect.objectContaining({ user_id: "usr_other", role: "viewer" }),
    ]);

    const remove = await ctx.app.request("/projects/proj_main/members/usr_other", {
      method: "DELETE",
      headers: ctx.ownerHeaders,
    });
    expect(remove.status).toBe(200);
    expect(
      await resolveProjectRole(ctx.db, TENANT_ID, "proj_main", "usr_other", "editor"),
    ).toBe("editor");
  });
});
