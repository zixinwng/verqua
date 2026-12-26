import { sha256Hex, type FetchLike, type RuntimeLogger } from "@verqua/runtime";
import type { GatewayConfig, RulePilotConfig } from "./config.js";

export type SearchKeyScope = "search" | "suggest" | "ai_answer" | "events";

const ALL_SCOPES: SearchKeyScope[] = ["search", "suggest", "ai_answer", "events"];
const DEFAULT_POLL_MS = 15_000;
const REQUEST_TIMEOUT_MS = 2_000;

export interface SearchKeyRecord {
  key_hash: string;
  project_slug: string;
  scopes: SearchKeyScope[];
  expires_at: string | null;
}

export type SearchKeyVerifyResult =
  | { ok: true; source: "static" | "dynamic"; project_slug: string }
  | { ok: false; reason: "missing" | "invalid" | "expired" | "project_forbidden" | "scope_forbidden" };

export interface SearchKeyStoreOptions {
  config: GatewayConfig;
  defaultProject?: string;
  fetch?: FetchLike;
  logger?: RuntimeLogger;
  now?: () => number;
  startPolling?: boolean;
  pollMs?: number;
}

export interface SearchKeyStore {
  ensureLoaded(): Promise<void>;
  refresh(force?: boolean): Promise<boolean>;
  verify(
    rawKey: string | undefined,
    targetProjectSlug: string,
    requiredScope: SearchKeyScope,
  ): SearchKeyVerifyResult;
  getVersion(): string | null;
  stop(): void;
}

interface DeliverySource {
  id: string;
  url: string;
  token: string;
  etag: string | null;
  records: SearchKeyRecord[];
  version: string | null;
}

function constantTimeEquals(left: string, right: string): boolean {
  const length = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let index = 0; index < length; index += 1) {
    diff |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
  }
  return diff === 0;
}

function buildDeliveryUrl(rp: RulePilotConfig): string {
  const base = rp.baseUrl.replace(/\/+$/u, "");
  const prefix = (rp.apiBasePath ?? "/v1/delivery").trim().replace(/\/+$/u, "") || "/v1/delivery";
  const path = `${base}${prefix.startsWith("/") ? prefix : `/${prefix}`}/search-keys/active`;
  if (rp.projectId && rp.projectId.trim().length > 0) {
    return `${path}?project_id=${encodeURIComponent(rp.projectId.trim())}`;
  }
  return path;
}

function collectDeliverySources(config: GatewayConfig): DeliverySource[] {
  const seen = new Set<string>();
  const sources: DeliverySource[] = [];
  const add = (rp: RulePilotConfig | undefined) => {
    if (!rp || !rp.baseUrl || !rp.deliveryToken) return;
    const url = buildDeliveryUrl(rp);
    const key = `${url}::${rp.deliveryToken}`;
    if (seen.has(key)) return;
    seen.add(key);
    sources.push({ id: key, url, token: rp.deliveryToken, etag: null, records: [], version: null });
  };
  add(config.rulepilot);
  if (config.projects) {
    for (const proj of Object.values(config.projects)) {
      add(proj.rulepilot);
    }
  }
  return sources;
}

function isValidScope(value: unknown): value is SearchKeyScope {
  return value === "search" || value === "suggest" || value === "ai_answer" || value === "events";
}

function parseDeliveryRecords(raw: unknown): { version: string | null; records: SearchKeyRecord[] } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.items)) return null;
  const records: SearchKeyRecord[] = [];
  for (const entry of obj.items) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const rec = entry as Record<string, unknown>;
    if (typeof rec.key_hash !== "string" || !rec.key_hash) continue;
    if (typeof rec.project_slug !== "string" || !rec.project_slug) continue;
    const scopes = Array.isArray(rec.scopes)
      ? rec.scopes.filter(isValidScope)
      : [...ALL_SCOPES];
    records.push({
      key_hash: rec.key_hash.toLowerCase(),
      project_slug: rec.project_slug,
      scopes,
      expires_at: typeof rec.expires_at === "string" ? rec.expires_at : null,
    });
  }
  return {
    version: typeof obj.version === "string" ? obj.version : null,
    records,
  };
}

export function createSearchKeyStore(options: SearchKeyStoreOptions): SearchKeyStore {
  const { config } = options;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const logger = options.logger;
  const defaultSlug =
    options.defaultProject ??
    config.defaultProject ??
    (config.projects ? Object.keys(config.projects)[0] ?? "default" : "default");

  const staticRecords: SearchKeyRecord[] = [];
  if (config.apiKeys) {
    for (const rawKey of config.apiKeys) {
      if (rawKey.trim()) {
        staticRecords.push({
          key_hash: sha256Hex(rawKey.trim()).toLowerCase(),
          project_slug: defaultSlug,
          scopes: [...ALL_SCOPES],
          expires_at: null,
        });
      }
    }
  }
  if (config.projects) {
    for (const [slug, proj] of Object.entries(config.projects)) {
      if (!proj.apiKeys) continue;
      for (const rawKey of proj.apiKeys) {
        if (rawKey.trim()) {
          staticRecords.push({
            key_hash: sha256Hex(rawKey.trim()).toLowerCase(),
            project_slug: slug,
            scopes: [...ALL_SCOPES],
            expires_at: null,
          });
        }
      }
    }
  }

  const sources = collectDeliverySources(config);
  let loaded = sources.length === 0;
  let inFlight: Promise<boolean> | null = null;
  let stopped = false;

  async function refreshSource(source: DeliverySource, force: boolean): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    (timer as unknown as { unref?: () => void }).unref?.();
    try {
      const headers: Record<string, string> = {
        authorization: `Bearer ${source.token}`,
        accept: "application/json",
      };
      if (!force && source.etag) {
        headers["if-none-match"] = source.etag;
      }
      const response = await fetchImpl(source.url, {
        method: "GET",
        headers,
        signal: controller.signal,
      });
      if (response.status === 304) return false;
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const parsed = parseDeliveryRecords(await response.json());
      if (!parsed) throw new Error("invalid search-keys payload");
      const changed = source.version !== parsed.version;
      source.records = parsed.records;
      source.version = parsed.version;
      source.etag = response.headers.get("etag");
      return changed;
    } catch (error) {
      logger?.warn?.("gateway.search_keys_refresh_failed", {
        url: source.url,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async function refresh(force = false): Promise<boolean> {
    if (sources.length === 0) {
      loaded = true;
      return false;
    }
    if (inFlight && !force) return inFlight;
    const task = (async () => {
      const results = await Promise.all(sources.map((source) => refreshSource(source, force)));
      loaded = true;
      return results.some(Boolean);
    })().finally(() => {
      if (inFlight === task) inFlight = null;
    });
    inFlight = task;
    return task;
  }

  async function ensureLoaded(): Promise<void> {
    if (loaded || sources.length === 0) return;
    await refresh(false);
  }

  function verify(
    rawKey: string | undefined,
    targetProjectSlug: string,
    requiredScope: SearchKeyScope,
  ): SearchKeyVerifyResult {
    const trimmed = rawKey?.trim() ?? "";
    if (!trimmed) return { ok: false, reason: "missing" };
    const candidateHash = sha256Hex(trimmed).toLowerCase();
    const nowIso = new Date(now()).toISOString();

    const matched: Array<{ source: "static" | "dynamic"; record: SearchKeyRecord }> = [];
    for (const record of staticRecords) {
      if (constantTimeEquals(candidateHash, record.key_hash)) {
        matched.push({ source: "static", record });
      }
    }
    for (const source of sources) {
      for (const record of source.records) {
        if (constantTimeEquals(candidateHash, record.key_hash)) {
          matched.push({ source: "dynamic", record });
        }
      }
    }
    if (matched.length === 0) {
      return { ok: false, reason: "invalid" };
    }

    let sawExpired = false;
    let sawProjectForbidden = false;
    let sawScopeForbidden = false;
    for (const entry of matched) {
      if (entry.record.expires_at && entry.record.expires_at <= nowIso) {
        sawExpired = true;
        continue;
      }
      if (entry.record.project_slug !== targetProjectSlug) {
        sawProjectForbidden = true;
        continue;
      }
      if (!entry.record.scopes.includes(requiredScope)) {
        sawScopeForbidden = true;
        continue;
      }
      return { ok: true, source: entry.source, project_slug: entry.record.project_slug };
    }
    if (sawScopeForbidden) return { ok: false, reason: "scope_forbidden" };
    if (sawProjectForbidden) return { ok: false, reason: "project_forbidden" };
    if (sawExpired) return { ok: false, reason: "expired" };
    return { ok: false, reason: "invalid" };
  }

  function getVersion(): string | null {
    const versions = sources
      .map((s) => s.version)
      .filter((v): v is string => typeof v === "string" && v.length > 0);
    if (versions.length === 0) return staticRecords.length > 0 ? "static" : null;
    return versions.join(",");
  }

  let pollTimer: ReturnType<typeof setInterval> | null = null;
  const authMode = config.server.authMode ?? "none";
  const pollMs = options.pollMs ?? config.server.searchKeysPollMs ?? DEFAULT_POLL_MS;
  if (
    (options.startPolling ?? true) &&
    authMode !== "none" &&
    sources.length > 0 &&
    pollMs > 0
  ) {
    void refresh(false);
    pollTimer = setInterval(() => {
      if (!stopped) void refresh(false);
    }, pollMs);
    (pollTimer as unknown as { unref?: () => void }).unref?.();
  }

  function stop(): void {
    stopped = true;
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  return { ensureLoaded, refresh, verify, getVersion, stop };
}
