import type { PlatformDatabase } from "./db/database.js";
import { randomId } from "./ids.js";
import type { AuditLogRow } from "./types.js";

export interface AppendAuditInput {
  tenantId: string;
  actorId?: string | null;
  actorType: string;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  detail?: Record<string, unknown> | null;
  now?: Date;
}

export async function appendAudit(
  db: PlatformDatabase,
  input: AppendAuditInput,
): Promise<string> {
  const id = randomId("aud");
  const now = input.now ?? new Date();
  await db.run(
    `INSERT INTO audit_logs
      (id, tenant_id, actor_id, actor_type, action, resource_type, resource_id, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.tenantId,
      input.actorId ?? null,
      input.actorType,
      input.action,
      input.resourceType,
      input.resourceId ?? null,
      input.detail ? JSON.stringify(input.detail) : null,
      now.toISOString(),
    ],
  );
  return id;
}

export async function listAuditLogs(
  db: PlatformDatabase,
  tenantId: string,
  filters: {
    action?: string;
    resource_type?: string;
    resource_id?: string;
    limit?: number;
    offset?: number;
  } = {},
): Promise<AuditLogRow[]> {
  const clauses = ["tenant_id = ?"];
  const params: unknown[] = [tenantId];
  if (filters.action) {
    clauses.push("action = ?");
    params.push(filters.action);
  }
  if (filters.resource_type) {
    clauses.push("resource_type = ?");
    params.push(filters.resource_type);
  }
  if (filters.resource_id) {
    clauses.push("resource_id = ?");
    params.push(filters.resource_id);
  }
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
  const offset = Math.max(filters.offset ?? 0, 0);
  params.push(limit, offset);
  return db.all<AuditLogRow>(
    `SELECT id, tenant_id, actor_id, actor_type, action, resource_type, resource_id, detail, created_at
     FROM audit_logs
     WHERE ${clauses.join(" AND ")}
     ORDER BY created_at DESC, id DESC
     LIMIT ? OFFSET ?`,
    params,
  );
}
