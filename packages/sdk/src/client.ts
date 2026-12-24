import {
  queryHash,
  type SearchRequest,
  type SearchResponse,
} from "@verqua/runtime";
import { VerquaSdkError } from "./errors.js";
import {
  resolveLocalAssignment,
  type LocalAssignment,
  type LocalAssignmentConfig,
  type LocalAssignmentContext,
} from "./local.js";

export const SDK_VERSION = "0.1.0";
export const DEFAULT_TIMEOUT_MS = 10_000;

export interface VerquaClientOptions {
  /** Base URL of the Verqua API host, e.g. `https://api.verqua.example.com`. */
  baseUrl: string;
  /** Bearer session/API token. Optional for public search calls. */
  token?: string;
  /** API prefix for module routes. Defaults to `/v1`. */
  apiPrefix?: string;
  /** Override the search gateway base URL. Defaults to `baseUrl`. */
  searchBaseUrl?: string;
  /** Override the search route path. Defaults to `/v1/search`. */
  searchPath?: string;
  /** Request timeout in milliseconds. Defaults to 10_000. */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  fetch?: typeof fetch;
  headers?: Record<string, string>;
  now?: () => Date;
}

export interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export interface TelemetryBaseInput {
  experimentId: string;
  /** Explicit variant key, or omit to rely on server/local attribution. */
  variantKey?: string;
  unitId: string;
  configVersion?: number;
  rulesetVersion?: string;
  query?: string;
  queryHash?: string;
  traceId?: string;
  context?: Record<string, unknown>;
}

export interface TrackEventInput extends TelemetryBaseInput {
  event: "exposure" | "zero_result" | "click" | "conversion" | "error";
  props?: Record<string, unknown>;
}

export interface ExposureInput extends TelemetryBaseInput {
  props?: Record<string, unknown>;
}

export interface ZeroResultInput extends TelemetryBaseInput {
  resultCount: number;
  policyBlocked?: boolean;
  props?: Record<string, unknown>;
}

export interface ClickInput extends TelemetryBaseInput {
  rank: number;
  itemId: string;
  props?: Record<string, unknown>;
}

export interface ConversionInput extends TelemetryBaseInput {
  rank?: number;
  itemId?: string;
  value?: number;
  props?: Record<string, unknown>;
}

export interface TrackResult {
  accepted: number;
  invalid: number;
  duplicates?: number;
  invalid_samples: unknown[];
  alerts?: unknown[];
  [key: string]: unknown;
}

export interface VerquaSearchRequest extends SearchRequest {
  trace_id?: string;
  override_ruleset_version?: string;
}

export type VerquaSearchResponse = SearchResponse;

interface WireTelemetryEvent {
  experiment_id: string;
  event_name: string;
  unit_id: string;
  variant_key?: string;
  config_version?: number;
  ruleset_version?: string;
  query_hash?: string;
  trace_id?: string;
  props?: Record<string, unknown>;
  context?: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function invalid(message: string): VerquaSdkError {
  return new VerquaSdkError("invalid_request", message);
}

export function normalizeApiPrefix(raw?: string): string {
  const trimmed = (raw ?? "/v1").trim();
  if (trimmed === "" || trimmed === "/") return "/v1";
  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withLeading.replace(/\/+$/u, "");
}

function normalizeBaseUrl(value: string): string {
  if (!isNonEmptyString(value)) {
    throw invalid("baseUrl must be a non-empty string");
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch (cause) {
    throw new VerquaSdkError("invalid_request", `baseUrl is not a valid URL: ${value}`, {
      cause,
    });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw invalid("baseUrl must use http or https");
  }
  return value.replace(/\/+$/u, "");
}

function errorCodeFor(status: number, serverCode?: string): VerquaSdkError["code"] {
  if (status === 401) return "unauthorized";
  if (status === 403) {
    return serverCode === "module_disabled" ? "module_disabled" : "forbidden";
  }
  if (status === 404) return "not_found";
  if (status === 400 || status === 409 || status === 413 || status === 422) {
    return "invalid_request";
  }
  if (status >= 500) return "server_error";
  return "http_error";
}

function extractError(body: unknown): {
  message?: string;
  serverCode?: string;
  details?: unknown;
} {
  if (!isRecord(body)) return {};
  const raw = body.error;
  if (isRecord(raw)) {
    return {
      ...(typeof raw.code === "string" ? { serverCode: raw.code } : {}),
      ...(typeof raw.message === "string" ? { message: raw.message } : {}),
      ...(raw.details !== undefined ? { details: raw.details } : {}),
    };
  }
  if (typeof raw === "string") {
    const message =
      typeof body.message === "string"
        ? body.message
        : typeof body.detail === "string"
          ? body.detail
          : raw;
    return {
      serverCode: raw,
      message,
      ...(body.details !== undefined ? { details: body.details } : {}),
    };
  }
  return {};
}

export class VerquaClient {
  readonly baseUrl: string;
  readonly apiPrefix: string;
  readonly searchBaseUrl: string;
  readonly searchPath: string;
  readonly timeoutMs: number;
  private readonly token?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly headers: Record<string, string>;
  readonly now: () => Date;

  constructor(options: VerquaClientOptions) {
    if (!isRecord(options)) throw invalid("options must be an object");
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.apiPrefix = normalizeApiPrefix(options.apiPrefix);
    this.searchBaseUrl = normalizeBaseUrl(options.searchBaseUrl ?? this.baseUrl);
    this.searchPath = options.searchPath ?? "/v1/search";
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) {
      throw invalid("timeoutMs must be a positive number");
    }
    const fetchImpl = options.fetchImpl ?? options.fetch ?? globalThis.fetch;
    if (typeof fetchImpl !== "function") {
      throw invalid("no fetch implementation is available");
    }
    this.fetchImpl = fetchImpl;
    if (options.token !== undefined) {
      if (typeof options.token !== "string") throw invalid("token must be a string");
      this.token = options.token;
    }
    this.headers = { ...(options.headers ?? {}) };
    this.now = options.now ?? (() => new Date());
  }

  private buildHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      accept: "application/json",
      "content-type": "application/json",
      "x-verqua-sdk-version": SDK_VERSION,
      ...this.headers,
      ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
      ...(extra ?? {}),
    };
  }

  private async send(
    url: string,
    method: string,
    body: unknown,
    headers: Record<string, string>,
    timeoutMs: number,
  ): Promise<{ status: number; ok: boolean; data: unknown; empty: boolean }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(url, {
          method,
          headers,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: controller.signal,
        });
      } catch (cause) {
        if (controller.signal.aborted) {
          throw new VerquaSdkError("timeout", `request timed out after ${timeoutMs}ms`, {
            cause,
          });
        }
        throw new VerquaSdkError(
          "network_error",
          `request failed: ${cause instanceof Error ? cause.message : String(cause)}`,
          { cause },
        );
      }

      let text: string;
      try {
        text = await response.text();
      } catch (cause) {
        if (controller.signal.aborted) {
          throw new VerquaSdkError("timeout", `response timed out after ${timeoutMs}ms`, {
            cause,
          });
        }
        throw new VerquaSdkError("network_error", "failed to read response body", { cause });
      }

      let data: unknown;
      let empty = false;
      if (text.length === 0) {
        empty = true;
      } else {
        try {
          data = JSON.parse(text) as unknown;
        } catch (cause) {
          if (!response.ok) {
            throw new VerquaSdkError("http_error", `HTTP ${response.status}`, {
              status: response.status,
              cause,
            });
          }
          throw new VerquaSdkError(
            "invalid_response",
            `response is not valid JSON (HTTP ${response.status})`,
            { status: response.status, cause },
          );
        }
      }

      if (!response.ok) {
        const extracted = extractError(data);
        const code = errorCodeFor(response.status, extracted.serverCode);
        throw new VerquaSdkError(
          code,
          extracted.message ?? `HTTP ${response.status}`,
          {
            status: response.status,
            ...(extracted.serverCode ? { serverCode: extracted.serverCode } : {}),
            ...(extracted.details !== undefined ? { details: extracted.details } : {}),
          },
        );
      }
      return { status: response.status, ok: response.ok, data, empty };
    } finally {
      clearTimeout(timer);
    }
  }

  async request<T = unknown>(
    method: string,
    path: string,
    options: RequestOptions = {},
  ): Promise<T> {
    const normalizedPath = path.startsWith("/") ? path : `/${path}`;
    const url = new URL(`${this.baseUrl}${this.apiPrefix}${normalizedPath}`);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value === undefined) continue;
      url.searchParams.set(key, String(value));
    }
    const { data, empty } = await this.send(
      url.toString(),
      method.toUpperCase(),
      options.body,
      this.buildHeaders(options.headers),
      options.timeoutMs ?? this.timeoutMs,
    );
    if (empty) return undefined as T;
    return data as T;
  }

  /** Calls `POST /v1/search` on the search gateway (or the configured path). */
  async search(request: VerquaSearchRequest): Promise<VerquaSearchResponse> {
    if (!isRecord(request) || !isNonEmptyString(request.query)) {
      throw invalid("search query must be a non-empty string");
    }
    const url = `${this.searchBaseUrl}${this.searchPath}`;
    const { data } = await this.send(
      url,
      "POST",
      request,
      this.buildHeaders(),
      this.timeoutMs,
    );
    if (!isRecord(data) || !Array.isArray(data.items)) {
      throw new VerquaSdkError("invalid_response", "search response is missing items");
    }
    return data as unknown as VerquaSearchResponse;
  }

  private resolveQueryHash(input: TelemetryBaseInput): string | undefined {
    let hash = input.queryHash;
    if (input.query !== undefined) {
      const computed = queryHash(input.query);
      if (hash !== undefined && hash !== computed) {
        throw invalid("query_hash_mismatch");
      }
      hash = computed;
    }
    return hash;
  }

  private buildWireEvent(
    eventName: TrackEventInput["event"],
    input: TelemetryBaseInput,
    extraProps: Record<string, unknown> = {},
  ): WireTelemetryEvent {
    if (!isNonEmptyString(input.experimentId)) {
      throw invalid("experimentId is required");
    }
    if (!isNonEmptyString(input.unitId)) {
      throw invalid("unitId is required");
    }
    const hash = this.resolveQueryHash(input);
    const props: Record<string, unknown> = { ...extraProps };
    const context: Record<string, unknown> = { ...(input.context ?? {}) };
    if (hash !== undefined) context.query_hash = hash;
    if (input.traceId !== undefined) context.trace_id = input.traceId;

    return {
      experiment_id: input.experimentId,
      event_name: eventName,
      unit_id: input.unitId,
      ...(input.variantKey !== undefined && input.variantKey !== ""
        ? { variant_key: input.variantKey }
        : {}),
      ...(input.configVersion !== undefined ? { config_version: input.configVersion } : {}),
      ...(input.rulesetVersion !== undefined ? { ruleset_version: input.rulesetVersion } : {}),
      ...(hash !== undefined ? { query_hash: hash } : {}),
      ...(input.traceId !== undefined ? { trace_id: input.traceId } : {}),
      ...(Object.keys(props).length > 0 ? { props } : {}),
      ...(Object.keys(context).length > 0 ? { context } : {}),
    };
  }

  async trackEvents(events: TrackEventInput[]): Promise<TrackResult> {
    if (events.length === 0) {
      return { accepted: 0, invalid: 0, invalid_samples: [] };
    }
    const wire: WireTelemetryEvent[] = [];
    for (const event of events) {
      const extra: Record<string, unknown> = { ...(event.props ?? {}) };
      if (event.event === "zero_result") {
        const resultCount = extra.result_count;
        if (
          typeof resultCount !== "number" ||
          !Number.isSafeInteger(resultCount) ||
          resultCount < 0
        ) {
          throw invalid("resultCount must be a non-negative integer");
        }
      } else if (event.event === "click") {
        if (
          typeof extra.rank !== "number" ||
          !Number.isSafeInteger(extra.rank) ||
          extra.rank < 1 ||
          !isNonEmptyString(extra.item_id)
        ) {
          throw invalid("click requires rank and item_id");
        }
      }
      wire.push(this.buildWireEvent(event.event, event, extra));
    }
    const result = await this.request<TrackResult>("POST", "/experiments/events", {
      body: { events: wire },
    });
    if (
      !isRecord(result) ||
      typeof result.accepted !== "number" ||
      typeof result.invalid !== "number" ||
      !Array.isArray(result.invalid_samples)
    ) {
      throw new VerquaSdkError("invalid_response", "telemetry response is invalid");
    }
    return result;
  }

  async trackExposure(input: ExposureInput): Promise<TrackResult> {
    const props = { ...(input.props ?? {}) };
    return this.sendWire([this.buildWireEvent("exposure", input, props)]);
  }

  async trackZeroResult(input: ZeroResultInput): Promise<TrackResult> {
    if (
      typeof input.resultCount !== "number" ||
      !Number.isSafeInteger(input.resultCount) ||
      input.resultCount < 0
    ) {
      throw invalid("resultCount must be a non-negative integer");
    }
    const props: Record<string, unknown> = {
      ...(input.props ?? {}),
      result_count: input.resultCount,
      ...(input.policyBlocked !== undefined ? { policy_blocked: input.policyBlocked } : {}),
    };
    return this.sendWire([this.buildWireEvent("zero_result", input, props)]);
  }

  async trackClick(input: ClickInput): Promise<TrackResult> {
    if (
      typeof input.rank !== "number" ||
      !Number.isSafeInteger(input.rank) ||
      input.rank < 1
    ) {
      throw invalid("rank must be a positive integer");
    }
    if (!isNonEmptyString(input.itemId)) {
      throw invalid("itemId is required");
    }
    const props: Record<string, unknown> = {
      ...(input.props ?? {}),
      rank: input.rank,
      item_id: input.itemId,
    };
    return this.sendWire([this.buildWireEvent("click", input, props)]);
  }

  async trackConversion(input: ConversionInput): Promise<TrackResult> {
    const props: Record<string, unknown> = { ...(input.props ?? {}) };
    if (input.rank !== undefined) {
      if (!Number.isSafeInteger(input.rank) || input.rank < 1) {
        throw invalid("rank must be a positive integer");
      }
      props.rank = input.rank;
    }
    if (input.itemId !== undefined) {
      if (!isNonEmptyString(input.itemId)) throw invalid("itemId must be non-empty");
      props.item_id = input.itemId;
    }
    if (input.value !== undefined) props.value = input.value;
    return this.sendWire([this.buildWireEvent("conversion", input, props)]);
  }

  private async sendWire(wire: WireTelemetryEvent[]): Promise<TrackResult> {
    const result = await this.request<TrackResult>("POST", "/experiments/events", {
      body: { events: wire },
    });
    if (
      !isRecord(result) ||
      typeof result.accepted !== "number" ||
      typeof result.invalid !== "number" ||
      !Array.isArray(result.invalid_samples)
    ) {
      throw new VerquaSdkError("invalid_response", "telemetry response is invalid");
    }
    return result;
  }

  async getAssignmentConfig(
    layerId: string,
    options: { capabilities?: string[] } = {},
  ): Promise<LocalAssignmentConfig> {
    if (!isNonEmptyString(layerId)) throw invalid("layerId is required");
    const capabilities = options.capabilities?.join(",") ?? "local_resolve";
    const config = await this.request<unknown>("GET", "/experiments/assignment/config", {
      query: { layer_id: layerId, capabilities },
    });
    if (
      !isRecord(config) ||
      typeof config.salt !== "string" ||
      !Array.isArray(config.experiments)
    ) {
      throw new VerquaSdkError("invalid_response", "assignment config response is invalid");
    }
    return config as unknown as LocalAssignmentConfig;
  }

  resolveLocalAssignment(
    config: LocalAssignmentConfig,
    context: LocalAssignmentContext,
  ): LocalAssignment | null {
    return resolveLocalAssignment(config, context);
  }
}

export function createVerquaClient(options: VerquaClientOptions): VerquaClient {
  return new VerquaClient(options);
}

export const initVerqua = createVerquaClient;
