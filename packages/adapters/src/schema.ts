import {
  CORE_LOGICAL_FIELDS,
  type ConnectorFieldMapping,
  type FieldTransformConfig,
  type LogicalFieldType,
} from "@verqua/shared";
import type { SearchAdapterItem } from "@verqua/runtime";
import { resolvePath } from "./paths.js";
import {
  isRecord,
  toFiniteNumber,
  toStringOrNull,
  type ConfigIssue,
} from "./protocol.js";

const VALID_ES_TYPES = new Set<LogicalFieldType>([
  "keyword",
  "text",
  "number",
  "boolean",
  "date",
  "nested",
]);

const VALID_DATE_FORMATS = new Set(["epoch_millis", "epoch_seconds", "iso8601"]);
const CORE_FIELD_SET = new Set<string>(CORE_LOGICAL_FIELDS);

export interface LegacySearchEngineFields {
  item_id?: string;
  title?: string;
  category?: string;
  brand?: string;
  shop_id?: string;
  price?: string;
  image_url?: string;
  attributes?: string;
}

export interface LegacySchemaHints {
  schema?: ConnectorFieldMapping[];
  fields?: LegacySearchEngineFields;
  search_fields?: string[];
  category_field?: string;
}

export function validateConnectorSchema(schema: unknown): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  if (schema === undefined) return issues;
  if (!Array.isArray(schema)) {
    issues.push({ path: "schema", message: "schema must be an array of field mappings" });
    return issues;
  }
  const seen = new Set<string>();
  schema.forEach((entry, index) => {
    const prefix = `schema[${index}]`;
    if (!isRecord(entry)) {
      issues.push({ path: prefix, message: "field mapping must be an object" });
      return;
    }
    if (typeof entry.logical_name !== "string" || entry.logical_name.trim() === "") {
      issues.push({ path: `${prefix}.logical_name`, message: "logical_name is required" });
    } else if (seen.has(entry.logical_name.trim())) {
      issues.push({
        path: `${prefix}.logical_name`,
        message: `duplicate logical_name: ${entry.logical_name.trim()}`,
      });
    } else {
      seen.add(entry.logical_name.trim());
    }
    if (typeof entry.source_path !== "string" || entry.source_path.trim() === "") {
      issues.push({ path: `${prefix}.source_path`, message: "source_path is required" });
    }
    if (
      typeof entry.es_type !== "string" ||
      !VALID_ES_TYPES.has(entry.es_type as LogicalFieldType)
    ) {
      issues.push({
        path: `${prefix}.es_type`,
        message: `es_type must be one of ${[...VALID_ES_TYPES].join(", ")}`,
      });
    }
    if (
      entry.es_type === "nested" &&
      (typeof entry.nested_path !== "string" || entry.nested_path.trim() === "")
    ) {
      issues.push({
        path: `${prefix}.nested_path`,
        message: "nested_path is required when es_type is nested",
      });
    }
    if (
      entry.search_weight !== undefined &&
      (typeof entry.search_weight !== "number" ||
        !Number.isFinite(entry.search_weight) ||
        entry.search_weight <= 0)
    ) {
      issues.push({
        path: `${prefix}.search_weight`,
        message: "search_weight must be a positive finite number",
      });
    }
    if (entry.transform !== undefined) {
      if (!isRecord(entry.transform)) {
        issues.push({ path: `${prefix}.transform`, message: "transform must be an object" });
      } else {
        if (
          entry.transform.scale !== undefined &&
          (typeof entry.transform.scale !== "number" ||
            !Number.isFinite(entry.transform.scale) ||
            entry.transform.scale === 0)
        ) {
          issues.push({
            path: `${prefix}.transform.scale`,
            message: "transform.scale must be a non-zero finite number",
          });
        }
        if (
          entry.transform.array_index !== undefined &&
          (typeof entry.transform.array_index !== "number" ||
            !Number.isInteger(entry.transform.array_index) ||
            entry.transform.array_index < 0)
        ) {
          issues.push({
            path: `${prefix}.transform.array_index`,
            message: "transform.array_index must be a non-negative integer",
          });
        }
        if (
          entry.transform.date_format !== undefined &&
          (typeof entry.transform.date_format !== "string" ||
            !VALID_DATE_FORMATS.has(entry.transform.date_format))
        ) {
          issues.push({
            path: `${prefix}.transform.date_format`,
            message: `transform.date_format must be one of ${[...VALID_DATE_FORMATS].join(", ")}`,
          });
        }
      }
    }
  });
  return issues;
}

function parseWeightedField(raw: string): { field: string; weight?: number } {
  const match = /^([^\\^]+)\^(\d+(?:\.\d+)?)$/u.exec(raw.trim());
  if (!match) return { field: raw.trim() };
  const weight = Number(match[2]);
  return {
    field: match[1]!.trim(),
    ...(Number.isFinite(weight) && weight > 0 ? { weight } : {}),
  };
}

/**
 * Normalizes a connector's explicit `schema`, or derives a backward-compatible
 * default schema from legacy `fields` / `search_fields` / `category_field`.
 */
export function normalizeConnectorSchema(config: LegacySchemaHints): ConnectorFieldMapping[] {
  if (Array.isArray(config.schema) && config.schema.length > 0) {
    return config.schema.map((entry) => {
      const normalized: ConnectorFieldMapping = {
        ...entry,
        logical_name: entry.logical_name.trim(),
        source_path: entry.source_path.trim(),
        ...(entry.query_field?.trim()
          ? { query_field: entry.query_field.trim() }
          : entry.es_type !== "text" && entry.es_type !== "nested"
            ? { query_field: entry.source_path.trim() }
            : {}),
        ...(entry.nested_path?.trim() ? { nested_path: entry.nested_path.trim() } : {}),
        ...(entry.transform ? { transform: { ...entry.transform } } : {}),
      };
      return normalized;
    });
  }

  const fields = config.fields ?? {};
  const categoryField = config.category_field?.trim() || "category.keyword";
  const searchMap = new Map<string, number>();
  for (const raw of config.search_fields ?? ["title^2", "keywords", "category", "brand"]) {
    const parsed = parseWeightedField(raw);
    if (parsed.field) searchMap.set(parsed.field, parsed.weight ?? 1);
  }

  const defaults: ConnectorFieldMapping[] = [
    {
      logical_name: "item_id",
      source_path: fields.item_id ?? "item_id",
      query_field: fields.item_id ?? "_id",
      es_type: "keyword",
      filterable: true,
    },
    {
      logical_name: "title",
      source_path: fields.title ?? "title",
      query_field: fields.title ?? "title",
      es_type: "text",
      searchable: searchMap.has(fields.title ?? "title"),
      ...(searchMap.get(fields.title ?? "title") !== undefined
        ? { search_weight: searchMap.get(fields.title ?? "title") }
        : { search_weight: 2 }),
    },
    {
      logical_name: "category",
      source_path: fields.category ?? "category",
      query_field: categoryField,
      es_type: "keyword",
      searchable: searchMap.has(fields.category ?? "category"),
      filterable: true,
    },
    {
      logical_name: "brand",
      source_path: fields.brand ?? "brand",
      query_field: `${fields.brand ?? "brand"}.keyword`,
      es_type: "keyword",
      searchable: searchMap.has(fields.brand ?? "brand"),
      filterable: true,
    },
    {
      logical_name: "shop_id",
      source_path: fields.shop_id ?? "shop_id",
      query_field: `${fields.shop_id ?? "shop_id"}.keyword`,
      es_type: "keyword",
      filterable: true,
    },
    {
      logical_name: "price",
      source_path: fields.price ?? "price",
      query_field: fields.price ?? "price",
      es_type: "number",
      filterable: true,
      feature_eligible: true,
    },
    {
      logical_name: "image_url",
      source_path: fields.image_url ?? "image_url",
      es_type: "keyword",
    },
  ];
  return defaults;
}

function roundClean(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/** Applies declarative read transforms when mapping `_source` -> Verqua item. */
export function applyReadTransform(
  raw: unknown,
  transform?: FieldTransformConfig,
): unknown {
  if (!transform || raw === undefined || raw === null) return raw;
  let value: unknown = raw;

  if (transform.array_index !== undefined && Array.isArray(value)) {
    value = value[transform.array_index];
    if (value === undefined || value === null) return value;
  }

  if (transform.split !== undefined && typeof value === "string") {
    value = value
      .split(transform.split)
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
  }

  if (transform.value_map) {
    const mapOne = (entry: unknown) => {
      const key = String(entry);
      return Object.prototype.hasOwnProperty.call(transform.value_map, key)
        ? transform.value_map![key]
        : entry;
    };
    value = Array.isArray(value) ? value.map(mapOne) : mapOne(value);
  }

  if (transform.scale !== undefined && transform.scale !== 0) {
    const scaleOne = (entry: unknown) => {
      const num = toFiniteNumber(entry);
      return num === null ? entry : roundClean(num * transform.scale!);
    };
    value = Array.isArray(value) ? value.map(scaleOne) : scaleOne(value);
  }

  if (transform.date_format && !Array.isArray(value)) {
    if (transform.date_format === "epoch_seconds") {
      const num = toFiniteNumber(value);
      if (num !== null) value = new Date(num * 1000).toISOString();
    } else if (transform.date_format === "epoch_millis") {
      const num = toFiniteNumber(value);
      if (num !== null) value = new Date(num).toISOString();
    }
  }

  return value;
}

/** Reverses declarative transforms when compiling logical filter values -> ES DSL. */
export function applyWriteTransform(
  value: unknown,
  transform?: FieldTransformConfig,
): unknown {
  if (!transform || value === undefined || value === null) return value;
  let current: unknown = value;

  if (transform.value_map) {
    const reverseKey = Object.entries(transform.value_map).find(
      ([, mapped]) => mapped === current || String(mapped) === String(current),
    )?.[0];
    if (reverseKey !== undefined) {
      if (reverseKey === "true") current = true;
      else if (reverseKey === "false") current = false;
      else {
        const asNum = Number(reverseKey);
        current =
          reverseKey.trim() !== "" && Number.isFinite(asNum) && String(asNum) === reverseKey.trim()
            ? asNum
            : reverseKey;
      }
    }
  }

  if (transform.scale !== undefined && transform.scale !== 0) {
    const num = toFiniteNumber(current);
    if (num !== null) {
      const scaled = num / transform.scale;
      const nearestInt = Math.round(scaled);
      current = Math.abs(scaled - nearestInt) < 1e-6 ? nearestInt : roundClean(scaled);
    }
  }

  if (transform.date_format && typeof current === "string") {
    const parsedMs = Date.parse(current);
    if (Number.isFinite(parsedMs)) {
      if (transform.date_format === "epoch_millis") current = parsedMs;
      else if (transform.date_format === "epoch_seconds") current = Math.floor(parsedMs / 1000);
    }
  }

  return current;
}

export function getFieldMapping(
  schema: readonly ConnectorFieldMapping[],
  logicalName: string,
): ConnectorFieldMapping | undefined {
  return schema.find((entry) => entry.logical_name === logicalName);
}

/**
 * Returns the physical query field name for a logical field, or null if the
 * field is not declared / has no usable `query_field`.
 */
export function resolveQueryField(
  schema: readonly ConnectorFieldMapping[],
  logicalName: string,
): { field: string; mapping: ConnectorFieldMapping } | null {
  const mapping = getFieldMapping(schema, logicalName);
  if (!mapping) return null;
  const queryField = mapping.query_field?.trim();
  if (!queryField) return null;
  return { field: queryField, mapping };
}

export function resolveSearchFields(
  schema: readonly ConnectorFieldMapping[],
  targetFields?: readonly string[],
  legacySearchFields?: readonly string[],
): string[] {
  if (targetFields && targetFields.length > 0) {
    const resolved: string[] = [];
    for (const target of targetFields) {
      const mapping = getFieldMapping(schema, target);
      if (mapping) {
        const fieldName =
          mapping.es_type === "text"
            ? mapping.source_path
            : (mapping.query_field ?? mapping.source_path);
        const weight = mapping.search_weight;
        resolved.push(weight && weight !== 1 ? `${fieldName}^${weight}` : fieldName);
      } else {
        resolved.push(target);
      }
    }
    if (resolved.length > 0) return resolved;
  }

  if (legacySearchFields && legacySearchFields.length > 0) {
    return [...legacySearchFields];
  }

  const fromSchema = schema
    .filter((entry) => entry.searchable)
    .map((entry) => {
      const fieldName =
        entry.es_type === "text"
          ? entry.source_path
          : (entry.query_field ?? entry.source_path);
      return entry.search_weight && entry.search_weight !== 1
        ? `${fieldName}^${entry.search_weight}`
        : fieldName;
    });
  if (fromSchema.length > 0) return fromSchema;
  return ["title^2", "keywords", "category", "brand"];
}

export function mapSourceWithSchema(
  source: Record<string, unknown>,
  fallbackId: string | undefined,
  schema: readonly ConnectorFieldMapping[],
  legacyFields: LegacySearchEngineFields,
  score: number,
  rank: number,
  hasExplicitSchema: boolean,
): SearchAdapterItem | null {
  const readLogical = (name: string): unknown => {
    const mapping = hasExplicitSchema ? getFieldMapping(schema, name) : undefined;
    if (mapping) {
      return applyReadTransform(resolvePath(source, mapping.source_path), mapping.transform);
    }
    const legacyPath = legacyFields[name as keyof LegacySearchEngineFields];
    if (legacyPath) return resolvePath(source, legacyPath);
    return source[name];
  };

  const rawId = readLogical("item_id");
  const itemId =
    typeof rawId === "string" || typeof rawId === "number" ? String(rawId) : fallbackId;
  if (!itemId) return null;

  const baseAttributes = legacyFields.attributes
    ? resolvePath(source, legacyFields.attributes)
    : source.attributes;
  const attributes: Record<string, unknown> = isRecord(baseAttributes)
    ? { ...baseAttributes }
    : {};

  if (hasExplicitSchema) {
    for (const mapping of schema) {
      if (CORE_FIELD_SET.has(mapping.logical_name)) continue;
      const rawVal = resolvePath(source, mapping.source_path);
      if (rawVal === undefined) continue;
      attributes[mapping.logical_name] = applyReadTransform(rawVal, mapping.transform);
    }
  }

  return {
    item_id: itemId,
    title: toStringOrNull(readLogical("title")) ?? undefined,
    score,
    rank,
    category: toStringOrNull(readLogical("category")),
    brand: toStringOrNull(readLogical("brand")),
    shop_id: toStringOrNull(readLogical("shop_id")),
    price: toFiniteNumber(readLogical("price")),
    image_url: toStringOrNull(readLogical("image_url")),
    attributes,
    raw: source,
  };
}
