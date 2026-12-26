import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type {
  CompiledBlocklist,
  CompiledRuleset,
  SearchAdapter,
  SearchAdapterItem,
  SearchRequest,
} from "../src/index.js";

export interface VectorFile<T> {
  vector_version: number;
  contract_version: string;
  cases: T[];
}

export function loadVector<T>(name: string): VectorFile<T> {
  const path = fileURLToPath(new URL(`../../../contracts/vectors/${name}`, import.meta.url));
  return JSON.parse(readFileSync(path, "utf8")) as VectorFile<T>;
}

export interface FixtureAdapterOptions {
  candidates: SearchAdapterItem[];
  byId?: Record<string, SearchAdapterItem>;
  supportsFetchByIds?: boolean;
  resultsByQuery?: Record<string, SearchAdapterItem[]>;
  failWith?: Error;
}

export interface FixtureAdapter extends SearchAdapter {
  readonly searchCalls: SearchRequest[];
  readonly fetchCalls: string[][];
}

export function createFixtureAdapter(options: FixtureAdapterOptions): FixtureAdapter {
  const searchCalls: SearchRequest[] = [];
  const fetchCalls: string[][] = [];

  const adapter: FixtureAdapter = {
    searchCalls,
    fetchCalls,
    capabilities: { synonym_expansion: true },
    async search(request: SearchRequest) {
      searchCalls.push(request);
      if (options.failWith) throw options.failWith;
      const items = options.resultsByQuery?.[request.query] ?? options.candidates;
      return {
        total: items.length,
        took_ms: 1,
        items: items.map((item, index) => ({ ...item, rank: item.rank ?? index + 1 })),
      };
    },
    async healthCheck() {
      return { healthy: true };
    },
  };

  if (options.supportsFetchByIds !== false) {
    adapter.fetchByIds = async (ids: string[]) => {
      fetchCalls.push([...ids]);
      return ids
        .map((id) => options.byId?.[id])
        .filter((item): item is SearchAdapterItem => Boolean(item));
    };
  }

  return adapter;
}

export function fixtureItem(
  partial: Partial<SearchAdapterItem> & { item_id: string },
): SearchAdapterItem {
  return {
    title: partial.item_id,
    score: 1,
    category: null,
    brand: null,
    shop_id: null,
    price: null,
    image_url: null,
    attributes: {},
    raw: {},
    ...partial,
  };
}

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: {
      "content-type": "application/json",
      ...(init.headers as Record<string, string> | undefined),
    },
  });
}

export function compiledRulesetOf(
  rules: CompiledRuleset["rules"],
  version = "rp-main-v1",
): CompiledRuleset {
  return {
    schema_version: "2.0",
    ruleset_id: "rs_main",
    ruleset_slug: "main",
    ruleset_version: version,
    status: "active",
    compiled_at: "2026-12-13T06:00:00Z",
    rules,
  };
}

export function ruleOf(
  partial: Partial<CompiledRuleset["rules"][number]> & {
    rule_id: string;
    type: CompiledRuleset["rules"][number]["type"];
  },
): CompiledRuleset["rules"][number] {
  return {
    match: { mode: "any" },
    priority: 100,
    starts_at: null,
    expires_at: null,
    payload: {},
    ...partial,
  } as CompiledRuleset["rules"][number];
}

export function compiledBlocklistOf(  partial: Partial<CompiledBlocklist> = {},
  version = "gb-v1",
): CompiledBlocklist {
  return {
    schema_version: "2.0",
    blocklist_version: version,
    compiled_at: "2026-12-13T06:00:00Z",
    blocked_queries: [],
    blocked_items: [],
    blocked_categories: [],
    blocked_shops: [],
    ...partial,
  };
}

export interface MockRulePilotOptions {
  ruleset: CompiledRuleset;
  blocklist: CompiledBlocklist;
  rulesetFault?: "unreachable" | "invalid" | "500";
  pipelines?: unknown[];
}

export interface MockRulePilotState {
  fault: "none" | "unreachable" | "invalid" | "500";
  rulesetRequests: string[];
  blocklistRequests: number;
}

export interface MockRulePilot {
  fetch: typeof fetch;
  state: MockRulePilotState;
}

/**
 * Serves the three RulePilot Delivery endpoints used by the runtime. Tests can
 * flip `state.fault` after a warm-up.
 */
export function createMockRulePilot(options: MockRulePilotOptions): MockRulePilot {
  const state: MockRulePilotState = {
    fault: "none",
    rulesetRequests: [],
    blocklistRequests: 0,
  };

  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (state.fault === "unreachable") throw new TypeError("fetch failed");
    if (state.fault === "500") return new Response("upstream error", { status: 500 });
    if (state.fault === "invalid") return new Response("{not json", { status: 200 });

    if (url.includes("/v1/delivery/blocklist/active")) {
      state.blocklistRequests += 1;
      return jsonResponse(options.blocklist);
    }
    if (url.includes("/v1/delivery/pipelines/active")) {
      return jsonResponse({ profiles: options.pipelines ?? [] });
    }
    if (url.includes("/v1/delivery/qu/active")) {
      return jsonResponse({ config: null });
    }
    if (url.includes("/v1/delivery/rulesets/active")) {
      return jsonResponse(options.ruleset);
    }
    state.rulesetRequests.push(url);
    return jsonResponse(options.ruleset);
  }) as typeof fetch;

  return { fetch: mockFetch, state };
}
