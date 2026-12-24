import { beforeEach, describe, expect, it } from "vitest";
import {
  createPlatformRoutes,
  hashPassword,
  type PlatformDatabase,
} from "../src/index.js";
import {
  addMember,
  createTestDb,
  OWNER_ID,
  seedTenant,
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
  TENANT_ID,
} from "./helpers.js";

async function setup() {
  const db = await createTestDb();
  await seedTenant(db);
  const passwordHash = await hashPassword("owner-pass1");
  await db.run("UPDATE users SET password_hash = ? WHERE id = ?", [passwordHash, OWNER_ID]);
  const app = createPlatformRoutes({
    db,
    sessionSecret: TEST_SESSION_SECRET,
    encryptionKey: TEST_ENCRYPTION_KEY,
  });
  return { db, app };
}

async function login(
  app: ReturnType<typeof createPlatformRoutes>,
  email: string,
  password: string,
): Promise<{ status: number; token?: string }> {
  const response = await app.request("/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (response.status !== 200) return { status: response.status };
  const body = (await response.json()) as { token: string };
  return { status: response.status, token: body.token };
}

function postJson(body: unknown, token?: string) {
  return {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  };
}

async function addProject(
  db: PlatformDatabase,
  input: { id: string; slug: string; name: string; isDefault?: boolean; createdAt: string },
): Promise<void> {
  await db.run(
    `INSERT INTO projects
      (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
       field_mapping_json, status, is_default, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.id,
      TENANT_ID,
      input.slug,
      input.name,
      null,
      null,
      null,
      "{}",
      "active",
      input.isDefault ? 1 : 0,
      input.createdAt,
      input.createdAt,
    ],
  );
}

async function addProjectMembership(
  db: PlatformDatabase,
  input: { projectId: string; userId: string; role: string },
): Promise<void> {
  const at = "2026-12-15T00:00:00.000Z";
  await db.run(
    `INSERT INTO project_memberships
      (id, tenant_id, project_id, user_id, role, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [`pm_${input.projectId}_${input.userId}`, TENANT_ID, input.projectId, input.userId, input.role, at, at],
  );
}

function withAuth(token: string) {
  return { headers: { authorization: `Bearer ${token}` } };
}

describe("account self-service: password change", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let ownerToken: string;

  beforeEach(async () => {
    ctx = await setup();
    const session = await login(ctx.app, "usr_owner@example.com", "owner-pass1");
    expect(session.status).toBe(200);
    ownerToken = session.token!;
  });

  it("rejects requests without auth, with malformed bodies, and from API tokens", async () => {
    const unauth = await ctx.app.request(
      "/auth/change-password",
      postJson({ current_password: "owner-pass1", new_password: "new-pass123" }),
    );
    expect(unauth.status).toBe(401);

    const malformed = await ctx.app.request(
      "/auth/change-password",
      postJson({ current_password: "owner-pass1" }, ownerToken),
    );
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({
      error: "invalid_request",
      field: "new_password",
    });

    const tokenRes = await ctx.app.request(
      "/api-tokens",
      postJson({ name: "ci-token", scopes: ["rules:read"] }, ownerToken),
    );
    expect(tokenRes.status).toBe(201);
    const { token: apiToken } = (await tokenRes.json()) as { token: string };
    const forbidden = await ctx.app.request(
      "/auth/change-password",
      postJson({ current_password: "owner-pass1", new_password: "new-pass123" }, apiToken),
    );
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual({
      error: "forbidden",
      reason: "user_session_required",
    });
  });

  it("rejects a wrong current password without invalidating the session", async () => {
    const wrong = await ctx.app.request(
      "/auth/change-password",
      postJson({ current_password: "not-my-password", new_password: "new-pass123" }, ownerToken),
    );
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toEqual({ error: "invalid_current_password" });

    expect((await login(ctx.app, "usr_owner@example.com", "owner-pass1")).status).toBe(200);
    expect((await login(ctx.app, "usr_owner@example.com", "new-pass123")).status).toBe(401);
  });

  it.each([
    ["short1", "too_short"],
    ["a1".repeat(70), "too_long"],
    ["12345678", "missing_letter"],
    ["abcdefgh", "missing_number"],
  ])("rejects weak new password %s with reason %s", async (newPassword, reason) => {
    const response = await ctx.app.request(
      "/auth/change-password",
      postJson({ current_password: "owner-pass1", new_password: newPassword }, ownerToken),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "weak_password", reason });
    expect((await login(ctx.app, "usr_owner@example.com", "owner-pass1")).status).toBe(200);
  });

  it("updates the password hash, rotates the session token and audits the change", async () => {
    const response = await ctx.app.request(
      "/auth/change-password",
      postJson({ current_password: "owner-pass1", new_password: "brand-new-456" }, ownerToken),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      ok: boolean;
      token: string;
      token_type: string;
      expires_in: number;
    };
    expect(body.ok).toBe(true);
    expect(body.token_type).toBe("bearer");
    expect(body.expires_in).toBeGreaterThan(0);
    expect(body.token).toMatch(/^vqsess\./);
    expect(body.token).not.toBe(ownerToken);

    const me = await ctx.app.request("/auth/me", withAuth(body.token));
    expect(me.status).toBe(200);

    expect((await login(ctx.app, "usr_owner@example.com", "owner-pass1")).status).toBe(401);
    expect((await login(ctx.app, "usr_owner@example.com", "brand-new-456")).status).toBe(200);

    const audits = await ctx.db.all<{ action: string; resource_type: string; resource_id: string }>(
      "SELECT action, resource_type, resource_id FROM audit_logs WHERE action = ?",
      ["user.password_changed"],
    );
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: "user.password_changed",
      resource_type: "user",
      resource_id: OWNER_ID,
    });
  });

  it("allows non-admin members to change their own password", async () => {
    const memberHash = await hashPassword("member-pass1");
    await addMember(ctx.db, {
      id: "usr_annotator",
      email: "annotator@example.com",
      role: "annotator",
      passwordHash: memberHash,
    });
    const session = await login(ctx.app, "annotator@example.com", "member-pass1");
    expect(session.status).toBe(200);
    const response = await ctx.app.request(
      "/auth/change-password",
      postJson(
        { current_password: "member-pass1", new_password: "annotator-pass2" },
        session.token,
      ),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { token: string };
    const me = await ctx.app.request("/auth/me", withAuth(body.token));
    const meBody = (await me.json()) as { user: { id: string }; tenant: { id: string } };
    expect(meBody.user.id).toBe("usr_annotator");
    expect(meBody.tenant.id).toBe(TENANT_ID);
    expect((await login(ctx.app, "annotator@example.com", "annotator-pass1")).status).toBe(401);
    expect((await login(ctx.app, "annotator@example.com", "annotator-pass2")).status).toBe(200);
  });
});

describe("account self-service: /auth/me project roles", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;

  beforeEach(async () => {
    ctx = await setup();
    await addProject(ctx.db, {
      id: "proj_later",
      slug: "later",
      name: "Later Project",
      isDefault: false,
      createdAt: "2026-12-16T00:00:00.000Z",
    });
    await addProject(ctx.db, {
      id: "proj_main",
      slug: "main",
      name: "Main Project",
      isDefault: true,
      createdAt: "2026-12-17T00:00:00.000Z",
    });
  });

  type MeBody = {
    project_roles: Array<{
      project_id: string;
      project_slug: string;
      project_name: string;
      role: string;
    }>;
  };

  async function meWithToken(token: string): Promise<MeBody> {
    const response = await ctx.app.request("/auth/me", withAuth(token));
    expect(response.status).toBe(200);
    return (await response.json()) as MeBody;
  }

  it("lists every project with implicit project_admin for owner and admin", async () => {
    const ownerSession = await login(ctx.app, "usr_owner@example.com", "owner-pass1");
    const ownerMe = await meWithToken(ownerSession.token!);
    expect(ownerMe.project_roles).toEqual([
      {
        project_id: "proj_main",
        project_slug: "main",
        project_name: "Main Project",
        role: "project_admin",
      },
      {
        project_id: "proj_later",
        project_slug: "later",
        project_name: "Later Project",
        role: "project_admin",
      },
    ]);

    const adminHash = await hashPassword("admin-pass1");
    await addMember(ctx.db, {
      id: "usr_admin",
      email: "admin@example.com",
      role: "admin",
      passwordHash: adminHash,
    });
    const adminSession = await login(ctx.app, "admin@example.com", "admin-pass1");
    const adminMe = await meWithToken(adminSession.token!);
    expect(adminMe.project_roles.map((item) => [item.project_id, item.role])).toEqual([
      ["proj_main", "project_admin"],
      ["proj_later", "project_admin"],
    ]);
  });

  it("applies explicit project membership overrides and tenant-role fallback", async () => {
    const editorHash = await hashPassword("editor-pass1");
    await addMember(ctx.db, {
      id: "usr_editor",
      email: "editor@example.com",
      role: "editor",
      passwordHash: editorHash,
    });
    await addProjectMembership(ctx.db, {
      projectId: "proj_main",
      userId: "usr_editor",
      role: "annotator",
    });
    const editorSession = await login(ctx.app, "editor@example.com", "editor-pass1");
    const editorMe = await meWithToken(editorSession.token!);
    expect(editorMe.project_roles.map((item) => [item.project_id, item.role])).toEqual([
      ["proj_main", "annotator"],
      ["proj_later", "editor"],
    ]);
  });

  it("returns an empty project_roles list for API token actors", async () => {
    const ownerSession = await login(ctx.app, "usr_owner@example.com", "owner-pass1");
    const tokenRes = await ctx.app.request(
      "/api-tokens",
      postJson({ name: "read-token", scopes: ["eval:read"] }, ownerSession.token),
    );
    expect(tokenRes.status).toBe(201);
    const { token } = (await tokenRes.json()) as { token: string };
    const me = await meWithToken(token);
    expect(me.project_roles).toEqual([]);
  });
});
