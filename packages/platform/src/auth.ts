import { createMiddleware } from "hono/factory";
import type { MiddlewareHandler } from "hono";
import type { EnabledModule } from "@verqua/shared";
import type { PlatformDatabase } from "./db/database.js";
import { verifySessionToken } from "./session.js";
import { hashApiToken, parseTokenScopes } from "./tokens.js";
import {
  parseEnabledModules,
  ROLE_LEVEL,
  type ApiTokenRow,
  type AuthActor,
  type MembershipRow,
  type Role,
  type TenantRow,
  type UserRow,
} from "./types.js";

export interface PlatformVariables {
  auth: AuthActor;
  tenant: TenantRow;
  user?: UserRow;
}

export type PlatformEnv = { Variables: PlatformVariables };

export interface AuthDependencies {
  db: PlatformDatabase;
  sessionSecret: string;
  now?: () => Date;
}

export interface ResolvedAuth {
  actor: AuthActor;
  tenant: TenantRow;
  user?: UserRow;
}

export async function resolveRequestAuth(
  deps: AuthDependencies,
  authorization: string | undefined,
): Promise<ResolvedAuth | null> {
  if (!authorization) return null;
  const match = /^Bearer\s+(.+)$/iu.exec(authorization.trim());
  if (!match) return null;
  const token = match[1]!.trim();
  if (!token) return null;
  const now = deps.now ? deps.now() : new Date();

  if (token.startsWith("vqsess.")) {
    const claims = verifySessionToken(token, deps.sessionSecret, now);
    if (!claims) return null;
    const user = await deps.db.get<UserRow>(
      "SELECT id, email, name, password_hash, created_at FROM users WHERE id = ?",
      [claims.sub],
    );
    if (!user) return null;
    const membership = await deps.db.get<MembershipRow>(
      "SELECT id, tenant_id, user_id, role, created_at FROM memberships WHERE tenant_id = ? AND user_id = ?",
      [claims.tenantId, claims.sub],
    );
    if (!membership) return null;
    const tenant = await deps.db.get<TenantRow>(
      "SELECT id, slug, name, enabled_modules, settings, created_at, updated_at FROM tenants WHERE id = ?",
      [claims.tenantId],
    );
    if (!tenant) return null;
    return {
      actor: {
        type: "user",
        id: user.id,
        userId: user.id,
        tenantId: tenant.id,
        role: membership.role,
      },
      tenant,
      user,
    };
  }

  const row = await deps.db.get<ApiTokenRow>(
    `SELECT id, tenant_id, name, token_hash, token_prefix, scopes, expires_at, revoked_at, created_by, created_at
     FROM api_tokens WHERE token_hash = ?`,
    [hashApiToken(token)],
  );
  if (!row || row.revoked_at) return null;
  if (row.expires_at && row.expires_at <= now.toISOString()) return null;
  const tenant = await deps.db.get<TenantRow>(
    "SELECT id, slug, name, enabled_modules, settings, created_at, updated_at FROM tenants WHERE id = ?",
    [row.tenant_id],
  );
  if (!tenant) return null;
  return {
    actor: {
      type: "token",
      id: row.id,
      tenantId: row.tenant_id,
      ...(row.created_by ? { userId: row.created_by } : {}),
      scopes: parseTokenScopes(row.scopes),
    },
    tenant,
  };
}

export function requireAuth(deps: AuthDependencies): MiddlewareHandler<PlatformEnv> {
  return createMiddleware<PlatformEnv>(async (c, next) => {
    const resolved = await resolveRequestAuth(deps, c.req.header("authorization"));
    if (!resolved) return c.json({ error: "unauthorized" }, 401);
    c.set("auth", resolved.actor);
    c.set("tenant", resolved.tenant);
    if (resolved.user) c.set("user", resolved.user);
    await next();
  });
}

export function requireRole(minRole: Role): MiddlewareHandler<PlatformEnv> {
  return createMiddleware<PlatformEnv>(async (c, next) => {
    const actor = c.get("auth");
    if (!actor) return c.json({ error: "unauthorized" }, 401);
    if (actor.type !== "user" || !actor.role) {
      return c.json({ error: "forbidden", reason: "insufficient_role" }, 403);
    }
    if (ROLE_LEVEL[actor.role] < ROLE_LEVEL[minRole]) {
      return c.json(
        { error: "forbidden", reason: "insufficient_role", required_role: minRole },
        403,
      );
    }
    await next();
  });
}

export function requireScope(scope: string): MiddlewareHandler<PlatformEnv> {
  return createMiddleware<PlatformEnv>(async (c, next) => {
    const actor = c.get("auth");
    if (!actor) return c.json({ error: "unauthorized" }, 401);
    if (actor.type === "user") {
      await next();
      return;
    }
    const scopes = actor.scopes ?? [];
    if (!scopes.includes(scope) && !scopes.includes("*")) {
      return c.json({ error: "insufficient_scope", scope }, 403);
    }
    await next();
  });
}

export function requireModule(module: EnabledModule): MiddlewareHandler<PlatformEnv> {
  return createMiddleware<PlatformEnv>(async (c, next) => {
    const tenant = c.get("tenant");
    if (!tenant) return c.json({ error: "unauthorized" }, 401);
    const enabled = parseEnabledModules(tenant.enabled_modules);
    if (!enabled.includes(module)) {
      return c.json({ error: "module_disabled", module }, 403);
    }
    await next();
  });
}
