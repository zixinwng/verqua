import type {
  ConnectorFieldMapping,
  FieldCondition,
  ParsedQueryTerm,
  PushdownExcludeFilter,
  PushdownScoreBoost,
} from "@verqua/shared";
import type { SearchRequest, SearchWarning } from "@verqua/runtime";
import {
  applyWriteTransform,
  resolveQueryField,
  resolveSearchFields,
} from "./schema.js";

export const DEFAULT_MAX_MUST_NOT_IDS = 500;
export const DEFAULT_MAX_BOOST = 10.0;
export const DEFAULT_TIE_BREAKER_FIELD = "_id";
export const DEFAULT_TOP_K = 20;

export interface BuildDslOptions {
  schema: readonly ConnectorFieldMapping[];
  searchFields: readonly string[];
  categoryField: string;
  maxMustNotIds?: number;
  maxBoost?: number;
  tieBreakerField?: string;
  /** Optional index of a `must` QU term to demote into `should` for drop-term fallback. */
  demotedMustTermIndex?: number;
  /** Force deterministic sort even without `search_after` (used for cursor page 1). */
  includeDeterministicSort?: boolean;
  pit?: { id: string; keep_alive: string };
}

export interface BuiltEsDsl {
  body: Record<string, unknown>;
  pushed_down_rule_ids: string[];
  warnings: SearchWarning[];
  /** Indices (in original `mustTerms` order) of required QU terms compiled into `bool.must`. */
  must_term_weights: Array<{ index: number; weight: number; text: string }>;
}

function wrapNested(
  mapping: ConnectorFieldMapping,
  clause: Record<string, unknown>,
): Record<string, unknown> {
  if (mapping.es_type === "nested" && mapping.nested_path) {
    return {
      nested: {
        path: mapping.nested_path,
        query: clause,
      },
    };
  }
  return clause;
}

/**
 * Compiles one engine-agnostic `FieldCondition` into an ES/OpenSearch query clause
 * using the connector schema. Returns `null` when the logical field has no valid
 * `query_field` so the caller can safely fall back to in-memory execution.
 */
export function compileConditionToEsClause(
  condition: FieldCondition,
  schema: readonly ConnectorFieldMapping[],
): Record<string, unknown> | null {
  const resolved = resolveQueryField(schema, condition.field);
  if (!resolved) return null;
  const { field, mapping } = resolved;
  const transform = mapping.transform;

  let inner: Record<string, unknown> | null = null;
  switch (condition.op) {
    case "exists": {
      inner = { exists: { field } };
      break;
    }
    case "eq": {
      const value = condition.values?.[0];
      if (value === undefined) return null;
      const normalized = applyWriteTransform(value, transform);
      inner = { term: { [field]: normalized } };
      break;
    }
    case "in": {
      const rawValues = condition.values ?? [];
      if (rawValues.length === 0) return null;
      const normalized = rawValues.map((value) => applyWriteTransform(value, transform));
      inner = { terms: { [field]: normalized } };
      break;
    }
    case "range": {
      const rangeBody: Record<string, unknown> = {};
      if (condition.gte !== undefined) {
        rangeBody.gte = applyWriteTransform(condition.gte, transform);
      }
      if (condition.lte !== undefined) {
        rangeBody.lte = applyWriteTransform(condition.lte, transform);
      }
      if (Object.keys(rangeBody).length === 0) return null;
      inner = { range: { [field]: rangeBody } };
      break;
    }
  }

  return inner ? wrapNested(mapping, inner) : null;
}

function compileRuleFilterClauses(
  itemIds: readonly string[] | undefined,
  conditions: readonly FieldCondition[] | undefined,
  schema: readonly ConnectorFieldMapping[],
  requireAllConditionsValid: boolean,
): Record<string, unknown>[] | null {
  const clauses: Record<string, unknown>[] = [];
  if (itemIds && itemIds.length > 0) {
    clauses.push({ ids: { values: [...itemIds] } });
  }
  if (conditions && conditions.length > 0) {
    for (const condition of conditions) {
      const compiled = compileConditionToEsClause(condition, schema);
      if (!compiled) {
        if (requireAllConditionsValid) return null;
        continue;
      }
      clauses.push(compiled);
    }
  }
  return clauses;
}

function buildTermMatchClause(
  termText: string,
  weight: number,
  targetFields: readonly string[] | undefined,
  schema: readonly ConnectorFieldMapping[],
  legacySearchFields: readonly string[],
): Record<string, unknown> {
  const fields = resolveSearchFields(schema, targetFields, legacySearchFields);
  return {
    multi_match: {
      query: termText,
      fields,
      type: "best_fields",
      boost: weight,
    },
  };
}

function buildQuTermClause(
  term: ParsedQueryTerm,
  schema: readonly ConnectorFieldMapping[],
  legacySearchFields: readonly string[],
): Record<string, unknown> {
  const synonyms = (term.synonyms ?? [])
    .map((syn) => syn.trim())
    .filter((syn) => syn.length > 0 && syn.toLowerCase() !== term.text.toLowerCase());
  const primary = buildTermMatchClause(
    term.text,
    term.weight,
    term.target_fields,
    schema,
    legacySearchFields,
  );
  if (synonyms.length === 0) {
    return primary;
  }
  const should = [
    primary,
    ...synonyms.map((syn) =>
      buildTermMatchClause(syn, term.weight, term.target_fields, schema, legacySearchFields),
    ),
  ];
  return {
    bool: {
      should,
      minimum_should_match: 1,
    },
  };
}

function categoryTermsFromRequest(request: SearchRequest): string[] | null {
  const category = request.filters?.category;
  const values = (
    Array.isArray(category) ? category : category === undefined ? [] : [category]
  ).filter((value): value is string => typeof value === "string" && value.length > 0);
  return values.length > 0 ? values : null;
}

export function buildSearchEngineDsl(
  request: SearchRequest,
  expandedQueries: readonly string[],
  options: BuildDslOptions,
): BuiltEsDsl {
  const {
    schema,
    searchFields,
    categoryField,
    maxMustNotIds = DEFAULT_MAX_MUST_NOT_IDS,
    maxBoost = DEFAULT_MAX_BOOST,
    tieBreakerField = DEFAULT_TIE_BREAKER_FIELD,
    demotedMustTermIndex,
    includeDeterministicSort = false,
    pit,
  } = options;

  const warnings: SearchWarning[] = [];
  const pushedDownRuleIds: string[] = [];
  const bool: Record<string, unknown> = {};
  const mustClauses: Record<string, unknown>[] = [];
  const shouldClauses: Record<string, unknown>[] = [];
  const filterClauses: Record<string, unknown>[] = [];
  const mustNotClauses: Record<string, unknown>[] = [];
  const mustTermWeights: Array<{ index: number; weight: number; text: string }> = [];

  // 1. Primary query: QU structured bool (if available & non-empty) vs legacy multi_match
  const activeQuTerms = (request.parsed_query?.terms ?? []).filter(
    (term) =>
      term.entity_type !== "stopword" &&
      term.entity_type !== "modifier" &&
      term.text.trim().length > 0,
  );

  if (activeQuTerms.length > 0) {
    let requiredIndex = 0;
    for (const term of activeQuTerms) {
      const clause = buildQuTermClause(term, schema, searchFields);
      if (term.required) {
        const currentIndex = requiredIndex;
        requiredIndex += 1;
        mustTermWeights.push({ index: currentIndex, weight: term.weight, text: term.text });
        if (demotedMustTermIndex !== undefined && currentIndex === demotedMustTermIndex) {
          shouldClauses.push(clause);
        } else {
          mustClauses.push(clause);
        }
      } else {
        shouldClauses.push(clause);
      }
    }
    if (expandedQueries.length > 0) {
      for (const expanded of expandedQueries) {
        shouldClauses.push({
          multi_match: { query: expanded, fields: [...searchFields], type: "best_fields" },
        });
      }
    }
    if (mustClauses.length === 0 && shouldClauses.length > 0) {
      bool.minimum_should_match = 1;
    }
  } else {
    const multiMatch = (query: string) => ({
      multi_match: { query, fields: [...searchFields], type: "best_fields" },
    });
    if (expandedQueries.length > 0) {
      shouldClauses.push(multiMatch(request.query));
      for (const expanded of expandedQueries) {
        shouldClauses.push(multiMatch(expanded));
      }
      bool.minimum_should_match = 1;
    } else {
      mustClauses.push(multiMatch(request.query));
    }
  }

  // 2. Filters: legacy category filter + QU extracted_filters
  const categories = categoryTermsFromRequest(request);
  if (categories) {
    const catResolved = resolveQueryField(schema, "category");
    filterClauses.push({
      terms: { [catResolved?.field ?? categoryField]: categories },
    });
  }
  for (const extracted of request.parsed_query?.extracted_filters ?? []) {
    const clause = compileConditionToEsClause(extracted, schema);
    if (clause) filterClauses.push(clause);
  }

  // 3. Pushdown exclude_item_ids + exclude_filters (bool.must_not)
  const excludeFilters: readonly PushdownExcludeFilter[] = request.exclude_filters ?? [];
  const allExcludedIds = new Set<string>(request.exclude_item_ids ?? []);
  const idsRuleIds: string[] = [];
  for (const ef of excludeFilters) {
    if (ef.item_ids && ef.item_ids.length > 0) {
      for (const id of ef.item_ids) {
        if (id) allExcludedIds.add(id);
      }
      idsRuleIds.push(ef.rule_id);
    }
  }

  let idsTruncated = false;
  if (allExcludedIds.size > maxMustNotIds) {
    idsTruncated = true;
    warnings.push({
      code: "BLOCKLIST_IDS_PUSHDOWN_TRUNCATED",
      message: `excluded item_ids (${allExcludedIds.size}) exceeded pushdown limit (${maxMustNotIds}); dimensional filters pushed and remainder filtered in memory`,
    });
  } else if (allExcludedIds.size > 0) {
    mustNotClauses.push({ ids: { values: [...allExcludedIds] } });
    for (const ruleId of idsRuleIds) {
      if (!pushedDownRuleIds.includes(ruleId)) pushedDownRuleIds.push(ruleId);
    }
  }

  for (const ef of excludeFilters) {
    if (!ef.conditions || ef.conditions.length === 0) continue;
    let pushedAny = false;
    for (const condition of ef.conditions) {
      const clause = compileConditionToEsClause(condition, schema);
      if (clause) {
        mustNotClauses.push(clause);
        pushedAny = true;
      }
    }
    if (
      pushedAny &&
      (!idsTruncated || !ef.item_ids || ef.item_ids.length === 0) &&
      !pushedDownRuleIds.includes(ef.rule_id)
    ) {
      pushedDownRuleIds.push(ef.rule_id);
    }
  }

  if (mustClauses.length > 0) bool.must = mustClauses;
  if (shouldClauses.length > 0) bool.should = shouldClauses;
  if (filterClauses.length > 0) bool.filter = filterClauses;
  if (mustNotClauses.length > 0) bool.must_not = mustNotClauses;

  // 4. Pushdown boost / bury (function_score)
  const scoreBoosts: readonly PushdownScoreBoost[] = request.score_boosts ?? [];
  let queryObject: Record<string, unknown> = { bool };
  if (scoreBoosts.length > 0) {
    const multiplyBoosts = scoreBoosts.filter((b) => b.mode === "multiply");
    const addBoosts = scoreBoosts.filter((b) => b.mode === "add");
    const useSumMode = multiplyBoosts.length === 0 && addBoosts.length > 0;
    const candidates = useSumMode ? addBoosts : multiplyBoosts;

    const functions: Record<string, unknown>[] = [];
    for (const boost of candidates) {
      if (!Number.isFinite(boost.value)) continue;
      if (!useSumMode && boost.value <= 0) continue;
      const clauses = compileRuleFilterClauses(
        boost.item_ids,
        boost.conditions,
        schema,
        true,
      );
      if (!clauses || clauses.length === 0) continue;
      const filter =
        clauses.length === 1
          ? clauses[0]!
          : { bool: { should: clauses, minimum_should_match: 1 } };
      functions.push({
        filter,
        weight: useSumMode ? boost.value : Math.min(boost.value, maxBoost),
      });
      if (!pushedDownRuleIds.includes(boost.rule_id)) {
        pushedDownRuleIds.push(boost.rule_id);
      }
    }

    if (functions.length > 0) {
      queryObject = {
        function_score: {
          query: { bool },
          functions,
          score_mode: useSumMode ? "sum" : "multiply",
          boost_mode: useSumMode ? "sum" : "multiply",
          max_boost: maxBoost,
        },
      };
    }
  }

  const isSearchAfter = Array.isArray(request.search_after) && request.search_after.length > 0;
  const body: Record<string, unknown> = {
    size: request.top_k ?? DEFAULT_TOP_K,
    from: isSearchAfter ? 0 : (request.offset ?? 0),
    query: queryObject,
  };

  if (pit) {
    body.pit = { id: pit.id, keep_alive: pit.keep_alive };
  }

  const sortClauses: Array<Record<string, unknown>> = [];
  if (Array.isArray(request.sort) && request.sort.length > 0) {
    sortClauses.push(...request.sort);
  } else if (request.parsed_query?.extracted_sort) {
    const extSort = request.parsed_query.extracted_sort;
    const resolved = resolveQueryField(schema, extSort.field);
    sortClauses.push({ [resolved?.field ?? extSort.field]: extSort.order });
  }

  if (isSearchAfter || includeDeterministicSort || pit || sortClauses.length > 0) {
    const hasScore = sortClauses.some((clause) => "_score" in clause);
    if (!hasScore) sortClauses.push({ _score: "desc" });
    const hasTieBreaker = sortClauses.some((clause) => tieBreakerField in clause);
    if (!hasTieBreaker) sortClauses.push({ [tieBreakerField]: "asc" });
    body.sort = sortClauses;
  }

  if (isSearchAfter) {
    body.search_after = [...request.search_after!];
  }

  return {
    body,
    pushed_down_rule_ids: pushedDownRuleIds,
    warnings,
    must_term_weights: mustTermWeights,
  };
}
