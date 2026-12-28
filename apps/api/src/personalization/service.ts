import {
  decryptSecret,
  encryptSecret,
  randomId,
  resolveTenantProject,
  type EncryptionKeyInput,
  type PlatformDatabase,
} from "@verqua/platform";
import {
  DEFAULT_PERSONALIZATION_CONFIG,
  PERSONALIZATION_PRESETS,
  computeUserIdHash,
  type DeliveredPersonalizationConfig,
  type DeliveredPersonalizationProvider,
  type DeliveredUserProfileResponse,
  type PersonalizationConfigV1,
  type PersonalizationMode,
  type PersonalizationPresetName,
  type PersonalizationProfileMode,
  type ProfileMergeMode,
  type UserProfileV1,
} from "@verqua/shared";
import {
  getTelemetryUserProfile,
  recentInteractionsToRealtimeEvents,
} from "@verqua/telemetry";
import { sha256Hex } from "@verqua/shared";
import { resolvePersonalizationConfig } from "@verqua/runtime";
import { assertSafeEndpointUrl } from "../ranking/service.js";

const MODES = new Set<PersonalizationMode>([
  "off",
  "builtin_lightweight",
  "external_model",
  "hybrid",
]);
const PROVIDER_MODES = new Set<PersonalizationProfileMode>([
  "telemetry_builtin",
  "external_http",
  "request_inline",
]);
const MERGE_MODES = new Set<ProfileMergeMode>(["merge", "override"]);

export class PersonalizationError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function isPersonalizationError(err: unknown): err is PersonalizationError {
  return err instanceof PersonalizationError;
}

interface SettingsRow {
  id: string;
  tenant_id: string;
  project_id: string;
  mode: string;
  profile_merge_mode: string;
  active_provider_id: string | null;
  config_json: string;
  ttl_days: number;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

interface ProviderRow {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  mode: string;
  endpoint_url: string | null;
  encrypted_auth_header: string | null;
  timeout_ms: number;
  cache_ttl_sec: number;
  failure_policy: string;
  status: string;
  last_health_status: string | null;
  last_latency_ms: number | null;
  last_checked_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface PersonalizationSettingsDto {
  tenant_id: string;
  project_id: string;
  mode: PersonalizationMode;
  profile_merge_mode: ProfileMergeMode;
  active_provider_id: string | null;
  builtin_enabled: boolean;
  ttl_days: number;
  config: PersonalizationConfigV1;
  updated_at: string | null;
}

export interface ProfileProviderDto {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  mode: PersonalizationProfileMode;
  endpoint_url: string | null;
  has_auth_secret: boolean;
  timeout_ms: number;
  cache_ttl_sec: number;
  failure_policy: "fail_open";
  status: "active" | "inactive";
  last_health_status: string | null;
  last_latency_ms: number | null;
  last_checked_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function safeJsonRecord(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : Number.NaN;
  if (!Number.isFinite(n) || !Number.isInteger(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function settingsRowToDto(row: SettingsRow | null | undefined, tenantId: string, projectId: string): PersonalizationSettingsDto {
  const rawCfg = row ? safeJsonRecord(row.config_json) : {};
  const mode: PersonalizationMode =
    row && MODES.has(row.mode as PersonalizationMode)
      ? (row.mode as PersonalizationMode)
      : "off";
  const profileMergeMode: ProfileMergeMode =
    row && MERGE_MODES.has(row.profile_merge_mode as ProfileMergeMode)
      ? (row.profile_merge_mode as ProfileMergeMode)
      : "merge";
  const config = resolvePersonalizationConfig({
    ...rawCfg,
    personalization_mode: mode,
    profile_merge_mode: profileMergeMode,
  });
  const builtinEnabled = rawCfg.builtin_enabled !== false;
  return {
    tenant_id: tenantId,
    project_id: projectId,
    mode,
    profile_merge_mode: profileMergeMode,
    active_provider_id: row?.active_provider_id ?? null,
    builtin_enabled: builtinEnabled,
    ttl_days: row ? clampInt(row.ttl_days, 30, 1, 365) : 30,
    config,
    updated_at: row?.updated_at ?? null,
  };
}

export async function getPersonalizationSettings(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
): Promise<PersonalizationSettingsDto> {
  const row = await db.get<SettingsRow>(
    "SELECT * FROM personalization_settings WHERE tenant_id = ? AND project_id = ?",
    [tenantId, projectId],
  );
  return settingsRowToDto(row, tenantId, projectId);
}

export async function upsertPersonalizationSettings(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  body: Record<string, unknown>,
  actorId: string | null,
  now: Date = new Date(),
): Promise<PersonalizationSettingsDto> {
  const current = await getPersonalizationSettings(db, tenantId, projectId);
  const presetName = typeof body.preset === "string" ? body.preset : null;
  const presetOverrides =
    presetName && presetName in PERSONALIZATION_PRESETS
      ? PERSONALIZATION_PRESETS[presetName as PersonalizationPresetName]
      : presetName && presetName !== "custom"
        ? throwBadRequest(`unknown preset: ${presetName}`)
        : {};

  const rawInputCfg = isRecord(body.config) ? body.config : {};
  const nextModeRaw = body.mode ?? rawInputCfg.personalization_mode;
  const modeCandidate = nextModeRaw ?? current.mode;
  if (typeof modeCandidate !== "string" || !MODES.has(modeCandidate as PersonalizationMode)) {
    throwBadRequest("invalid personalization mode");
  }
  const mode = modeCandidate as PersonalizationMode;
  const mergeCandidate = body.profile_merge_mode ?? current.profile_merge_mode;
  if (typeof mergeCandidate !== "string" || !MERGE_MODES.has(mergeCandidate as ProfileMergeMode)) {
    throwBadRequest("invalid profile_merge_mode");
  }
  const profileMergeMode = mergeCandidate as ProfileMergeMode;

  const ttlDays =
    body.ttl_days !== undefined
      ? clampInt(body.ttl_days, current.ttl_days, 1, 365)
      : current.ttl_days;
  const builtinEnabled =
    typeof body.builtin_enabled === "boolean" ? body.builtin_enabled : current.builtin_enabled;

  const activeProviderId =
    body.active_provider_id !== undefined
      ? body.active_provider_id === null
        ? null
        : typeof body.active_provider_id === "string"
          ? body.active_provider_id
          : undefined
      : current.active_provider_id;
  if (activeProviderId === undefined) {
    throwBadRequest("active_provider_id must be a string or null");
  }
  if (activeProviderId) {
    const exists = await db.get<{ id: string }>(
      "SELECT id FROM personalization_profile_providers WHERE id = ? AND tenant_id = ? AND project_id = ?",
      [activeProviderId, tenantId, projectId],
    );
    if (!exists) {
      throw new PersonalizationError(422, "provider_not_found", "active_provider_id does not belong to this project");
    }
  }

  const config = resolvePersonalizationConfig({
    ...current.config,
    ...rawInputCfg,
    ...presetOverrides,
    personalization_mode: mode,
    profile_merge_mode: profileMergeMode,
  });
  const storedJson = JSON.stringify({ ...config, builtin_enabled: builtinEnabled });
  const nowIso = now.toISOString();
  await db.run(
    `INSERT INTO personalization_settings (
       id, tenant_id, project_id, mode, profile_merge_mode, active_provider_id,
       config_json, ttl_days, updated_by, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (tenant_id, project_id) DO UPDATE SET
       mode = excluded.mode,
       profile_merge_mode = excluded.profile_merge_mode,
       active_provider_id = excluded.active_provider_id,
       config_json = excluded.config_json,
       ttl_days = excluded.ttl_days,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`,
    [
      randomId("pps"),
      tenantId,
      projectId,
      mode,
      profileMergeMode,
      activeProviderId,
      storedJson,
      ttlDays,
      actorId,
      nowIso,
      nowIso,
    ],
  );
  return getPersonalizationSettings(db, tenantId, projectId);
}

function throwBadRequest(message: string): never {
  throw new PersonalizationError(422, "invalid_params", message);
}

function providerRowToDto(row: ProviderRow): ProfileProviderDto {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    name: row.name,
    mode: (PROVIDER_MODES.has(row.mode as PersonalizationProfileMode)
      ? row.mode
      : "external_http") as PersonalizationProfileMode,
    endpoint_url: row.endpoint_url,
    has_auth_secret: Boolean(row.encrypted_auth_header),
    timeout_ms: Number(row.timeout_ms) || 40,
    cache_ttl_sec: Number(row.cache_ttl_sec) || 60,
    failure_policy: "fail_open",
    status: row.status === "inactive" ? "inactive" : "active",
    last_health_status: row.last_health_status,
    last_latency_ms: row.last_latency_ms,
    last_checked_at: row.last_checked_at,
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function validateProviderMode(value: unknown, fallback: PersonalizationProfileMode): PersonalizationProfileMode {
  const mode = value ?? fallback;
  if (typeof mode !== "string" || !PROVIDER_MODES.has(mode as PersonalizationProfileMode)) {
    throwBadRequest("mode must be telemetry_builtin, external_http or request_inline");
  }
  return mode as PersonalizationProfileMode;
}

export async function listProfileProviders(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
): Promise<ProfileProviderDto[]> {
  const rows = await db.all<ProviderRow>(
    "SELECT * FROM personalization_profile_providers WHERE tenant_id = ? AND project_id = ? ORDER BY created_at ASC, id ASC",
    [tenantId, projectId],
  );
  return rows.map(providerRowToDto);
}

async function getProviderRowOrThrow(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  providerId: string,
): Promise<ProviderRow> {
  const row = await db.get<ProviderRow>(
    "SELECT * FROM personalization_profile_providers WHERE id = ? AND tenant_id = ? AND project_id = ?",
    [providerId, tenantId, projectId],
  );
  if (!row) throw new PersonalizationError(404, "provider_not_found", "Profile provider not found");
  return row;
}

export async function createProfileProvider(
  db: PlatformDatabase,
  encryptionKey: EncryptionKeyInput,
  tenantId: string,
  projectId: string,
  body: Record<string, unknown>,
  actorId: string | null,
  now: Date = new Date(),
): Promise<ProfileProviderDto> {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 64) throwBadRequest("name is required and must be <= 64 characters");
  const mode = validateProviderMode(body.mode, "external_http");
  let endpointUrl: string | null = null;
  if (typeof body.endpoint_url === "string" && body.endpoint_url.trim()) {
    try {
      endpointUrl = assertSafeEndpointUrl(body.endpoint_url);
    } catch (err) {
      throw new PersonalizationError(422, (err as { code?: string }).code ?? "invalid_endpoint_url", (err as Error).message);
    }
  }
  if (mode === "external_http" && !endpointUrl) {
    throwBadRequest("endpoint_url is required for external_http providers");
  }
  const timeoutMs = body.timeout_ms !== undefined ? clampInt(body.timeout_ms, 40, 5, 1000) : 40;
  const cacheTtlSec = body.cache_ttl_sec !== undefined ? clampInt(body.cache_ttl_sec, 60, 1, 3600) : 60;
  const status = body.status === "inactive" ? "inactive" : "active";
  let encryptedAuthHeader: string | null = null;
  if (typeof body.auth_header === "string" && body.auth_header.trim()) {
    encryptedAuthHeader = await encryptSecret(encryptionKey, body.auth_header.trim());
  }
  const id = randomId("ppv");
  const nowIso = now.toISOString();
  await db.run(
    `INSERT INTO personalization_profile_providers (
       id, tenant_id, project_id, name, mode, endpoint_url, encrypted_auth_header,
       timeout_ms, cache_ttl_sec, failure_policy, status, created_by, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'fail_open', ?, ?, ?, ?)`,
    [
      id,
      tenantId,
      projectId,
      name,
      mode,
      endpointUrl,
      encryptedAuthHeader,
      timeoutMs,
      cacheTtlSec,
      status,
      actorId,
      nowIso,
      nowIso,
    ],
  );
  return providerRowToDto(await getProviderRowOrThrow(db, tenantId, projectId, id));
}

export async function updateProfileProvider(
  db: PlatformDatabase,
  encryptionKey: EncryptionKeyInput,
  tenantId: string,
  projectId: string,
  providerId: string,
  body: Record<string, unknown>,
  now: Date = new Date(),
): Promise<ProfileProviderDto> {
  const row = await getProviderRowOrThrow(db, tenantId, projectId, providerId);
  const name = body.name !== undefined ? String(body.name ?? "").trim() : row.name;
  if (!name || name.length > 64) throwBadRequest("name must be non-empty and <= 64 characters");
  const mode = validateProviderMode(body.mode, row.mode as PersonalizationProfileMode);
  let endpointUrl = row.endpoint_url;
  if (body.endpoint_url !== undefined) {
    if (body.endpoint_url === null || body.endpoint_url === "") endpointUrl = null;
    else if (typeof body.endpoint_url === "string") {
      try {
        endpointUrl = assertSafeEndpointUrl(body.endpoint_url);
      } catch (err) {
        throw new PersonalizationError(422, (err as { code?: string }).code ?? "invalid_endpoint_url", (err as Error).message);
      }
    } else throwBadRequest("endpoint_url must be a string or null");
  }
  if (mode === "external_http" && !endpointUrl) {
    throwBadRequest("endpoint_url is required for external_http providers");
  }
  const timeoutMs =
    body.timeout_ms !== undefined ? clampInt(body.timeout_ms, row.timeout_ms, 5, 1000) : row.timeout_ms;
  const cacheTtlSec =
    body.cache_ttl_sec !== undefined
      ? clampInt(body.cache_ttl_sec, row.cache_ttl_sec, 1, 3600)
      : row.cache_ttl_sec;
  const status =
    body.status !== undefined ? (body.status === "inactive" ? "inactive" : "active") : row.status;
  let encryptedAuthHeader = row.encrypted_auth_header;
  if (body.auth_header === null || body.auth_header === "") encryptedAuthHeader = null;
  else if (typeof body.auth_header === "string") {
    encryptedAuthHeader = await encryptSecret(encryptionKey, body.auth_header.trim());
  }
  await db.run(
    `UPDATE personalization_profile_providers SET
       name = ?, mode = ?, endpoint_url = ?, encrypted_auth_header = ?,
       timeout_ms = ?, cache_ttl_sec = ?, status = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ? AND project_id = ?`,
    [
      name,
      mode,
      endpointUrl,
      encryptedAuthHeader,
      timeoutMs,
      cacheTtlSec,
      status,
      now.toISOString(),
      providerId,
      tenantId,
      projectId,
    ],
  );
  return providerRowToDto(await getProviderRowOrThrow(db, tenantId, projectId, providerId));
}

export async function deleteProfileProvider(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  providerId: string,
): Promise<void> {
  await getProviderRowOrThrow(db, tenantId, projectId, providerId);
  await db.run(
    "DELETE FROM personalization_profile_providers WHERE id = ? AND tenant_id = ? AND project_id = ?",
    [providerId, tenantId, projectId],
  );
  await db.run(
    "UPDATE personalization_settings SET active_provider_id = NULL WHERE tenant_id = ? AND project_id = ? AND active_provider_id = ?",
    [tenantId, projectId, providerId],
  );
}

function postWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  return new Promise<Response>((resolve, reject) => {
    const timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`timeout after ${timeoutMs}ms`));
    }, timeoutMs);
    fetchImpl(url, { method: "POST", headers, body: JSON.stringify(body), signal: controller.signal })
      .then((res) => {
        clearTimeout(timer);
        resolve(res);
      })
      .catch((err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
  });
}

export async function testProfileProvider(
  db: PlatformDatabase,
  encryptionKey: EncryptionKeyInput,
  tenantId: string,
  projectId: string,
  providerId: string,
  options: { fetchImpl?: typeof fetch; now?: Date } = {},
): Promise<{ ok: boolean; health_status: string; latency_ms: number; error?: string }> {
  const row = await getProviderRowOrThrow(db, tenantId, projectId, providerId);
  const nowIso = (options.now ?? new Date()).toISOString();
  if (row.mode !== "external_http" || !row.endpoint_url) {
    await db.run(
      "UPDATE personalization_profile_providers SET last_health_status = 'healthy', last_latency_ms = 0, last_checked_at = ?, updated_at = ? WHERE id = ?",
      [nowIso, nowIso, providerId],
    );
    return { ok: true, health_status: "healthy", latency_ms: 0 };
  }
  let authHeader: string | null = null;
  if (row.encrypted_auth_header) {
    try {
      authHeader = await decryptSecret(encryptionKey, row.encrypted_auth_header);
    } catch {
      authHeader = null;
    }
  }
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (authHeader) headers.authorization = /^bearer\s+/iu.test(authHeader) ? authHeader : `Bearer ${authHeader}`;

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const start = performance.now();
  let ok = false;
  let errorMessage: string | undefined;
  try {
    const response = await postWithTimeout(
      fetchImpl,
      row.endpoint_url,
      headers,
      {
        protocol_version: "1.0",
        user_id_hash: sha256Hex(`probe:${providerId}`),
        project_id: projectId,
        probe: true,
      },
      Math.max(100, Number(row.timeout_ms) || 40),
    );
    ok = response.ok;
    if (!ok) errorMessage = `HTTP ${response.status}`;
    if (response.body) await response.text().catch(() => "");
  } catch (err) {
    ok = false;
    errorMessage = err instanceof Error ? err.message : String(err);
  }
  const latencyMs = Math.max(0, Math.round(performance.now() - start));
  await db.run(
    "UPDATE personalization_profile_providers SET last_health_status = ?, last_latency_ms = ?, last_checked_at = ?, updated_at = ? WHERE id = ?",
    [ok ? "healthy" : "unhealthy", latencyMs, nowIso, nowIso, providerId],
  );
  return {
    ok,
    health_status: ok ? "healthy" : "unhealthy",
    latency_ms: latencyMs,
    ...(errorMessage ? { error: errorMessage } : {}),
  };
}

export async function buildDeliveredPersonalizationConfig(
  db: PlatformDatabase,
  encryptionKey: EncryptionKeyInput,
  tenantId: string,
  projectId: string | undefined,
): Promise<{ config: DeliveredPersonalizationConfig | null; etag: string }> {
  const project = await resolveTenantProject(db, tenantId, projectId ?? null);
  if (!project) return { config: null, etag: '"pers-none"' };
  const settings = await getPersonalizationSettings(db, tenantId, project.id);
  const rows = await db.all<ProviderRow>(
    "SELECT * FROM personalization_profile_providers WHERE tenant_id = ? AND project_id = ? AND status = 'active' ORDER BY created_at ASC, id ASC",
    [tenantId, project.id],
  );
  const ordered = settings.active_provider_id
    ? [
        ...rows.filter((r) => r.id === settings.active_provider_id),
        ...rows.filter((r) => r.id !== settings.active_provider_id),
      ]
    : rows;
  const providers: DeliveredPersonalizationProvider[] = [];
  for (const row of ordered) {
    let authHeader: string | null = null;
    if (row.encrypted_auth_header) {
      try {
        authHeader = await decryptSecret(encryptionKey, row.encrypted_auth_header);
      } catch {
        authHeader = null;
      }
    }
    providers.push({
      id: row.id,
      name: row.name,
      mode: (PROVIDER_MODES.has(row.mode as PersonalizationProfileMode)
        ? row.mode
        : "external_http") as PersonalizationProfileMode,
      endpoint_url: row.endpoint_url,
      ...(authHeader ? { auth_header: authHeader } : {}),
      timeout_ms: Number(row.timeout_ms) || 40,
      cache_ttl_sec: Number(row.cache_ttl_sec) || 60,
      failure_policy: "fail_open",
      status: "active",
    });
  }
  const config: DeliveredPersonalizationConfig = {
    project_id: project.id,
    enabled: settings.mode !== "off" || providers.length > 0,
    profile_merge_mode: settings.profile_merge_mode,
    builtin_enabled: settings.builtin_enabled,
    builtin_fallback: settings.config.builtin_fallback,
    providers,
    version: "",
  };
  config.version = `pers_${sha256Hex(JSON.stringify(config)).slice(0, 16)}`;
  return { config, etag: `"${config.version}"` };
}

export async function buildDeliveredUserProfile(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string | undefined,
  userIdHash: string,
  now?: Date,
): Promise<DeliveredUserProfileResponse> {
  const normalizedHash = computeUserIdHash(userIdHash);
  const project = await resolveTenantProject(db, tenantId, projectId ?? null).catch(() => null);
  if (!project) {
    return { user_id_hash: normalizedHash, profile: null, known: false, updated_at: null };
  }
  const snapshot = await getTelemetryUserProfile(db, {
    tenantId,
    projectId: project.id,
    userIdHash,
    ...(now ? { now } : {}),
  });
  if (!snapshot) {
    return { user_id_hash: normalizedHash, profile: null, known: false, updated_at: null };
  }
  return {
    user_id_hash: snapshot.user_id_hash,
    profile: snapshot.profile,
    realtime_events: recentInteractionsToRealtimeEvents(snapshot.recent_interactions),
    known: true,
    updated_at: snapshot.updated_at,
  };
}

export function buildStagePersonalizationConfig(
  config: PersonalizationConfigV1,
  mode?: PersonalizationMode,
): Record<string, unknown> {
  return {
    personalization_mode: mode ?? config.mode,
    blend_weight: config.blend_weight,
    min_base_score_ratio: config.min_base_score_ratio,
    max_rank_boost: config.max_rank_boost,
    exact_intent_guard: config.exact_intent_guard,
    exact_intent_factor: config.exact_intent_factor,
    category_weight: config.category_weight,
    brand_weight: config.brand_weight,
    price_band_weight: config.price_band_weight,
    session_intent_weight: config.session_intent_weight,
    purchased_demote_weight: config.purchased_demote_weight,
  };
}


