import {
  applyMigrations,
  createSqliteDatabase,
  type AuthActor,
  type PlatformDatabase,
} from "@verqua/platform";
import { applyTelemetryMigrations } from "../src/db/migrations.js";

export const TENANT_ID = "ten_tel";
export const OTHER_TENANT_ID = "ten_tel_other";
export const OWNER_ID = "usr_tel_owner";
export const PROJECT_ID = "prj_tel_main";
export const OTHER_PROJECT_ID = "prj_tel_other";
export const TEST_ENCRYPTION_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

export const ownerActor: AuthActor = {
  type: "user",
  id: OWNER_ID,
  userId: OWNER_ID,
  tenantId: TENANT_ID,
  role: "owner",
};

export async function setupTelemetryDb(): Promise<PlatformDatabase> {
  const db = await createSqliteDatabase();
  await applyMigrations(db);
  await applyTelemetryMigrations(db);
  const at = "2026-12-23T00:00:00.000Z";
  for (const [tenantId, slug] of [
    [TENANT_ID, "tel-tenant"],
    [OTHER_TENANT_ID, "tel-other"],
  ]) {
    await db.run(
      `INSERT INTO tenants (id, slug, name, enabled_modules, settings, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        tenantId,
        slug,
        tenantId,
        JSON.stringify(["eval", "cases", "rules", "experiments"]),
        "{}",
        at,
        at,
      ],
    );
  }
  await db.run(
    "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
    [OWNER_ID, "owner@telemetry.test", "Owner", "unused", at],
  );
  await db.run(
    "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
    ["mem_tel_owner", TENANT_ID, OWNER_ID, "owner", at],
  );
  for (const [projectId, tenantId, slug] of [
    [PROJECT_ID, TENANT_ID, "main"],
    [OTHER_PROJECT_ID, OTHER_TENANT_ID, "other"],
  ]) {
    await db.run(
      `INSERT INTO projects
        (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
         field_mapping_json, status, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, NULL, NULL, '{}', 'active', ?, ?, ?)`,
      [projectId, tenantId, slug, slug, tenantId === TENANT_ID ? 1 : 0, at, at],
    );
  }
  return db;
}

export function searchEvent(overrides: Record<string, unknown> = {}) {
  return {
    event_id: "evt_1",
    event_name: "search",
    occurred_at: "2026-12-23T10:15:00.000Z",
    unit_id: "unit_1",
    query: "降噪耳机",
    result_count: 10,
    ...overrides,
  };
}
