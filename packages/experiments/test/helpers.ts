import {
  applyMigrations,
  createSqliteDatabase,
  hashApiToken,
  signSessionToken,
  type PlatformDatabase,
} from "@verqua/platform";
import { applyExperimentMigrations } from "../src/index.js";

export const TENANT_ID = "ten_exp";
export const OWNER_ID = "usr_exp_owner";
export const PROJECT_ID = "proj_exp_default";
export const SESSION_SECRET = "experiments-test-session-secret-at-least-32-bytes";

export async function createExperimentTestDb(): Promise<PlatformDatabase> {
  const db = await createSqliteDatabase();
  await applyMigrations(db);
  await applyExperimentMigrations(db);
  return db;
}

export async function seedExperimentTenant(
  db: PlatformDatabase,
  options: {
    tenantId?: string;
    enabledModules?: string[];
    ownerId?: string;
  } = {},
): Promise<{ tenantId: string; ownerId: string; token: string }> {
  const tenantId = options.tenantId ?? TENANT_ID;
  const ownerId = options.ownerId ?? OWNER_ID;
  const at = "2026-12-15T00:00:00.000Z";
  await db.run(
    `INSERT INTO tenants (id, slug, name, enabled_modules, settings, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      tenantId,
      tenantId,
      "Experiment Tenant",
      JSON.stringify(options.enabledModules ?? ["eval", "cases", "rules", "experiments"]),
      "{}",
      at,
      at,
    ],
  );
  await db.run(
    "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
    [ownerId, `${ownerId}@example.com`, "Owner", "unused", at],
  );
  await db.run(
    "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
    [`mem_${ownerId}`, tenantId, ownerId, "owner", at],
  );
  await db.run(
    `INSERT INTO projects
      (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
       field_mapping_json, status, is_default, created_at, updated_at)
     VALUES (?, ?, ?, ?, NULL, NULL, NULL, '{}', 'active', ?, ?, ?)`,
    [`proj_${tenantId}`, tenantId, "main-search", "Main Search", true, at, at],
  );
  const token = signSessionToken(
    { userId: ownerId, tenantId, role: "owner" },
    SESSION_SECRET,
    { now: new Date(at) },
  );
  return { tenantId, ownerId, token };
}

export async function seedApiToken(
  db: PlatformDatabase,
  input: {
    tenantId?: string;
    id?: string;
    token: string;
    scopes: string[];
  },
): Promise<void> {
  const at = "2026-12-15T00:00:00.000Z";
  await db.run(
    `INSERT INTO api_tokens
      (id, tenant_id, name, token_hash, token_prefix, scopes, expires_at, revoked_at, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.id ?? "tok_test",
      input.tenantId ?? TENANT_ID,
      "test-token",
      hashApiToken(input.token),
      input.token.slice(0, 12),
      JSON.stringify(input.scopes),
      null,
      null,
      null,
      at,
    ],
  );
}

export function makeFakeLlmClient(
  responder: (system: string, user: string) => unknown,
  calls: Array<{ system: string; user: string }> = [],
) {
  return {
    provider: "openai_compatible" as const,
    model: "fake-exp",
    async generateStructured<T>(request: {
      system: string;
      user: string;
      parse?: (value: unknown) => T;
    }) {
      calls.push({ system: request.system, user: request.user });
      const answer = responder(request.system, request.user);
      const raw = typeof answer === "string" ? answer : JSON.stringify(answer);
      const data = request.parse ? request.parse(JSON.parse(raw)) : (JSON.parse(raw) as T);
      return {
        data,
        raw,
        provider: "openai_compatible" as const,
        model: "fake-exp",
        latencyMs: 1,
      };
    },
  };
}
