import {
  queryHash as hashQuery,
  type MetricGranularity,
  type MetricsReader,
} from "@verqua/shared";
import { TelemetryError } from "./errors.js";
import { createEmbeddedMetricsReader } from "./metrics.js";
import { isRecord, type TelemetryRuntime } from "./model.js";

export interface TelemetryMetricsProvider {
  readonly kind: string;
  readonly reader: MetricsReader;
}

export interface TelemetryPullRow {
  query_hash: string;
  query: string | null;
  bucket_start: string;
  pv: number;
  zero_result_count: number;
  clicks: number;
  conversions: number;
}

export interface TelemetryPullContext {
  sourceId: string;
  config: Record<string, unknown>;
  secrets: Record<string, unknown> | null;
  from: string;
  to: string;
  granularity: MetricGranularity;
  fetchImpl: typeof fetch;
}

export interface TelemetryPullResult {
  rows: TelemetryPullRow[];
  watermark: string | null;
}

export interface TelemetryPullProvider {
  readonly kind: string;
  validateConfig(config: Record<string, unknown>): void;
  pull(context: TelemetryPullContext): Promise<TelemetryPullResult>;
}

export class TelemetryProviderRegistry {
  private readonly pullProviders = new Map<string, TelemetryPullProvider>();
  private readonly metricsProviders = new Map<string, TelemetryMetricsProvider>();

  registerPullProvider(provider: TelemetryPullProvider): void {
    if (!provider.kind) throw new Error("provider kind is required");
    this.pullProviders.set(provider.kind, provider);
  }

  registerMetricsProvider(provider: TelemetryMetricsProvider): void {
    if (!provider.kind) throw new Error("provider kind is required");
    this.metricsProviders.set(provider.kind, provider);
  }

  getPullProvider(kind: string): TelemetryPullProvider {
    const provider = this.pullProviders.get(kind);
    if (!provider) {
      throw new TelemetryError(
        422,
        "unsupported_telemetry_driver",
        `Unsupported telemetry driver: ${kind}`,
        { kind, supported: [...this.pullProviders.keys()] },
      );
    }
    return provider;
  }

  hasPullProvider(kind: string): boolean {
    return this.pullProviders.has(kind);
  }

  supportedPullKinds(): string[] {
    return [...this.pullProviders.keys()].sort();
  }

  metricsProvider(kind = "embedded"): TelemetryMetricsProvider {
    const provider = this.metricsProviders.get(kind);
    if (!provider) {
      throw new TelemetryError(
        422,
        "unsupported_telemetry_driver",
        `Unsupported telemetry metrics provider: ${kind}`,
      );
    }
    return provider;
  }
}

export function createEmbeddedMetricsProvider(
  runtime: TelemetryRuntime,
): TelemetryMetricsProvider {
  return {
    kind: "embedded",
    reader: createEmbeddedMetricsReader(runtime),
  };
}

const HTTP_PULL_DEFAULTS = {
  method: "GET",
  timeoutMs: 10_000,
  maxResponseBytes: 2_000_000,
  maxRows: 100_000,
} as const;

function getPath(value: unknown, path: string): unknown {
  if (!path) return value;
  let current: unknown = value;
  for (const segment of path.split(".")) {
    if (!isRecord(current)) return undefined;
    current = current[segment];
  }
  return current;
}

function substituteString(
  value: string,
  vars: { from: string; to: string; granularity: string; sourceId: string },
): string {
  return value
    .replace(/\{\{\s*from\s*\}\}/gu, vars.from)
    .replace(/\{\{\s*to\s*\}\}/gu, vars.to)
    .replace(/\{\{\s*granularity\s*\}\}/gu, vars.granularity)
    .replace(/\{\{\s*source_id\s*\}\}/gu, vars.sourceId);
}

function substituteDeep(
  value: unknown,
  vars: { from: string; to: string; granularity: string; sourceId: string },
): unknown {
  if (typeof value === "string") return substituteString(value, vars);
  if (Array.isArray(value)) return value.map((entry) => substituteDeep(entry, vars));
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = substituteDeep(entry, vars);
    }
    return out;
  }
  return value;
}

function stringRecord(
  value: unknown,
  field: string,
): Record<string, string> | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value)) {
    throw new TelemetryError(
      422,
      "invalid_telemetry_source_config",
      `${field} must be an object of strings`,
    );
  }
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "string") {
      throw new TelemetryError(
        422,
        "invalid_telemetry_source_config",
        `${field}.${key} must be a string`,
      );
    }
    out[key] = entry;
  }
  return out;
}

function parseConfig(config: Record<string, unknown>): {
  url: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  query: Record<string, string>;
  body: Record<string, unknown> | undefined;
  itemsPath: string;
  mapping: Record<string, string>;
  timeoutMs: number;
} {
  if (!isRecord(config)) {
    throw new TelemetryError(
      422,
      "invalid_telemetry_source_config",
      "config must be an object",
    );
  }
  if (typeof config.url !== "string" || !config.url.trim()) {
    throw new TelemetryError(
      422,
      "invalid_telemetry_source_config",
      "config.url is required",
    );
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(config.url);
  } catch {
    throw new TelemetryError(
      422,
      "invalid_telemetry_source_config",
      "config.url must be a valid URL",
    );
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new TelemetryError(
      422,
      "invalid_telemetry_source_config",
      "config.url must use http or https",
    );
  }
  const methodRaw = config.method === undefined ? HTTP_PULL_DEFAULTS.method : config.method;
  if (methodRaw !== "GET" && methodRaw !== "POST") {
    throw new TelemetryError(
      422,
      "invalid_telemetry_source_config",
      "config.method must be GET or POST",
    );
  }
  if (config.body !== undefined && config.body !== null && !isRecord(config.body)) {
    throw new TelemetryError(
      422,
      "invalid_telemetry_source_config",
      "config.body must be an object",
    );
  }
  const timeoutRaw =
    config.timeout_ms === undefined ? HTTP_PULL_DEFAULTS.timeoutMs : config.timeout_ms;
  if (
    typeof timeoutRaw !== "number" ||
    !Number.isInteger(timeoutRaw) ||
    timeoutRaw < 100 ||
    timeoutRaw > 60_000
  ) {
    throw new TelemetryError(
      422,
      "invalid_telemetry_source_config",
      "config.timeout_ms must be an integer between 100 and 60000",
    );
  }
  const response =
    config.response === undefined || config.response === null
      ? {}
      : config.response;
  if (!isRecord(response)) {
    throw new TelemetryError(
      422,
      "invalid_telemetry_source_config",
      "config.response must be an object",
    );
  }
  if (
    response.items_path !== undefined &&
    response.items_path !== null &&
    typeof response.items_path !== "string"
  ) {
    throw new TelemetryError(
      422,
      "invalid_telemetry_source_config",
      "config.response.items_path must be a string",
    );
  }
  const mappingRaw =
    response.mapping === undefined || response.mapping === null
      ? {}
      : response.mapping;
  if (!isRecord(mappingRaw)) {
    throw new TelemetryError(
      422,
      "invalid_telemetry_source_config",
      "config.response.mapping must be an object",
    );
  }
  const mapping: Record<string, string> = {};
  for (const [key, value] of Object.entries(mappingRaw)) {
    if (typeof value !== "string" || !value.trim()) {
      throw new TelemetryError(
        422,
        "invalid_telemetry_source_config",
        `config.response.mapping.${key} must be a non-empty string`,
      );
    }
    mapping[key] = value.trim();
  }
  return {
    url: config.url.trim(),
    method: methodRaw,
    headers: stringRecord(config.headers, "config.headers") ?? {},
    query: stringRecord(config.query, "config.query") ?? {},
    body: (config.body as Record<string, unknown> | undefined) ?? undefined,
    itemsPath: typeof response.items_path === "string" ? response.items_path : "",
    mapping,
    timeoutMs: timeoutRaw,
  };
}

function normalizeBucketStart(
  raw: string,
  granularity: MetricGranularity,
): string {
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) {
    throw new TelemetryError(
      502,
      "pull_invalid_payload",
      `bucket_start is not a valid timestamp: ${raw}`,
    );
  }
  const iso = new Date(ms).toISOString();
  return granularity === "day"
    ? `${iso.slice(0, 10)}T00:00:00.000Z`
    : `${iso.slice(0, 13)}:00:00.000Z`;
}

function counterField(
  item: Record<string, unknown>,
  field: string,
  fallback: string,
): number {
  const raw = getPath(item, field) ?? item[fallback];
  if (raw === undefined || raw === null) return 0;
  const value = typeof raw === "string" ? Number(raw) : raw;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new TelemetryError(
      502,
      "pull_invalid_payload",
      `${fallback} must be a non-negative number`,
    );
  }
  return Math.round(value);
}

export function createHttpPullProvider(): TelemetryPullProvider {
  return {
    kind: "http_pull",
    validateConfig(config) {
      parseConfig(config);
    },
    async pull(context) {
      const parsed = parseConfig(context.config);
      if (context.secrets !== null && !isRecord(context.secrets)) {
        throw new TelemetryError(500, "source_secrets_invalid", "Invalid pull secrets");
      }
      const secretHeaders = stringRecord(
        context.secrets?.headers,
        "secrets.headers",
      ) ?? {};
      const vars = {
        from: context.from,
        to: context.to,
        granularity: context.granularity,
        sourceId: context.sourceId,
      };
      let url = substituteString(parsed.url, vars);
      const queryParams = new URLSearchParams();
      for (const [key, value] of Object.entries(parsed.query)) {
        queryParams.set(key, substituteString(value, vars));
      }
      if ([...queryParams.keys()].length > 0) {
        const separator = url.includes("?") ? "&" : "?";
        url = `${url}${separator}${queryParams.toString()}`;
      }
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(parsed.headers)) {
        headers[key] = substituteString(value, vars);
      }
      for (const [key, value] of Object.entries(secretHeaders)) {
        headers[key] = substituteString(value, vars);
      }
      let body: string | undefined;
      if (parsed.method === "POST") {
        const substituted = substituteDeep(parsed.body ?? {}, vars);
        body = JSON.stringify(substituted);
        if (!Object.keys(headers).some((key) => key.toLowerCase() === "content-type")) {
          headers["content-type"] = "application/json";
        }
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), parsed.timeoutMs);
      let response: Response;
      let text: string;
      try {
        response = await context.fetchImpl(url, {
          method: parsed.method,
          headers,
          ...(body === undefined ? {} : { body }),
          signal: controller.signal,
        });
        text = await response.text();
      } catch (error) {
        throw new TelemetryError(
          502,
          "pull_request_failed",
          `Pull request failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) {
        throw new TelemetryError(
          502,
          "pull_request_failed",
          `Pull endpoint returned HTTP ${response.status}`,
        );
      }
      if (text.length > HTTP_PULL_DEFAULTS.maxResponseBytes) {
        throw new TelemetryError(502, "pull_invalid_payload", "Pull response too large");
      }
      let payload: unknown;
      try {
        payload = JSON.parse(text);
      } catch {
        throw new TelemetryError(502, "pull_invalid_payload", "Pull response is not valid JSON");
      }
      const itemsRaw = parsed.itemsPath
        ? getPath(payload, parsed.itemsPath)
        : Array.isArray(payload)
          ? payload
          : isRecord(payload) && Array.isArray(payload.items)
            ? payload.items
            : undefined;
      if (!Array.isArray(itemsRaw)) {
        throw new TelemetryError(
          502,
          "pull_invalid_payload",
          "Pull response does not contain an items array",
        );
      }
      if (itemsRaw.length > HTTP_PULL_DEFAULTS.maxRows) {
        throw new TelemetryError(502, "pull_invalid_payload", "Pull response has too many rows");
      }
      const mapping = parsed.mapping;
      const merged = new Map<string, TelemetryPullRow>();
      let index = 0;
      for (const rawItem of itemsRaw) {
        if (!isRecord(rawItem)) {
          throw new TelemetryError(
            502,
            "pull_invalid_payload",
            `Pull row ${index} must be an object`,
          );
        }
        const queryRaw = getPath(rawItem, mapping.query ?? "query");
        const query =
          typeof queryRaw === "string" && queryRaw.trim() ? queryRaw.trim() : null;
        const hashRaw = getPath(rawItem, mapping.query_hash ?? "query_hash");
        let queryHashValue: string;
        if (query) {
          queryHashValue = hashQuery(query);
        } else if (typeof hashRaw === "string" && /^[a-f0-9]{64}$/u.test(hashRaw)) {
          queryHashValue = hashRaw;
        } else {
          throw new TelemetryError(
            502,
            "pull_invalid_payload",
            `Pull row ${index} requires query or a valid query_hash`,
          );
        }
        const bucketRaw = getPath(rawItem, mapping.bucket_start ?? "bucket_start");
        if (typeof bucketRaw !== "string") {
          throw new TelemetryError(
            502,
            "pull_invalid_payload",
            `Pull row ${index} requires bucket_start`,
          );
        }
        const bucketStart = normalizeBucketStart(bucketRaw, context.granularity);
        if (bucketStart < context.from || bucketStart >= context.to) {
          throw new TelemetryError(
            502,
            "pull_invalid_payload",
            `Pull row ${index} bucket_start is outside the requested window`,
          );
        }
        const row: TelemetryPullRow = {
          query_hash: queryHashValue,
          query,
          bucket_start: bucketStart,
          pv: counterField(rawItem, mapping.pv ?? "pv", "pv"),
          zero_result_count: counterField(
            rawItem,
            mapping.zero_result_count ?? "zero_result_count",
            "zero_result_count",
          ),
          clicks: counterField(rawItem, mapping.clicks ?? "clicks", "clicks"),
          conversions: counterField(
            rawItem,
            mapping.conversions ?? "conversions",
            "conversions",
          ),
        };
        const key = `${row.query_hash}|${row.bucket_start}`;
        const existing = merged.get(key);
        if (existing) {
          existing.pv += row.pv;
          existing.zero_result_count += row.zero_result_count;
          existing.clicks += row.clicks;
          existing.conversions += row.conversions;
          existing.query = existing.query ?? row.query;
        } else {
          merged.set(key, row);
        }
        index += 1;
      }
      return { rows: [...merged.values()], watermark: context.to };
    },
  };
}

export function createDefaultTelemetryRegistry(
  runtime: TelemetryRuntime,
): TelemetryProviderRegistry {
  const registry = new TelemetryProviderRegistry();
  registry.registerMetricsProvider(createEmbeddedMetricsProvider(runtime));
  registry.registerPullProvider(createHttpPullProvider());
  return registry;
}
