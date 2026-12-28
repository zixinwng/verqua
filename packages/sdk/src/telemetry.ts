import {
  TELEMETRY_LIMITS,
  validateTelemetryEventShape,
  type TelemetryEventName,
  type TelemetryEventV1,
} from "@verqua/shared";
import { VerquaSdkError } from "./errors.js";
import { SDK_VERSION } from "./client.js";

export interface TelemetryQueueStorage {
  get(): string | null;
  set(value: string | null): void;
}

export interface TelemetryEventInput {
  event_id?: string;
  event_name: TelemetryEventName;
  occurred_at?: string;
  unit_id: string;
  session_id?: string;
  query?: string;
  query_hash?: string;
  trace_id?: string;
  result_count?: number;
  rank?: number;
  item_id?: string;
  dwell_ms?: number;
  latency_ms?: number;
  value?: number;
  experiment_id?: string;
  variant_key?: string;
  ruleset_version?: string;
  props?: Record<string, unknown>;
  context?: Record<string, unknown>;
  sample_weight?: number;
}

export interface SearchCaptureInput extends Omit<TelemetryEventInput, "event_name"> {
  result_count: number;
}

export interface TelemetryClientOptions {
  /** Full ingestion endpoint URL; defaults to `${baseUrl}${apiPrefix}/telemetry/events`. */
  endpoint?: string;
  baseUrl?: string;
  apiPrefix?: string;
  /** Write-only project ingest key (`vtk_...`). */
  ingestKey: string;
  fetchImpl?: typeof fetch;
  fetch?: typeof fetch;
  now?: () => Date;
  random?: () => number;
  batchSize?: number;
  maxQueueSize?: number;
  sampleRate?: number;
  storage?: TelemetryQueueStorage;
  headers?: Record<string, string>;
  retryDelaysMs?: number[];
  sleep?: (ms: number) => Promise<void>;
  flushIntervalMs?: number;
  sendBeacon?: boolean;
}

export interface TelemetryFlushOptions {
  beacon?: boolean;
}

const DEFAULT_BATCH_SIZE = 20;
const DEFAULT_MAX_QUEUE_SIZE = 200;
const DEFAULT_RETRY_DELAYS_MS = [250, 1000, 3000];
const MAX_BATCH_BYTES = TELEMETRY_LIMITS.maxBatchBytes;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/u, "");
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error("protocol");
    }
  } catch {
    throw new VerquaSdkError("invalid_request", `invalid telemetry endpoint: ${value}`);
  }
  return trimmed;
}

function normalizePrefix(raw?: string): string {
  const trimmed = (raw ?? "/v1").trim();
  if (trimmed === "" || trimmed === "/") return "/v1";
  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withLeading.replace(/\/+$/u, "");
}

function jsonBytes(value: unknown): number {
  try {
    const json = JSON.stringify(value);
    return typeof json === "string" ? new TextEncoder().encode(json).length : 0;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function trimRecord(
  value: Record<string, unknown> | undefined,
  maxBytes: number,
): Record<string, unknown> | undefined {
  if (!value) return undefined;
  if (jsonBytes(value) <= maxBytes) return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    const candidate = { ...out, [key]: entry };
    if (jsonBytes(candidate) <= maxBytes) out[key] = entry;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function randomEventId(): string {
  const cryptoObj = globalThis.crypto as Crypto | undefined;
  if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
    return `evt_${cryptoObj.randomUUID()}`;
  }
  const random = Math.random().toString(16).slice(2);
  return `evt_${Date.now().toString(16)}${random}`;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class VerquaTelemetryClient {
  readonly endpoint: string;
  readonly batchSize: number;
  readonly maxQueueSize: number;
  readonly sampleRate: number;
  private readonly ingestKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;
  private readonly random: () => number;
  private readonly storage?: TelemetryQueueStorage;
  private readonly headers: Record<string, string>;
  private readonly retryDelaysMs: number[];
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly flushIntervalMs: number;
  private readonly sendBeaconEnabled: boolean;
  private queue: TelemetryEventV1[] = [];
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private flushing: Promise<void> | null = null;

  constructor(options: TelemetryClientOptions) {
    if (!isRecord(options)) {
      throw new VerquaSdkError("invalid_request", "options must be an object");
    }
    if (typeof options.ingestKey !== "string" || !options.ingestKey.trim()) {
      throw new VerquaSdkError("invalid_request", "ingestKey must be a non-empty string");
    }
    this.ingestKey = options.ingestKey.trim();
    if (options.endpoint !== undefined) {
      this.endpoint = normalizeUrl(options.endpoint);
    } else if (options.baseUrl !== undefined) {
      const base = normalizeUrl(options.baseUrl);
      this.endpoint = normalizeUrl(
        `${base}${normalizePrefix(options.apiPrefix)}/telemetry/events`,
      );
    } else {
      throw new VerquaSdkError(
        "invalid_request",
        "either endpoint or baseUrl must be provided",
      );
    }
    const fetchImpl = options.fetchImpl ?? options.fetch ?? globalThis.fetch;
    if (typeof fetchImpl !== "function") {
      throw new VerquaSdkError("invalid_request", "no fetch implementation is available");
    }
    this.fetchImpl = fetchImpl;
    this.now = options.now ?? (() => new Date());
    this.random = options.random ?? (() => Math.random());
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    if (
      !Number.isInteger(this.batchSize) ||
      this.batchSize < 1 ||
      this.batchSize > TELEMETRY_LIMITS.maxBatchEvents
    ) {
      throw new VerquaSdkError(
        "invalid_request",
        `batchSize must be an integer between 1 and ${TELEMETRY_LIMITS.maxBatchEvents}`,
      );
    }
    this.maxQueueSize = options.maxQueueSize ?? DEFAULT_MAX_QUEUE_SIZE;
    if (!Number.isInteger(this.maxQueueSize) || this.maxQueueSize < this.batchSize) {
      throw new VerquaSdkError("invalid_request", "maxQueueSize must be >= batchSize");
    }
    this.sampleRate = options.sampleRate ?? 1;
    if (
      typeof this.sampleRate !== "number" ||
      !Number.isFinite(this.sampleRate) ||
      this.sampleRate <= 0 ||
      this.sampleRate > 1
    ) {
      throw new VerquaSdkError("invalid_request", "sampleRate must be in (0, 1]");
    }
    this.storage = options.storage;
    this.headers = { ...(options.headers ?? {}) };
    this.retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
    this.sleep = options.sleep ?? defaultSleep;
    this.flushIntervalMs = options.flushIntervalMs ?? 0;
    this.sendBeaconEnabled = options.sendBeacon !== false;
    this.queue = this.loadQueue();
  }

  private loadQueue(): TelemetryEventV1[] {
    if (!this.storage) return [];
    try {
      const raw = this.storage.get();
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (entry): entry is TelemetryEventV1 =>
          isRecord(entry) && validateTelemetryEventShape(entry).length === 0,
      );
    } catch {
      return [];
    }
  }

  private persistQueue(): void {
    if (!this.storage) return;
    try {
      this.storage.set(this.queue.length === 0 ? null : JSON.stringify(this.queue));
    } catch {
      // Storage failures are ignored (fail-open).
    }
  }

  private enqueue(event: TelemetryEventV1): void {
    this.queue.push(event);
    if (this.queue.length > this.maxQueueSize) {
      this.queue = this.queue.slice(this.queue.length - this.maxQueueSize);
    }
    this.persistQueue();
    this.ensureFlushTimer();
  }

  private ensureFlushTimer(): void {
    if (this.flushIntervalMs <= 0 || this.flushTimer) return;
    this.flushTimer = setInterval(() => {
      void this.flush();
    }, this.flushIntervalMs);
    const timer = this.flushTimer as unknown as { unref?: () => void };
    timer.unref?.();
  }

  private prepareEvent(input: TelemetryEventInput): TelemetryEventV1 | null {
    try {
      if (!isRecord(input)) return null;
      const sampled =
        this.sampleRate >= 1 || this.random() < this.sampleRate
          ? true
          : false;
      if (!sampled) return null;
      const props = trimRecord(input.props, TELEMETRY_LIMITS.maxPropsBytes);
      const context = trimRecord(input.context, TELEMETRY_LIMITS.maxContextBytes);
      const event: TelemetryEventV1 = {
        event_id: input.event_id ?? randomEventId(),
        event_name: input.event_name,
        occurred_at: input.occurred_at ?? this.now().toISOString(),
        unit_id: input.unit_id,
        ...(input.session_id !== undefined ? { session_id: input.session_id } : {}),
        ...(input.query !== undefined ? { query: input.query } : {}),
        ...(input.query_hash !== undefined ? { query_hash: input.query_hash } : {}),
        ...(input.trace_id !== undefined ? { trace_id: input.trace_id } : {}),
        ...(input.result_count !== undefined ? { result_count: input.result_count } : {}),
        ...(input.rank !== undefined ? { rank: input.rank } : {}),
        ...(input.item_id !== undefined ? { item_id: input.item_id } : {}),
        ...(input.dwell_ms !== undefined ? { dwell_ms: input.dwell_ms } : {}),
        ...(input.latency_ms !== undefined ? { latency_ms: input.latency_ms } : {}),
        ...(input.value !== undefined ? { value: input.value } : {}),
        ...(input.experiment_id !== undefined
          ? { experiment_id: input.experiment_id }
          : {}),
        ...(input.variant_key !== undefined ? { variant_key: input.variant_key } : {}),
        ...(input.ruleset_version !== undefined
          ? { ruleset_version: input.ruleset_version }
          : {}),
        ...(props ? { props } : {}),
        ...(context ? { context } : {}),
        sample_weight:
          input.sample_weight !== undefined
            ? input.sample_weight
            : this.sampleRate < 1
              ? Math.max(1, Math.round(1 / this.sampleRate))
              : 1,
      };
      if (validateTelemetryEventShape(event).length > 0) return null;
      return event;
    } catch {
      return null;
    }
  }

  /** Enqueue an event, triggering a flush when the batch size is reached. Never throws. */
  async track(input: TelemetryEventInput): Promise<void> {
    try {
      const event = this.prepareEvent(input);
      if (!event) return;
      this.enqueue(event);
      if (this.queue.length >= this.batchSize) {
        await this.flush();
      }
    } catch {
      // Fail-open: telemetry must never break the host application.
    }
  }

  /** Enqueue multiple events with one shared flush decision. Never throws. */
  async trackBatch(inputs: TelemetryEventInput[]): Promise<void> {
    try {
      if (!Array.isArray(inputs)) return;
      for (const input of inputs) {
        const event = this.prepareEvent(input);
        if (event) this.enqueue(event);
      }
      if (this.queue.length >= this.batchSize) {
        await this.flush();
      }
    } catch {
      // Fail-open.
    }
  }

  /** Convenience helper for search requests; zero-result searches stay a single `search` event. */
  async captureSearch(input: SearchCaptureInput): Promise<void> {
    await this.track({ ...input, event_name: "search" });
  }

  /**
   * Convenience helper for item-level viewable impressions (Item Viewable CTR).
   * Callers must provide `trace_id`, `query_hash`, `item_id` and `rank`; use
   * `createViewableImpressionTracker` for IntersectionObserver-driven capture.
   */
  async trackImpression(
    input: Omit<TelemetryEventInput, "event_name"> & {
      trace_id: string;
      query_hash: string;
      item_id: string;
      rank: number;
    },
  ): Promise<void> {
    await this.track({ ...input, event_name: "impression" });
  }

  /** AI Answer telemetry helpers (AA-05). */
  async trackAiAnswerImpression(input: Omit<TelemetryEventInput, "event_name">): Promise<void> {
    await this.track({ ...input, event_name: "ai_answer_impression" });
  }

  async trackAiAnswerExpand(input: Omit<TelemetryEventInput, "event_name">): Promise<void> {
    await this.track({ ...input, event_name: "ai_answer_expand" });
  }

  async trackAiAnswerCopy(input: Omit<TelemetryEventInput, "event_name">): Promise<void> {
    await this.track({ ...input, event_name: "ai_answer_copy" });
  }

  async trackAiAnswerCitationClick(input: Omit<TelemetryEventInput, "event_name">): Promise<void> {
    await this.track({ ...input, event_name: "ai_answer_citation_click" });
  }

  async trackAiAnswerFeedback(input: Omit<TelemetryEventInput, "event_name">): Promise<void> {
    await this.track({ ...input, event_name: "ai_answer_feedback" });
  }

  async trackAiAnswerFollowup(input: Omit<TelemetryEventInput, "event_name">): Promise<void> {
    await this.track({ ...input, event_name: "ai_answer_followup" });
  }

  private requestHeaders(): Record<string, string> {
    return {
      accept: "application/json",
      "content-type": "application/json",
      "x-verqua-ingest-key": this.ingestKey,
      "x-verqua-sdk-version": SDK_VERSION,
      ...this.headers,
    };
  }

  private async sendBatch(
    events: TelemetryEventV1[],
    options: { keepalive?: boolean; timeoutMs?: number } = {},
  ): Promise<"ok" | "retryable" | "permanent"> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 10_000);
    try {
      const response = await this.fetchImpl(this.endpoint, {
        method: "POST",
        headers: this.requestHeaders(),
        body: JSON.stringify({ events }),
        ...(options.keepalive ? { keepalive: true } : {}),
        signal: controller.signal,
      });
      if (response.ok) return "ok";
      if (
        response.status === 400 ||
        response.status === 401 ||
        response.status === 403 ||
        response.status === 413 ||
        response.status === 422
      ) {
        return "permanent";
      }
      return "retryable";
    } catch {
      return "retryable";
    } finally {
      clearTimeout(timer);
    }
  }

  private async sendBatchWithRetry(
    events: TelemetryEventV1[],
  ): Promise<"ok" | "retry" | "drop"> {
    const attempts = this.retryDelaysMs.length + 1;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const outcome = await this.sendBatch(events);
      if (outcome === "ok") return "ok";
      if (outcome === "permanent") return "drop";
      if (attempt < attempts - 1) {
        const delay = this.retryDelaysMs[attempt] ?? 0;
        try {
          await this.sleep(delay);
        } catch {
          // ignore sleep errors
        }
      }
    }
    return "retry";
  }

  private async sendBatchBeacon(events: TelemetryEventV1[]): Promise<"ok" | "fallback"> {
    const nav = (globalThis as { navigator?: Navigator }).navigator;
    if (
      !this.sendBeaconEnabled ||
      !nav ||
      typeof nav.sendBeacon !== "function" ||
      typeof Blob === "undefined"
    ) {
      return "fallback";
    }
    try {
      const body = new Blob([JSON.stringify({ events })], {
        type: "application/json",
      });
      return nav.sendBeacon(this.endpoint, body) ? "ok" : "fallback";
    } catch {
      return "fallback";
    }
  }

  /**
   * Flush queued events in batches. Failures are retried with backoff and kept
   * in the bounded queue; this never rejects. With `{ beacon: true }` it uses
   * `navigator.sendBeacon` on a best-effort basis and falls back to keepalive fetch.
   */
  async flush(options: TelemetryFlushOptions = {}): Promise<void> {
    if (this.flushing) {
      await this.flushing;
      if (this.queue.length === 0) return;
    }
    const run = async (): Promise<void> => {
      try {
        while (this.queue.length > 0) {
          const batch: TelemetryEventV1[] = [];
          let bytes = 0;
          while (this.queue.length > 0 && batch.length < this.batchSize) {
            const next = this.queue[0]!;
            const nextBytes = jsonBytes(next);
            if (batch.length > 0 && bytes + nextBytes > MAX_BATCH_BYTES) break;
            batch.push(next);
            bytes += nextBytes;
            this.queue.shift();
          }
          if (batch.length === 0) break;
          let outcome: "ok" | "retry" | "drop";
          if (options.beacon) {
            const beacon = await this.sendBatchBeacon(batch);
            if (beacon === "ok") {
              outcome = "ok";
            } else {
              const direct = await this.sendBatch(batch, { keepalive: true });
              outcome =
                direct === "ok" ? "ok" : direct === "permanent" ? "drop" : "retry";
            }
          } else {
            outcome = await this.sendBatchWithRetry(batch);
          }
          if (outcome === "retry") {
            // Put the unsent batch back at the front, bounded by maxQueueSize.
            this.queue = [...batch, ...this.queue].slice(0, this.maxQueueSize);
            this.persistQueue();
            return;
          }
          this.persistQueue();
          if (outcome === "drop") continue;
        }
      } catch {
        // Fail-open.
      } finally {
        this.persistQueue();
      }
    };
    this.flushing = run();
    try {
      await this.flushing;
    } finally {
      this.flushing = null;
    }
  }

  /** Convenience hook to call on `pagehide`/`visibilitychange`. */
  flushOnHide(): Promise<void> {
    return this.flush({ beacon: true });
  }

  queuedCount(): number {
    return this.queue.length;
  }

  /** Stops any auto-flush timer. */
  close(): void {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
  }
}

export function createTelemetryClient(
  options: TelemetryClientOptions,
): VerquaTelemetryClient {
  return new VerquaTelemetryClient(options);
}
