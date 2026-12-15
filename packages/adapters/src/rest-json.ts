import type {
  FetchLike,
  SearchAdapter,
  SearchAdapterItem,
  SearchAdapterResponse,
  SearchRequest,
} from "@verqua/runtime";
import { AdapterError } from "./errors.js";
import { isValidPath, resolvePath, writePath } from "./paths.js";
import {
  configError,
  isRecord,
  probeHealth,
  requestJson,
  toFiniteNumber,
  toStringOrNull,
  DEFAULT_ADAPTER_TIMEOUT_MS,
  type AdapterCapabilities,
  type ConfigIssue,
} from "./protocol.js";

export interface RestJsonFieldMapping {
  item_id?: string;
  title?: string;
  score?: string;
  category?: string;
  brand?: string;
  shop_id?: string;
  price?: string;
  image_url?: string;
  attributes?: string;
}

export interface RestJsonRequestConfig {
  method?: string;
  url: string;
  headers?: Record<string, string>;
  /** Query-string parameter name → request source path (`$.top_k`) or literal. */
  query?: Record<string, string>;
  /** JSON body target path → request source path (`$.query`) or literal. */
  body?: Record<string, string>;
}

export interface RestJsonResponseConfig {
  items_path: string;
  total_path?: string;
  fields?: RestJsonFieldMapping;
}

export interface RestJsonAdapterConfig {
  request: RestJsonRequestConfig;
  response: RestJsonResponseConfig;
  /** Optional liveness endpoint; without it `healthCheck()` reports `not_configured`. */
  health_url?: string;
  timeoutMs?: number;
  fetch?: FetchLike;
}

const SUPPORTED_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const DEFAULT_TOP_K = 20;
const KNOWN_FIELDS: Array<keyof RestJsonFieldMapping> = [
  "item_id",
  "title",
  "score",
  "category",
  "brand",
  "shop_id",
  "price",
  "image_url",
  "attributes",
];

function validateMappingPaths(
  mapping: Record<string, string> | undefined,
  prefix: string,
  issues: ConfigIssue[],
  validateTarget: boolean,
): void {
  if (!mapping) return;
  for (const [target, source] of Object.entries(mapping)) {
    if (validateTarget && !isValidPath(target)) {
      issues.push({ path: `${prefix}.${target}`, message: "target path is not a valid dot path" });
    }
    if (typeof source !== "string" || source.length === 0) {
      issues.push({ path: `${prefix}.${target}`, message: "source mapping must be a string" });
      continue;
    }
    if (source.startsWith("$") && !isValidPath(source)) {
      issues.push({ path: `${prefix}.${target}`, message: `invalid source path: ${source}` });
    }
  }
}

export function validateRestJsonConfig(config: RestJsonAdapterConfig): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  const request = isRecord(config?.request) ? config.request : undefined;
  const response = isRecord(config?.response) ? config.response : undefined;

  if (!request) {
    issues.push({ path: "request", message: "request configuration is required" });
  } else {
    if (typeof request.url !== "string" || request.url.trim() === "") {
      issues.push({ path: "request.url", message: "request.url is required" });
    }
    if (request.method !== undefined) {
      const method = typeof request.method === "string" ? request.method.toUpperCase() : "";
      if (!SUPPORTED_METHODS.has(method)) {
        issues.push({ path: "request.method", message: `unsupported method: ${String(request.method)}` });
      }
    }
    validateMappingPaths(request.query, "request.query", issues, false);
    validateMappingPaths(request.body, "request.body", issues, true);
  }

  if (!response) {
    issues.push({ path: "response", message: "response configuration is required" });
  } else {
    if (!isValidPath(response.items_path)) {
      issues.push({
        path: "response.items_path",
        message: "response.items_path is required and must be a valid dot path",
      });
    }
    if (response.total_path !== undefined && !isValidPath(response.total_path)) {
      issues.push({ path: "response.total_path", message: "response.total_path must be a valid dot path" });
    }
    const fields = isRecord(response.fields) ? response.fields : undefined;
    if (!fields || !isValidPath(fields.item_id)) {
      issues.push({
        path: "response.fields.item_id",
        message: "response.fields.item_id is required and must be a valid dot path",
      });
    }
    for (const field of KNOWN_FIELDS) {
      const path = fields?.[field];
      if (path !== undefined && !isValidPath(path)) {
        issues.push({
          path: `response.fields.${field}`,
          message: `response.fields.${field} must be a valid dot path`,
        });
      }
    }
  }

  if (config?.health_url !== undefined && typeof config.health_url !== "string") {
    issues.push({ path: "health_url", message: "health_url must be a string" });
  }
  if (config?.timeoutMs !== undefined && !(typeof config.timeoutMs === "number" && config.timeoutMs > 0)) {
    issues.push({ path: "timeoutMs", message: "timeoutMs must be a positive number" });
  }
  if (config?.fetch !== undefined && typeof config.fetch !== "function") {
    issues.push({ path: "fetch", message: "fetch must be a function" });
  }

  return issues;
}

function requestContext(request: SearchRequest): Record<string, unknown> {
  return {
    ...request,
    top_k: request.top_k ?? DEFAULT_TOP_K,
    offset: request.offset ?? 0,
  };
}

function resolveSource(source: string, context: Record<string, unknown>): unknown {
  return source.startsWith("$") ? resolvePath(context, source) : source;
}

function interpolateUrl(template: string, context: Record<string, unknown>): string {
  return template.replace(/\{([A-Za-z_][A-Za-z0-9_.]*)\}/gu, (match, path: string) => {
    const value = resolvePath(context, path.replace(/^\$/u, ""));
    return value === undefined || value === null ? match : encodeURIComponent(String(value));
  });
}

function buildBody(
  mapping: Record<string, string> | undefined,
  context: Record<string, unknown>,
): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (!mapping) return body;
  for (const [target, source] of Object.entries(mapping)) {
    writePath(body, target, resolveSource(source, context));
  }
  return body;
}

function mapItem(
  row: unknown,
  fields: RestJsonFieldMapping,
  rank: number,
): SearchAdapterItem | null {
  if (!isRecord(row)) return null;
  const rawId = fields.item_id ? resolvePath(row, fields.item_id) : undefined;
  if (typeof rawId !== "string" && typeof rawId !== "number") return null;

  const attributes = fields.attributes ? resolvePath(row, fields.attributes) : undefined;
  return {
    item_id: String(rawId),
    title: fields.title ? toStringOrNull(resolvePath(row, fields.title)) ?? undefined : undefined,
    score: fields.score ? toFiniteNumber(resolvePath(row, fields.score)) ?? 0 : 0,
    rank,
    category: fields.category ? toStringOrNull(resolvePath(row, fields.category)) : undefined,
    brand: fields.brand ? toStringOrNull(resolvePath(row, fields.brand)) : undefined,
    shop_id: fields.shop_id ? toStringOrNull(resolvePath(row, fields.shop_id)) : undefined,
    price: fields.price ? toFiniteNumber(resolvePath(row, fields.price)) : undefined,
    image_url: fields.image_url ? toStringOrNull(resolvePath(row, fields.image_url)) : undefined,
    attributes: isRecord(attributes) ? attributes : {},
    raw: row,
  };
}

/**
 * Declarative REST JSON adapter: maps a `SearchRequest` onto a configurable HTTP
 * request and maps the upstream JSON payload back onto standard items.
 */
export function createRestJsonAdapter(config: RestJsonAdapterConfig): SearchAdapter {
  const issues = validateRestJsonConfig(config);
  if (issues.length > 0) throw configError(issues);

  const fetchImpl = config.fetch ?? fetch;
  const timeoutMs = config.timeoutMs ?? DEFAULT_ADAPTER_TIMEOUT_MS;
  const method = (config.request.method ?? "POST").toUpperCase();
  const fields = config.response.fields ?? {};
  const pushesFilters =
    Object.values(config.request.body ?? {}).includes("$.filters") ||
    Object.values(config.request.query ?? {}).includes("$.filters");

  const capabilities: AdapterCapabilities = {
    fetchByIds: false,
    exclude_item_ids: false,
    synonym_expansion: false,
    category_filter: pushesFilters,
  };

  return {
    capabilities,
    async search(request: SearchRequest): Promise<SearchAdapterResponse> {
      if (!request || typeof request.query !== "string") {
        throw new AdapterError("invalid_response", "search request requires a string query");
      }
      const startedAt = Date.now();
      const context = requestContext(request);
      const url = new URL(interpolateUrl(config.request.url, context));
      for (const [name, source] of Object.entries(config.request.query ?? {})) {
        const value = resolveSource(source, context);
        if (value !== undefined && value !== null) url.searchParams.set(name, String(value));
      }

      const headers: Record<string, string> = { ...(config.request.headers ?? {}) };
      let body: string | undefined;
      if (method !== "GET") {
        const hasContentType = Object.keys(headers).some(
          (key) => key.toLowerCase() === "content-type",
        );
        if (!hasContentType) headers["content-type"] = "application/json";
        body = JSON.stringify(buildBody(config.request.body, context));
      }

      const payload = await requestJson(
        fetchImpl,
        url.toString(),
        { method, headers, ...(body === undefined ? {} : { body }) },
        { label: "rest_json", timeoutMs },
      );

      const rows = resolvePath(payload, config.response.items_path);
      if (!Array.isArray(rows)) {
        throw new AdapterError(
          "invalid_response",
          `rest_json response did not contain an array at ${config.response.items_path}`,
          { details: { items_path: config.response.items_path } },
        );
      }

      const items: SearchAdapterItem[] = [];
      rows.forEach((row) => {
        const item = mapItem(row, fields, items.length + 1);
        if (item) items.push(item);
      });

      const upstreamTotal = config.response.total_path
        ? toFiniteNumber(resolvePath(payload, config.response.total_path))
        : null;

      return {
        total: upstreamTotal ?? items.length,
        took_ms: Math.max(0, Date.now() - startedAt),
        items,
      };
    },
    async healthCheck() {
      if (!config.health_url) {
        return { healthy: true, details: { probe: "not_configured", adapter: "rest_json" } };
      }
      return probeHealth(fetchImpl, config.health_url, timeoutMs, "rest_json");
    },
  };
}
