import type { Context, Hono, MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";
import type { PlatformEnv } from "./auth.js";
import type { PlatformDatabase } from "./db/database.js";
import { randomId } from "./ids.js";
import { hashPassword } from "./password.js";
import { resolveTenantProject } from "./projects.js";
import {
  ROLES,
  ROLE_LEVEL,
  type ProjectMembershipRow,
  type ProjectRole,
  type Role,
} from "./types.js";

export const PROJECT_ROLES: readonly ProjectRole[] = [
  "project_admin",
  "editor",
  "annotator",
  "viewer",
] as const;

export const PROJECT_ROLE_LEVEL: Record<ProjectRole, number> = {
  project_admin: 4,
  editor: 3,
  annotator: 2,
  viewer: 1,
};

const MEMBER_ROLE_LEVEL: Record<ProjectRole, number> = PROJECT_ROLE_LEVEL;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Resolves a user's effective project role. Tenant owner/admin implicitly have
 * `project_admin`; otherwise explicit `project_memberships` wins, falling back
 * to the tenant role mapping.
 */
export async function resolveProjectRole(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  userId: string,
  tenantRole?: Role | string | null,
): Promise<ProjectRole | null> {
  if (tenantRole === "owner" || tenantRole === "admin") return "project_admin";
  const row = await db.get<{ role: string }>(
    `SELECT role FROM project_memberships
     WHERE tenant_id = ? AND project_id = ? AND user_id = ?`,
    [tenantId, projectId, userId],
  );
  if (row && (PROJECT_ROLES as readonly string[]).includes(row.role)) {
    return row.role as ProjectRole;
  }
  if (tenantRole === "editor") return "editor";
  if (tenantRole === "annotator") return "annotator";
  if (tenantRole === "viewer") return "viewer";
  return null;
}

export function requireProjectRole(
  db: PlatformDatabase,
  minRole: ProjectRole,
): MiddlewareHandler<PlatformEnv> {
  return createMiddleware<PlatformEnv>(async (c, next) => {
    const actor = c.get("auth");
    const tenant = c.get("tenant");
    if (!actor) return c.json({ error: "unauthorized" }, 401);
    const userId = actor.userId ?? (actor.type === "user" ? actor.id : null);
    if (!userId) return c.json({ error: "forbidden", reason: "insufficient_role" }, 403);
    const projectKey =
      c.req.param("projectId") ??
      c.req.param("id") ??
      c.req.query("project_id") ??
      null;
    if (!projectKey) return c.json({ error: "invalid_request", field: "project_id" }, 400);
    const project = await resolveTenantProject(db, tenant.id, projectKey);
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const role = await resolveProjectRole(
      db,
      tenant.id,
      project.id,
      userId,
      actor.role ?? tenantRoleFallback(actor),
    );
    if (!role || MEMBER_ROLE_LEVEL[role] < MEMBER_ROLE_LEVEL[minRole]) {
      return c.json(
        { error: "forbidden", reason: "insufficient_project_role", required_role: minRole },
        403,
      );
    }
    await next();
  });
}

function tenantRoleFallback(actor: { role?: Role }): Role | null {
  return actor.role ?? null;
}

export function mountRbacRoutes(
  app: Hono<PlatformEnv>,
  deps: {
    db: PlatformDatabase;
    now: () => Date;
    audit: (
      c: Context<PlatformEnv>,
      action: string,
      resourceType: string,
      resourceId: string | null,
      detail?: Record<string, unknown>,
    ) => Promise<void>;
  },
  auth: MiddlewareHandler<PlatformEnv>,
  requireTenantAdmin: MiddlewareHandler<PlatformEnv>,
): void {
  const db = deps.db;
  const now = deps.now;

  async function serializeMember(userId: string, tenantId: string) {
    const row = await db.get<{
      id: string;
      user_id: string;
      email: string;
      name: string;
      role: string;
      created_at: string;
    }>(
      `SELECT m.id, m.user_id, u.email, u.name, m.role, m.created_at
       FROM memberships m INNER JOIN users u ON u.id = m.user_id
       WHERE m.tenant_id = ? AND m.user_id = ?`,
      [tenantId, userId],
    );
    if (!row) return null;
    return {
      id: row.id,
      user_id: row.user_id,
      email: row.email,
      name: row.name,
      role: row.role,
      created_at: row.created_at,
    };
  }

  app.get("/members", auth, requireTenantAdmin, async (c) => {
    const tenant = c.get("tenant");
    const rows = await db.all<{
      id: string;
      user_id: string;
      email: string;
      name: string;
      role: string;
      created_at: string;
    }>(
      `SELECT m.id, m.user_id, u.email, u.name, m.role, m.created_at
       FROM memberships m INNER JOIN users u ON u.id = m.user_id
       WHERE m.tenant_id = ?
       ORDER BY m.created_at ASC, m.id ASC`,
      [tenant.id],
    );
    return c.json({
      items: rows.map((row) => ({
        id: row.id,
        user_id: row.user_id,
        email: row.email,
        name: row.name,
        role: row.role,
        created_at: row.created_at,
      })),
    });
  });

  app.post("/members", auth, requireTenantAdmin, async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_request" }, 400);
    }
    if (!isRecord(body) || !isNonEmptyString(body.email)) {
      return c.json({ error: "invalid_request", field: "email" }, 400);
    }
    const role = body.role === undefined ? "editor" : body.role;
    if (typeof role !== "string" || !(ROLES as readonly string[]).includes(role)) {
      return c.json({ error: "invalid_request", field: "role" }, 400);
    }
    const actor = c.get("auth");
    if ((role === "owner" || role === "admin") && actor.role !== "owner") {
      return c.json({ error: "forbidden", reason: "insufficient_role" }, 403);
    }
    const tenant = c.get("tenant");
    const email = body.email.trim();
    const at = now().toISOString();
    let user = await db.get<{ id: string; email: string; name: string }>(
      "SELECT id, email, name FROM users WHERE lower(email) = lower(?)",
      [email],
    );
    if (user) {
      const existingMembership = await db.get<{ id: string }>(
        "SELECT id FROM memberships WHERE tenant_id = ? AND user_id = ?",
        [tenant.id, user.id],
      );
      if (existingMembership) return c.json({ error: "member_exists" }, 409);
    } else {
      const password =
        typeof body.password === "string" && body.password.length > 0
          ? body.password
          : randomId("pw");
      const passwordHash = await hashPassword(password);
      const userId = randomId("usr");
      const name = isNonEmptyString(body.name)
        ? body.name.trim()
        : email.split("@")[0] || email;
      await db.run(
        "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
        [userId, email, name, passwordHash, at],
      );
      user = (await db.get<{ id: string; email: string; name: string }>(
        "SELECT id, email, name FROM users WHERE id = ?",
        [userId],
      ))!;
    }
    await db.run(
      "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
      [randomId("mem"), tenant.id, user.id, role, at],
    );
    const item = await serializeMember(user.id, tenant.id);
    await deps.audit(c, "member.created", "member", user.id, { role });
    return c.json({ item }, 201);
  });

  app.patch("/members/:userId", auth, requireTenantAdmin, async (c) => {
    const tenant = c.get("tenant");
    const userId = c.req.param("userId");
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_request" }, 400);
    }
    if (!isRecord(body) || typeof body.role !== "string" || !(ROLES as readonly string[]).includes(body.role)) {
      return c.json({ error: "invalid_request", field: "role" }, 400);
    }
    const nextRole = body.role as Role;
    const existing = await db.get<{ id: string; role: Role }>(
      "SELECT id, role FROM memberships WHERE tenant_id = ? AND user_id = ?",
      [tenant.id, userId],
    );
    if (!existing) return c.json({ error: "not_found" }, 404);
    const actor = c.get("auth");
    if (
      (nextRole === "owner" || nextRole === "admin" || existing.role === "owner") &&
      actor.role !== "owner"
    ) {
      return c.json({ error: "forbidden", reason: "insufficient_role" }, 403);
    }
    if (existing.role === "owner" && nextRole !== "owner") {
      const owners = await db.get<{ total: number | string }>(
        "SELECT COUNT(*) AS total FROM memberships WHERE tenant_id = ? AND role = 'owner'",
        [tenant.id],
      );
      if (Number(owners?.total ?? 0) <= 1) {
        return c.json({ error: "last_owner_protected" }, 409);
      }
    }
    await db.run(
      "UPDATE memberships SET role = ? WHERE tenant_id = ? AND user_id = ?",
      [nextRole, tenant.id, userId],
    );
    const item = await serializeMember(userId, tenant.id);
    await deps.audit(c, "member.updated", "member", userId, {
      from: existing.role,
      to: nextRole,
    });
    return c.json({ item });
  });

  app.delete("/members/:userId", auth, requireTenantAdmin, async (c) => {
    const tenant = c.get("tenant");
    const userId = c.req.param("userId");
    const existing = await db.get<{ id: string; role: Role }>(
      "SELECT id, role FROM memberships WHERE tenant_id = ? AND user_id = ?",
      [tenant.id, userId],
    );
    if (!existing) return c.json({ error: "not_found" }, 404);
    if (existing.role === "owner") {
      const owners = await db.get<{ total: number | string }>(
        "SELECT COUNT(*) AS total FROM memberships WHERE tenant_id = ? AND role = 'owner'",
        [tenant.id],
      );
      if (Number(owners?.total ?? 0) <= 1) {
        return c.json({ error: "last_owner_protected" }, 409);
      }
    }
    await db.run("DELETE FROM memberships WHERE tenant_id = ? AND user_id = ?", [
      tenant.id,
      userId,
    ]);
    await deps.audit(c, "member.removed", "member", userId);
    return c.json({ id: userId, deleted: true });
  });

  /* ------------------------- Project members ------------------------- */

  async function resolveProjectForRoute(c: Context<PlatformEnv>) {
    const tenant = c.get("tenant");
    return resolveTenantProject(db, tenant.id, c.req.param("id"));
  }

  app.get("/projects/:id/members", auth, async (c) => {
    const tenant = c.get("tenant");
    const project = await resolveProjectForRoute(c);
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const rows = await db.all<{
      id: string;
      tenant_id: string;
      project_id: string;
      user_id: string;
      role: ProjectRole;
      created_at: string;
      updated_at: string;
      email: string;
      name: string;
    }>(
      `SELECT pm.id, pm.tenant_id, pm.project_id, pm.user_id, pm.role, pm.created_at, pm.updated_at,
              u.email, u.name
       FROM project_memberships pm INNER JOIN users u ON u.id = pm.user_id
       WHERE pm.tenant_id = ? AND pm.project_id = ?
       ORDER BY pm.created_at ASC, pm.id ASC`,
      [tenant.id, project.id],
    );
    return c.json({
      items: rows.map((row) => ({
        id: row.id,
        project_id: row.project_id,
        user_id: row.user_id,
        email: row.email,
        name: row.name,
        role: row.role,
        created_at: row.created_at,
        updated_at: row.updated_at,
      })),
    });
  });

  app.post("/projects/:id/members", auth, requireTenantAdmin, async (c) => {
    const tenant = c.get("tenant");
    const project = await resolveProjectForRoute(c);
    if (!project) return c.json({ error: "project_not_found" }, 404);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_request" }, 400);
    }
    if (!isRecord(body) || !isNonEmptyString(body.user_id)) {
      return c.json({ error: "invalid_request", field: "user_id" }, 400);
    }
    if (
      typeof body.role !== "string" ||
      !(PROJECT_ROLES as readonly string[]).includes(body.role)
    ) {
      return c.json({ error: "invalid_request", field: "role" }, 400);
    }
    const userId = body.user_id.trim();
    const user = await db.get<{ id: string }>("SELECT id FROM users WHERE id = ?", [userId]);
    if (!user) return c.json({ error: "user_not_found" }, 404);
    const role = body.role as ProjectRole;
    const at = now().toISOString();
    const existing = await db.get<ProjectMembershipRow>(
      "SELECT * FROM project_memberships WHERE tenant_id = ? AND project_id = ? AND user_id = ?",
      [tenant.id, project.id, userId],
    );
    let id: string;
    if (existing) {
      id = existing.id;
      await db.run(
        "UPDATE project_memberships SET role = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
        [role, at, existing.id, tenant.id],
      );
    } else {
      id = randomId("pmem");
      await db.run(
        `INSERT INTO project_memberships
          (id, tenant_id, project_id, user_id, role, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [id, tenant.id, project.id, userId, role, at, at],
      );
    }
    const joined = await db.get<{
      id: string;
      tenant_id: string;
      project_id: string;
      user_id: string;
      role: ProjectRole;
      created_at: string;
      updated_at: string;
      email: string;
      name: string;
    }>(
      `SELECT pm.id, pm.tenant_id, pm.project_id, pm.user_id, pm.role, pm.created_at, pm.updated_at,
              u.email, u.name
       FROM project_memberships pm INNER JOIN users u ON u.id = pm.user_id
       WHERE pm.id = ?`,
      [id],
    );
    await deps.audit(c, "project_member.assigned", "project_member", id, {
      project_id: project.id,
      user_id: userId,
      role,
    });
    return c.json(
      {
        item: {
          id: joined!.id,
          project_id: joined!.project_id,
          user_id: joined!.user_id,
          email: joined!.email,
          name: joined!.name,
          role: joined!.role,
          created_at: joined!.created_at,
          updated_at: joined!.updated_at,
        },
      },
      existing ? 200 : 201,
    );
  });

  app.delete("/projects/:id/members/:userId", auth, requireTenantAdmin, async (c) => {
    const tenant = c.get("tenant");
    const project = await resolveProjectForRoute(c);
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const userId = c.req.param("userId");
    const result = await db.run(
      "DELETE FROM project_memberships WHERE tenant_id = ? AND project_id = ? AND user_id = ?",
      [tenant.id, project.id, userId],
    );
    if (result.changes === 0) return c.json({ error: "not_found" }, 404);
    await deps.audit(c, "project_member.removed", "project_member", userId, {
      project_id: project.id,
    });
    return c.json({ id: userId, deleted: true });
  });
}

export { ROLE_LEVEL };
