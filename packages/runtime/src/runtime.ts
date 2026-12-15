import { normalizeQuery, queryHash } from "./query-hash.js";
import { SearchError } from "./errors.js";
import { unrefTimer } from "./http.js";
import { isValidRulesetVersion, itemMatchesFields, matchQuery } from "./rules.js";
import {
  createCaseLoopClient,
  type CaseLoopClient,
  type CaseLoopClientOptions,
} from "./clients/caseloop.js";
import {
  createRulePilotClient,
  type RulePilotClient,
  type RulePilotClientOptions,
} from "./clients/rulepilot.js";
import {
  createTrafficLabClient,
  type TrafficLabClient,
  type TrafficLabClientOptions,
} from "./clients/trafficlab.js";
import type {
  BlockPayload,
  BlockedQueryEntry,
  BoostPayload,
  BuryPayload,
  CompiledBlocklist,
  CompiledRule,
  CompiledRuleset,
  FallbackPayload,
  LocalAssignment,
  PinPayload,
  RuntimeLogger,
  RuntimeSearchRequest,
  SearchAdapter,
  SearchAdapterItem,
  SearchAdapterResponse,
  SearchItem,
  SearchResponse,
  SearchWarning,
  UserContext,
} from "./types.js";

export interface RuntimeOptions {
  adapter: SearchAdapter;
  trafficlab?: TrafficLabClientOptions;
  rulepilot?: RulePilotClientOptions;
  caseloop?: CaseLoopClientOptions;
  candidateMultiplier?: number;
  candidateCap?: number;
  upstreamTimeoutMs?: number;
  now?: () => number;
  logger?: RuntimeLogger;
}

export interface SearchLabRuntime {
  search(request: RuntimeSearchRequest): Promise<SearchResponse>;
  close(): void;
  readonly trafficlab: TrafficLabClient | null;
  readonly rulepilot: RulePilotClient | null;
  readonly caseloop: CaseLoopClient | null;
}

const DEFAULT_TOP_K = 20;
const DEFAULT_MULTIPLIER = 2;
const DEFAULT_CANDIDATE_CAP = 100;
const DEFAULT_UPSTREAM_TIMEOUT_MS = 800;

export function generateTraceId(timestamp = Date.now()): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let value = BigInt(timestamp);
  for (let index = 5; index >= 0; index -= 1) {
    bytes[index] = Number(value & 0xffn);
    value >>= 8n;
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, url: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new SearchError("UPSTREAM_TIMEOUT", `upstream request to ${url} timed out`, {
          retryable: true,
        }),
      );
    }, timeoutMs);
    unrefTimer(timer);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function normalizeItems(items: SearchAdapterItem[]): SearchItem[] {
  const normalized: SearchItem[] = items.map((item) => ({
    item_id: item.item_id,
    title: item.title ?? item.item_id,
    score: typeof item.score === "number" ? item.score : 0,
    rank: 0,
    category: item.category ?? null,
    brand: item.brand ?? null,
    shop_id: item.shop_id ?? null,
    price: typeof item.price === "number" ? item.price : null,
    image_url: item.image_url ?? null,
    attributes: item.attributes ?? {},
    raw: item.raw ?? {},
  }));
  normalized.sort((left, right) => right.score - left.score);
  normalized.forEach((item, index) => {
    item.rank = index + 1;
  });
  return normalized;
}

function normalizeWarning(
  code: string,
  message: string,
  extra: { item_id?: string; rule_id?: string } = {},
): SearchWarning {
  return { code, message, ...extra };
}

function isBlockedQuery(blocklist: CompiledBlocklist, normalizedQuery: string): boolean {
  return blocklist.blocked_queries.some((entry: BlockedQueryEntry) => {
    const pattern = normalizeQuery(entry.pattern);
    return entry.mode === "exact" ? normalizedQuery === pattern : normalizedQuery.includes(pattern);
  });
}

function isGloballyBlocked(item: SearchItem, blocklist: CompiledBlocklist | null): boolean {
  if (!blocklist) return false;
  if (blocklist.blocked_items.includes(item.item_id)) return true;
  if (item.category !== null && blocklist.blocked_categories.includes(item.category)) return true;
  if (item.shop_id !== null && blocklist.blocked_shops.includes(item.shop_id)) return true;
  return false;
}

function byPriority(left: CompiledRule, right: CompiledRule): number {
  return right.priority - left.priority || left.rule_id.localeCompare(right.rule_id);
}

export function createSearchLabRuntime(options: RuntimeOptions): SearchLabRuntime {
  if (!options || !options.adapter || typeof options.adapter.search !== "function") {
    throw new TypeError("createSearchLabRuntime requires an adapter with a search() method");
  }

  const adapter = options.adapter;
  const now = options.now ?? Date.now;
  const logger = options.logger;
  const candidateMultiplier = options.candidateMultiplier ?? DEFAULT_MULTIPLIER;
  const candidateCap = options.candidateCap ?? DEFAULT_CANDIDATE_CAP;
  const upstreamTimeoutMs = options.upstreamTimeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS;

  const trafficlab = options.trafficlab
    ? createTrafficLabClient({ ...options.trafficlab, logger: options.trafficlab.logger ?? logger })
    : null;
  const rulepilot = options.rulepilot
    ? createRulePilotClient({ ...options.rulepilot, logger: options.rulepilot.logger ?? logger })
    : null;
  const caseloop = options.caseloop
    ? createCaseLoopClient({ ...options.caseloop, logger: options.caseloop.logger ?? logger })
    : null;

  async function assignmentFor(
    request: RuntimeSearchRequest,
    traceId: string,
    hash: string,
  ): Promise<LocalAssignment | null> {
    if (!trafficlab) return null;
    try {
      return await trafficlab.assignForRequest({
        query: request.query,
        queryHash: hash,
        traceId,
        userContext: request.user_context,
      });
    } catch (error) {
      logger?.warn?.("runtime.assignment_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  async function resolveRuleset(
    request: RuntimeSearchRequest,
    assignment: LocalAssignment | null,
    warnings: SearchWarning[],
  ): Promise<CompiledRuleset | null> {
    if (!rulepilot) return null;

    let version: string | null = null;
    if (request.override_ruleset_version) {
      if (isValidRulesetVersion(request.override_ruleset_version)) {
        version = request.override_ruleset_version;
      } else {
        warnings.push(
          normalizeWarning(
            "INVALID_RULESET_VERSION",
            `override_ruleset_version is not rp-<slug>-v<seq>: ${request.override_ruleset_version}`,
          ),
        );
        // An explicitly supplied invalid override must not silently fall back
        // to the active pointer, otherwise production traffic could execute a
        // different ruleset than the caller requested.
        return null;
      }
    }
    if (!version && assignment?.ruleset_version) {
      if (isValidRulesetVersion(assignment.ruleset_version)) {
        version = assignment.ruleset_version;
      } else {
        warnings.push(
          normalizeWarning(
            "INVALID_RULESET_VERSION",
            `experiment variant ruleset_version is invalid: ${assignment.ruleset_version}`,
          ),
        );
        return null;
      }
    }
    if (!version) {
      version = await rulepilot.getActiveRulesetVersion();
    }
    if (!version) return null;

    try {
      return await rulepilot.getRuleset(version, { fallbackToLatest: true });
    } catch (error) {
      const code = error instanceof SearchError ? error.code : "RULESET_UNAVAILABLE";
      warnings.push(
        normalizeWarning(
          code === "RULESET_INVALID" || code === "RULE_CONFLICT"
            ? "RULESET_INVALID"
            : "RULESET_UNAVAILABLE",
          `ruleset ${version} could not be used: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
      logger?.warn?.("runtime.ruleset_skipped", { version, code });
      return null;
    }
  }

  async function upstream(
    request: RuntimeSearchRequest,
    query: string,
    expandedQueries: string[],
    topK: number,
  ): Promise<SearchAdapterResponse> {
    const upstreamTopK = Math.min(Math.max(topK, 1) * candidateMultiplier, candidateCap);
    const adapterRequest = {
      ...request,
      query,
      top_k: upstreamTopK,
      offset: request.offset ?? 0,
      exclude_item_ids: [...(request.exclude_item_ids ?? [])],
      extra: { ...(request.extra ?? {}), expanded_queries: expandedQueries },
    };
    try {
      return await withTimeout(
        adapter.search(adapterRequest),
        upstreamTimeoutMs,
        `adapter:${adapterRequest.query}`,
      );
    } catch (error) {
      if (error instanceof SearchError) throw error;
      throw new SearchError("UPSTREAM_FAILED", "upstream search failed", {
        cause: error,
        retryable: true,
      });
    }
  }

  function preSearch(
    normalizedQuery: string,
    ruleset: CompiledRuleset | null,
    applied: Set<string>,
  ): { query: string; expanded: string[] } {
    let query = normalizedQuery;
    const expanded: string[] = [];
    if (!ruleset) return { query, expanded };

    const rules = [...ruleset.rules].sort(byPriority);

    for (const rule of rules) {
      if (rule.type !== "rewrite") continue;
      if (!matchQuery(rule.match, query)) continue;
      const target = normalizeQuery((rule.payload as { target_query: string }).target_query);
      if (target && target !== query) {
        query = target;
        applied.add(rule.rule_id);
      }
      break;
    }

    const seen = new Set<string>([query]);
    for (const rule of rules) {
      if (rule.type !== "synonym") continue;
      const payload = rule.payload as { direction: "one_way" | "two_way"; terms: string[] };
      const direct = matchQuery(rule.match, query);
      const reversed =
        payload.direction === "two_way" &&
        payload.terms.some((term) => normalizeQuery(term) === query);
      if (!direct && !reversed) continue;
      const candidates = direct
        ? payload.terms
        : [rule.match.pattern ?? "", ...payload.terms];
      for (const term of candidates) {
        const normalizedTerm = normalizeQuery(term);
        if (!normalizedTerm || seen.has(normalizedTerm)) continue;
        seen.add(normalizedTerm);
        expanded.push(normalizedTerm);
        applied.add(rule.rule_id);
      }
    }

    return { query, expanded };
  }

  function blockRulesFor(ruleset: CompiledRuleset | null, query: string): CompiledRule[] {
    if (!ruleset) return [];
    return ruleset.rules
      .filter((rule) => rule.type === "block" && matchQuery(rule.match, query))
      .sort(byPriority);
  }

  function isBlockedByRules(item: SearchItem, blockRules: CompiledRule[]): boolean {
    return blockRules.some((rule) => itemMatchesFields(item, rule.payload as BlockPayload));
  }

  async function fetchMissing(
    ids: string[],
    known: Map<string, SearchItem>,
    warnings: SearchWarning[],
  ): Promise<void> {
    const missing = ids.filter((id) => !known.has(id));
    if (missing.length === 0) return;
    if (typeof adapter.fetchByIds !== "function") {
      for (const id of missing) {
        warnings.push(
          normalizeWarning(
            "FETCH_BY_IDS_UNSUPPORTED",
            "adapter does not implement fetchByIds; item metadata was skipped",
            { item_id: id },
          ),
        );
      }
      return;
    }
    try {
      const fetched = await adapter.fetchByIds(missing);
      for (const item of normalizeItems(fetched)) {
        known.set(item.item_id, item);
      }
    } catch (error) {
      logger?.warn?.("runtime.fetch_by_ids_failed", {
        ids: missing,
        error: error instanceof Error ? error.message : String(error),
      });
      for (const id of missing) {
        warnings.push(
          normalizeWarning("FETCH_BY_IDS_FAILED", "fetchByIds failed for item", { item_id: id }),
        );
      }
    }
  }

  async function postSearch(input: {
    request: RuntimeSearchRequest;
    query: string;
    ruleset: CompiledRuleset | null;
    blocklist: CompiledBlocklist | null;
    upstreamItems: SearchItem[];
    warnings: SearchWarning[];
    applied: Set<string>;
    topK: number;
  }): Promise<SearchItem[]> {
    const { request, query, ruleset, blocklist, warnings, applied, topK } = input;
    const candidatePool = new Map(input.upstreamItems.map((item) => [item.item_id, item] as const));
    const exclude = new Set(request.exclude_item_ids ?? []);
    const blockRules = blockRulesFor(ruleset, query);
    const destroyedByGlobal = new Set<string>();
    for (const item of input.upstreamItems) {
      if (isGloballyBlocked(item, blocklist)) destroyedByGlobal.add(item.item_id);
    }

    let items = input.upstreamItems.filter(
      (item) => !isGloballyBlocked(item, blocklist) && !exclude.has(item.item_id),
    );

    items = items.filter((item) => !isBlockedByRules(item, blockRules));
    const blockChanged = items.length < input.upstreamItems.length;
    if (blockChanged && blockRules.length > 0) {
      for (const rule of blockRules) applied.add(rule.rule_id);
    }

    const activeRules = ruleset ? [...ruleset.rules].sort(byPriority) : [];

    // Stage 6: fallback.
    for (const rule of activeRules) {
      if (rule.type !== "fallback" || !matchQuery(rule.match, query)) continue;
      const payload = rule.payload as FallbackPayload;
      if (items.length >= payload.min_results) continue;
      let changed = false;
      const before = items.length;
      const fallbackIds = payload.fallback_item_ids ?? [];

      if (fallbackIds.length > 0) {
        const candidates: SearchItem[] = [];
        for (const id of fallbackIds) {
          if (items.some((item) => item.item_id === id)) continue;
          if (destroyedByGlobal.has(id) || exclude.has(id)) continue;
          const known = candidatePool.get(id);
          if (known && !isBlockedByRules(known, blockRules)) {
            candidates.push({ ...known });
          }
        }
        const unknownIds = fallbackIds.filter(
          (id) =>
            !candidatePool.has(id) &&
            !items.some((item) => item.item_id === id) &&
            !destroyedByGlobal.has(id) &&
            !exclude.has(id),
        );
        if (unknownIds.length > 0) {
          await fetchMissing(unknownIds, candidatePool, warnings);
          for (const id of unknownIds) {
            const fetched = candidatePool.get(id);
            if (fetched && !isGloballyBlocked(fetched, blocklist) && !isBlockedByRules(fetched, blockRules)) {
              candidates.push({ ...fetched });
            }
          }
        }
        if (candidates.length > 0) {
          items = [...items, ...candidates];
          changed = true;
        }
      }

      if (payload.strategy === "fallback_query" && items.length < payload.min_results && payload.fallback_query) {
        const recalled = await upstream(request, payload.fallback_query, [], topK);
        const extra = normalizeItems(recalled.items).filter(
          (item) =>
            !items.some((existing) => existing.item_id === item.item_id) &&
            !isGloballyBlocked(item, blocklist) &&
            !exclude.has(item.item_id) &&
            !isBlockedByRules(item, blockRules),
        );
        if (extra.length > 0) {
          items = [...items, ...extra];
          changed = true;
        }
      }

      if (changed && items.length > before) applied.add(rule.rule_id);
    }

    // Stage 7: boost & bury.
    const demoted = new Set<string>();
    for (const rule of activeRules) {
      if (rule.type !== "boost" || !matchQuery(rule.match, query)) continue;
      const payload = rule.payload as BoostPayload;
      let touched = false;
      items = items.map((item) => {
        if (!itemMatchesFields(item, payload)) return item;
        touched = true;
        const score =
          payload.mode === "multiply"
            ? item.score * (payload.multiplier ?? 1)
            : item.score + (payload.add ?? 0);
        return { ...item, score };
      });
      if (touched) applied.add(rule.rule_id);
    }
    for (const rule of activeRules) {
      if (rule.type !== "bury" || !matchQuery(rule.match, query)) continue;
      const payload = rule.payload as BuryPayload;
      let touched = false;
      for (const item of items) {
        if (!itemMatchesFields(item, payload)) continue;
        touched = true;
        if (payload.mode === "demote_to_bottom") {
          demoted.add(item.item_id);
        } else {
          item.score *= payload.multiplier ?? 1;
        }
      }
      if (touched) applied.add(rule.rule_id);
    }

    const ranked = [...items].sort((left, right) => right.score - left.score);
    if (demoted.size > 0) {
      const normal = ranked.filter((item) => !demoted.has(item.item_id));
      const bottom = ranked.filter((item) => demoted.has(item.item_id));
      items = [...normal, ...bottom];
    } else {
      items = ranked;
    }

    let finalItems = items.slice(0, topK);

    // Stage 8: pin absolute (1-based) positions.
    const pinRules = activeRules.filter(
      (rule) => rule.type === "pin" && matchQuery(rule.match, query),
    );
    const pins = pinRules.flatMap((rule) =>
      (rule.payload as PinPayload).pins.map((pin) => ({ ...pin, rule_id: rule.rule_id })),
    );
    if (pins.length > 0) {
      const missingIds = pins
        .map((pin) => pin.item_id)
        .filter(
          (id) =>
            !finalItems.some((item) => item.item_id === id) &&
            !candidatePool.has(id) &&
            !destroyedByGlobal.has(id),
        );
      if (missingIds.length > 0) {
        await fetchMissing([...new Set(missingIds)], candidatePool, warnings);
      }

      pins.sort(
        (left, right) =>
          left.position - right.position ||
          left.rule_id.localeCompare(right.rule_id) ||
          left.item_id.localeCompare(right.item_id),
      );

      for (const pin of pins) {
        const source = candidatePool.get(pin.item_id);
        if (!source || isGloballyBlocked(source, blocklist)) {          if (destroyedByGlobal.has(pin.item_id) || (source && isGloballyBlocked(source, blocklist))) {
            warnings.push(
              normalizeWarning(
                "GLOBAL_BLOCKLIST_OVERRIDES_PIN",
                "global blocklist wins over pin; item was not placed",
                { item_id: pin.item_id, rule_id: pin.rule_id },
              ),
            );
          } else {
            warnings.push(
              normalizeWarning("PIN_ITEM_NOT_FOUND", "pinned item metadata is unavailable", {
                item_id: pin.item_id,
                rule_id: pin.rule_id,
              }),
            );
          }
          continue;
        }

        const without = finalItems.filter((item) => item.item_id !== pin.item_id);
        const existing = finalItems.find((item) => item.item_id === pin.item_id);
        const itemToPlace = existing ?? source;
        let targetIndex = pin.position - 1;
        if (targetIndex > without.length) {
          warnings.push(
            normalizeWarning(
              "PIN_POSITION_CLAMPED",
              `pin position ${pin.position} exceeds result length; clamped to the end`,
              { item_id: pin.item_id, rule_id: pin.rule_id },
            ),
          );
          targetIndex = without.length;
        }
        without.splice(targetIndex, 0, itemToPlace);
        finalItems = without;
        applied.add(pin.rule_id);
      }
    }

    finalItems.forEach((item, index) => {
      item.rank = index + 1;
    });
    return finalItems;
  }

  async function search(request: RuntimeSearchRequest): Promise<SearchResponse> {
    if (!request || typeof request.query !== "string") {
      throw new SearchError("INVALID_REQUEST", "search request requires a string query");
    }
    const startedAt = now();
    const traceId = request.trace_id || generateTraceId(now());
    const normalizedQuery = normalizeQuery(request.query);
    const hash = queryHash(request.query);
    const warnings: SearchWarning[] = [];
    const applied = new Set<string>();
    const topK = Math.max(1, Number.isInteger(request.top_k) ? (request.top_k as number) : DEFAULT_TOP_K);

    const assignment = await assignmentFor(request, traceId, hash);

    let blocklist: CompiledBlocklist | null = null;
    if (rulepilot) {
      try {
        blocklist = await rulepilot.getBlocklist();
      } catch (error) {
        logger?.warn?.("runtime.blocklist_unavailable", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const blocklistVersion = blocklist?.blocklist_version ?? null;

    let policyBlocked = false;
    let ruleset: CompiledRuleset | null = null;
    let expandedQueries: string[] = [];
    let items: SearchItem[] = [];

    if (blocklist && isBlockedQuery(blocklist, normalizedQuery)) {
      policyBlocked = true;
    } else {
      ruleset = await resolveRuleset(request, assignment, warnings);
      const pre = preSearch(normalizedQuery, ruleset, applied);
      expandedQueries = pre.expanded;

      const upstreamResponse = await upstream(request, pre.query, pre.expanded, topK);
      const upstreamItems = normalizeItems(upstreamResponse.items);
      items = await postSearch({
        request,
        query: pre.query,
        ruleset,
        blocklist,
        upstreamItems,
        warnings,
        applied,
        topK,
      });
    }

    const tookMs = Math.max(0, now() - startedAt);
    const meta = {
      trace_id: traceId,
      query_hash: hash,
      experiment_id: assignment?.experiment_id ?? null,
      variant_key: assignment?.variant_key ?? null,
      ruleset_version: ruleset?.ruleset_version ?? null,
      blocklist_version: blocklistVersion,
      policy_blocked: policyBlocked,
      applied_rules_count: applied.size,
      warnings,
      expanded_queries: expandedQueries,
    };

    if (trafficlab) {
      const baseEvent = {
        experiment_id: meta.experiment_id,
        variant_key: meta.variant_key,
        unit_id: assignment?.unit_id ?? null,
        config_version: assignment?.config_version ?? null,
        ruleset_version: meta.ruleset_version,
        query_hash: hash,
        trace_id: traceId,
      };
      trafficlab.trackEvent({
        ...baseEvent,
        event: "exposure",
        result_count: items.length,
        took_ms: tookMs,
      });
      if (items.length === 0 && !policyBlocked) {
        trafficlab.trackEvent({
          ...baseEvent,
          event: "zero_result",
          result_count: 0,
          took_ms: tookMs,
          policy_blocked: false,
        });
      }
    }

    if (caseloop && items.length === 0 && !policyBlocked) {
      caseloop.report({
        query: request.query,
        query_hash: hash,
        trace_id: traceId,
        experiment_id: meta.experiment_id,
        variant_key: meta.variant_key,
        ruleset_version: meta.ruleset_version,
      });
    }

    return {
      total: items.length,
      took_ms: tookMs,
      items,
      meta,
    };
  }

  function close(): void {
    trafficlab?.stop();
    rulepilot?.stop();
    caseloop?.stop();
  }

  return { search, close, trafficlab, rulepilot, caseloop };
}

export type { UserContext };
