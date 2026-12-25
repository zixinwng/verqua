import {
  decryptSecret,
  encryptSecret,
  randomId,
  safeJsonParse,
  type EncryptionKeyInput,
  type PlatformDatabase,
  type SuggestConfigRow,
  type SuggestDictionaryEntryRow,
} from "@verqua/platform";
import {
  DEFAULT_SUGGEST_WEIGHTS,
  type DeliveredSuggestConfig,
  type SuggestPreset,
  type SuggestSnapshotEntry,
  type SuggestTransformConfig,
  type SuggestWeights,
} from "@verqua/runtime";
import { sha256Hex } from "@verqua/shared";
import { assertSafeEndpointUrl, isRankingError } from "../ranking/service.js";

export const MAX_SNAPSHOT_ENTRIES = 5_000;
export const MIN_ZERO_RESULT_GUARD_PV = 5;

const VALID_MODES = new Set(["builtin", "external", "hybrid"]);
const VALID_PRESETS = new Set(["verqua_v1", "es_completion", "custom_json_mapping"]);

export class SuggestError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "SuggestError";
    this.status = status;
    this.code = code;
  }
}

export function isSuggestError(err: unknown): err is SuggestError {
  return err instanceof SuggestError;
}

function toBool(value: number | boolean | null | undefined, fallback = false): boolean {
  if (value === undefined || value === null) return fallback;
  return value === true || value === 1;
}

function normalizeWeights(raw: unknown, fallback: SuggestWeights = DEFAULT_SUGGEST_WEIGHTS): SuggestWeights {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...fallback };
  }
  const obj = raw as Record<string, unknown>;
  const pv = typeof obj.pv === "number" && Number.isFinite(obj.pv) && obj.pv >= 0 ? obj.pv : fallback.pv;
  const ctr = typeof obj.ctr === "number" && Number.isFinite(obj.ctr) && obj.ctr >= 0 ? obj.ctr : fallback.ctr;
  const manual =
    typeof obj.manual === "number" && Number.isFinite(obj.manual) && obj.manual >= 0
      ? obj.manual
      : fallback.manual;
  const sum = pv + ctr + manual;
  if (sum <= 0) return { ...DEFAULT_SUGGEST_WEIGHTS };
  return { pv, ctr, manual };
}

function normalizeTransformConfig(raw: unknown): SuggestTransformConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const out: SuggestTransformConfig = {};
  for (const key of [
    "items_path",
    "text_field",
    "score_field",
    "tag_field",
    "request_prefix_field",
    "request_limit_field",
    "es_field",
  ] as const) {
    const value = obj[key];
    if (typeof value === "string" && value.trim().length > 0) {
      out[key] = value.trim();
    }
  }
  return out;
}

function parseSnapshot(raw: string | null | undefined): SuggestSnapshotEntry[] {
  const parsed = safeJsonParse<unknown>(raw, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (item): item is SuggestSnapshotEntry =>
      Boolean(item) &&
      typeof item === "object" &&
      typeof (item as SuggestSnapshotEntry).text === "string",
  );
}

export function validateSuggestEndpointUrl(rawUrl: string): string {
  try {
    return assertSafeEndpointUrl(rawUrl);
  } catch (error) {
    if (isRankingError(error)) {
      throw new SuggestError(error.status, error.code, error.message);
    }
    throw new SuggestError(422, "invalid_endpoint_url", "Endpoint URL is invalid");
  }
}

export interface SuggestConfigDto {
  id: string | null;
  tenant_id: string;
  project_id: string;
  enabled: boolean;
  mode: "builtin" | "external" | "hybrid";
  external_endpoint_url: string | null;
  provider_preset: SuggestPreset;
  has_auth_secret: boolean;
  transform_config: SuggestTransformConfig;
  timeout_ms: number;
  failure_policy: "fail_open";
  weights: SuggestWeights;
  zero_result_guard_threshold: number;
  lookback_days: number;
  snapshot_count: number;
  snapshot_version: string | null;
  snapshot_updated_at: string | null;
  last_health_status: string | null;
  last_latency_ms: number | null;
  last_checked_at: string | null;
  updated_at: string | null;
}

export interface SuggestDictionaryEntryDto {
  id: string;
  tenant_id: string;
  project_id: string;
  term: string;
  pinyin_override: string | null;
  manual_boost: number;
  category: string | null;
  enabled: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export function defaultSuggestConfigDto(tenantId: string, projectId: string): SuggestConfigDto {
  return {
    id: null,
    tenant_id: tenantId,
    project_id: projectId,
    enabled: false,
    mode: "builtin",
    external_endpoint_url: null,
    provider_preset: "verqua_v1",
    has_auth_secret: false,
    transform_config: {},
    timeout_ms: 40,
    failure_policy: "fail_open",
    weights: { ...DEFAULT_SUGGEST_WEIGHTS },
    zero_result_guard_threshold: 0.5,
    lookback_days: 30,
    snapshot_count: 0,
    snapshot_version: null,
    snapshot_updated_at: null,
    last_health_status: null,
    last_latency_ms: null,
    last_checked_at: null,
    updated_at: null,
  };
}

export function serializeSuggestConfig(row: SuggestConfigRow): SuggestConfigDto {
  const mode = VALID_MODES.has(row.mode)
    ? (row.mode as "builtin" | "external" | "hybrid")
    : "builtin";
  const preset = VALID_PRESETS.has(row.provider_preset)
    ? (row.provider_preset as SuggestPreset)
    : "verqua_v1";
  const snapshot = parseSnapshot(row.snapshot_json);
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    enabled: toBool(row.enabled, false),
    mode,
    external_endpoint_url: row.external_endpoint_url ?? null,
    provider_preset: preset,
    has_auth_secret: Boolean(row.encrypted_auth_header && row.encrypted_auth_header.length > 0),
    transform_config: normalizeTransformConfig(safeJsonParse(row.transform_config_json, {})),
    timeout_ms: Number(row.timeout_ms) || 40,
    failure_policy: "fail_open",
    weights: normalizeWeights(safeJsonParse(row.weights_json, DEFAULT_SUGGEST_WEIGHTS)),
    zero_result_guard_threshold: Number.isFinite(Number(row.zero_result_guard_threshold))
      ? Number(row.zero_result_guard_threshold)
      : 0.5,
    lookback_days: Number(row.lookback_days) || 30,
    snapshot_count: snapshot.length,
    snapshot_version: row.snapshot_version ?? null,
    snapshot_updated_at: row.snapshot_updated_at ?? null,
    last_health_status: row.last_health_status ?? null,
    last_latency_ms:
      row.last_latency_ms !== null && row.last_latency_ms !== undefined
        ? Number(row.last_latency_ms)
        : null,
    last_checked_at: row.last_checked_at ?? null,
    updated_at: row.updated_at,
  };
}

export function serializeDictionaryEntry(
  row: SuggestDictionaryEntryRow,
): SuggestDictionaryEntryDto {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    term: row.term,
    pinyin_override: row.pinyin_override ?? null,
    manual_boost: Number(row.manual_boost) || 0,
    category: row.category ?? null,
    enabled: toBool(row.enabled, true),
    created_by: row.created_by ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function getSuggestConfigRow(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
): Promise<SuggestConfigRow | null> {
  const row = await db.get<SuggestConfigRow>(
    `SELECT * FROM suggest_configs WHERE tenant_id = ? AND project_id = ?`,
    [tenantId, projectId],
  );
  return row ?? null;
}

export async function toDeliveredSuggestConfig(
  row: SuggestConfigRow | null,
  projectId: string,
  encryptionKey: EncryptionKeyInput,
): Promise<DeliveredSuggestConfig | null> {
  if (!row) return null;
  let authHeader: string | null = null;
  if (row.encrypted_auth_header) {
    try {
      authHeader = await decryptSecret(encryptionKey, row.encrypted_auth_header);
    } catch {
      authHeader = null;
    }
  }
  const mode = VALID_MODES.has(row.mode)
    ? (row.mode as "builtin" | "external" | "hybrid")
    : "builtin";
  const preset = VALID_PRESETS.has(row.provider_preset)
    ? (row.provider_preset as SuggestPreset)
    : "verqua_v1";
  return {
    project_id: projectId,
    enabled: toBool(row.enabled, false),
    mode,
    external_endpoint_url: row.external_endpoint_url ?? null,
    provider_preset: preset,
    auth_header: authHeader,
    transform_config: normalizeTransformConfig(safeJsonParse(row.transform_config_json, {})),
    timeout_ms: Math.min(500, Math.max(10, Number(row.timeout_ms) || 40)),
    failure_policy: "fail_open",
    weights: normalizeWeights(safeJsonParse(row.weights_json, DEFAULT_SUGGEST_WEIGHTS)),
    zero_result_guard_threshold: Number.isFinite(Number(row.zero_result_guard_threshold))
      ? Number(row.zero_result_guard_threshold)
      : 0.5,
    lookback_days: Number(row.lookback_days) || 30,
    snapshot_version: row.snapshot_version ?? null,
    snapshot: parseSnapshot(row.snapshot_json),
  };
}

export async function computeSuggestDeliveryEtag(
  config: DeliveredSuggestConfig | null,
): Promise<string> {
  const digest = await sha256Hex(JSON.stringify(config ?? null));
  return `"sg-${digest.slice(0, 24)}"`;
}

export interface UpsertSuggestConfigInput {
  enabled?: unknown;
  mode?: unknown;
  external_endpoint_url?: unknown;
  provider_preset?: unknown;
  auth_header?: unknown;
  clear_auth_header?: unknown;
  transform_config?: unknown;
  timeout_ms?: unknown;
  weights?: unknown;
  zero_result_guard_threshold?: unknown;
  lookback_days?: unknown;
}

export async function upsertSuggestConfig(
  db: PlatformDatabase,
  encryptionKey: EncryptionKeyInput,
  tenantId: string,
  projectId: string,
  actorId: string,
  input: UpsertSuggestConfigInput,
  now: Date = new Date(),
): Promise<SuggestConfigDto> {
  const existing = await getSuggestConfigRow(db, tenantId, projectId);
  const nowIso = now.toISOString();

  const enabled =
    input.enabled !== undefined
      ? Boolean(input.enabled)
      : existing
        ? toBool(existing.enabled, false)
        : false;

  const modeRaw =
    input.mode !== undefined
      ? String(input.mode)
      : existing?.mode ?? "builtin";
  if (!VALID_MODES.has(modeRaw)) {
    throw new SuggestError(422, "invalid_mode", "mode must be builtin, external, or hybrid");
  }
  const mode = modeRaw as "builtin" | "external" | "hybrid";

  let externalEndpointUrl: string | null = existing?.external_endpoint_url ?? null;
  if (input.external_endpoint_url !== undefined) {
    if (input.external_endpoint_url === null || input.external_endpoint_url === "") {
      externalEndpointUrl = null;
    } else if (typeof input.external_endpoint_url === "string") {
      externalEndpointUrl = validateSuggestEndpointUrl(input.external_endpoint_url);
    } else {
      throw new SuggestError(422, "invalid_endpoint_url", "external_endpoint_url must be a string");
    }
  }

  const presetRaw =
    input.provider_preset !== undefined
      ? String(input.provider_preset)
      : existing?.provider_preset ?? "verqua_v1";
  if (!VALID_PRESETS.has(presetRaw)) {
    throw new SuggestError(
      422,
      "invalid_preset",
      "provider_preset must be verqua_v1, es_completion, or custom_json_mapping",
    );
  }

  let encryptedAuthHeader: string | null = existing?.encrypted_auth_header ?? null;
  if (input.clear_auth_header === true) {
    encryptedAuthHeader = null;
  } else if (typeof input.auth_header === "string" && input.auth_header.trim().length > 0) {
    encryptedAuthHeader = await encryptSecret(encryptionKey, input.auth_header.trim());
  }

  const transformConfig =
    input.transform_config !== undefined
      ? normalizeTransformConfig(input.transform_config)
      : normalizeTransformConfig(safeJsonParse(existing?.transform_config_json, {}));

  let timeoutMs = existing ? Number(existing.timeout_ms) || 40 : 40;
  if (input.timeout_ms !== undefined) {
    const parsed = Number(input.timeout_ms);
    if (!Number.isFinite(parsed) || parsed < 10 || parsed > 500) {
      throw new SuggestError(422, "invalid_timeout_ms", "timeout_ms must be between 10 and 500");
    }
    timeoutMs = Math.round(parsed);
  }

  const weights =
    input.weights !== undefined
      ? normalizeWeights(input.weights, existing ? normalizeWeights(safeJsonParse(existing.weights_json, DEFAULT_SUGGEST_WEIGHTS)) : DEFAULT_SUGGEST_WEIGHTS)
      : existing
        ? normalizeWeights(safeJsonParse(existing.weights_json, DEFAULT_SUGGEST_WEIGHTS))
        : { ...DEFAULT_SUGGEST_WEIGHTS };

  let zeroResultThreshold = existing ? Number(existing.zero_result_guard_threshold) : 0.5;
  if (input.zero_result_guard_threshold !== undefined) {
    const parsed = Number(input.zero_result_guard_threshold);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
      throw new SuggestError(
        422,
        "invalid_threshold",
        "zero_result_guard_threshold must be between 0 and 1",
      );
    }
    zeroResultThreshold = parsed;
  }

  let lookbackDays = existing ? Number(existing.lookback_days) || 30 : 30;
  if (input.lookback_days !== undefined) {
    const parsed = Number(input.lookback_days);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 90) {
      throw new SuggestError(422, "invalid_lookback_days", "lookback_days must be an integer between 1 and 90");
    }
    lookbackDays = parsed;
  }

  const enabledParam = db.dialect === "sqlite" ? (enabled ? 1 : 0) : enabled;

  if (!existing) {
    const id = randomId("sgcfg");
    await db.run(
      `INSERT INTO suggest_configs
        (id, tenant_id, project_id, enabled, mode, external_endpoint_url, provider_preset,
         encrypted_auth_header, transform_config_json, timeout_ms, failure_policy,
         weights_json, zero_result_guard_threshold, lookback_days, snapshot_json,
         created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'fail_open', ?, ?, ?, '[]', ?, ?, ?)`,
      [
        id,
        tenantId,
        projectId,
        enabledParam,
        mode,
        externalEndpointUrl,
        presetRaw,
        encryptedAuthHeader,
        JSON.stringify(transformConfig),
        timeoutMs,
        JSON.stringify(weights),
        zeroResultThreshold,
        lookbackDays,
        actorId,
        nowIso,
        nowIso,
      ],
    );
  } else {
    await db.run(
      `UPDATE suggest_configs
       SET enabled = ?, mode = ?, external_endpoint_url = ?, provider_preset = ?,
           encrypted_auth_header = ?, transform_config_json = ?, timeout_ms = ?,
           weights_json = ?, zero_result_guard_threshold = ?, lookback_days = ?,
           updated_at = ?
       WHERE id = ? AND tenant_id = ?`,
      [
        enabledParam,
        mode,
        externalEndpointUrl,
        presetRaw,
        encryptedAuthHeader,
        JSON.stringify(transformConfig),
        timeoutMs,
        JSON.stringify(weights),
        zeroResultThreshold,
        lookbackDays,
        nowIso,
        existing.id,
        tenantId,
      ],
    );
  }

  const saved = await getSuggestConfigRow(db, tenantId, projectId);
  return serializeSuggestConfig(saved!);
}

interface TelemetryDailyAggRow {
  query: string;
  pv: number;
  clicks: number;
  zero_result_count: number;
}

export async function rebuildSuggestSnapshot(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  actorId: string,
  now: Date = new Date(),
): Promise<{
  config: SuggestConfigDto;
  snapshot_count: number;
  suppressed_count: number;
  snapshot_version: string;
  snapshot_updated_at: string;
}> {
  let configRow = await getSuggestConfigRow(db, tenantId, projectId);
  const nowIso = now.toISOString();
  if (!configRow) {
    const id = randomId("sgcfg");
    await db.run(
      `INSERT INTO suggest_configs
        (id, tenant_id, project_id, enabled, mode, provider_preset, transform_config_json,
         timeout_ms, failure_policy, weights_json, zero_result_guard_threshold, lookback_days,
         snapshot_json, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'builtin', 'verqua_v1', '{}', 40, 'fail_open', ?, 0.5, 30, '[]', ?, ?, ?)`,
      [
        id,
        tenantId,
        projectId,
        db.dialect === "sqlite" ? 0 : false,
        JSON.stringify(DEFAULT_SUGGEST_WEIGHTS),
        actorId,
        nowIso,
        nowIso,
      ],
    );
    configRow = await getSuggestConfigRow(db, tenantId, projectId);
  }

  const lookbackDays = Math.min(90, Math.max(1, Number(configRow!.lookback_days) || 30));
  const threshold = Number.isFinite(Number(configRow!.zero_result_guard_threshold))
    ? Number(configRow!.zero_result_guard_threshold)
    : 0.5;
  const sinceIso = new Date(now.getTime() - lookbackDays * 24 * 60 * 60 * 1000).toISOString();

  // Safely read telemetry daily metrics (may be empty if no telemetry ingested)
  let telemetryRows: TelemetryDailyAggRow[] = [];
  try {
    telemetryRows = await db.all<TelemetryDailyAggRow>(
      `SELECT query,
              SUM(pv) AS pv,
              SUM(clicks) AS clicks,
              SUM(zero_result_count) AS zero_result_count
       FROM tel_query_metrics_daily
       WHERE tenant_id = ? AND project_id = ? AND bucket_start >= ? AND query IS NOT NULL AND TRIM(query) <> ''
       GROUP BY query`,
      [tenantId, projectId, sinceIso],
    );
  } catch {
    telemetryRows = [];
  }

  const dictRows = await db.all<SuggestDictionaryEntryRow>(
    `SELECT * FROM suggest_dictionary_entries
     WHERE tenant_id = ? AND project_id = ? AND enabled = ?
     ORDER BY manual_boost DESC, updated_at DESC`,
    [tenantId, projectId, db.dialect === "sqlite" ? 1 : true],
  );

  const merged = new Map<string, SuggestSnapshotEntry>();
  let suppressedCount = 0;

  for (const row of telemetryRows) {
    const text = row.query.trim();
    if (!text) continue;
    const pv = Number(row.pv) || 0;
    const clicks = Number(row.clicks) || 0;
    const zeroCount = Number(row.zero_result_count) || 0;
    if (pv >= MIN_ZERO_RESULT_GUARD_PV && zeroCount / pv >= threshold) {
      suppressedCount += 1;
      continue;
    }
    const key = text.toLowerCase();
    const ctr = pv > 0 ? Math.min(1, Math.max(0, clicks / pv)) : 0;
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, {
        text,
        source: "telemetry",
        pv,
        ctr,
        manual_boost: 0,
      });
    } else {
      const totalPv = existing.pv + pv;
      const totalClicks = existing.ctr * existing.pv + clicks;
      existing.pv = totalPv;
      existing.ctr = totalPv > 0 ? Math.min(1, totalClicks / totalPv) : 0;
    }
  }

  // Manual dictionary entries explicitly override/enrich telemetry entries
  for (const entry of dictRows) {
    const text = entry.term.trim();
    if (!text) continue;
    const key = text.toLowerCase();
    const existing = merged.get(key);
    merged.set(key, {
      text,
      source: "dictionary",
      pv: existing?.pv ?? 0,
      ctr: existing?.ctr ?? 0,
      manual_boost: Number(entry.manual_boost) || 1,
      ...(entry.pinyin_override ? { pinyin_override: entry.pinyin_override } : {}),
      ...(entry.category ? { category: entry.category } : {}),
    });
  }

  const weights = normalizeWeights(
    safeJsonParse(configRow!.weights_json, DEFAULT_SUGGEST_WEIGHTS),
  );
  const allEntries = [...merged.values()];
  const maxLogPv = Math.max(1, ...allEntries.map((e) => Math.log1p(Math.max(0, e.pv))));
  const maxBoost = Math.max(1, ...allEntries.map((e) => Math.max(0, e.manual_boost)));

  allEntries.sort((a, b) => {
    const sa =
      weights.pv * (Math.log1p(Math.max(0, a.pv)) / maxLogPv) +
      weights.ctr * a.ctr +
      weights.manual * (Math.max(0, a.manual_boost) / maxBoost);
    const sb =
      weights.pv * (Math.log1p(Math.max(0, b.pv)) / maxLogPv) +
      weights.ctr * b.ctr +
      weights.manual * (Math.max(0, b.manual_boost) / maxBoost);
    return sb - sa;
  });

  const snapshot = allEntries.slice(0, MAX_SNAPSHOT_ENTRIES);
  const snapshotJson = JSON.stringify(snapshot);
  const versionDigest = await sha256Hex(snapshotJson);
  const snapshotVersion = `sgs-${versionDigest.slice(0, 12)}`;

  await db.run(
    `UPDATE suggest_configs
     SET snapshot_json = ?, snapshot_version = ?, snapshot_updated_at = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ?`,
    [snapshotJson, snapshotVersion, nowIso, nowIso, configRow!.id, tenantId],
  );

  const updated = await getSuggestConfigRow(db, tenantId, projectId);
  return {
    config: serializeSuggestConfig(updated!),
    snapshot_count: snapshot.length,
    suppressed_count: suppressedCount,
    snapshot_version: snapshotVersion,
    snapshot_updated_at: nowIso,
  };
}

export async function testSuggestConnection(
  db: PlatformDatabase,
  encryptionKey: EncryptionKeyInput,
  tenantId: string,
  projectId: string,
  input: {
    external_endpoint_url?: string;
    auth_header?: string;
    timeout_ms?: number;
  },
  fetchImpl: typeof fetch = fetch,
  now: Date = new Date(),
): Promise<{ ok: boolean; status?: number; latency_ms: number; error?: string }> {
  const savedRow = await getSuggestConfigRow(db, tenantId, projectId);
  const rawUrl = input.external_endpoint_url?.trim() || savedRow?.external_endpoint_url || "";
  if (!rawUrl) {
    throw new SuggestError(422, "missing_endpoint_url", "external_endpoint_url is required");
  }
  const safeUrl = validateSuggestEndpointUrl(rawUrl);
  const timeoutMs = Math.min(
    5_000,
    Math.max(50, Math.round(Number(input.timeout_ms ?? savedRow?.timeout_ms ?? 1_500))),
  );
  let authHeader: string | null = input.auth_header?.trim() || null;
  if (!authHeader && savedRow?.encrypted_auth_header) {
    try {
      authHeader = await decryptSecret(encryptionKey, savedRow.encrypted_auth_header);
    } catch {
      authHeader = null;
    }
  }

  const probeUrl = safeUrl.endsWith("/healthz") ? safeUrl : `${safeUrl}/healthz`;
  const headers: Record<string, string> = { accept: "application/json" };
  if (authHeader) headers.authorization = authHeader;

  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let ok = false;
  let status: number | undefined;
  let errorMsg: string | undefined;

  try {
    const res = await fetchImpl(probeUrl, {
      method: "GET",
      headers,
      signal: controller.signal,
    });
    status = res.status;
    ok = res.ok;
    if (!ok) errorMsg = `HTTP ${res.status}`;
  } catch (err) {
    errorMsg = err instanceof Error ? err.message : String(err);
  } finally {
    clearTimeout(timer);
  }

  const latencyMs = Math.max(0, Date.now() - startedAt);
  if (savedRow && !input.external_endpoint_url) {
    await db.run(
      `UPDATE suggest_configs
       SET last_health_status = ?, last_latency_ms = ?, last_checked_at = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ?`,
      [
        ok ? "healthy" : "unhealthy",
        latencyMs,
        now.toISOString(),
        now.toISOString(),
        savedRow.id,
        tenantId,
      ],
    );
  }

  return {
    ok,
    latency_ms: latencyMs,
    ...(status !== undefined ? { status } : {}),
    ...(errorMsg ? { error: errorMsg } : {}),
  };
}
