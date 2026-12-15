/**
 * Local deterministic helpers built on `@verqua/runtime` so the SDK uses the
 * exact same hashing, bucketing and query matching semantics as the server.
 */
import {
  bucketFor,
  normalizeQuery,
  queryHash,
  resolveUnitId,
  type AssignmentUnit,
  type UserContext,
} from "@verqua/runtime";
import { VerquaSdkError } from "./errors.js";

export { bucketFor, normalizeQuery, queryHash, resolveUnitId };
export type { AssignmentUnit, UserContext };

export interface LocalAssignmentVariant {
  variant_key?: string;
  key?: string;
  sub_start?: number;
  subStart?: number;
  sub_end?: number;
  subEnd?: number;
  is_control?: boolean;
  isControl?: boolean;
  ruleset_version?: string | null;
  rulesetVersion?: string | null;
  payload?: unknown;
}

export interface LocalAssignmentExperiment {
  experiment_id?: string;
  id?: string;
  layer_id?: string;
  name?: string;
  status?: string;
  assignment_unit?: AssignmentUnit;
  assignmentUnit?: AssignmentUnit;
  config_version?: number;
  configVersion?: number;
  range_start?: number;
  rangeStart?: number;
  range_end?: number;
  rangeEnd?: number;
  unallocated?: "control" | "none";
  targeting?: unknown;
  trigger?: { type?: string } | null;
  query_set?: {
    id?: string;
    version?: number;
    query_hashes?: string[];
    holdout_hashes?: string[];
  } | null;
  querySet?: LocalAssignmentExperiment["query_set"];
  requires_server_resolve?: boolean;
  requiresServerResolve?: boolean;
  variants?: LocalAssignmentVariant[];
}

export interface LocalAssignmentConfig {
  salt: string;
  layer?: { id?: string; name?: string; salt?: string };
  experiments: LocalAssignmentExperiment[];
}

export interface LocalAssignmentContext {
  unitId?: string;
  userId?: string;
  sessionId?: string;
  requestId?: string;
  traceId?: string;
  query?: string;
  queryHash?: string;
  device?: string;
  market?: string;
  locale?: string;
  categoryL1?: string;
  intentTypes?: string[];
  frequencyBucket?: string;
  branded?: boolean;
  appVersion?: string;
  querySetId?: string;
  layerId?: string;
}

export interface LocalAssignment {
  bucket: number;
  unit_id: string;
  layer_id: string;
  experiment_id: string;
  experiment_name: string | null;
  config_version: number;
  variant_key: string;
  ruleset_version: string | null;
  payload: unknown;
  is_control: boolean;
  source: "local";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function normalizeForTarget(value: string): string {
  return normalizeQuery(value);
}

function evaluateQueryMatch(node: Record<string, unknown>, context: LocalAssignmentContext, hash?: string): boolean {
  const mode = node.mode;
  const patterns = stringList(node.patterns ?? node.values);
  const hashes = stringList(node.query_hashes ?? node.queryHashes);
  const single = typeof node.pattern === "string" ? node.pattern : undefined;
  const query = context.query === undefined ? "" : normalizeQuery(context.query);

  if (mode === "exact") {
    return patterns.some((pattern) => query === normalizeQuery(pattern));
  }
  if (mode === "contains") {
    return patterns.some((pattern) => query.includes(normalizeQuery(pattern)));
  }
  if (mode === "regex") {
    const candidates = single !== undefined ? [single] : patterns;
    return candidates.some((pattern) => {
      try {
        return new RegExp(pattern, "i").test(query);
      } catch {
        return false;
      }
    });
  }
  if (mode === "exact_list") {
    if (hash !== undefined && hashes.includes(hash)) return true;
    return patterns.some((pattern) => query === normalizeQuery(pattern));
  }
  if (mode === "query_set_hashes") {
    return hash !== undefined && hashes.includes(hash);
  }
  return false;
}

const DIMENSION_GETTERS: Record<string, (ctx: LocalAssignmentContext) => unknown> = {
  query_set: (ctx) => ctx.querySetId,
  category_l1: (ctx) => ctx.categoryL1,
  intent_type: (ctx) => ctx.intentTypes?.[0],
  frequency_bucket: (ctx) => ctx.frequencyBucket,
  branded: (ctx) => ctx.branded,
  device: (ctx) => ctx.device,
  market: (ctx) => ctx.market,
  locale: (ctx) => ctx.locale,
  app_version: (ctx) => ctx.appVersion,
};

function evaluateAst(node: unknown, context: LocalAssignmentContext, hash?: string): boolean {
  if (!isRecord(node)) return false;
  const op = node.op;
  if (op === "and") {
    return (
      Array.isArray(node.rules) &&
      node.rules.length > 0 &&
      node.rules.every((child) => evaluateAst(child, context, hash))
    );
  }
  if (op === "or") {
    return Array.isArray(node.rules) && node.rules.some((child) => evaluateAst(child, context, hash));
  }
  if (op === "not") return !evaluateAst(node.rule, context, hash);
  if (op === "query_match") return evaluateQueryMatch(node, context, hash);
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
    const matches = (expected: unknown): boolean => {
      if (typeof expected === "boolean") return actual === expected;
      if (actual === undefined || actual === null) return false;
      if (typeof expected === "string") {
        return normalizeForTarget(String(actual)) === normalizeForTarget(expected);
      }
      return actual === expected;
    };
    if (op === "eq") return matches(node.value);
    return Array.isArray(node.values) && node.values.some(matches);
  }
  return false;
}

export function matchesTargeting(
  targeting: unknown,
  context: LocalAssignmentContext,
  hash?: string,
): boolean {
  if (targeting === null || targeting === undefined) return true;
  if (!isRecord(targeting)) return false;
  if (Object.keys(targeting).length === 0) return true;
  if (targeting.root !== undefined) return evaluateAst(targeting.root, context, hash);
  const queryMatch = targeting.query_match ?? targeting.queryMatch;
  if (isRecord(queryMatch)) return evaluateQueryMatch(queryMatch, context, hash);
  return false;
}

/**
 * Resolve one unit locally against an assignment config envelope, using the
 * shared `bucketFor` / `resolveUnitId` / `queryHash` implementation.
 */
export function resolveLocalAssignment(
  config: LocalAssignmentConfig,
  context: LocalAssignmentContext,
): LocalAssignment | null {
  let hash = context.queryHash;
  if (context.query !== undefined) {
    const computed = queryHash(context.query);
    if (hash !== undefined && hash !== computed) {
      throw new VerquaSdkError("invalid_request", "query_hash_mismatch");
    }
    hash = computed;
  }

  const userContext: UserContext = {
    ...(context.userId !== undefined ? { user_id: context.userId } : {}),
    ...(context.sessionId !== undefined ? { session_id: context.sessionId } : {}),
  };
  const traceId = context.traceId ?? context.requestId ?? "";

  for (const experiment of config.experiments) {
    if (experiment.status !== undefined && experiment.status !== "running") continue;
    if (experiment.requires_server_resolve === true || experiment.requiresServerResolve === true) {
      continue;
    }

    const unit: AssignmentUnit = experiment.assignment_unit ?? experiment.assignmentUnit ?? "user";
    let unitId: string;
    if (typeof context.unitId === "string" && context.unitId.length > 0 && unit !== "query") {
      unitId = context.unitId;
    } else {
      unitId = resolveUnitId({
        assignmentUnit: unit,
        queryHash: hash ?? "",
        traceId,
        ...(Object.keys(userContext).length > 0 ? { userContext } : {}),
      });
    }
    if (!unitId) {
      throw new VerquaSdkError("invalid_request", "missing_unit_id");
    }

    const layerId =
      config.layer?.id ?? experiment.layer_id ?? context.layerId ?? "";
    if (!layerId) {
      throw new VerquaSdkError("invalid_request", "layer_id is required for local bucketing");
    }
    const bucket = bucketFor(unitId, layerId, config.salt);
    const rangeStart = experiment.range_start ?? experiment.rangeStart ?? 0;
    const rangeEnd = experiment.range_end ?? experiment.rangeEnd ?? 10_000;
    if (bucket < rangeStart || bucket >= rangeEnd) continue;

    const querySet = experiment.query_set ?? experiment.querySet ?? null;
    if (querySet) {
      const hashes = stringList(querySet.query_hashes);
      const holdout = stringList(querySet.holdout_hashes);
      if (hash === undefined || !hashes.includes(hash)) continue;
      if (holdout.includes(hash)) continue;
    }

    const targeting = experiment.targeting ?? null;
    if (targeting !== null && targeting !== undefined) {
      const targetingContext: LocalAssignmentContext = {
        ...context,
        ...(querySet?.id !== undefined ? { querySetId: querySet.id } : {}),
        ...(hash !== undefined ? { queryHash: hash } : {}),
      };
      if (!matchesTargeting(targeting, targetingContext, hash)) continue;
    }

    const trigger = experiment.trigger ?? null;
    if (trigger && trigger.type !== undefined && trigger.type !== "always") {
      continue;
    }

    const variants = experiment.variants ?? [];
    const normalized = variants.map((variant) => ({
      key: variant.variant_key ?? variant.key ?? "",
      subStart: variant.sub_start ?? variant.subStart ?? 0,
      subEnd: variant.sub_end ?? variant.subEnd ?? 0,
      isControl: Boolean(variant.is_control ?? variant.isControl),
      rulesetVersion: variant.ruleset_version ?? variant.rulesetVersion ?? null,
      payload: variant.payload ?? null,
    }));
    const covering = normalized.find(
      (variant) => bucket >= variant.subStart && bucket < variant.subEnd,
    );
    const unallocated = experiment.unallocated ?? "control";
    const variant =
      covering ??
      (unallocated === "control"
        ? normalized.find((candidate) => candidate.isControl)
        : undefined);
    if (!variant) return null;

    return {
      bucket,
      unit_id: unitId,
      layer_id: layerId,
      experiment_id: experiment.experiment_id ?? experiment.id ?? "",
      experiment_name: experiment.name ?? null,
      config_version: experiment.config_version ?? experiment.configVersion ?? 1,
      variant_key: variant.key,
      ruleset_version: variant.rulesetVersion,
      payload: variant.payload,
      is_control: variant.isControl,
      source: "local",
    };
  }
  return null;
}
