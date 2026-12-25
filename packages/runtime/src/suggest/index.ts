import type { CompiledBlocklist, FetchLike } from "../types.js";
import { isSuggestTermBlocked, matchBuiltinSuggest } from "./engine.js";
import { callExternalSuggest } from "./external.js";
import type {
  DeliveredSuggestConfig,
  SuggestItem,
  SuggestProviderMode,
  SuggestRequest,
  SuggestResponse,
} from "./types.js";

export * from "./types.js";
export { buildPinyinKeys, isAsciiPinyinPrefix } from "./pinyin.js";
export { isSuggestTermBlocked, matchBuiltinSuggest, roundSuggestScore } from "./engine.js";
export {
  callExternalSuggest,
  type ExternalSuggestCallInput,
  type ExternalSuggestCallResult,
} from "./external.js";

export const DEFAULT_SUGGEST_LIMIT = 8;
export const MAX_SUGGEST_LIMIT = 20;

export interface ExecuteSuggestOptions {
  fetch?: FetchLike;
  now?: () => number;
}

function clampLimit(raw: number | undefined): number {
  if (raw === undefined) return DEFAULT_SUGGEST_LIMIT;
  if (!Number.isFinite(raw)) return DEFAULT_SUGGEST_LIMIT;
  return Math.min(MAX_SUGGEST_LIMIT, Math.max(1, Math.floor(raw)));
}

function filterBlocked(
  items: SuggestItem[],
  blocklist: CompiledBlocklist | null | undefined,
): SuggestItem[] {
  if (!blocklist) return items;
  return items.filter((item) => !isSuggestTermBlocked(item.text, blocklist));
}

function dedupeMerge(
  primary: SuggestItem[],
  secondary: SuggestItem[],
  limit: number,
): SuggestItem[] {
  const out: SuggestItem[] = [];
  const seen = new Set<string>();
  for (const list of [primary, secondary]) {
    for (const item of list) {
      const key = item.text.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(item);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

export async function executeSuggest(
  config: DeliveredSuggestConfig | null | undefined,
  request: SuggestRequest,
  blocklist: CompiledBlocklist | null | undefined,
  options: ExecuteSuggestOptions = {},
): Promise<SuggestResponse> {
  const now = options.now ?? (() => Date.now());
  const startedAt = now();
  const tookMs = (): number => Math.max(0, Math.round((now() - startedAt) * 100) / 100);

  if (!config || !config.enabled) {
    return {
      items: [],
      meta: {
        provider_mode: "disabled",
        took_ms: tookMs(),
        fail_open: false,
      },
    };
  }

  const mode: SuggestProviderMode = config.mode;
  const trimmedPrefix = request.prefix.trim();
  if (!trimmedPrefix) {
    return {
      items: [],
      meta: {
        provider_mode: mode,
        took_ms: tookMs(),
        fail_open: false,
      },
    };
  }

  const limit = clampLimit(request.limit);

  if (mode === "builtin") {
    const items = matchBuiltinSuggest(
      config.snapshot,
      trimmedPrefix,
      limit,
      blocklist,
      config.weights,
    );
    return {
      items,
      meta: {
        provider_mode: "builtin",
        took_ms: tookMs(),
        fail_open: false,
      },
    };
  }

  let externalItems: SuggestItem[] = [];
  let externalFailed = false;
  if (config.external_endpoint_url && config.external_endpoint_url.trim().length > 0) {
    const result = await callExternalSuggest({
      endpointUrl: config.external_endpoint_url,
      preset: config.provider_preset,
      authHeader: config.auth_header,
      transformConfig: config.transform_config,
      timeoutMs: config.timeout_ms,
      request: { ...request, prefix: trimmedPrefix },
      limit,
      ...(options.fetch ? { fetchImpl: options.fetch } : {}),
    });
    externalFailed = result.failed;
    externalItems = filterBlocked(result.items, blocklist);
  } else {
    externalFailed = true;
  }

  if (mode === "external") {
    return {
      items: externalItems.slice(0, limit),
      meta: {
        provider_mode: "external",
        took_ms: tookMs(),
        fail_open: externalFailed,
      },
    };
  }

  // hybrid: external first, deduplicate and fill/fallback from built-in engine
  const builtinItems =
    externalFailed || externalItems.length < limit
      ? matchBuiltinSuggest(
          config.snapshot,
          trimmedPrefix,
          limit,
          blocklist,
          config.weights,
        )
      : [];

  return {
    items: dedupeMerge(externalItems, builtinItems, limit),
    meta: {
      provider_mode: "hybrid",
      took_ms: tookMs(),
      fail_open: externalFailed,
    },
  };
}
