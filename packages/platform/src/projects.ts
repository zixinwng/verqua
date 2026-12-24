import type { PlatformDatabase } from "./db/database.js";
import {
  APPROVAL_POLICY_MODES,
  safeJsonParse,
  type ApprovalPolicyMode,
  type Project,
  type ProjectApprovalPolicy,
  type ProjectRow,
} from "./types.js";

const PROJECT_COLUMNS = `id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
  field_mapping_json, approval_policy_json, status, is_default, created_at, updated_at`;

export function normalizeProjectApprovalPolicy(raw: unknown): ProjectApprovalPolicy {
  let value: unknown = raw;
  if (typeof raw === "string") {
    value = safeJsonParse<unknown>(raw, {});
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const mode = (value as Record<string, unknown>).mode;
    if (
      typeof mode === "string" &&
      (APPROVAL_POLICY_MODES as readonly string[]).includes(mode)
    ) {
      return { mode: mode as ApprovalPolicyMode };
    }
  }
  return { mode: "dual_review" };
}

export function parseProjectApprovalPolicyInput(raw: unknown): ProjectApprovalPolicy | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const mode = (raw as Record<string, unknown>).mode;
  if (
    typeof mode !== "string" ||
    !(APPROVAL_POLICY_MODES as readonly string[]).includes(mode)
  ) {
    return null;
  }
  return { mode: mode as ApprovalPolicyMode };
}

export async function getProjectApprovalPolicy(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
): Promise<ProjectApprovalPolicy> {
  const row = await db.get<{ approval_policy_json: string | null }>(
    "SELECT approval_policy_json FROM projects WHERE id = ? AND tenant_id = ?",
    [projectId, tenantId],
  );
  return normalizeProjectApprovalPolicy(row?.approval_policy_json ?? "{}");
}

export function serializeProject(row: ProjectRow): Project {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    slug: row.slug,
    name: row.name,
    description: row.description ?? null,
    primary_connector_id: row.primary_connector_id ?? null,
    staging_connector_id: row.staging_connector_id ?? null,
    field_mapping: safeJsonParse<Record<string, unknown>>(row.field_mapping_json, {}),
    approval_policy: normalizeProjectApprovalPolicy(row.approval_policy_json),
    status: row.status,
    is_default: Boolean(row.is_default),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * Resolves a Search Project within `tenantId` by explicit `projectIdOrSlug`,
 * or falls back to the tenant's default active project when omitted.
 */
export async function resolveTenantProject(
  db: PlatformDatabase,
  tenantId: string,
  projectIdOrSlug?: string | null,
): Promise<ProjectRow | null> {
  const key = typeof projectIdOrSlug === "string" ? projectIdOrSlug.trim() : "";
  if (key.length > 0) {
    return (
      (await db.get<ProjectRow>(
        `SELECT ${PROJECT_COLUMNS}
         FROM projects
         WHERE tenant_id = ? AND (id = ? OR slug = ?)
         LIMIT 1`,
        [tenantId, key, key],
      )) ?? null
    );
  }
  return (
    (await db.get<ProjectRow>(
      `SELECT ${PROJECT_COLUMNS}
       FROM projects
       WHERE tenant_id = ?
       ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END ASC,
                is_default DESC,
                created_at ASC,
                id ASC
       LIMIT 1`,
      [tenantId],
    )) ?? null
  );
}
