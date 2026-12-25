import type {
  FieldCondition,
  MatchMode,
  RuleApplyStage,
  RuleConditions,
  RulePatchOp,
  RuleType,
} from "@verqua/shared";
import { inspectRegex } from "@verqua/runtime";
import { RulesError } from "../errors.js";

export const RULE_TYPES: readonly RuleType[] = [
  "rewrite",
  "synonym",
  "fallback",
  "boost",
  "bury",
  "pin",
  "block",
];
export const MATCH_MODES: readonly MatchMode[] = [
  "exact",
  "contains",
  "regex",
  "any",
];

export interface RewritePayload {
  target_query: string;
}
export interface SynonymPayload {
  direction: "one_way" | "two_way";
  terms: string[];
}
export interface FallbackPayload {
  min_results: number;
  strategy: "inject_items" | "fallback_query";
  item_ids?: string[];
  fallback_item_ids?: string[];
  fallback_query?: string;
}
export type AdjustmentScope = "items" | "categories" | "brands" | "shops" | "attr";
export interface BoostPayload {
  scope?: AdjustmentScope;
  values?: string[];
  attr_key?: string;
  parent_category?: string;
  sub_categories?: string[];
  mode: "multiply" | "add";
  weight?: number;
  item_ids?: string[];
  categories?: string[];
  brands?: string[];
  shops?: string[];
  attr_match?: Record<string, string | number | Array<string | number>>;
  multiplier?: number;
  add?: number;
  apply_stage?: RuleApplyStage;
  field_conditions?: FieldCondition[];
}
export interface BuryPayload {
  scope?: AdjustmentScope;
  values?: string[];
  attr_key?: string;
  parent_category?: string;
  sub_categories?: string[];
  mode: "multiply" | "demote_to_bottom";
  weight?: number;
  item_ids?: string[];
  categories?: string[];
  brands?: string[];
  shops?: string[];
  attr_match?: Record<string, string | number | Array<string | number>>;
  multiplier?: number;
  apply_stage?: RuleApplyStage;
  field_conditions?: FieldCondition[];
}
export interface PinPayload {
  pins: Array<{ item_id: string; position: number }>;
}
export interface BlockPayload {
  scope?: "items" | "categories" | "brands" | "shops" | "attr";
  values?: string[];
  attr_key?: string;
  item_ids?: string[];
  categories?: string[];
  brands?: string[];
  shops?: string[];
  attr_match?: Record<string, string | number | Array<string | number>>;
  field_conditions?: FieldCondition[];
}

export type AuthoringPayload =
  | RewritePayload
  | SynonymPayload
  | FallbackPayload
  | BoostPayload
  | BuryPayload
  | PinPayload
  | BlockPayload;

export interface RuleInput {
  type: RuleType;
  match: { mode: MatchMode; pattern: string };
  priority: number;
  payload: AuthoringPayload;
  starts_at: string | null;
  expires_at: string | null;
  enabled: boolean;
  source_cluster_id: string | null;
  source_case_id: string | null;
  group_name: string | null;
  conditions: RuleConditions;
  op: RulePatchOp;
  target_main_rule_id: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function invalid(message: string): RulesError {
  return new RulesError(422, "invalid_params", message);
}

function requireText(value: unknown, field: string, max = 256): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw invalid(`${field} must be a non-empty string`);
  }
  const trimmed = value.trim();
  if (trimmed.length > max) throw invalid(`${field} exceeds ${max} characters`);
  return trimmed;
}

function requireStringArray(
  value: unknown,
  field: string,
  min = 1,
  max = 100,
): string[] {
  if (!Array.isArray(value)) throw invalid(`${field} must be an array of strings`);
  if (value.length < min) throw invalid(`${field} requires at least ${min} item(s)`);
  if (value.length > max) throw invalid(`${field} exceeds ${max} items`);
  return value.map((entry, index) => requireText(entry, `${field}[${index}]`));
}

function parseAttrMatch(value: unknown, field: string) {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw invalid(`${field} must be an object`);
  const out: Record<string, string | number | Array<string | number>> = {};
  for (const [key, expected] of Object.entries(value)) {
    if (typeof expected === "string" || typeof expected === "number") {
      out[key] = expected;
    } else if (
      Array.isArray(expected) &&
      expected.every(
        (entry) => typeof entry === "string" || typeof entry === "number",
      )
    ) {
      out[key] = [...expected];
    } else {
      throw invalid(`${field}.${key} must be a string, number or array`);
    }
  }
  return out;
}

function parseRewrite(payload: Record<string, unknown>): RewritePayload {
  return { target_query: requireText(payload.target_query, "payload.target_query") };
}

function parseSynonym(payload: Record<string, unknown>): SynonymPayload {
  if (payload.direction !== "one_way" && payload.direction !== "two_way") {
    throw invalid('payload.direction must be "one_way" or "two_way"');
  }
  const terms = requireStringArray(payload.terms, "payload.terms", 2, 20);
  const seen = new Set<string>();
  for (const term of terms) {
    const key = term.normalize("NFKC").toLowerCase();
    if (seen.has(key)) throw invalid("payload.terms contains duplicate term");
    seen.add(key);
  }
  return { direction: payload.direction, terms };
}

function parseFallback(payload: Record<string, unknown>): FallbackPayload {
  const minResults =
    payload.min_results === undefined ? 1 : Number(payload.min_results);
  if (!Number.isInteger(minResults) || minResults < 1 || minResults > 100) {
    throw invalid("payload.min_results must be an integer in [1, 100]");
  }
  if (payload.strategy !== "inject_items" && payload.strategy !== "fallback_query") {
    throw invalid('payload.strategy must be "inject_items" or "fallback_query"');
  }
  const rawItems = payload.item_ids ?? payload.fallback_item_ids;
  const items =
    rawItems === undefined
      ? undefined
      : requireStringArray(rawItems, "payload.item_ids", 0, 100);
  const fallbackQuery =
    payload.fallback_query === undefined || payload.fallback_query === null
      ? undefined
      : requireText(payload.fallback_query, "payload.fallback_query");
  if (payload.strategy === "inject_items") {
    if (!items || items.length === 0) {
      throw invalid("payload.item_ids is required for inject_items");
    }
    return {
      min_results: minResults,
      strategy: "inject_items",
      item_ids: items,
    };
  }
  if (!fallbackQuery) {
    throw invalid("payload.fallback_query is required for fallback_query");
  }
  return {
    min_results: minResults,
    strategy: "fallback_query",
    fallback_query: fallbackQuery,
  };
}

function hasDirectItemFields(payload: Record<string, unknown>): boolean {
  return (
    payload.item_ids !== undefined ||
    payload.categories !== undefined ||
    payload.brands !== undefined ||
    payload.shops !== undefined ||
    payload.attr_match !== undefined
  );
}

function validateScope(scope: unknown, allowed: readonly string[]): string {
  if (typeof scope !== "string" || !allowed.includes(scope)) {
    throw invalid(`payload.scope must be one of ${allowed.join("|")}`);
  }
  return scope;
}

const ADJUSTMENT_SCOPES: readonly AdjustmentScope[] = [
  "items",
  "categories",
  "brands",
  "shops",
  "attr",
];

function parseCategoryHierarchy(payload: Record<string, unknown>): {
  parent_category?: string;
  sub_categories?: string[];
} {
  const hasParent = payload.parent_category !== undefined && payload.parent_category !== null;
  const hasSubs = payload.sub_categories !== undefined && payload.sub_categories !== null;
  if (!hasParent && !hasSubs) return {};
  const parent = requireText(
    payload.parent_category,
    "payload.parent_category",
    128,
  );
  const subs = requireStringArray(
    payload.sub_categories,
    "payload.sub_categories",
    1,
    100,
  );
  return {
    parent_category: parent,
    sub_categories: [...new Set(subs)],
  };
}

function parseApplyStage(value: unknown): RuleApplyStage | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (value === "auto" || value === "recall_pushdown" || value === "post_rank") {
    return value;
  }
  throw invalid('payload.apply_stage must be "auto", "recall_pushdown", or "post_rank"');
}

function parseFieldConditions(value: unknown): FieldCondition[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw invalid("payload.field_conditions must be an array");
  const out: FieldCondition[] = [];
  for (const [index, raw] of value.entries()) {
    if (!isRecord(raw) || typeof raw.field !== "string" || raw.field.trim() === "") {
      throw invalid(`payload.field_conditions[${index}].field must be a non-empty string`);
    }
    if (raw.op !== "eq" && raw.op !== "in" && raw.op !== "range" && raw.op !== "exists") {
      throw invalid(`payload.field_conditions[${index}].op must be eq, in, range, or exists`);
    }
    out.push({
      field: raw.field.trim(),
      op: raw.op,
      ...(Array.isArray(raw.values)
        ? { values: raw.values as Array<string | number | boolean> }
        : {}),
      ...(raw.gte !== undefined ? { gte: raw.gte as number | string } : {}),
      ...(raw.lte !== undefined ? { lte: raw.lte as number | string } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

function parseBoost(payload: Record<string, unknown>): BoostPayload {
  const mode = payload.mode;
  if (mode !== "multiply" && mode !== "add") {
    throw invalid('payload.mode must be "multiply" or "add"');
  }
  const direct = hasDirectItemFields(payload);
  const hierarchy = parseCategoryHierarchy(payload);
  const applyStage = parseApplyStage(payload.apply_stage);
  const fieldConditions = parseFieldConditions(payload.field_conditions);
  const out: BoostPayload = {
    mode,
    ...(applyStage ? { apply_stage: applyStage } : {}),
    ...(fieldConditions ? { field_conditions: fieldConditions } : {}),
  };
  if (direct || fieldConditions) {
    if (payload.item_ids !== undefined) {
      out.item_ids = requireStringArray(payload.item_ids, "payload.item_ids", 0, 100);
    }
    if (payload.categories !== undefined) {
      out.categories = requireStringArray(payload.categories, "payload.categories", 0, 100);
    }
    if (payload.brands !== undefined) {
      out.brands = requireStringArray(payload.brands, "payload.brands", 0, 100);
    }
    if (payload.shops !== undefined) {
      out.shops = requireStringArray(payload.shops, "payload.shops", 0, 100);
    }
    out.attr_match = parseAttrMatch(payload.attr_match, "payload.attr_match");
    if (hierarchy.parent_category) {
      out.parent_category = hierarchy.parent_category;
      out.sub_categories = hierarchy.sub_categories;
    }
    if (mode === "multiply") {
      const multiplier = Number(payload.multiplier ?? payload.weight);
      if (!(multiplier > 1.0 && multiplier <= 10.0)) {
        throw invalid("boost.multiplier must be within (1.0, 10.0]");
      }
      out.multiplier = multiplier;
    } else {
      const add = Number(payload.add ?? payload.weight);
      if (!Number.isFinite(add)) throw invalid("boost.add must be finite");
      out.add = add;
    }
    return out;
  }
  const scope = validateScope(payload.scope, ADJUSTMENT_SCOPES);
  if (hierarchy.parent_category && scope !== "categories") {
    throw invalid('payload.parent_category is only supported with scope "categories"');
  }
  out.scope = scope as BoostPayload["scope"];
  if (payload.values !== undefined) {
    out.values = requireStringArray(
      payload.values,
      "payload.values",
      hierarchy.parent_category ? 0 : 1,
      100,
    );
  } else if (!hierarchy.parent_category) {
    throw invalid("payload.values requires at least 1 item(s)");
  }
  if (scope === "attr") {
    out.attr_key = requireText(payload.attr_key, "payload.attr_key", 128);
  }
  if (hierarchy.parent_category) {
    out.parent_category = hierarchy.parent_category;
    out.sub_categories = hierarchy.sub_categories;
  }
  const weight = Number(payload.weight);
  if (mode === "multiply") {
    if (!(weight > 1.0 && weight <= 10.0)) {
      throw invalid("boost.weight must be within (1.0, 10.0]");
    }
    out.weight = weight;
  } else {
    if (!Number.isFinite(weight) || weight <= 0 || weight > 1000) {
      throw invalid("boost.weight must be within (0, 1000]");
    }
    out.weight = weight;
  }
  return out;
}

function parseBury(payload: Record<string, unknown>): BuryPayload {
  const mode = payload.mode;
  if (mode !== "multiply" && mode !== "demote_to_bottom") {
    throw invalid('payload.mode must be "multiply" or "demote_to_bottom"');
  }
  const direct = hasDirectItemFields(payload);
  const hierarchy = parseCategoryHierarchy(payload);
  const applyStage = parseApplyStage(payload.apply_stage);
  const fieldConditions = parseFieldConditions(payload.field_conditions);
  const out: BuryPayload = {
    mode,
    ...(applyStage ? { apply_stage: applyStage } : {}),
    ...(fieldConditions ? { field_conditions: fieldConditions } : {}),
  };
  if (direct || fieldConditions) {
    if (payload.item_ids !== undefined) {
      out.item_ids = requireStringArray(payload.item_ids, "payload.item_ids", 0, 100);
    }
    if (payload.categories !== undefined) {
      out.categories = requireStringArray(payload.categories, "payload.categories", 0, 100);
    }
    if (payload.brands !== undefined) {
      out.brands = requireStringArray(payload.brands, "payload.brands", 0, 100);
    }
    if (payload.shops !== undefined) {
      out.shops = requireStringArray(payload.shops, "payload.shops", 0, 100);
    }
    out.attr_match = parseAttrMatch(payload.attr_match, "payload.attr_match");
    if (hierarchy.parent_category) {
      out.parent_category = hierarchy.parent_category;
      out.sub_categories = hierarchy.sub_categories;
    }
    if (mode === "multiply") {
      const multiplier = Number(payload.multiplier ?? payload.weight);
      if (!(multiplier >= 0.01 && multiplier < 1.0)) {
        throw invalid("bury.multiplier must be within [0.01, 1.0)");
      }
      out.multiplier = multiplier;
    }
    return out;
  }
  const scope = validateScope(payload.scope, ADJUSTMENT_SCOPES);
  if (hierarchy.parent_category && scope !== "categories") {
    throw invalid('payload.parent_category is only supported with scope "categories"');
  }
  out.scope = scope as BuryPayload["scope"];
  if (payload.values !== undefined) {
    out.values = requireStringArray(
      payload.values,
      "payload.values",
      hierarchy.parent_category ? 0 : 1,
      100,
    );
  } else if (!hierarchy.parent_category) {
    throw invalid("payload.values requires at least 1 item(s)");
  }
  if (scope === "attr") {
    out.attr_key = requireText(payload.attr_key, "payload.attr_key", 128);
  }
  if (hierarchy.parent_category) {
    out.parent_category = hierarchy.parent_category;
    out.sub_categories = hierarchy.sub_categories;
  }
  if (mode === "multiply") {
    const weight = Number(payload.weight);
    if (!(weight >= 0.01 && weight < 1.0)) {
      throw invalid("bury.weight must be within [0.01, 1.0)");
    }
    out.weight = weight;
  }
  return out;
}

function parsePin(payload: Record<string, unknown>): PinPayload {
  if (!Array.isArray(payload.pins) || payload.pins.length === 0) {
    throw invalid("payload.pins must be a non-empty array");
  }
  if (payload.pins.length > 100) throw invalid("payload.pins exceeds 100 items");
  const pins = payload.pins.map((entry, index) => {
    if (!isRecord(entry)) throw invalid(`payload.pins[${index}] must be an object`);
    const itemId = requireText(entry.item_id, `payload.pins[${index}].item_id`, 128);
    const position = entry.position;
    if (typeof position !== "number" || !Number.isInteger(position) || position < 1) {
      throw invalid(`payload.pins[${index}].position must be a positive integer`);
    }
    return { item_id: itemId, position };
  });
  return { pins };
}

function parseBlock(payload: Record<string, unknown>): BlockPayload {
  const fieldConditions = parseFieldConditions(payload.field_conditions);
  const direct = hasDirectItemFields(payload) || payload.shops !== undefined || Boolean(fieldConditions);
  if (direct) {
    return {
      ...(payload.item_ids !== undefined
        ? { item_ids: requireStringArray(payload.item_ids, "payload.item_ids", 0, 100) }
        : {}),
      ...(payload.categories !== undefined
        ? { categories: requireStringArray(payload.categories, "payload.categories", 0, 100) }
        : {}),
      ...(payload.brands !== undefined
        ? { brands: requireStringArray(payload.brands, "payload.brands", 0, 100) }
        : {}),
      ...(payload.shops !== undefined
        ? { shops: requireStringArray(payload.shops, "payload.shops", 0, 100) }
        : {}),
      ...(payload.attr_match !== undefined
        ? { attr_match: parseAttrMatch(payload.attr_match, "payload.attr_match") }
        : {}),
      ...(fieldConditions ? { field_conditions: fieldConditions } : {}),
    };
  }
  const scope = validateScope(payload.scope, ["items", "categories", "brands", "shops", "attr"]);
  const values = requireStringArray(payload.values, "payload.values", 1, 100);
  const out: BlockPayload = { scope: scope as BlockPayload["scope"], values };
  if (scope === "attr") out.attr_key = requireText(payload.attr_key, "payload.attr_key", 128);
  return out;
}

export function parseAuthoringPayload(
  type: RuleType,
  payload: unknown,
): AuthoringPayload {
  if (!isRecord(payload ?? {})) throw invalid("payload must be an object");
  const record: Record<string, unknown> = isRecord(payload) ? payload : {};
  switch (type) {
    case "rewrite":
      return parseRewrite(record);
    case "synonym":
      return parseSynonym(record);
    case "fallback":
      return parseFallback(record);
    case "boost":
      return parseBoost(record);
    case "bury":
      return parseBury(record);
    case "pin":
      return parsePin(record);
    case "block":
      return parseBlock(record);
  }
}

export function parseRuleInput(raw: unknown): RuleInput {
  if (!isRecord(raw)) throw invalid("Rule must be an object");
  const normalizedType = raw.type === "filter" ? "block" : raw.type;
  if (typeof normalizedType !== "string" || !RULE_TYPES.includes(normalizedType as RuleType)) {
    throw invalid("Invalid rule type");
  }
  const type = normalizedType as RuleType;
  if (!isRecord(raw.match)) throw invalid("match must be an object");
  const mode = raw.match.mode;
  if (typeof mode !== "string" || !MATCH_MODES.includes(mode as MatchMode)) {
    throw invalid("Invalid match.mode");
  }
  const patternRaw = raw.match.pattern ?? "";
  if (typeof patternRaw !== "string" || patternRaw.length > 512) {
    throw invalid("match.pattern must be a string of at most 512 characters");
  }
  const pattern = patternRaw.trim();
  if (mode === "any") {
    if (pattern !== "") throw invalid('match.mode "any" requires an empty pattern');
  } else if (pattern === "") {
    throw invalid("match.pattern is required");
  }
  if (mode === "regex" && pattern !== "") {
    try {
      new RegExp(pattern);
    } catch {
      throw invalid("match.pattern is not a valid regex");
    }
  }
  const priorityRaw = raw.priority ?? 0;
  if (typeof priorityRaw !== "number" || !Number.isInteger(priorityRaw)) {
    throw invalid("priority must be an integer");
  }
  if (priorityRaw < -1_000_000 || priorityRaw > 1_000_000) {
    throw invalid("priority is out of range");
  }
  const startsAt =
    raw.starts_at === undefined || raw.starts_at === null
      ? null
      : requireText(raw.starts_at, "starts_at", 64);
  const expiresAt =
    raw.expires_at === undefined || raw.expires_at === null
      ? null
      : requireText(raw.expires_at, "expires_at", 64);
  if (startsAt && Number.isNaN(Date.parse(startsAt))) throw invalid("starts_at must be ISO-8601");
  if (expiresAt && Number.isNaN(Date.parse(expiresAt))) throw invalid("expires_at must be ISO-8601");
  if (startsAt && expiresAt && Date.parse(startsAt) >= Date.parse(expiresAt)) {
    throw invalid("expires_at must be after starts_at");
  }
  if (raw.enabled !== undefined && typeof raw.enabled !== "boolean") {
    throw invalid("enabled must be a boolean");
  }
  const sourceClusterId =
    typeof raw.source_cluster_id === "string" && raw.source_cluster_id.trim()
      ? raw.source_cluster_id.trim()
      : null;
  const sourceCaseId =
    typeof raw.source_case_id === "string" && raw.source_case_id.trim()
      ? raw.source_case_id.trim()
      : null;
  const rawOp = raw.op;
  let op: RulePatchOp = "add";
  if (rawOp !== undefined && rawOp !== null && rawOp !== "") {
    if (rawOp !== "add" && rawOp !== "override" && rawOp !== "disable") {
      throw invalid("op must be add, override, or disable");
    }
    op = rawOp;
  }
  const targetMainRuleId =
    typeof raw.target_main_rule_id === "string" && raw.target_main_rule_id.trim() !== ""
      ? raw.target_main_rule_id.trim()
      : null;
  if ((op === "override" || op === "disable") && !targetMainRuleId) {
    throw invalid("target_main_rule_id is required for override and disable ops");
  }
  const payload =
    op === "disable" && isRecord(raw.payload) && Object.keys(raw.payload).length === 0
      ? ({} as AuthoringPayload)
      : op === "disable" && (raw.payload === undefined || raw.payload === null)
        ? ({} as AuthoringPayload)
        : parseAuthoringPayload(type, raw.payload);
  const groupName =
    typeof raw.group_name === "string" && raw.group_name.trim() !== ""
      ? raw.group_name.trim().slice(0, 120)
      : null;
  let rawConditions: unknown = raw.conditions ?? raw.conditions_json;
  if (typeof rawConditions === "string") {
    try {
      rawConditions = JSON.parse(rawConditions) as unknown;
    } catch {
      throw invalid("conditions must be a JSON object");
    }
  }
  const conditions: RuleConditions = {};
  if (rawConditions !== undefined && rawConditions !== null) {
    if (!isRecord(rawConditions)) throw invalid("conditions must be an object");
    for (const field of ["device", "category_l1", "user_segment"] as const) {
      const value = rawConditions[field];
      if (value === undefined || value === null) continue;
      if (
        !Array.isArray(value) ||
        value.some((entry) => typeof entry !== "string" || entry.trim() === "")
      ) {
        throw invalid(`conditions.${field} must be an array of non-empty strings`);
      }
      const normalized = value.map((entry) => (entry as string).trim());
      if (normalized.length > 0) conditions[field] = normalized;
    }
  }
  return {
    type,
    match: { mode: mode as MatchMode, pattern },
    priority: priorityRaw,
    payload,
    starts_at: startsAt,
    expires_at: expiresAt,
    enabled: raw.enabled === undefined ? true : (raw.enabled as boolean),
    source_cluster_id: sourceClusterId,
    source_case_id: sourceCaseId,
    group_name: groupName,
    conditions,
    op,
    target_main_rule_id: targetMainRuleId,
  };
}

export function assertRegexSafe(pattern: string): void {
  const inspection = inspectRegex(pattern);
  if (!inspection.safe) {
    throw new RulesError(422, "invalid_params", `Unsafe regex: ${inspection.reason}`);
  }
}
