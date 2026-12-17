import {
  applyMigrations,
  createSqliteDatabase,
  generateApiToken,
  signSessionToken,
  type PlatformDatabase,
} from "@verqua/platform";
import { applyRulesMigrations } from "../src/index.js";

export const TEST_SESSION_SECRET = "rules-test-session-secret-at-least-32-bytes";
export const TENANT_ID = "ten_rules";
export const OWNER_ID = "usr_owner";
export const APPROVER_ID = "usr_approver";
export const PROJECT_ID = "proj_rules_default";

export async function setupRulesDb(options: { enabledModules?: string[] } = {}) {
  const db = await createSqliteDatabase();
  await applyMigrations(db);
  await applyRulesMigrations(db);
  const at = "2026-12-15T00:00:00.000Z";
  await db.run(
    `INSERT INTO tenants (id, slug, name, enabled_modules, settings, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      TENANT_ID,
      "rules-tenant",
      "Rules Tenant",
      JSON.stringify(options.enabledModules ?? ["eval", "cases", "rules", "experiments"]),
      "{}",
      at,
      at,
    ],
  );
  await db.run(
    "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
    [OWNER_ID, "owner@rules.test", "Owner", "unused", at],
  );
  await db.run(
    "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
    ["mem_owner", TENANT_ID, OWNER_ID, "owner", at],
  );
  await db.run(
    "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
    [APPROVER_ID, "approver@rules.test", "Approver", "unused", at],
  );
  await db.run(
    "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
    ["mem_approver", TENANT_ID, APPROVER_ID, "owner", at],
  );
  await db.run(
    `INSERT INTO projects
      (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
       field_mapping_json, status, is_default, created_at, updated_at)
     VALUES (?, ?, ?, ?, NULL, NULL, NULL, '{}', 'active', ?, ?, ?)`,
    [PROJECT_ID, TENANT_ID, "main-search", "Main Search", true, at, at],
  );
  return db;
}

export function sessionToken(userId = OWNER_ID, tenantId = TENANT_ID): string {
  return signSessionToken(
    { userId, tenantId, role: "owner" },
    TEST_SESSION_SECRET,
  );
}

export async function seedRulesToken(
  db: PlatformDatabase,
  scopes: string[],
  tenantId = TENANT_ID,
): Promise<string> {
  const generated = generateApiToken();
  await db.run(
    `INSERT INTO api_tokens
      (id, tenant_id, name, token_hash, token_prefix, scopes, expires_at, revoked_at, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
    [
      `tok_${Math.random().toString(36).slice(2)}`,
      tenantId,
      "test token",
      generated.tokenHash,
      generated.tokenPrefix,
      JSON.stringify(scopes),
      OWNER_ID,
      "2026-12-15T00:00:00.000Z",
    ],
  );
  return generated.token;
}

export function postJson(body: unknown, token?: string): RequestInit {
  return {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  };
}
