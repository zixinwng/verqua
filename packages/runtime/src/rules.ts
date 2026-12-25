import { SearchError } from "./errors.js";
import { normalizeQuery } from "./query-hash.js";
import type {
  BlockPayload,
  BoostPayload,
  BuryPayload,
  CompiledBlocklist,
  CompiledRule,
  CompiledRuleset,
  FallbackPayload,
  MatchMode,
  PinPayload,
  RuleMatch,
  RulePayload,
  RuleType,
  SynonymPayload,
} from "./types.js";
import type { FieldCondition, RuleApplyStage, RuleConditions } from "@verqua/shared";

const RULE_TYPES: readonly RuleType[] = [
  "rewrite",
  "synonym",
  "fallback",
  "boost",
  "bury",
  "pin",
  "block",
];

const MATCH_MODES: readonly MatchMode[] = ["exact", "contains", "regex", "any"];

const MAX_PATTERN_LENGTH = 512;

export const RULESET_VERSION_PATTERN = /^rp-[a-z0-9]+(?:-[a-z0-9]+)*-v[1-9]\d*$/;
export const BLOCKLIST_VERSION_PATTERN = /^gb-v[1-9]\d*$/;

export function isValidRulesetVersion(version: string): boolean {
  return RULESET_VERSION_PATTERN.test(version);
}

export function isValidBlocklistVersion(version: string): boolean {
  return BLOCKLIST_VERSION_PATTERN.test(version);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asStringArray(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw invalidRule(`payload.${field} must be an array of strings`);
  }
  return [...(value as string[])];
}

function asAttrMatch(
  value: unknown,
): Record<string, string | number | Array<string | number>> | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) {
    throw invalidRule("payload.attr_match must be an object");
  }
  const result: Record<string, string | number | Array<string | number>> = {};
  for (const [key, expected] of Object.entries(value)) {
    if (typeof expected === "string" || typeof expected === "number") {
      result[key] = expected;
    } else if (
      Array.isArray(expected) &&
      expected.every((entry) => typeof entry === "string" || typeof entry === "number")
    ) {
      result[key] = [...expected];
    } else {
      throw invalidRule(`payload.attr_match.${key} must be a string, number or array`);
    }
  }
  return result;
}

function invalidRule(message: string): SearchError {
  return new SearchError("RULESET_INVALID", message, { details: { blocking: true } });
}

function parseApplyStage(value: unknown): RuleApplyStage | undefined {
  if (value === undefined || value === null) return undefined;
  if (value === "auto" || value === "recall_pushdown" || value === "post_rank") {
    return value;
  }
  throw invalidRule('payload.apply_stage must be "auto", "recall_pushdown", or "post_rank"');
}

function parseFieldConditions(value: unknown): FieldCondition[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    throw invalidRule("payload.field_conditions must be an array");
  }
  const out: FieldCondition[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.field !== "string" || entry.field.trim() === "") {
      throw invalidRule("field_conditions entry requires a non-empty field");
    }
    if (
      entry.op !== "eq" &&
      entry.op !== "in" &&
      entry.op !== "range" &&
      entry.op !== "exists"
    ) {
      throw invalidRule("field_conditions entry has invalid op");
    }
    out.push({
      field: entry.field.trim(),
      op: entry.op,
      ...(Array.isArray(entry.values)
        ? { values: entry.values as Array<string | number | boolean> }
        : {}),
      ...(entry.gte !== undefined ? { gte: entry.gte as number | string } : {}),
      ...(entry.lte !== undefined ? { lte: entry.lte as number | string } : {}),
    });
  }
  return out;
}

function validatePayload(type: RuleType, payload: unknown): RulePayload {
  if (!isRecord(payload)) {
    throw invalidRule(`rule payload must be an object for type ${type}`);
  }

  switch (type) {
    case "rewrite": {
      if (typeof payload.target_query !== "string" || payload.target_query.trim() === "") {
        throw invalidRule("rewrite.target_query must be a non-empty string");
      }
      return { target_query: payload.target_query };
    }
    case "synonym": {
      if (payload.direction !== "one_way" && payload.direction !== "two_way") {
        throw invalidRule('synonym.direction must be "one_way" or "two_way"');
      }
      const terms = asStringArray(payload.terms, "terms");
      if (terms.length === 0) {
        throw invalidRule("synonym.terms must not be empty");
      }
      return { direction: payload.direction, terms };
    }
    case "fallback": {
      const minResults =
        payload.min_results === undefined ? 1 : Number(payload.min_results);
      if (!Number.isInteger(minResults) || minResults < 0) {
        throw invalidRule("fallback.min_results must be a non-negative integer");
      }
      const strategy = payload.strategy;
      if (strategy !== "inject_items" && strategy !== "fallback_query") {
        throw invalidRule('fallback.strategy must be "inject_items" or "fallback_query"');
      }
      const fallbackQuery =
        payload.fallback_query === undefined || payload.fallback_query === null
          ? null
          : payload.fallback_query;
      if (fallbackQuery !== null && typeof fallbackQuery !== "string") {
        throw invalidRule("fallback.fallback_query must be a string");
      }
      return {
        min_results: minResults,
        strategy,
        fallback_item_ids: asStringArray(payload.fallback_item_ids, "fallback_item_ids"),
        fallback_query: fallbackQuery,
      };
    }
    case "boost": {
      const applyStage = parseApplyStage(payload.apply_stage);
      const fieldConditions = parseFieldConditions(payload.field_conditions);
      const extraStage = {
        ...(applyStage ? { apply_stage: applyStage } : {}),
        ...(fieldConditions && fieldConditions.length > 0
          ? { field_conditions: fieldConditions }
          : {}),
      };
      if (payload.mode === "multiply") {
        const multiplier = Number(payload.multiplier);
        if (!(multiplier > 1.0 && multiplier <= 10.0)) {
          throw invalidRule("boost.multiplier must be within (1.0, 10.0]");
        }
        return {
          ...withMutableFields(payload, { mode: "multiply", multiplier }),
          ...categoryHierarchyFields(payload),
          ...extraStage,
        };
      }
      if (payload.mode === "add") {
        const add = Number(payload.add);
        if (!Number.isFinite(add)) {
          throw invalidRule("boost.add must be a finite number");
        }
        return {
          ...withMutableFields(payload, { mode: "add", add }),
          ...categoryHierarchyFields(payload),
          ...extraStage,
        };
      }
      throw invalidRule('boost.mode must be "multiply" or "add"');
    }
    case "bury": {
      const applyStage = parseApplyStage(payload.apply_stage);
      const fieldConditions = parseFieldConditions(payload.field_conditions);
      const extraStage = {
        ...(applyStage ? { apply_stage: applyStage } : {}),
        ...(fieldConditions && fieldConditions.length > 0
          ? { field_conditions: fieldConditions }
          : {}),
      };
      if (payload.mode === "multiply") {
        const multiplier = Number(payload.multiplier);
        if (!(multiplier >= 0.01 && multiplier < 1.0)) {
          throw invalidRule("bury.multiplier must be within [0.01, 1.0)");
        }
        return {
          ...withMutableFields(payload, { mode: "multiply", multiplier }),
          ...categoryHierarchyFields(payload),
          ...extraStage,
        };
      }
      if (payload.mode === "demote_to_bottom") {
        return {
          ...withMutableFields(payload, { mode: "demote_to_bottom" }),
          ...categoryHierarchyFields(payload),
          ...extraStage,
        };
      }
      throw invalidRule('bury.mode must be "multiply" or "demote_to_bottom"');
    }
    case "pin": {
      const pins = payload.pins;
      if (!Array.isArray(pins)) {
        throw invalidRule("pin.pins must be an array");
      }
      const parsed = pins.map((entry, index) => {
        if (
          !isRecord(entry) ||
          typeof entry.item_id !== "string" ||
          entry.item_id === "" ||
          !Number.isInteger(entry.position) ||
          (entry.position as number) < 1
        ) {
          throw invalidRule(`pin.pins[${index}] requires item_id and 1-based position`);
        }
        return { item_id: entry.item_id, position: entry.position as number };
      });
      return { pins: parsed };
    }
    case "block": {
      const fieldConditions = parseFieldConditions(payload.field_conditions);
      return {
        item_ids: asStringArray(payload.item_ids, "item_ids"),
        categories: asStringArray(payload.categories, "categories"),
        ...(payload.brands !== undefined ? { brands: asStringArray(payload.brands, "brands") } : {}),
        shops: asStringArray(payload.shops, "shops"),
        attr_match: asAttrMatch(payload.attr_match),
        ...(fieldConditions && fieldConditions.length > 0
          ? { field_conditions: fieldConditions }
          : {}),
      } satisfies BlockPayload;
    }
  }
}

function categoryHierarchyFields(payload: Record<string, unknown>): {
  parent_category?: string;
  sub_categories?: string[];
} {
  const hasParent = payload.parent_category !== undefined && payload.parent_category !== null;
  const hasSubs = payload.sub_categories !== undefined && payload.sub_categories !== null;
  if (!hasParent && !hasSubs) return {};
  if (typeof payload.parent_category !== "string" || payload.parent_category.trim() === "") {
    throw invalidRule("payload.parent_category must be a non-empty string");
  }
  const subCategories = asStringArray(payload.sub_categories, "sub_categories")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (subCategories.length === 0) {
    throw invalidRule("payload.sub_categories must be a non-empty array of strings");
  }
  return {
    parent_category: payload.parent_category.trim(),
    sub_categories: subCategories,
  };
}

function withMutableFields<T extends Record<string, unknown>>(
  payload: Record<string, unknown>,
  specific: T,
): T & {
  item_ids: string[];
  categories: string[];
  brands: string[];
  shops: string[];
} {
  return {
    item_ids: asStringArray(payload.item_ids, "item_ids"),
    categories: asStringArray(payload.categories, "categories"),
    brands: asStringArray(payload.brands, "brands"),
    shops: asStringArray(payload.shops, "shops"),
    attr_match: asAttrMatch(payload.attr_match),
    ...specific,
  } as T & {
    item_ids: string[];
    categories: string[];
    brands: string[];
    shops: string[];
  };
}

function validateMatch(value: unknown, ruleId: string): RuleMatch {
  if (!isRecord(value)) {
    throw invalidRule(`rule ${ruleId} is missing a match object`);
  }
  const mode = value.mode;
  if (typeof mode !== "string" || !MATCH_MODES.includes(mode as MatchMode)) {
    throw invalidRule(`rule ${ruleId} has an invalid match.mode`);
  }
  if (mode === "any") {
    return { mode: "any" };
  }
  if (typeof value.pattern !== "string" || value.pattern === "") {
    throw invalidRule(`rule ${ruleId} requires a non-empty match.pattern`);
  }
  if (value.pattern.length > MAX_PATTERN_LENGTH) {
    throw invalidRule(`rule ${ruleId} match.pattern exceeds ${MAX_PATTERN_LENGTH} characters`);
  }
  if (mode === "regex") {
    try {
      new RegExp(value.pattern, "i");
    } catch (error) {
      throw invalidRule(`rule ${ruleId} has an invalid regex: ${(error as Error).message}`);
    }
  }
  return { mode: mode as MatchMode, pattern: value.pattern };
}

function checkRewriteConflicts(rules: CompiledRule[]): void {
  const rewrites = rules.filter((rule) => rule.type === "rewrite");
  for (let left = 0; left < rewrites.length; left += 1) {
    for (let right = left + 1; right < rewrites.length; right += 1) {
      const a = rewrites[left]!;
      const b = rewrites[right]!;
      if (a.priority !== b.priority) continue;
      const aAny = a.match.mode === "any";
      const bAny = b.match.mode === "any";
      const samePattern =
        a.match.pattern !== undefined &&
        b.match.pattern !== undefined &&
        a.match.mode === b.match.mode &&
        normalizeQuery(a.match.pattern) === normalizeQuery(b.match.pattern);
      if (aAny || bAny || samePattern) {
        throw new SearchError(
          "RULE_CONFLICT",
          `conflicting rewrite rules ${a.rule_id} and ${b.rule_id} at priority ${a.priority}`,
          { details: { blocking: true } },
        );
      }
    }
  }
}

function isRuleActive(rule: CompiledRule, nowMs: number): boolean {
  if (rule.starts_at) {
    const startsAt = Date.parse(rule.starts_at);
    if (Number.isFinite(startsAt) && startsAt > nowMs) return false;
  }
  if (rule.expires_at) {
    const expiresAt = Date.parse(rule.expires_at);
    if (Number.isFinite(expiresAt) && expiresAt <= nowMs) return false;
  }
  return true;
}

function parseRuleConditions(raw: unknown, ruleId: string): RuleConditions | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isRecord(raw)) {
    throw invalidRule(`rule ${ruleId}.conditions must be an object`);
  }
  const conditions: RuleConditions = {};
  for (const field of ["device", "category_l1", "user_segment"] as const) {
    const value = raw[field];
    if (value === undefined) continue;
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
      throw invalidRule(`rule ${ruleId}.conditions.${field} must be an array of strings`);
    }
    conditions[field] = [...value];
  }
  return Object.keys(conditions).length > 0 ? conditions : undefined;
}

/**
 * Validates a compiled RulePilot envelope and drops inactive (expired or not
 * yet started) rules. Throws `SearchError` with `blocking: true` for contract
 * violations so the runtime can skip the whole version.
 */
export function validateRuleset(
  raw: unknown,
  options: { nowMs?: number } = {},
): CompiledRuleset {
  if (!isRecord(raw)) {
    throw invalidRule("ruleset payload must be an object");
  }
  if (raw.schema_version !== "2.0") {
    throw invalidRule('ruleset schema_version must be "2.0"');
  }
  if (typeof raw.ruleset_version !== "string" || !isValidRulesetVersion(raw.ruleset_version)) {
    throw new SearchError("RULESET_INVALID", "invalid ruleset_version format");
  }
  if (!Array.isArray(raw.rules)) {
    throw invalidRule("ruleset.rules must be an array");
  }

  const nowMs = options.nowMs ?? Date.now();
  const rules: CompiledRule[] = [];

  for (const [index, entry] of raw.rules.entries()) {
    if (!isRecord(entry)) {
      throw invalidRule(`rules[${index}] must be an object`);
    }
    const type = entry.type;
    if (typeof type !== "string" || !RULE_TYPES.includes(type as RuleType)) {
      throw invalidRule(`rules[${index}] has an invalid type`);
    }
    if (typeof entry.rule_id !== "string" || entry.rule_id === "") {
      throw invalidRule(`rules[${index}] requires rule_id`);
    }
    if (typeof entry.priority !== "number" || !Number.isFinite(entry.priority)) {
      throw invalidRule(`rule ${entry.rule_id} requires a numeric priority`);
    }
    for (const field of ["starts_at", "expires_at"] as const) {
      const value = entry[field];
      if (value !== null && value !== undefined && typeof value !== "string") {
        throw invalidRule(`rule ${entry.rule_id}.${field} must be null or an ISO string`);
      }
    }
    const parsedConditions = parseRuleConditions(entry.conditions, entry.rule_id);
    const rawOp = entry.op;
    const op =
      rawOp === "add" || rawOp === "override" || rawOp === "disable" ? rawOp : undefined;
    const targetMainRuleId =
      typeof entry.target_main_rule_id === "string" && entry.target_main_rule_id.trim() !== ""
        ? entry.target_main_rule_id.trim()
        : undefined;
    const payload =
      op === "disable" && isRecord(entry.payload)
        ? (entry.payload as CompiledRule["payload"])
        : validatePayload(type as RuleType, entry.payload);
    const rule: CompiledRule = {
      rule_id: entry.rule_id,
      type: type as RuleType,
      match: validateMatch(entry.match, entry.rule_id),
      priority: entry.priority,
      starts_at: (entry.starts_at as string | null | undefined) ?? null,
      expires_at: (entry.expires_at as string | null | undefined) ?? null,
      payload,
      ...(parsedConditions ? { conditions: parsedConditions } : {}),
      ...(op ? { op } : {}),
      ...(targetMainRuleId ? { target_main_rule_id: targetMainRuleId } : {}),
    };
    if (isRuleActive(rule, nowMs)) {
      rules.push(rule);
    }
  }

  checkRewriteConflicts(rules.filter((rule) => rule.op !== "disable"));

  const rulesetKind =
    raw.ruleset_kind === "main" || raw.ruleset_kind === "overlay" ? raw.ruleset_kind : undefined;
  const baseMainVersion =
    typeof raw.base_main_version === "string" && raw.base_main_version.trim() !== ""
      ? raw.base_main_version.trim()
      : null;

  return {
    schema_version: "2.0",
    ruleset_id: typeof raw.ruleset_id === "string" ? raw.ruleset_id : "",
    ruleset_slug: typeof raw.ruleset_slug === "string" ? raw.ruleset_slug : "",
    ruleset_version: raw.ruleset_version,
    status: typeof raw.status === "string" ? raw.status : "active",
    compiled_at: typeof raw.compiled_at === "string" ? raw.compiled_at : "",
    rules,
    ...(rulesetKind ? { ruleset_kind: rulesetKind } : {}),
    ...(baseMainVersion ? { base_main_version: baseMainVersion } : {}),
  };
}

export function validateBlocklist(raw: unknown): CompiledBlocklist {
  if (!isRecord(raw)) {
    throw new SearchError("BLOCKLIST_INVALID", "blocklist payload must be an object");
  }
  if (raw.schema_version !== "2.0") {
    throw new SearchError("BLOCKLIST_INVALID", 'blocklist schema_version must be "2.0"');
  }
  if (
    typeof raw.blocklist_version !== "string" ||
    !isValidBlocklistVersion(raw.blocklist_version)
  ) {
    throw new SearchError("BLOCKLIST_INVALID", "invalid blocklist_version format");
  }
  const stringArray = (value: unknown, field: string): string[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
      throw new SearchError("BLOCKLIST_INVALID", `${field} must be an array of strings`);
    }
    return [...(value as string[])];
  };
  const blockedQueries = raw.blocked_queries;
  if (!Array.isArray(blockedQueries)) {
    throw new SearchError("BLOCKLIST_INVALID", "blocked_queries must be an array");
  }
  const queries = blockedQueries.map((entry, index) => {
    if (
      !isRecord(entry) ||
      typeof entry.entry_id !== "string" ||
      (entry.mode !== "exact" && entry.mode !== "contains") ||
      typeof entry.pattern !== "string"
    ) {
      throw new SearchError("BLOCKLIST_INVALID", `blocked_queries[${index}] is invalid`);
    }
    return { entry_id: entry.entry_id, mode: entry.mode as "exact" | "contains", pattern: entry.pattern };
  });

  return {
    schema_version: "2.0",
    blocklist_version: raw.blocklist_version,
    compiled_at: typeof raw.compiled_at === "string" ? raw.compiled_at : "",
    blocked_queries: queries,
    blocked_items: stringArray(raw.blocked_items, "blocked_items"),
    blocked_categories: stringArray(raw.blocked_categories, "blocked_categories"),
    blocked_shops: stringArray(raw.blocked_shops, "blocked_shops"),
  };
}

export function ruleMatchesQuery(rule: CompiledRule, normalizedQuery: string): boolean {
  return matchQuery(rule.match, normalizedQuery);
}

export function matchQuery(match: RuleMatch, normalizedQuery: string): boolean {
  switch (match.mode) {
    case "any":
      return true;
    case "exact":
      return normalizedQuery === normalizeQuery(match.pattern ?? "");
    case "contains":
      return normalizedQuery.includes(normalizeQuery(match.pattern ?? ""));
    case "regex": {
      try {
        return new RegExp(match.pattern ?? "", "i").test(normalizedQuery);
      } catch {
        return false;
      }
    }
  }
}

const SUB_CATEGORY_ATTRIBUTE_KEYS = [
  "子类",
  "sub_category",
  "subcategory",
  "subCategory",
  "category_l2",
  "category_l3",
  "二级类目",
  "三级类目",
] as const;

function itemCategoryHierarchy(item: {
  category: string | null;
  attributes?: Record<string, unknown> | null;
}): { parent: string; subcategories: string[] } {
  const rawCategory = (item.category ?? "").trim();
  const parts = rawCategory
    .split(/\s*[\/>›]\s*/u)
    .map((part) => part.trim())
    .filter(Boolean);
  const parent = parts[0] ?? "";
  const subcategories: string[] = [];
  if (parts.length > 1) subcategories.push(...parts.slice(1));
  const attributes = item.attributes ?? {};
  for (const key of SUB_CATEGORY_ATTRIBUTE_KEYS) {
    const value = attributes[key];
    if (typeof value === "string" && value.trim() !== "") {
      subcategories.push(value.trim());
    }
  }
  return { parent, subcategories: [...new Set(subcategories)] };
}

function readItemFieldValue(
  item: {
    item_id: string;
    category: string | null;
    brand: string | null;
    shop_id: string | null;
    price?: number | null;
    attributes: Record<string, unknown>;
  },
  field: string,
): unknown {
  if (field === "item_id") return item.item_id;
  if (field === "category") return item.category;
  if (field === "brand") return item.brand;
  if (field === "shop_id") return item.shop_id;
  if (field === "price") return item.price ?? item.attributes.price;
  return item.attributes[field];
}

function matchesFieldCondition(
  item: {
    item_id: string;
    category: string | null;
    brand: string | null;
    shop_id: string | null;
    price?: number | null;
    attributes: Record<string, unknown>;
  },
  condition: FieldCondition,
): boolean {
  const actual = readItemFieldValue(item, condition.field);
  switch (condition.op) {
    case "exists":
      return actual !== undefined && actual !== null && actual !== "";
    case "eq": {
      const target = condition.values?.[0];
      if (target === undefined) return false;
      return actual !== undefined && actual !== null && String(actual) === String(target);
    }
    case "in": {
      const values = condition.values ?? [];
      if (values.length === 0 || actual === undefined || actual === null) return false;
      return values.some((candidate) => String(candidate) === String(actual));
    }
    case "range": {
      const num = typeof actual === "number" ? actual : Number(actual);
      if (!Number.isFinite(num)) return false;
      if (condition.gte !== undefined && num < Number(condition.gte)) return false;
      if (condition.lte !== undefined && num > Number(condition.lte)) return false;
      return true;
    }
  }
}

export function itemMatchesFields(
  item: { item_id: string; category: string | null; brand: string | null; shop_id: string | null; price?: number | null; attributes: Record<string, unknown> },
  fields: {
    item_ids?: string[];
    categories?: string[];
    brands?: string[];
    shops?: string[];
    attr_match?: Record<string, string | number | Array<string | number>>;
    parent_category?: string;
    sub_categories?: string[];
    field_conditions?: FieldCondition[];
  },
): boolean {
  // Declared dimensions are OR-ed: a rule blocks/boosts an item when any
  // declared dimension matches. attr_match itself requires all keys to match.
  if (fields.item_ids && fields.item_ids.length > 0) {
    if (fields.item_ids.includes(item.item_id)) return true;
  }
  if (fields.categories && fields.categories.length > 0) {
    if (item.category !== null && fields.categories.includes(item.category)) return true;
  }
  if (fields.brands && fields.brands.length > 0) {
    if (item.brand !== null && fields.brands.includes(item.brand)) return true;
  }
  if (fields.shops && fields.shops.length > 0) {
    if (item.shop_id !== null && fields.shops.includes(item.shop_id)) return true;
  }
  if (fields.parent_category) {
    const parent = fields.parent_category.trim();
    const expectedSubs = (fields.sub_categories ?? [])
      .map((entry) => entry.trim())
      .filter(Boolean);
    const hierarchy = itemCategoryHierarchy(item);
    if (hierarchy.parent === parent) {
      if (expectedSubs.length === 0) return true;
      if (hierarchy.subcategories.some((sub) => expectedSubs.includes(sub))) return true;
    }
  }
  if (fields.attr_match && Object.keys(fields.attr_match).length > 0) {
    const matchesAll = Object.entries(fields.attr_match).every(([key, expected]) => {
      const actual = item.attributes[key];
      const candidates = Array.isArray(expected) ? expected : [expected];
      return candidates.some((candidate) => String(candidate) === String(actual));
    });
    if (matchesAll) return true;
  }
  if (fields.field_conditions && fields.field_conditions.length > 0) {
    if (fields.field_conditions.some((condition) => matchesFieldCondition(item, condition))) {
      return true;
    }
  }
  return false;
}

export function isFallbackPayload(payload: RulePayload): payload is FallbackPayload {
  return "strategy" in payload && "min_results" in payload;
}

export interface BoundRulesetEntry {
  binding_order: number;
  ruleset: CompiledRuleset;
}

/**
 * Deterministically composes a `Main` compiled ruleset with one or more
 * ordered `Overlay` patch rulesets (`disable` / `override` / `add`).
 * Surviving rules carry `source_ruleset_version` and are ordered by
 * `priority DESC, overlayOrder ASC, rule_id ASC`.
 */
export function composeMainWithOverlays(
  main: CompiledRuleset | null,
  overlays: readonly CompiledRuleset[],
): CompiledRuleset | null {
  if (!main && overlays.length === 0) return null;

  const active = new Map<string, { rule: CompiledRule; overlayOrder: number }>();
  if (main) {
    for (const rule of main.rules) {
      const sourceVersion = rule.source_ruleset_version ?? main.ruleset_version;
      active.set(rule.rule_id, {
        rule: { ...rule, source_ruleset_version: sourceVersion },
        overlayOrder: 0,
      });
    }
  }

  for (let index = 0; index < overlays.length; index += 1) {
    const overlay = overlays[index]!;
    const overlayOrder = index + 1;
    const version = overlay.ruleset_version;
    for (const rule of overlay.rules) {
      const op = rule.op ?? "add";
      const targetId =
        typeof rule.target_main_rule_id === "string" && rule.target_main_rule_id.trim() !== ""
          ? rule.target_main_rule_id.trim()
          : null;
      if (op === "disable") {
        if (targetId) active.delete(targetId);
        continue;
      }
      if (op === "override" && targetId) {
        active.set(targetId, {
          rule: {
            ...rule,
            rule_id: targetId,
            source_ruleset_version: rule.source_ruleset_version ?? version,
          },
          overlayOrder,
        });
        continue;
      }
      const key = `${version}\u0000${rule.rule_id}`;
      active.set(key, {
        rule: {
          ...rule,
          source_ruleset_version: rule.source_ruleset_version ?? version,
        },
        overlayOrder,
      });
    }
  }

  const combined = [...active.values()].sort(
    (left, right) =>
      right.rule.priority - left.rule.priority ||
      left.overlayOrder - right.overlayOrder ||
      left.rule.rule_id.localeCompare(right.rule.rule_id),
  );

  const mainVersion = main?.ruleset_version ?? null;
  const overlayVersions = overlays.map((overlay) => overlay.ruleset_version);
  const allVersions = [
    ...(mainVersion ? [mainVersion] : []),
    ...overlayVersions,
  ];
  const uniqueVersions = [...new Set(allVersions)];

  if (!main && overlays.length === 1) {
    const single = overlays[0]!;
    return {
      ...single,
      rules: combined.map((entry) => entry.rule),
      main_version: null,
      overlay_versions: overlayVersions,
    };
  }
  if (main && overlays.length === 0) {
    return {
      ...main,
      rules: combined.map((entry) => entry.rule),
      main_version: mainVersion,
      overlay_versions: [],
    };
  }

  const primary = main ?? overlays[0]!;
  return {
    schema_version: "2.0",
    ruleset_id: [
      ...(main ? [main.ruleset_id] : []),
      ...overlays.map((overlay) => overlay.ruleset_id),
    ].join("+"),
    ruleset_slug: [
      ...(main ? [main.ruleset_slug] : []),
      ...overlays.map((overlay) => overlay.ruleset_slug),
    ].join("+"),
    ruleset_version: uniqueVersions.join("+"),
    status: "active",
    compiled_at: primary.compiled_at,
    rules: combined.map((entry) => entry.rule),
    main_version: mainVersion,
    overlay_versions: overlayVersions,
  };
}

/**
 * Deterministically merges multiple compiled rulesets into one envelope.
 * Kept for backwards compatibility; prefer `composeMainWithOverlays` for
 * Main + Overlay patch semantics.
 */
export function mergeCompiledRulesets(
  entries: readonly BoundRulesetEntry[],
): CompiledRuleset | null {
  if (entries.length === 0) return null;
  const sortedEntries = [...entries].sort(
    (left, right) =>
      left.binding_order - right.binding_order ||
      left.ruleset.ruleset_version.localeCompare(right.ruleset.ruleset_version),
  );
  const seen = new Set<string>();
  const combined: Array<{ rule: CompiledRule; bindingOrder: number }> = [];
  for (const entry of sortedEntries) {
    const version = entry.ruleset.ruleset_version;
    for (const rule of entry.ruleset.rules) {
      const sourceVersion = rule.source_ruleset_version ?? version;
      const dedupKey = `${sourceVersion}\u0000${rule.rule_id}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      combined.push({
        rule: { ...rule, source_ruleset_version: sourceVersion },
        bindingOrder: entry.binding_order,
      });
    }
  }
  combined.sort(
    (left, right) =>
      right.rule.priority - left.rule.priority ||
      left.bindingOrder - right.bindingOrder ||
      left.rule.rule_id.localeCompare(right.rule.rule_id),
  );
  const primary = sortedEntries[0]!.ruleset;
  const uniqueVersions = [...new Set(sortedEntries.map((entry) => entry.ruleset.ruleset_version))];
  if (uniqueVersions.length === 1) {
    return {
      ...primary,
      rules: combined.map((item) => item.rule),
    };
  }
  return {
    schema_version: "2.0",
    ruleset_id: sortedEntries.map((entry) => entry.ruleset.ruleset_id).join("+"),
    ruleset_slug: sortedEntries.map((entry) => entry.ruleset.ruleset_slug).join("+"),
    ruleset_version: uniqueVersions.join("+"),
    status: "active",
    compiled_at: primary.compiled_at,
    rules: combined.map((item) => item.rule),
  };
}
