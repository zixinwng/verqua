import type {
  FetchLike,
  SearchAdapter,
  SearchAdapterItem,
  SearchAdapterResponse,
  SearchRequest,
} from "@verqua/runtime";
import { AdapterError } from "./errors.js";
import { resolvePath } from "./paths.js";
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

export type SearchEngineFlavor = "elasticsearch" | "opensearch";

export type SearchEngineAuth =
  | { type: "basic"; username: string; password: string }
  | { type: "api_key"; apiKey: string };

export interface SearchEngineFieldMapping {
  /** Optional `_source` path overriding the document id. Defaults to `_source.item_id`, then `_id`. */
  item_id?: string;
  title?: string;
  category?: string;
  brand?: string;
  shop_id?: string;
  price?: string;
  image_url?: string;
  attributes?: string;
}

export interface SearchEngineAdapterConfig {
  baseUrl: string;
  index: string;
  auth?: SearchEngineAuth;
  /** `multi_match` field list, e.g. `["title^3", "keywords"]`. */
  search_fields?: string[];
  /** Exact-match category field used for the `terms` filter. */
  category_field?: string;
  fields?: SearchEngineFieldMapping;
  timeoutMs?: number;
  fetch?: FetchLike;
}

const DEFAULT_SEARCH_FIELDS = ["title^2", "keywords", "category", "brand"];
const DEFAULT_CATEGORY_FIELD = "category.keyword";
const DEFAULT_TOP_K = 20;

function validate(config: SearchEngineAdapterConfig): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  if (typeof config?.baseUrl !== "string" || config.baseUrl.trim() === "") {
    issues.push({ path: "baseUrl", message: "baseUrl is required" });
  }
  if (typeof config?.index !== "string" || config.index.trim() === "") {
    issues.push({ path: "index", message: "index is required" });
  }
  const auth = config?.auth;
  if (auth !== undefined) {
    if (auth.type === "basic") {
      if (!auth.username) issues.push({ path: "auth.username", message: "username is required" });
      if (auth.password === undefined) {
        issues.push({ path: "auth.password", message: "password is required" });
      }
    } else if (auth.type === "api_key") {
      if (!auth.apiKey) issues.push({ path: "auth.apiKey", message: "apiKey is required" });
    } else {
      issues.push({ path: "auth.type", message: "auth.type must be basic or api_key" });
    }
  }
  if (
    config?.search_fields !== undefined &&
    (!Array.isArray(config.search_fields) || config.search_fields.some((field) => typeof field !== "string"))
  ) {
    issues.push({ path: "search_fields", message: "search_fields must be an array of strings" });
  }
  return issues;
}

function authenticationHeader(auth: SearchEngineAuth | undefined): string | null {
  if (!auth) return null;
  if (auth.type === "api_key") return `ApiKey ${auth.apiKey}`;
  return `Basic ${btoa(`${auth.username}:${auth.password}`)}`;
}

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/u, "")}${path}`;
}

function mapSource(
  source: Record<string, unknown>,
  fallbackId: string | undefined,
  fields: SearchEngineFieldMapping,
  score: number,
  rank: number,
): SearchAdapterItem | null {
  const rawId = fields.item_id ? resolvePath(source, fields.item_id) : source.item_id;
  const itemId = typeof rawId === "string" || typeof rawId === "number" ? String(rawId) : fallbackId;
  if (!itemId) return null;

  const attributes = fields.attributes ? resolvePath(source, fields.attributes) : source.attributes;
  return {
    item_id: itemId,
    title: fields.title
      ? toStringOrNull(resolvePath(source, fields.title)) ?? undefined
      : toStringOrNull(source.title) ?? undefined,
    score,
    rank,
    category: fields.category
      ? toStringOrNull(resolvePath(source, fields.category))
      : toStringOrNull(source.category),
    brand: fields.brand ? toStringOrNull(resolvePath(source, fields.brand)) : toStringOrNull(source.brand),
    shop_id: fields.shop_id
      ? toStringOrNull(resolvePath(source, fields.shop_id))
      : toStringOrNull(source.shop_id),
    price: fields.price ? toFiniteNumber(resolvePath(source, fields.price)) : toFiniteNumber(source.price),
    image_url: fields.image_url
      ? toStringOrNull(resolvePath(source, fields.image_url))
      : toStringOrNull(source.image_url),
    attributes: isRecord(attributes) ? attributes : {},
    raw: source,
  };
}

function dedupeByBestScore(items: SearchAdapterItem[]): SearchAdapterItem[] {
  const best = new Map<string, SearchAdapterItem>();
  for (const item of items) {
    const existing = best.get(item.item_id);
    if (!existing || (item.score ?? 0) > (existing.score ?? 0)) best.set(item.item_id, item);
  }
  return [...best.values()].sort(
    (left, right) => (right.score ?? 0) - (left.score ?? 0) || left.item_id.localeCompare(right.item_id),
  );
}

function createSearchEngineAdapter(
  flavor: SearchEngineFlavor,
  config: SearchEngineAdapterConfig,
): SearchAdapter {
  const issues = validate(config);
  if (issues.length > 0) throw configError(issues);

  const fetchImpl = config.fetch ?? fetch;
  const timeoutMs = config.timeoutMs ?? DEFAULT_ADAPTER_TIMEOUT_MS;
  const authHeader = authenticationHeader(config.auth);
  const searchFields = config.search_fields ?? DEFAULT_SEARCH_FIELDS;
  const categoryField = config.category_field ?? DEFAULT_CATEGORY_FIELD;
  const fields = config.fields ?? {};
  const searchUrl = joinUrl(config.baseUrl, `/${config.index}/_search`);
  const mgetUrl = joinUrl(config.baseUrl, `/${config.index}/_mget`);

  const capabilities: AdapterCapabilities = {
    fetchByIds: true,
    exclude_item_ids: true,
    synonym_expansion: true,
    category_filter: true,
  };

  function headers(): Record<string, string> {
    const result: Record<string, string> = { "content-type": "application/json" };
    if (authHeader) result.authorization = authHeader;
    return result;
  }

  function categoryTerms(request: SearchRequest): string[] | null {
    const category = request.filters?.category;
    const values = (Array.isArray(category) ? category : category === undefined ? [] : [category])
      .filter((value): value is string => typeof value === "string" && value.length > 0);
    return values.length > 0 ? values : null;
  }

  function buildSearchBody(request: SearchRequest, expandedQueries: string[]): Record<string, unknown> {
    const bool: Record<string, unknown> = {};
    const multiMatch = (query: string) => ({
      multi_match: { query, fields: searchFields, type: "best_fields" },
    });

    if (expandedQueries.length > 0) {
      bool.should = [request.query, ...expandedQueries].map(multiMatch);
      bool.minimum_should_match = 1;
    } else {
      bool.must = [multiMatch(request.query)];
    }

    const excluded = request.exclude_item_ids ?? [];
    if (excluded.length > 0) bool.must_not = [{ ids: { values: [...excluded] } }];

    const categories = categoryTerms(request);
    if (categories) bool.filter = [{ terms: { [categoryField]: categories } }];

    return {
      size: request.top_k ?? DEFAULT_TOP_K,
      from: request.offset ?? 0,
      query: { bool },
    };
  }

  return {
    capabilities,
    async search(request: SearchRequest): Promise<SearchAdapterResponse> {
      if (!request || typeof request.query !== "string") {
        throw new AdapterError("invalid_response", "search request requires a string query");
      }
      const startedAt = Date.now();
      const rawExpanded = request.extra?.expanded_queries;
      const expandedQueries = Array.isArray(rawExpanded)
        ? rawExpanded.filter((query): query is string => typeof query === "string" && query.length > 0)
        : [];

      const payload = await requestJson(
        fetchImpl,
        searchUrl,
        { method: "POST", headers: headers(), body: JSON.stringify(buildSearchBody(request, expandedQueries)) },
        { label: flavor, timeoutMs },
      );

      const hits = isRecord(payload) && isRecord(payload.hits) ? payload.hits : undefined;
      const rows = hits && Array.isArray(hits.hits) ? hits.hits : undefined;
      if (!rows) {
        throw new AdapterError("invalid_response", `${flavor} response is missing hits.hits`, {
          details: { flavor },
        });
      }

      const items: SearchAdapterItem[] = [];
      rows.forEach((row, index) => {
        if (!isRecord(row)) return;
        const source = isRecord(row._source) ? row._source : {};
        const score = toFiniteNumber(row._score) ?? 0;
        const fallbackId = typeof row._id === "string" ? row._id : undefined;
        const item = mapSource(source, fallbackId, fields, score, index + 1);
        if (item) items.push(item);
      });

      const totalValue = hits && isRecord(hits.total) ? hits.total.value : hits?.total;
      const total = toFiniteNumber(totalValue) ?? items.length;
      const took = toFiniteNumber(isRecord(payload) ? payload.took : undefined);

      return {
        total,
        took_ms: took ?? Math.max(0, Date.now() - startedAt),
        items: dedupeByBestScore(items),
      };
    },
    async fetchByIds(ids: string[]): Promise<SearchAdapterItem[]> {
      if (ids.length === 0) return [];
      const payload = await requestJson(
        fetchImpl,
        mgetUrl,
        { method: "POST", headers: headers(), body: JSON.stringify({ ids }) },
        { label: flavor, timeoutMs },
      );
      const docs = isRecord(payload) && Array.isArray(payload.docs) ? payload.docs : [];
      const items: SearchAdapterItem[] = [];
      docs.forEach((doc, index) => {
        if (!isRecord(doc) || doc.found === false) return;
        const source = isRecord(doc._source) ? doc._source : {};
        const fallbackId = typeof doc._id === "string" ? doc._id : undefined;
        const item = mapSource(source, fallbackId, fields, 0, index + 1);
        if (item) items.push(item);
      });
      return items;
    },
    async healthCheck() {
      return probeHealth(fetchImpl, config.baseUrl, timeoutMs, flavor);
    },
  };
}

export function createElasticsearchAdapter(config: SearchEngineAdapterConfig): SearchAdapter {
  return createSearchEngineAdapter("elasticsearch", config);
}

export function createOpenSearchAdapter(config: SearchEngineAdapterConfig): SearchAdapter {
  return createSearchEngineAdapter("opensearch", config);
}
