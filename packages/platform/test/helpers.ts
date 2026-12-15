import { applyMigrations, createSqliteDatabase } from "../src/index.js";
import type { PlatformDatabase } from "../src/index.js";

export const TEST_SESSION_SECRET = "test-session-secret-at-least-32-bytes-long";
export const TEST_ENCRYPTION_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

export const TENANT_ID = "ten_test";
export const OWNER_ID = "usr_owner";
export const ADMIN_ID = "usr_admin";
export const EDITOR_ID = "usr_editor";
export const VIEWER_ID = "usr_viewer";

export async function createTestDb(): Promise<PlatformDatabase> {
  const db = await createSqliteDatabase();
  await applyMigrations(db);
  return db;
}

export async function seedTenant(
  db: PlatformDatabase,
  options: {
    tenantId?: string;
    enabledModules?: string[];
    ownerId?: string;
    now?: string;
  } = {},
): Promise<void> {
  const tenantId = options.tenantId ?? TENANT_ID;
  const ownerId = options.ownerId ?? OWNER_ID;
  const at = options.now ?? "2026-12-15T00:00:00.000Z";
  await db.run(
    `INSERT INTO tenants (id, slug, name, enabled_modules, settings, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      tenantId,
      tenantId,
      "Test Tenant",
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
}

export async function addMember(
  db: PlatformDatabase,
  input: {
    id: string;
    tenantId?: string;
    email: string;
    role: "owner" | "admin" | "editor" | "viewer";
    passwordHash: string;
    name?: string;
  },
): Promise<void> {
  const at = "2026-12-15T00:00:00.000Z";
  await db.run(
    "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
    [input.id, input.email, input.name ?? input.role, input.passwordHash, at],
  );
  await db.run(
    "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
    [`mem_${input.id}`, input.tenantId ?? TENANT_ID, input.id, input.role, at],
  );
}
