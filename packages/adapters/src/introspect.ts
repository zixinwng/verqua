import type {
  ConnectorFieldMapping,
  LogicalFieldType,
} from "@verqua/shared";
import type {
  FetchLike,
  SearchAdapterItem,
  SearchRequest,
  SearchWarning,
} from "@verqua/runtime";
import {
  DEFAULT_ADAPTER_TIMEOUT_MS,
  isRecord,
  requestJson,
  toFiniteNumber,
} from "./protocol.js";
import {
  mapSourceWithSchema,
  normalizeConnectorSchema,
  type LegacySearchEngineFields,
} from "./schema.js";
import {
  buildSearchEngineDsl,
  DEFAULT_MAX_BOOST,
  DEFAULT_MAX_MUST_NOT_IDS,
  DEFAULT_TIE_BREAKER_FIELD,
} from "./es-dsl.js";
import type { SearchEngineAuth, SearchEngineFlavor } from "./search-engine.js";

export interface IntrospectedRawField {
  path: string;
  es_type: string;
  mapped_type: LogicalFieldType;
  query_field?: string;
  nested_path?: string;
  has_keyword_subfield?: boolean;
  sample_values: unknown[];
}

export interface RecommendedFieldMapping extends ConnectorFieldMapping {
  hint?: string;
  is_core?: boolean;
}

export interface IntrospectSearchEngineOptions {
  flavor: SearchEngineFlavor;
  baseUrl: string;
  index: string;
  auth?: SearchEngineAuth;
  timeoutMs?: number;
  fetch?: FetchLike;
}

export interface IntrospectSearchEngineResult {
  index: string;
  raw_fields: IntrospectedRawField[];
  sample_docs: Record<string, unknown>[];
  recommended_schema: RecommendedFieldMapping[];
  warnings: string[];
}

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/u, "")}${path}`;
}

function authHeader(auth: SearchEngineAuth | undefined): string | null {
  if (!auth) return null;
  if (auth.type === "api_key") return `ApiKey ${auth.apiKey}`;
  return `Basic ${btoa(`${auth.username}:${auth.password}`)}`;
}

function mapEsType(rawType: string): LogicalFieldType {
  switch (rawType) {
    case "keyword":
    case "constant_keyword":
    case "wildcard":
      return "keyword";
    case "text":
    case "match_only_text":
      return "text";
    case "long":
    case "integer":
    case "short":
    case "byte":
    case "double":
    case "float":
    case "half_float":
    case "scaled_float":
    case "unsigned_long":
      return "number";
    case "boolean":
      return "boolean";
    case "date":
    case "date_nanos":
      return "date";
    case "nested":
      return "nested";
    default:
      return "keyword";
  }
}

function readSampleValues(
  docs: readonly Record<string, unknown>[],
  dotPath: string,
): unknown[] {
  const values: unknown[] = [];
  const parts = dotPath.split(".");
  for (const doc of docs) {
    let current: unknown = doc;
    for (const part of parts) {
      if (Array.isArray(current)) {
        current = current[0];
      }
      if (!isRecord(current)) {
        current = undefined;
        break;
      }
      current = current[part];
    }
    if (current !== undefined) values.push(current);
  }
  return values;
}

function flattenProperties(
  properties: Record<string, unknown>,
  prefix: string,
  nestedPath: string | undefined,
  sampleDocs: readonly Record<string, unknown>[],
  out: IntrospectedRawField[],
): void {
  for (const [name, rawDef] of Object.entries(properties)) {
    if (!isRecord(rawDef)) continue;
    const path = prefix ? `${prefix}.${name}` : name;
    const esType = typeof rawDef.type === "string" ? rawDef.type : "";
    const childProps = isRecord(rawDef.properties) ? rawDef.properties : null;

    if (esType === "nested" && childProps) {
      out.push({
        path,
        es_type: "nested",
        mapped_type: "nested",
        nested_path: path,
        sample_values: readSampleValues(sampleDocs, path),
      });
      flattenProperties(childProps, path, path, sampleDocs, out);
      continue;
    }

    if (!esType && childProps) {
      flattenProperties(childProps, path, nestedPath, sampleDocs, out);
      continue;
    }
    if (esType === "object" && childProps) {
      flattenProperties(childProps, path, nestedPath, sampleDocs, out);
      continue;
    }

    const fields = isRecord(rawDef.fields) ? rawDef.fields : null;
    const hasKeyword = Boolean(
      fields && isRecord(fields.keyword) && fields.keyword.type === "keyword",
    );
    const mappedType = mapEsType(esType || "keyword");
    const entry: IntrospectedRawField = {
      path,
      es_type: esType || "keyword",
      mapped_type: mappedType,
      ...(hasKeyword
        ? { query_field: `${path}.keyword`, has_keyword_subfield: true }
        : mappedType !== "text"
          ? { query_field: path }
          : {}),
      ...(nestedPath ? { nested_path: nestedPath } : {}),
      sample_values: readSampleValues(sampleDocs, path),
    };
    out.push(entry);
  }
}

function findPropertiesRoot(mappingPayload: unknown, index: string): Record<string, unknown> | null {
  if (!isRecord(mappingPayload)) return null;
  if (isRecord(mappingPayload[index]) && isRecord(mappingPayload[index].mappings)) {
    const mappings = mappingPayload[index].mappings;
    if (isRecord(mappings.properties)) return mappings.properties;
  }
  for (const val of Object.values(mappingPayload)) {
    if (isRecord(val) && isRecord(val.mappings) && isRecord(val.mappings.properties)) {
      return val.mappings.properties;
    }
  }
  if (isRecord(mappingPayload.mappings) && isRecord(mappingPayload.mappings.properties)) {
    return mappingPayload.mappings.properties;
  }
  return null;
}

const CORE_MATCHERS: Array<{
  logical_name: string;
  display_name: string;
  patterns: RegExp[];
  searchable?: boolean;
  search_weight?: number;
  filterable?: boolean;
  feature_eligible?: boolean;
  prefer_keyword?: boolean;
}> = [
  {
    logical_name: "item_id",
    display_name: "商品 ID",
    patterns: [/^(item_id|sku_id|spu_id|doc_id|product_id|goods_id|id)$/iu],
    filterable: true,
    prefer_keyword: true,
  },
  {
    logical_name: "title",
    display_name: "标题",
    patterns: [/^(title|name|goods_name|product_name|item_title|spu_name)$/iu, /(title|goods_name|product_name)$/iu],
    searchable: true,
    search_weight: 3,
  },
  {
    logical_name: "category",
    display_name: "类目",
    patterns: [/^(cat|category|cate_name|category_name|cat_name|category_l1|cate)$/iu, /category/iu],
    searchable: true,
    filterable: true,
    prefer_keyword: true,
  },
  {
    logical_name: "brand",
    display_name: "品牌",
    patterns: [/^(brand|brand_name)$/iu, /brand/iu],
    searchable: true,
    filterable: true,
    prefer_keyword: true,
  },
  {
    logical_name: "shop_id",
    display_name: "店铺 ID",
    patterns: [/^(shop_id|store_id|merchant_id|seller_id)$/iu],
    filterable: true,
    prefer_keyword: true,
  },
  {
    logical_name: "price",
    display_name: "价格",
    patterns: [/^(price|sale_price|price_cent|price_fen|sale_cent|sku_price)$/iu, /(sale_price|price_cent|price_fen)$/iu],
    filterable: true,
    feature_eligible: true,
  },
  {
    logical_name: "image_url",
    display_name: "主图",
    patterns: [/^(image|image_url|img|img_url|pic|pic_url|cover|images|image_urls)$/iu],
  },
];

function recommendFieldMappings(rawFields: readonly IntrospectedRawField[]): RecommendedFieldMapping[] {
  const usedPaths = new Set<string>();
  const recommendations: RecommendedFieldMapping[] = [];

  for (const matcher of CORE_MATCHERS) {
    let matched: IntrospectedRawField | undefined;
    for (const pattern of matcher.patterns) {
      matched = rawFields.find((f) => {
        if (f.es_type === "nested" || usedPaths.has(f.path)) return false;
        const leaf = f.path.split(".").pop() ?? f.path;
        return pattern.test(leaf) || pattern.test(f.path);
      });
      if (matched) break;
    }
    if (!matched) continue;
    usedPaths.add(matched.path);

    const esType: LogicalFieldType =
      matcher.prefer_keyword && matched.has_keyword_subfield
        ? "keyword"
        : matched.mapped_type;
    const isArraySample = matched.sample_values.some((v) => Array.isArray(v));
    const leaf = matched.path.split(".").pop() ?? matched.path;
    const looksLikeCent =
      matcher.logical_name === "price" &&
      /(cent|fen)/iu.test(leaf) &&
      matched.mapped_type === "number" &&
      (matched.sample_values.length === 0 ||
        matched.sample_values.some((v) => {
          const n = toFiniteNumber(v);
          return n !== null && Number.isInteger(n) && n >= 100;
        }));

    const transform: RecommendedFieldMapping["transform"] = {
      ...(looksLikeCent ? { scale: 0.01 } : {}),
      ...(matcher.logical_name === "image_url" && isArraySample ? { array_index: 0 } : {}),
    };

    recommendations.push({
      logical_name: matcher.logical_name,
      display_name: matcher.display_name,
      source_path: matched.path,
      ...(matched.query_field ? { query_field: matched.query_field } : {}),
      es_type: esType,
      ...(matched.nested_path ? { nested_path: matched.nested_path } : {}),
      ...(isArraySample ? { is_array: true } : {}),
      ...(matcher.searchable ? { searchable: true } : {}),
      ...(matcher.search_weight ? { search_weight: matcher.search_weight } : {}),
      ...(matcher.filterable ? { filterable: true } : {}),
      ...(matcher.feature_eligible ? { feature_eligible: true } : {}),
      ...(Object.keys(transform).length > 0 ? { transform } : {}),
      ...(looksLikeCent ? { hint: "scale_cent_to_yuan" } : {}),
      is_core: true,
    });
  }

  for (const field of rawFields) {
    if (usedPaths.has(field.path) || field.es_type === "nested") continue;
    const leaf = field.path.split(".").pop() ?? field.path;
    const logicalName = field.path.replace(/\./gu, "_");
    const isNumeric = field.mapped_type === "number";
    const isBool = field.mapped_type === "boolean";
    const isKeyword = field.mapped_type === "keyword" || Boolean(field.has_keyword_subfield);
    const isDate = field.mapped_type === "date";
    if (!isNumeric && !isBool && !isKeyword && !isDate) continue;

    const looksLikeCent =
      isNumeric &&
      /(cent|fen)/iu.test(leaf) &&
      field.sample_values.some((v) => {
        const n = toFiniteNumber(v);
        return n !== null && Number.isInteger(n) && n >= 100;
      });
    const esType: LogicalFieldType = field.nested_path
      ? "nested"
      : field.has_keyword_subfield && field.mapped_type === "text"
        ? "keyword"
        : field.mapped_type;

    recommendations.push({
      logical_name: logicalName,
      source_path: field.path,
      ...(field.query_field ? { query_field: field.query_field } : {}),
      es_type: esType,
      ...(field.nested_path ? { nested_path: field.nested_path } : {}),
      filterable: true,
      feature_eligible: isNumeric || isBool || isDate,
      ...(looksLikeCent ? { transform: { scale: 0.01 }, hint: "scale_cent_to_yuan" } : {}),
      is_core: false,
    });
  }

  return recommendations;
}

export async function introspectSearchEngine(
  options: IntrospectSearchEngineOptions,
): Promise<IntrospectSearchEngineResult> {
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_ADAPTER_TIMEOUT_MS;
  const headerAuth = authHeader(options.auth);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (headerAuth) headers.authorization = headerAuth;

  const warnings: string[] = [];
  const mappingUrl = joinUrl(options.baseUrl, `/${options.index}/_mapping`);
  const mappingPayload = await requestJson(
    fetchImpl,
    mappingUrl,
    { method: "GET", headers },
    { label: options.flavor, timeoutMs },
  );

  let sampleDocs: Record<string, unknown>[] = [];
  try {
    const searchUrl = joinUrl(options.baseUrl, `/${options.index}/_search`);
    const samplePayload = await requestJson(
      fetchImpl,
      searchUrl,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ size: 3, query: { match_all: {} } }),
      },
      { label: options.flavor, timeoutMs },
    );
    const hits =
      isRecord(samplePayload) && isRecord(samplePayload.hits)
        ? samplePayload.hits.hits
        : undefined;
    if (Array.isArray(hits)) {
      sampleDocs = hits
        .map((row) => (isRecord(row) && isRecord(row._source) ? row._source : null))
        .filter((doc): doc is Record<string, unknown> => doc !== null);
    }
  } catch {
    warnings.push("sample_docs_unavailable");
  }

  const properties = findPropertiesRoot(mappingPayload, options.index);
  const rawFields: IntrospectedRawField[] = [];
  if (properties) {
    flattenProperties(properties, "", undefined, sampleDocs, rawFields);
  } else {
    warnings.push("mapping_properties_empty");
  }

  const recommendedSchema = recommendFieldMappings(rawFields);
  return {
    index: options.index,
    raw_fields: rawFields,
    sample_docs: sampleDocs,
    recommended_schema: recommendedSchema,
    warnings,
  };
}

export interface DryRunSearchEngineConfig {
  baseUrl: string;
  index: string;
  auth?: SearchEngineAuth;
  schema?: ConnectorFieldMapping[];
  search_fields?: string[];
  category_field?: string;
  fields?: LegacySearchEngineFields;
  max_must_not_ids?: number;
  max_boost?: number;
  tie_breaker_field?: string;
  timeoutMs?: number;
  fetch?: FetchLike;
}

export interface DryRunSearchEngineResult {
  dsl: Record<string, unknown>;
  raw_hits: Array<{ _id?: string; _score?: number; _source: Record<string, unknown> }>;
  mapped_items: SearchAdapterItem[];
  total: number;
  took_ms: number;
  warnings: SearchWarning[];
  pushed_down_rule_ids: string[];
}

export async function dryRunSearchEngine(
  flavor: SearchEngineFlavor,
  config: DryRunSearchEngineConfig,
  request: SearchRequest,
): Promise<DryRunSearchEngineResult> {
  const fetchImpl = config.fetch ?? fetch;
  const timeoutMs = config.timeoutMs ?? DEFAULT_ADAPTER_TIMEOUT_MS;
  const headerAuth = authHeader(config.auth);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (headerAuth) headers.authorization = headerAuth;

  const hasExplicitSchema = Array.isArray(config.schema) && config.schema.length > 0;
  const schema = normalizeConnectorSchema(config);
  const searchFields = config.search_fields ?? ["title^2", "keywords", "category", "brand"];
  const categoryField = config.category_field ?? "category.keyword";

  const built = buildSearchEngineDsl(request, [], {
    schema,
    searchFields,
    categoryField,
    maxMustNotIds: config.max_must_not_ids ?? DEFAULT_MAX_MUST_NOT_IDS,
    maxBoost: config.max_boost ?? DEFAULT_MAX_BOOST,
    tieBreakerField: config.tie_breaker_field ?? DEFAULT_TIE_BREAKER_FIELD,
  });

  const startedAt = Date.now();
  const payload = await requestJson(
    fetchImpl,
    joinUrl(config.baseUrl, `/${config.index}/_search`),
    { method: "POST", headers, body: JSON.stringify(built.body) },
    { label: flavor, timeoutMs },
  );

  const hitsObj = isRecord(payload) && isRecord(payload.hits) ? payload.hits : undefined;
  const rows = hitsObj && Array.isArray(hitsObj.hits) ? hitsObj.hits : [];
  const rawHits: DryRunSearchEngineResult["raw_hits"] = [];
  const mappedItems: SearchAdapterItem[] = [];
  rows.forEach((row, index) => {
    if (!isRecord(row)) return;
    const source = isRecord(row._source) ? row._source : {};
    const score = toFiniteNumber(row._score) ?? 0;
    const fallbackId = typeof row._id === "string" ? row._id : undefined;
    rawHits.push({
      ...(fallbackId ? { _id: fallbackId } : {}),
      _score: score,
      _source: source,
    });
    const item = mapSourceWithSchema(
      source,
      fallbackId,
      schema,
      config.fields ?? {},
      score,
      index + 1,
      hasExplicitSchema,
    );
    if (item) mappedItems.push(item);
  });

  const totalValue = hitsObj && isRecord(hitsObj.total) ? hitsObj.total.value : hitsObj?.total;
  const total = toFiniteNumber(totalValue) ?? mappedItems.length;
  const took = toFiniteNumber(isRecord(payload) ? payload.took : undefined);

  return {
    dsl: built.body,
    raw_hits: rawHits,
    mapped_items: mappedItems,
    total,
    took_ms: took ?? Math.max(0, Date.now() - startedAt),
    warnings: built.warnings,
    pushed_down_rule_ids: built.pushed_down_rule_ids,
  };
}
