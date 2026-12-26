import type { PlatformDatabase } from "./db/database.js";
import {
  APPROVAL_POLICY_MODES,
  DEFAULT_PROJECT_AI_CAPABILITIES,
  PROJECT_AI_CAPABILITY_KEYS,
  safeJsonParse,
  type ApprovalPolicyMode,
  type Project,
  type ProjectAiCapabilities,
  type ProjectAiCapabilityKey,
  type ProjectApprovalPolicy,
  type ProjectRow,
} from "./types.js";

const PROJECT_COLUMNS = `id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
  field_mapping_json, approval_policy_json, ai_capabilities_json, gateway_public_url, status, is_default, created_at, updated_at`;

/**
 * Validates and normalizes an optional `gateway_public_url` input.
 * - `null` or `""` clears the URL and returns `null`.
 * - Valid `http:`/`https:` URLs are returned without trailing slashes.
 * - Anything else returns `undefined` to signal a validation error.
 */
export function normalizeGatewayPublicUrl(raw: unknown): string | null | undefined {
  if (raw === null) return null;
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  if (parsed.username || parsed.password) return undefined;
  return trimmed.replace(/\/+$/u, "");
}

const ALLOWED_AI_CAPABILITY_FIELDS = new Set<string>([
  "enabled",
  ...PROJECT_AI_CAPABILITY_KEYS,
]);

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

export function normalizeProjectAiCapabilities(raw: unknown): ProjectAiCapabilities {
  let value: unknown = raw;
  if (typeof raw === "string") {
    value = safeJsonParse<unknown>(raw, {});
  }
  const obj =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : DEFAULT_PROJECT_AI_CAPABILITIES.enabled,
    autopilot:
      typeof obj.autopilot === "boolean"
        ? obj.autopilot
        : DEFAULT_PROJECT_AI_CAPABILITIES.autopilot,
    diagnosis:
      typeof obj.diagnosis === "boolean"
        ? obj.diagnosis
        : DEFAULT_PROJECT_AI_CAPABILITIES.diagnosis,
    eval_assist:
      typeof obj.eval_assist === "boolean"
        ? obj.eval_assist
        : DEFAULT_PROJECT_AI_CAPABILITIES.eval_assist,
    experiment_assist:
      typeof obj.experiment_assist === "boolean"
        ? obj.experiment_assist
        : DEFAULT_PROJECT_AI_CAPABILITIES.experiment_assist,
    search_ai_answer:
      typeof obj.search_ai_answer === "boolean"
        ? obj.search_ai_answer
        : DEFAULT_PROJECT_AI_CAPABILITIES.search_ai_answer,
  };
}

export function parseProjectAiCapabilitiesInput(
  raw: unknown,
  base: ProjectAiCapabilities = DEFAULT_PROJECT_AI_CAPABILITIES,
): ProjectAiCapabilities | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  const next: ProjectAiCapabilities = { ...base };
  for (const [key, val] of Object.entries(input)) {
    if (!ALLOWED_AI_CAPABILITY_FIELDS.has(key)) return null;
    if (typeof val !== "boolean") return null;
    next[key as keyof ProjectAiCapabilities] = val;
  }
  return next;
}

export function isProjectAiCapabilityEnabled(
  capabilities: ProjectAiCapabilities,
  key: ProjectAiCapabilityKey,
): boolean {
  return capabilities.enabled && capabilities[key];
}

export async function getProjectAiCapabilities(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
): Promise<ProjectAiCapabilities> {
  const row = await db.get<{ ai_capabilities_json: string | null }>(
    "SELECT ai_capabilities_json FROM projects WHERE id = ? AND tenant_id = ?",
    [projectId, tenantId],
  );
  return normalizeProjectAiCapabilities(row?.ai_capabilities_json ?? "{}");
}

export async function checkProjectAiCapability(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  capability: ProjectAiCapabilityKey,
): Promise<
  | { allowed: true; capabilities: ProjectAiCapabilities }
  | { allowed: false; capabilities: ProjectAiCapabilities; master_disabled: boolean }
> {
  const capabilities = await getProjectAiCapabilities(db, tenantId, projectId);
  if (isProjectAiCapabilityEnabled(capabilities, capability)) {
    return { allowed: true, capabilities };
  }
  return {
    allowed: false,
    capabilities,
    master_disabled: !capabilities.enabled,
  };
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
    ai_capabilities: normalizeProjectAiCapabilities(row.ai_capabilities_json ?? "{}"),
    gateway_public_url: row.gateway_public_url ?? null,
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
