import type { ConnectorFieldMapping } from "@verqua/shared";
import type {
  FetchLike,
  SearchAdapter,
  SearchAdapterItem,
  SearchAdapterResponse,
  SearchRequest,
  SearchWarning,
} from "@verqua/runtime";
import { AdapterError } from "./errors.js";
import {
  buildSearchEngineDsl,
  DEFAULT_MAX_BOOST,
  DEFAULT_MAX_MUST_NOT_IDS,
  DEFAULT_TIE_BREAKER_FIELD,
} from "./es-dsl.js";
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
import {
  mapSourceWithSchema,
  normalizeConnectorSchema,
  validateConnectorSchema,
} from "./schema.js";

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
  /** Declarative logical field schema with types, query_field, nested_path, and transforms. */
  schema?: ConnectorFieldMapping[];
  /** `multi_match` field list, e.g. `["title^3", "keywords"]`. */
  search_fields?: string[];
  /** Exact-match category field used for the `terms` filter. */
  category_field?: string;
  fields?: SearchEngineFieldMapping;
  /** Maximum unique `item_ids` pushed down into `bool.must_not.ids`. Defaults to 500. */
  max_must_not_ids?: number;
  /** Maximum `function_score.max_boost` cap. Defaults to 10.0. */
  max_boost?: number;
  /** Deterministic tie-breaker field for `search_after` sorting. Defaults to `_id`. */
  tie_breaker_field?: string;
  /** Open and thread an ES Point-In-Time handle for deep cursor pagination. Defaults to false. */
  enable_pit?: boolean;
  /** PIT `keep_alive` duration string. Defaults to `2m`. */
  pit_keep_alive?: string;
  /** Trigger one QU drop-term fallback retry when recall count < this threshold. Defaults to 1. */
  min_recall_fallback?: number;
  timeoutMs?: number;
  fetch?: FetchLike;
}

const DEFAULT_SEARCH_FIELDS = ["title^2", "keywords", "category", "brand"];
const DEFAULT_CATEGORY_FIELD = "category.keyword";
const DEFAULT_PIT_KEEP_ALIVE = "2m";
const DEFAULT_MIN_RECALL_FALLBACK = 1;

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
    (!Array.isArray(config.search_fields) ||
      config.search_fields.some((field) => typeof field !== "string"))
  ) {
    issues.push({ path: "search_fields", message: "search_fields must be an array of strings" });
  }
  if (config?.schema !== undefined) {
    issues.push(...validateConnectorSchema(config.schema));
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

function dedupeByBestScore(items: SearchAdapterItem[]): SearchAdapterItem[] {
  const best = new Map<string, SearchAdapterItem>();
  for (const item of items) {
    const existing = best.get(item.item_id);
    if (!existing || (item.score ?? 0) > (existing.score ?? 0)) best.set(item.item_id, item);
  }
  return [...best.values()].sort(
    (left, right) =>
      (right.score ?? 0) - (left.score ?? 0) || left.item_id.localeCompare(right.item_id),
  );
}

function extractHits(
  payload: unknown,
  flavor: SearchEngineFlavor,
  schema: readonly ConnectorFieldMapping[],
  legacyFields: SearchEngineFieldMapping,
  hasExplicitSchema: boolean,
  preserveOrder: boolean,
): {
  items: SearchAdapterItem[];
  total: number;
  took: number | null;
  lastSortValues?: unknown[];
  pitId?: string;
} {
  const hits = isRecord(payload) && isRecord(payload.hits) ? payload.hits : undefined;
  const rows = hits && Array.isArray(hits.hits) ? hits.hits : undefined;
  if (!rows) {
    throw new AdapterError("invalid_response", `${flavor} response is missing hits.hits`, {
      details: { flavor },
    });
  }

  const items: SearchAdapterItem[] = [];
  let lastSortValues: unknown[] | undefined;
  rows.forEach((row, index) => {
    if (!isRecord(row)) return;
    if (Array.isArray(row.sort)) {
      lastSortValues = row.sort;
    }
    const source = isRecord(row._source) ? row._source : {};
    const score = toFiniteNumber(row._score) ?? 0;
    const fallbackId = typeof row._id === "string" ? row._id : undefined;
    const item = mapSourceWithSchema(
      source,
      fallbackId,
      schema,
      legacyFields,
      score,
      index + 1,
      hasExplicitSchema,
    );
    if (item) items.push(item);
  });

  const totalValue = hits && isRecord(hits.total) ? hits.total.value : hits?.total;
  const total = toFiniteNumber(totalValue) ?? items.length;
  const took = toFiniteNumber(isRecord(payload) ? payload.took : undefined);
  const pitId =
    isRecord(payload) && typeof payload.pit_id === "string" && payload.pit_id.length > 0
      ? payload.pit_id
      : undefined;

  const finalItems = preserveOrder
    ? items.filter((item, idx, arr) => arr.findIndex((x) => x.item_id === item.item_id) === idx)
    : dedupeByBestScore(items);

  return {
    items: finalItems,
    total,
    took,
    ...(lastSortValues ? { lastSortValues } : {}),
    ...(pitId ? { pitId } : {}),
  };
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
  const hasExplicitSchema = Array.isArray(config.schema) && config.schema.length > 0;
  const schema = normalizeConnectorSchema(config);
  const searchFields =
    config.search_fields ??
    (hasExplicitSchema
      ? schema
          .filter((entry) => entry.searchable)
          .map((entry) => {
            const name =
              entry.es_type === "text"
                ? entry.source_path
                : (entry.query_field ?? entry.source_path);
            return entry.search_weight && entry.search_weight !== 1
              ? `${name}^${entry.search_weight}`
              : name;
          })
      : DEFAULT_SEARCH_FIELDS);
  const effectiveSearchFields =
    searchFields.length > 0 ? searchFields : DEFAULT_SEARCH_FIELDS;
  const categoryField = config.category_field ?? DEFAULT_CATEGORY_FIELD;
  const fields = config.fields ?? {};
  const maxMustNotIds = config.max_must_not_ids ?? DEFAULT_MAX_MUST_NOT_IDS;
  const maxBoost = config.max_boost ?? DEFAULT_MAX_BOOST;
  const tieBreakerField = config.tie_breaker_field ?? DEFAULT_TIE_BREAKER_FIELD;
  const enablePit = config.enable_pit === true;
  const pitKeepAlive = config.pit_keep_alive ?? DEFAULT_PIT_KEEP_ALIVE;
  const minRecallFallback = config.min_recall_fallback ?? DEFAULT_MIN_RECALL_FALLBACK;

  const searchUrl = joinUrl(config.baseUrl, `/${config.index}/_search`);
  const globalSearchUrl = joinUrl(config.baseUrl, `/_search`);
  const pitUrl = joinUrl(
    config.baseUrl,
    `/${config.index}/_pit?keep_alive=${encodeURIComponent(pitKeepAlive)}`,
  );
  const mgetUrl = joinUrl(config.baseUrl, `/${config.index}/_mget`);

  const capabilities: AdapterCapabilities = {
    fetchByIds: true,
    exclude_item_ids: true,
    synonym_expansion: true,
    category_filter: true,
    pushdown_block_filters: true,
    pushdown_boost_bury: true,
    structured_query_terms: true,
    cursor_pagination: true,
  };

  function headers(): Record<string, string> {
    const result: Record<string, string> = { "content-type": "application/json" };
    if (authHeader) result.authorization = authHeader;
    return result;
  }

  async function maybeOpenPit(request: SearchRequest): Promise<string | undefined> {
    if (!enablePit) return undefined;
    if (typeof request.pit_id === "string" && request.pit_id.trim().length > 0) {
      return request.pit_id.trim();
    }
    try {
      const pitPayload = await requestJson(
        fetchImpl,
        pitUrl,
        { method: "POST", headers: headers() },
        { label: flavor, timeoutMs },
      );
      if (isRecord(pitPayload) && typeof pitPayload.id === "string" && pitPayload.id.length > 0) {
        return pitPayload.id;
      }
    } catch {
      // Fail-open when ES version or permissions don't support PIT.
    }
    return undefined;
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
      const includeDeterministicSort =
        request.extra?.cursor_pagination === true ||
        (Array.isArray(request.search_after) && request.search_after.length > 0);
      const pitId = includeDeterministicSort ? await maybeOpenPit(request) : undefined;
      const pit = pitId ? { id: pitId, keep_alive: pitKeepAlive } : undefined;
      const targetUrl = pit ? globalSearchUrl : searchUrl;

      let built = buildSearchEngineDsl(request, expandedQueries, {
        schema,
        searchFields: effectiveSearchFields,
        categoryField,
        maxMustNotIds,
        maxBoost,
        tieBreakerField,
        includeDeterministicSort,
        ...(pit ? { pit } : {}),
      });

      const warnings: SearchWarning[] = [...built.warnings];
      const hasExplicitSort =
        Array.isArray(built.body.sort) && built.body.sort.length > 0;

      const executeQuery = async (body: Record<string, unknown>, budgetMs: number) => {
        const payload = await requestJson(
          fetchImpl,
          targetUrl,
          { method: "POST", headers: headers(), body: JSON.stringify(body) },
          { label: flavor, timeoutMs: budgetMs },
        );
        return extractHits(
          payload,
          flavor,
          schema,
          fields,
          hasExplicitSchema,
          hasExplicitSort,
        );
      };

      let result = await executeQuery(built.body, timeoutMs);

      // Single drop-term fallback retry when QU structured query returns too few results
      const elapsedMs = Date.now() - startedAt;
      const remainingMs = timeoutMs - elapsedMs;
      if (
        result.items.length < minRecallFallback &&
        built.must_term_weights.length > 1 &&
        remainingMs > 50
      ) {
        const candidateToDemote = [...built.must_term_weights].sort(
          (a, b) => a.weight - b.weight || b.index - a.index,
        )[0]!;
        const fallbackBuilt = buildSearchEngineDsl(request, expandedQueries, {
          schema,
          searchFields: effectiveSearchFields,
          categoryField,
          maxMustNotIds,
          maxBoost,
          tieBreakerField,
          demotedMustTermIndex: candidateToDemote.index,
          includeDeterministicSort,
          ...(pit ? { pit } : {}),
        });
        try {
          const fallbackResult = await executeQuery(fallbackBuilt.body, remainingMs);
          if (fallbackResult.items.length > result.items.length) {
            result = fallbackResult;
            built = fallbackBuilt;
          }
          warnings.push({
            code: "QU_DROP_TERM_FALLBACK",
            message: `QU drop-term fallback demoted "${candidateToDemote.text}" from must to should`,
          });
        } catch {
          // Keep original result on fallback failure.
        }
      }

      const responsePitId = result.pitId ?? pitId;
      return {
        total: result.total,
        took_ms: result.took ?? Math.max(0, Date.now() - startedAt),
        items: result.items,
        pushed_down_rule_ids: built.pushed_down_rule_ids,
        ...(result.lastSortValues ? { es_sort_values: result.lastSortValues } : {}),
        ...(responsePitId ? { pit_id: responsePitId } : {}),
        dsl_preview: built.body,
        ...(warnings.length > 0 ? { warnings } : {}),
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
        const item = mapSourceWithSchema(
          source,
          fallbackId,
          schema,
          fields,
          0,
          index + 1,
          hasExplicitSchema,
        );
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
