import type {
  FetchLike,
  SearchAdapter,
  SearchAdapterItem,
  SearchAdapterResponse,
  SearchRequest,
} from "@verqua/runtime";
import { createDemoSearchEngine, type DemoSearchEngine } from "@verqua/demo-search";
import { AdapterError } from "./errors.js";
import {
  configError,
  isRecord,
  probeHealth,
  requestJson,
  toFiniteNumber,
  DEFAULT_ADAPTER_TIMEOUT_MS,
  type AdapterCapabilities,
  type ConfigIssue,
} from "./protocol.js";

export interface DemoAdapterConfig {
  /** Defaults to `http` when `baseUrl` is provided, otherwise `in-process`. */
  mode?: "in-process" | "http";
  /** Injected engine for in-process mode; a shared engine is created when omitted. */
  engine?: DemoSearchEngine;
  /** Base URL of a running `demo-search` HTTP server (HTTP mode). */
  baseUrl?: string;
  timeoutMs?: number;
  fetch?: FetchLike;
}

const capabilities: AdapterCapabilities = {
  fetchByIds: true,
  exclude_item_ids: true,
  synonym_expansion: true,
  category_filter: true,
};

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/u, "")}${path}`;
}

function coerceItems(value: unknown): SearchAdapterItem[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is SearchAdapterItem => isRecord(item) && typeof item.item_id === "string",
  );
}

/**
 * Demo adapter used for the five-minute onboarding flow. It talks to the
 * bundled `demo-search` engine either in-process (zero config) or over HTTP.
 */
export function createDemoAdapter(config: DemoAdapterConfig = {}): SearchAdapter {
  const mode = config.mode ?? (config.baseUrl ? "http" : "in-process");
  const issues: ConfigIssue[] = [];

  if (mode !== "in-process" && mode !== "http") {
    issues.push({ path: "mode", message: 'mode must be "in-process" or "http"' });
  }
  if (mode === "http" && (typeof config.baseUrl !== "string" || config.baseUrl.trim() === "")) {
    issues.push({ path: "baseUrl", message: "baseUrl is required in http mode" });
  }
  if (config.engine !== undefined && typeof config.engine.search !== "function") {
    issues.push({ path: "engine", message: "engine must implement search()" });
  }
  if (issues.length > 0) throw configError(issues);

  const timeoutMs = config.timeoutMs ?? DEFAULT_ADAPTER_TIMEOUT_MS;
  const fetchImpl = config.fetch ?? fetch;
  const baseUrl = config.baseUrl ?? "";
  const engine: DemoSearchEngine | null =
    mode === "in-process" ? (config.engine ?? createDemoSearchEngine()) : null;

  return {
    capabilities,
    async search(request: SearchRequest): Promise<SearchAdapterResponse> {
      if (engine) return engine.search(request);

      const payload = await requestJson(
        fetchImpl,
        joinUrl(baseUrl, "/v1/search"),
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(request),
        },
        { label: "demo", timeoutMs },
      );
      if (!isRecord(payload) || !Array.isArray(payload.items)) {
        throw new AdapterError("invalid_response", "demo-search returned an invalid search payload");
      }
      const items = coerceItems(payload.items);
      return {
        total: toFiniteNumber(payload.total) ?? items.length,
        took_ms: toFiniteNumber(payload.took_ms) ?? 0,
        items,
      };
    },
    async fetchByIds(ids: string[]): Promise<SearchAdapterItem[]> {
      if (engine) return engine.fetchByIds(ids);
      if (ids.length === 0) return [];

      const payload = await requestJson(
        fetchImpl,
        joinUrl(baseUrl, "/v1/items"),
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ids }),
        },
        { label: "demo", timeoutMs },
      );
      if (!isRecord(payload)) {
        throw new AdapterError("invalid_response", "demo-search returned an invalid items payload");
      }
      return coerceItems(payload.items);
    },
    async healthCheck() {
      if (engine) {
        return {
          healthy: true,
          details: {
            adapter: "demo",
            mode: "in-process",
            catalog_version: engine.catalog_version,
            items: engine.stats().total,
          },
        };
      }
      return probeHealth(fetchImpl, joinUrl(baseUrl, "/healthz"), timeoutMs, "demo");
    },
  };
}
