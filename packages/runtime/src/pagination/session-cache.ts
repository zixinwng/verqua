import type { ParsedQuery, SearchItem } from "../types.js";

export interface SessionCacheEntry {
  items: SearchItem[];
  total: number;
  es_sort_values?: unknown[];
  pit_id?: string;
  effective_query: string;
  expanded_queries: string[];
  ruleset_version: string | null;
  blocklist_version: string | null;
  pipeline_id: string;
  pipeline_version: string;
  parsed_query?: ParsedQuery | null;
  es_dsl_preview?: Record<string, unknown> | null;
  created_at_ms: number;
}

export interface SessionCache {
  get(key: string): SessionCacheEntry | null | Promise<SessionCacheEntry | null>;
  set(key: string, entry: SessionCacheEntry, ttlSec: number): void | Promise<void>;
  delete?(key: string): void | Promise<void>;
}

export interface InMemorySessionCacheOptions {
  maxEntries?: number;
  now?: () => number;
}

export const DEFAULT_SESSION_CACHE_TTL_SEC = 180;
export const DEFAULT_MAX_DEEP_PAGE_OFFSET = 5_000;

/**
 * Pure TS in-memory LRU + TTL cache for Tier 1 rank-window pagination.
 * Production deployments can inject a Redis-backed `SessionCache` implementation.
 */
export function createInMemorySessionCache(
  options: InMemorySessionCacheOptions = {},
): SessionCache {
  const maxEntries = Math.max(1, options.maxEntries ?? 1_000);
  const now = options.now ?? Date.now;
  const store = new Map<string, { entry: SessionCacheEntry; expiresAtMs: number }>();

  return {
    get(key: string): SessionCacheEntry | null {
      const record = store.get(key);
      if (!record) return null;
      if (now() >= record.expiresAtMs) {
        store.delete(key);
        return null;
      }
      // Refresh LRU order
      store.delete(key);
      store.set(key, record);
      return record.entry;
    },
    set(key: string, entry: SessionCacheEntry, ttlSec: number): void {
      const effectiveTtlMs = Math.max(1, ttlSec) * 1_000;
      store.delete(key);
      store.set(key, { entry, expiresAtMs: now() + effectiveTtlMs });
      while (store.size > maxEntries) {
        const oldestKey = store.keys().next().value;
        if (oldestKey === undefined) break;
        store.delete(oldestKey);
      }
    },
    delete(key: string): void {
      store.delete(key);
    },
  };
}
