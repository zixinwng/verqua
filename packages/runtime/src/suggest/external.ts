import type { FetchLike } from "../types.js";
import type {
  SuggestItem,
  SuggestPreset,
  SuggestRequest,
  SuggestTransformConfig,
} from "./types.js";

export interface ExternalSuggestCallInput {
  endpointUrl: string;
  preset: SuggestPreset;
  authHeader?: string | null;
  transformConfig?: SuggestTransformConfig;
  timeoutMs: number;
  request: SuggestRequest;
  limit: number;
  fetchImpl?: FetchLike;
}

export interface ExternalSuggestCallResult {
  items: SuggestItem[];
  failed: boolean;
  error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function getByDotPath(root: unknown, path: string): unknown {
  if (!path) return root;
  let current: unknown = root;
  for (const segment of path.split(".")) {
    if (Array.isArray(current) && /^\d+$/u.test(segment)) {
      current = current[Number(segment)];
    } else if (isRecord(current)) {
      current = current[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

function resolveSuggestUrl(baseUrl: string, preset: SuggestPreset): string {
  const trimmed = baseUrl.trim().replace(/\/+$/u, "");
  if (preset === "verqua_v1") {
    return trimmed.endsWith("/suggest") ? trimmed : `${trimmed}/v1/suggest`;
  }
  return trimmed;
}

function buildRequestBody(
  preset: SuggestPreset,
  request: SuggestRequest,
  limit: number,
  transform: SuggestTransformConfig,
): Record<string, unknown> {
  if (preset === "es_completion") {
    const esField = transform.es_field?.trim() || "suggest";
    return {
      size: 0,
      suggest: {
        verqua_suggest: {
          prefix: request.prefix,
          completion: {
            field: esField,
            size: limit,
            skip_duplicates: true,
          },
        },
      },
    };
  }
  if (preset === "custom_json_mapping") {
    const prefixKey = transform.request_prefix_field?.trim() || "prefix";
    const limitKey = transform.request_limit_field?.trim() || "limit";
    return {
      [prefixKey]: request.prefix,
      [limitKey]: limit,
      ...(request.locale ? { locale: request.locale } : {}),
    };
  }
  return {
    prefix: request.prefix,
    limit,
    ...(request.locale ? { locale: request.locale } : {}),
    ...(request.user_context ? { user_context: request.user_context } : {}),
  };
}

function parseExternalItems(
  payload: unknown,
  preset: SuggestPreset,
  transform: SuggestTransformConfig,
  limit: number,
): SuggestItem[] | null {
  if (preset === "es_completion") {
    const options = getByDotPath(payload, "suggest.verqua_suggest.0.options");
    if (!Array.isArray(options)) return null;
    const out: SuggestItem[] = [];
    for (const entry of options) {
      if (!isRecord(entry) || typeof entry.text !== "string") continue;
      const text = entry.text.trim();
      if (!text) continue;
      const rawScore = typeof entry._score === "number" ? entry._score : typeof entry.score === "number" ? entry.score : 0;
      out.push({ text, score: rawScore, source: "external" });
      if (out.length >= limit) break;
    }
    return out;
  }

  const itemsPath =
    preset === "custom_json_mapping"
      ? transform.items_path?.trim() || "items"
      : "items";
  const textField =
    preset === "custom_json_mapping"
      ? transform.text_field?.trim() || "text"
      : "text";
  const scoreField =
    preset === "custom_json_mapping"
      ? transform.score_field?.trim() || "score"
      : "score";
  const tagField =
    preset === "custom_json_mapping"
      ? transform.tag_field?.trim() || "tag"
      : "tag";

  const rawItems = getByDotPath(payload, itemsPath);
  if (!Array.isArray(rawItems)) return null;

  const out: SuggestItem[] = [];
  for (const entry of rawItems) {
    if (!isRecord(entry)) continue;
    const rawText = getByDotPath(entry, textField);
    if (typeof rawText !== "string") continue;
    const text = rawText.trim();
    if (!text) continue;
    const rawScore = getByDotPath(entry, scoreField);
    const score = typeof rawScore === "number" && Number.isFinite(rawScore) ? rawScore : 0;
    const rawSource = entry.source;
    const source =
      typeof rawSource === "string" && rawSource.trim().length > 0
        ? rawSource.trim()
        : "external";
    const rawTag = getByDotPath(entry, tagField);
    const tag =
      typeof rawTag === "string" && rawTag.trim().length > 0
        ? rawTag.trim()
        : undefined;
    const metadata = isRecord(entry.metadata) ? entry.metadata : undefined;
    out.push({
      text,
      score,
      source,
      ...(tag ? { tag } : {}),
      ...(metadata ? { metadata } : {}),
    });
    if (out.length >= limit) break;
  }
  return out;
}

export async function callExternalSuggest(
  input: ExternalSuggestCallInput,
): Promise<ExternalSuggestCallResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const timeoutMs = Math.min(500, Math.max(10, Math.round(input.timeoutMs || 40)));
  const url = resolveSuggestUrl(input.endpointUrl, input.preset);
  const transform = input.transformConfig ?? {};
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json",
  };
  if (input.authHeader && input.authHeader.trim().length > 0) {
    headers.authorization = input.authHeader.trim();
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  (timer as unknown as { unref?: () => void }).unref?.();

  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers,
      body: JSON.stringify(buildRequestBody(input.preset, input.request, input.limit, transform)),
      signal: controller.signal,
    });
    if (!response.ok) {
      return {
        items: [],
        failed: true,
        error: `external suggest HTTP ${response.status}`,
      };
    }
    const payload: unknown = await response.json();
    const parsed = parseExternalItems(payload, input.preset, transform, input.limit);
    if (parsed === null) {
      return {
        items: [],
        failed: true,
        error: "external suggest returned invalid payload",
      };
    }
    return { items: parsed, failed: false };
  } catch (error) {
    return {
      items: [],
      failed: true,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timer);
  }
}
