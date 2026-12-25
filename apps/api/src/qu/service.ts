import {
  decryptSecret,
  encryptSecret,
  randomId,
  safeJsonParse,
  type EncryptionKeyInput,
  type PlatformDatabase,
  type QuConfigRow,
  type QuDictionaryEntryRow,
} from "@verqua/platform";
import {
  sha256Hex,
  type DeliveredQuConfig,
  type QuDictionaryEntry,
  type QuMode,
  type QueryEntityType,
} from "@verqua/shared";
import { DEFAULT_QU_ENTITY_SETTINGS } from "@verqua/runtime";
import { assertSafeEndpointUrl, isRankingError } from "../ranking/service.js";

const VALID_MODES = new Set<QuMode>(["builtin", "external", "hybrid"]);
const VALID_ENTITY_TYPES = new Set<QueryEntityType>([
  "product",
  "category",
  "brand",
  "model",
  "attribute",
  "modifier",
  "stopword",
]);

export class QuError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "QuError";
    this.status = status;
    this.code = code;
  }
}

export function isQuError(error: unknown): error is QuError {
  return error instanceof QuError;
}

function toBool(value: number | boolean | null | undefined, fallback = false): boolean {
  if (value === undefined || value === null) return fallback;
  return value === true || value === 1;
}

export interface QuConfigDto {
  id: string | null;
  tenant_id: string;
  project_id: string;
  enabled: boolean;
  mode: QuMode;
  external_endpoint_url: string | null;
  has_auth_secret: boolean;
  timeout_ms: number;
  min_recall_fallback: number;
  last_health_status: string | null;
  last_latency_ms: number | null;
  last_checked_at: string | null;
  updated_at: string | null;
}

export interface QuDictionaryEntryDto extends QuDictionaryEntry {
  id: string;
  tenant_id: string;
  project_id: string;
  enabled: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export function defaultQuConfigDto(tenantId: string, projectId: string): QuConfigDto {
  return {
    id: null,
    tenant_id: tenantId,
    project_id: projectId,
    enabled: false,
    mode: "builtin",
    external_endpoint_url: null,
    has_auth_secret: false,
    timeout_ms: 150,
    min_recall_fallback: 1,
    last_health_status: null,
    last_latency_ms: null,
    last_checked_at: null,
    updated_at: null,
  };
}

export function serializeQuConfig(row: QuConfigRow): QuConfigDto {
  const mode: QuMode = VALID_MODES.has(row.mode as QuMode)
    ? (row.mode as QuMode)
    : "builtin";
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    enabled: toBool(row.enabled),
    mode,
    external_endpoint_url: row.external_endpoint_url ?? null,
    has_auth_secret: Boolean(row.encrypted_auth_header),
    timeout_ms: Number(row.timeout_ms ?? 150),
    min_recall_fallback: Number(row.min_recall_fallback ?? 1),
    last_health_status: row.last_health_status ?? null,
    last_latency_ms: row.last_latency_ms ?? null,
    last_checked_at: row.last_checked_at ?? null,
    updated_at: row.updated_at ?? null,
  };
}

export function serializeQuDictionaryEntry(row: QuDictionaryEntryRow): QuDictionaryEntryDto {
  const parsedFields = safeJsonParse<unknown>(row.target_fields_json, []);
  const targetFields = Array.isArray(parsedFields)
    ? parsedFields.filter((item): item is string => typeof item === "string" && item.trim() !== "")
    : [];
  const entityType: QueryEntityType = VALID_ENTITY_TYPES.has(row.entity_type as QueryEntityType)
    ? (row.entity_type as QueryEntityType)
    : "product";
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    term: row.term,
    entity_type: entityType,
    required: toBool(row.required, true),
    weight: Number(row.weight ?? 2.0),
    ...(targetFields.length > 0 ? { target_fields: targetFields } : {}),
    sort_field: row.sort_field ?? null,
    sort_order:
      row.sort_order === "asc" || row.sort_order === "desc" ? row.sort_order : null,
    enabled: toBool(row.enabled, true),
    created_by: row.created_by ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function getQuConfigRow(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
): Promise<QuConfigRow | null> {
  const row = await db.get<QuConfigRow>(
    "SELECT * FROM qu_configs WHERE tenant_id = ? AND project_id = ?",
    [tenantId, projectId],
  );
  return row ?? null;
}

export async function listQuDictionaryRows(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
): Promise<QuDictionaryEntryRow[]> {
  return db.all<QuDictionaryEntryRow>(
    `SELECT * FROM qu_dictionary_entries
     WHERE tenant_id = ? AND project_id = ?
     ORDER BY weight DESC, updated_at DESC, id ASC`,
    [tenantId, projectId],
  );
}

export async function toDeliveredQuConfig(
  db: PlatformDatabase,
  encryptionKey: EncryptionKeyInput,
  tenantId: string,
  projectId: string,
): Promise<DeliveredQuConfig | null> {
  const row = await getQuConfigRow(db, tenantId, projectId);
  if (!row) return null;
  let authHeader: string | null = null;
  if (row.encrypted_auth_header) {
    try {
      authHeader = await decryptSecret(encryptionKey, row.encrypted_auth_header);
    } catch {
      authHeader = null;
    }
  }
  const dictRows = await listQuDictionaryRows(db, tenantId, projectId);
  const dictionary: QuDictionaryEntry[] = dictRows
    .filter((entry) => toBool(entry.enabled, true))
    .map((entry) => {
      const dto = serializeQuDictionaryEntry(entry);
      return {
        id: dto.id,
        term: dto.term,
        entity_type: dto.entity_type,
        required: dto.required,
        weight: dto.weight,
        ...(dto.target_fields ? { target_fields: dto.target_fields } : {}),
        ...(dto.sort_field ? { sort_field: dto.sort_field } : {}),
        ...(dto.sort_order ? { sort_order: dto.sort_order } : {}),
        enabled: true,
      };
    });

  return {
    project_id: projectId,
    enabled: toBool(row.enabled),
    mode: VALID_MODES.has(row.mode as QuMode) ? (row.mode as QuMode) : "builtin",
    external_endpoint_url: row.external_endpoint_url ?? null,
    auth_header: authHeader,
    timeout_ms: Number(row.timeout_ms ?? 150),
    min_recall_fallback: Number(row.min_recall_fallback ?? 1),
    dictionary,
    version: row.updated_at,
  };
}

export async function computeQuDeliveryEtag(config: DeliveredQuConfig | null): Promise<string> {
  const payload = JSON.stringify(config ?? { enabled: false });
  return `"qu-${sha256Hex(payload).slice(0, 16)}"`;
}

export function validateQuEndpointUrl(rawUrl: string): string {
  try {
    return assertSafeEndpointUrl(rawUrl);
  } catch (error) {
    if (isRankingError(error)) {
      throw new QuError(error.status, error.code, error.message);
    }
    throw new QuError(422, "invalid_endpoint_url", "Endpoint URL is invalid");
  }
}

export async function upsertQuConfig(
  db: PlatformDatabase,
  encryptionKey: EncryptionKeyInput,
  tenantId: string,
  projectId: string,
  actorId: string,
  body: Record<string, unknown>,
  nowDate: Date,
): Promise<QuConfigDto> {
  const existing = await getQuConfigRow(db, tenantId, projectId);
  const enabled = body.enabled !== undefined ? Boolean(body.enabled) : existing ? toBool(existing.enabled) : false;
  const modeRaw = body.mode !== undefined ? String(body.mode) : (existing?.mode ?? "builtin");
  if (!VALID_MODES.has(modeRaw as QuMode)) {
    throw new QuError(422, "invalid_mode", "mode must be builtin, external, or hybrid");
  }
  const mode = modeRaw as QuMode;

  let externalUrl: string | null = existing?.external_endpoint_url ?? null;
  if (body.external_endpoint_url !== undefined) {
    if (body.external_endpoint_url === null || body.external_endpoint_url === "") {
      externalUrl = null;
    } else if (typeof body.external_endpoint_url === "string") {
      externalUrl = validateQuEndpointUrl(body.external_endpoint_url.trim());
    } else {
      throw new QuError(422, "invalid_endpoint_url", "external_endpoint_url must be a string");
    }
  }

  let encryptedAuth = existing?.encrypted_auth_header ?? null;
  if (body.auth_header !== undefined) {
    if (body.auth_header === null || body.auth_header === "") {
      encryptedAuth = null;
    } else if (typeof body.auth_header === "string") {
      encryptedAuth = await encryptSecret(encryptionKey, body.auth_header.trim());
    }
  }

  const timeoutMs =
    body.timeout_ms !== undefined
      ? Math.min(Math.max(Number(body.timeout_ms) || 150, 20), 5000)
      : Number(existing?.timeout_ms ?? 150);
  const minRecallFallback =
    body.min_recall_fallback !== undefined
      ? Math.min(Math.max(Math.trunc(Number(body.min_recall_fallback) || 0), 0), 50)
      : Number(existing?.min_recall_fallback ?? 1);

  const at = nowDate.toISOString();
  if (existing) {
    await db.run(
      `UPDATE qu_configs
       SET enabled = ?, mode = ?, external_endpoint_url = ?, encrypted_auth_header = ?,
           timeout_ms = ?, min_recall_fallback = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`,
      [
        db.dialect === "sqlite" ? (enabled ? 1 : 0) : enabled,
        mode,
        externalUrl,
        encryptedAuth,
        timeoutMs,
        minRecallFallback,
        at,
        existing.id,
        tenantId,
      ],
    );
  } else {
    const id = randomId("qucfg");
    await db.run(
      `INSERT INTO qu_configs
        (id, tenant_id, project_id, enabled, mode, external_endpoint_url, encrypted_auth_header,
         timeout_ms, min_recall_fallback, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        tenantId,
        projectId,
        db.dialect === "sqlite" ? (enabled ? 1 : 0) : enabled,
        mode,
        externalUrl,
        encryptedAuth,
        timeoutMs,
        minRecallFallback,
        actorId,
        at,
        at,
      ],
    );
  }

  const updated = await getQuConfigRow(db, tenantId, projectId);
  return updated ? serializeQuConfig(updated) : defaultQuConfigDto(tenantId, projectId);
}

export function normalizeDictionaryInput(body: Record<string, unknown>): {
  term: string;
  entity_type: QueryEntityType;
  required: boolean;
  weight: number;
  target_fields: string[];
  sort_field: string | null;
  sort_order: "asc" | "desc" | null;
  enabled: boolean;
} {
  const term = typeof body.term === "string" ? body.term.trim() : "";
  if (!term) throw new QuError(422, "invalid_term", "term is required");

  const entityTypeRaw = typeof body.entity_type === "string" ? body.entity_type.trim() : "product";
  if (!VALID_ENTITY_TYPES.has(entityTypeRaw as QueryEntityType)) {
    throw new QuError(
      422,
      "invalid_entity_type",
      `entity_type must be one of ${[...VALID_ENTITY_TYPES].join(", ")}`,
    );
  }
  const entityType = entityTypeRaw as QueryEntityType;
  const defaults = DEFAULT_QU_ENTITY_SETTINGS[entityType];

  const required =
    body.required !== undefined ? Boolean(body.required) : defaults.required;
  const weight =
    typeof body.weight === "number" && Number.isFinite(body.weight)
      ? Math.max(0, Math.min(body.weight, 100))
      : defaults.weight;
  const targetFields = Array.isArray(body.target_fields)
    ? body.target_fields
        .filter((f): f is string => typeof f === "string" && f.trim().length > 0)
        .map((f) => f.trim())
    : (defaults.target_fields ?? []);
  const sortField =
    typeof body.sort_field === "string" && body.sort_field.trim().length > 0
      ? body.sort_field.trim()
      : null;
  const sortOrder =
    body.sort_order === "asc" || body.sort_order === "desc" ? body.sort_order : null;
  const enabled = body.enabled !== undefined ? Boolean(body.enabled) : true;

  return {
    term,
    entity_type: entityType,
    required,
    weight,
    target_fields: targetFields,
    sort_field: sortField,
    sort_order: sortOrder,
    enabled,
  };
}

export function parseCsvDictionary(csvText: string): Array<Record<string, unknown>> {
  const lines = csvText
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return [];
  const startIndex = /^term\s*,/iu.test(lines[0]!) ? 1 : 0;
  const out: Array<Record<string, unknown>> = [];
  for (let i = startIndex; i < lines.length; i += 1) {
    const cols = lines[i]!.split(",").map((col) => col.trim());
    const term = cols[0] ?? "";
    if (!term) continue;
    const entityType = cols[1] || "product";
    const required = cols[2] ? cols[2].toLowerCase() !== "false" && cols[2] !== "0" : undefined;
    const weight = cols[3] && Number.isFinite(Number(cols[3])) ? Number(cols[3]) : undefined;
    const targetFields = cols[4]
      ? cols[4].split(/[|;]/u).map((s) => s.trim()).filter(Boolean)
      : undefined;
    const sortField = cols[5] || undefined;
    const sortOrder = cols[6] === "asc" || cols[6] === "desc" ? cols[6] : undefined;
    out.push({
      term,
      entity_type: entityType,
      ...(required !== undefined ? { required } : {}),
      ...(weight !== undefined ? { weight } : {}),
      ...(targetFields ? { target_fields: targetFields } : {}),
      ...(sortField ? { sort_field: sortField } : {}),
      ...(sortOrder ? { sort_order: sortOrder } : {}),
    });
  }
  return out;
}

export async function testQuConnection(
  db: PlatformDatabase,
  encryptionKey: EncryptionKeyInput,
  tenantId: string,
  projectId: string,
  overrides: {
    external_endpoint_url?: string;
    auth_header?: string;
    timeout_ms?: number;
  },
  fetchImpl: typeof fetch = fetch,
  nowDate: Date = new Date(),
): Promise<{ ok: boolean; latency_ms: number; status?: number; error?: string }> {
  const existing = await getQuConfigRow(db, tenantId, projectId);
  const endpointRaw =
    overrides.external_endpoint_url?.trim() || existing?.external_endpoint_url || "";
  if (!endpointRaw) {
    throw new QuError(422, "endpoint_required", "external_endpoint_url is required");
  }
  const url = validateQuEndpointUrl(endpointRaw);
  const timeoutMs = Math.min(
    Math.max(overrides.timeout_ms ?? Number(existing?.timeout_ms ?? 150), 20),
    5000,
  );
  let authHeader: string | null = overrides.auth_header?.trim() || null;
  if (!authHeader && existing?.encrypted_auth_header) {
    try {
      authHeader = await decryptSecret(encryptionKey, existing.encrypted_auth_header);
    } catch {
      authHeader = null;
    }
  }
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (authHeader) headers.authorization = authHeader;

  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ query: "ping", raw_query: "ping" }),
      signal: controller.signal,
    });
    const latencyMs = Math.max(0, Date.now() - startedAt);
    const ok = response.ok;
    if (existing) {
      await db.run(
        `UPDATE qu_configs SET last_health_status = ?, last_latency_ms = ?, last_checked_at = ?
         WHERE id = ? AND tenant_id = ?`,
        [ok ? "healthy" : "unhealthy", latencyMs, nowDate.toISOString(), existing.id, tenantId],
      );
    }
    return { ok, latency_ms: latencyMs, status: response.status };
  } catch (error) {
    const latencyMs = Math.max(0, Date.now() - startedAt);
    if (existing) {
      await db.run(
        `UPDATE qu_configs SET last_health_status = ?, last_latency_ms = ?, last_checked_at = ?
         WHERE id = ? AND tenant_id = ?`,
        ["unhealthy", latencyMs, nowDate.toISOString(), existing.id, tenantId],
      );
    }
    return {
      ok: false,
      latency_ms: latencyMs,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timer);
  }
}
