import {
  applyMigrations,
  createSqliteDatabase,
  signSessionToken,
  type PlatformDatabase,
} from "@verqua/platform";
import { applyEvalMigrations } from "../src/index.js";

export const TENANT_ID = "ten_eval";
export const OTHER_TENANT_ID = "ten_eval_other";
export const OWNER_ID = "usr_eval_owner";
export const SESSION_SECRET = "eval-test-session-secret-at-least-32-bytes";

export async function createEvalTestDb(): Promise<PlatformDatabase> {
  const db = await createSqliteDatabase();
  await applyMigrations(db);
  await applyEvalMigrations(db);
  return db;
}

export async function seedEvalTenant(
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
      "Eval Tenant",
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
  const token = signSessionToken(
    { userId: ownerId, tenantId, role: "owner" },
    SESSION_SECRET,
  );
  return { tenantId, ownerId, token };
}

export async function seedEvalPlatformProject(
  db: PlatformDatabase,
  options: {
    tenantId?: string;
    projectId: string;
    slug?: string;
    name?: string;
    isDefault?: boolean;
  },
): Promise<{ id: string; slug: string; name: string }> {
  const tenantId = options.tenantId ?? TENANT_ID;
  const id = options.projectId;
  const slug = options.slug ?? id.toLowerCase().replace(/[^a-z0-9-]+/gu, "-");
  const name = options.name ?? id;
  const at = "2026-12-15T00:00:00.000Z";
  await db.run(
    `INSERT INTO projects
      (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
       field_mapping_json, status, is_default, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      tenantId,
      slug,
      name,
      null,
      null,
      null,
      "{}",
      "active",
      Boolean(options.isDefault ?? true),
      at,
      at,
    ],
  );
  return { id, slug, name };
}

export async function createEvalTestEnv() {
  const db = await createEvalTestDb();
  const { tenantId, ownerId, token } = await seedEvalTenant(db);
  const project = await seedEvalPlatformProject(db, { projectId: "proj_eval_test", slug: "eval-test", name: "Eval Test" });
  return {
    db,
    tenantId,
    ownerId,
    token,
    projectId: project.id,
    close: () => db.close(),
  };
}

export function makeFakeLlmClient(
  responder: (system: string, user: string) => unknown,
  calls: Array<{ system: string; user: string }> = [],
) {
  return {
    provider: "openai_compatible" as const,
    model: "fake-judge",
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
        model: "fake-judge",
        latencyMs: 1,
      };
    },
  };
}
