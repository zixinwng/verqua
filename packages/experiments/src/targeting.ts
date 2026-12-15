import { matchQuery, normalizeQuery } from "@verqua/runtime";

export interface TargetingContext {
  query?: string;
  queryHash?: string;
  querySetId?: string;
  categoryL1?: string;
  intentType?: string;
  frequencyBucket?: string;
  branded?: boolean;
  device?: string;
  market?: string;
  locale?: string;
  appVersion?: string;
}

interface QueryMatchNode {
  mode?: unknown;
  patterns?: unknown;
  query_hashes?: unknown;
  values?: unknown;
  pattern?: unknown;
  queryHashes?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string");
}

function normalizedQueryOf(context: TargetingContext): string {
  return context.query === undefined ? "" : normalizeQuery(context.query);
}

function evaluateQueryMatch(node: QueryMatchNode, context: TargetingContext): boolean {
  const normalized = normalizedQueryOf(context);
  const mode = node.mode;
  const patterns = stringList(node.patterns ?? node.values);
  const hashes = stringList(node.query_hashes ?? node.queryHashes);
  const singlePattern = typeof node.pattern === "string" ? node.pattern : undefined;

  if (mode === "exact") {
    return patterns.some((pattern) =>
      matchQuery({ mode: "exact", pattern }, normalized),
    );
  }
  if (mode === "contains") {
    return patterns.some((pattern) =>
      matchQuery({ mode: "contains", pattern }, normalized),
    );
  }
  if (mode === "regex") {
    const candidates = singlePattern !== undefined ? [singlePattern] : patterns;
    return candidates.some((pattern) =>
      matchQuery({ mode: "regex", pattern }, normalized),
    );
  }
  if (mode === "exact_list") {
    if (context.queryHash !== undefined && hashes.includes(context.queryHash)) {
      return true;
    }
    return patterns.some((pattern) =>
      matchQuery({ mode: "exact", pattern }, normalized),
    );
  }
  if (mode === "query_set_hashes") {
    return context.queryHash !== undefined && hashes.includes(context.queryHash);
  }
  return false;
}

const DIMENSION_GETTERS: Record<string, (ctx: TargetingContext) => unknown> = {
  query_set: (ctx) => ctx.querySetId,
  category_l1: (ctx) => ctx.categoryL1,
  intent_type: (ctx) => ctx.intentType,
  frequency_bucket: (ctx) => ctx.frequencyBucket,
  branded: (ctx) => ctx.branded,
  device: (ctx) => ctx.device,
  market: (ctx) => ctx.market,
  locale: (ctx) => ctx.locale,
  app_version: (ctx) => ctx.appVersion,
};

function compareValue(actual: unknown, expected: unknown): boolean {
  if (typeof expected === "boolean") return actual === expected;
  if (actual === undefined || actual === null) return false;
  if (typeof expected === "string") {
    return normalizeQuery(String(actual)) === normalizeQuery(expected);
  }
  return actual === expected;
}

function evaluateAstNode(node: unknown, context: TargetingContext): boolean {
  if (!isRecord(node)) return false;
  const op = node.op;
  if (op === "and") {
    return (
      Array.isArray(node.rules) &&
      node.rules.length > 0 &&
      node.rules.every((child) => evaluateAstNode(child, context))
    );
  }
  if (op === "or") {
    return (
      Array.isArray(node.rules) &&
      node.rules.some((child) => evaluateAstNode(child, context))
    );
  }
  if (op === "not") return !evaluateAstNode(node.rule, context);
  if (op === "query_match") return evaluateQueryMatch(node, context);
  if (op === "exists") {
    if (typeof node.dimension !== "string") return false;
    const getter = DIMENSION_GETTERS[node.dimension];
    const value = getter ? getter(context) : undefined;
    return value !== undefined && value !== null && value !== "";
  }
  if (op === "eq" || op === "in") {
    if (typeof node.dimension !== "string") return false;
    const getter = DIMENSION_GETTERS[node.dimension];
    if (!getter) return false;
    const actual = getter(context);
    if (op === "eq") return compareValue(actual, node.value);
    return (
      Array.isArray(node.values) &&
      node.values.some((value) => compareValue(actual, value))
    );
  }
  return false;
}

/**
 * Evaluates a stored targeting rule. Supports both the lightweight
 * `{ query_match: { mode, patterns?, query_hashes? } }` shape emitted to
 * `@verqua/runtime` clients and the full AST `{ version: 1, root }`.
 */
export function matchesTargeting(
  targeting: unknown,
  context: TargetingContext,
): boolean {
  if (targeting === null || targeting === undefined) return true;
  if (!isRecord(targeting)) return false;
  if (Object.keys(targeting).length === 0) return true;
  if (targeting.root !== undefined) return evaluateAstNode(targeting.root, context);
  const queryMatch = targeting.query_match ?? targeting.queryMatch;
  if (isRecord(queryMatch)) {
    return evaluateQueryMatch(queryMatch as QueryMatchNode, context);
  }
  // An empty/unknown targeting object is treated as "match all" only when it
  // carries no keys; unknown populated objects fail closed.
  return false;
}

export function validateTargetingInput(targeting: unknown): string | null {
  if (targeting === undefined || targeting === null) return null;
  if (!isRecord(targeting)) return "targeting must be an object";
  if (Object.keys(targeting).length === 0) return null;
  if (targeting.root !== undefined) {
    if (targeting.version !== 1) return "targeting.version must be 1";
    if (!isRecord(targeting.root)) return "targeting.root must be an object";
    return null;
  }
  const queryMatch = targeting.query_match ?? targeting.queryMatch;
  if (!isRecord(queryMatch)) {
    return "targeting must contain query_match or root";
  }
  const mode = queryMatch.mode;
  if (
    mode !== "exact" &&
    mode !== "contains" &&
    mode !== "regex" &&
    mode !== "exact_list" &&
    mode !== "query_set_hashes"
  ) {
    return "targeting.query_match.mode is invalid";
  }
  return null;
}
