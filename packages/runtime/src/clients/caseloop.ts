import { signHmacSha256 } from "@verqua/shared";
import { fetchWithTimeout, joinUrl, unrefTimer } from "../http.js";
import type {
  FetchLike,
  RuntimeLogger,
  ZeroResultIngestBatch,
  ZeroResultIngestItem,
  ZeroResultReportInput,
} from "../types.js";

export interface CaseLoopClientOptions {
  baseUrl?: string;
  /** Path prefix for the badcase ingest endpoint. Defaults to `/v1`. */
  apiBasePath?: string;
  ingestUrl?: string;
  ingestToken: string;
  zeroResultSampleRate?: number;
  windowThreshold?: number;
  windowMs?: number;
  maxBatchSize?: number;
  queueLimit?: number;
  flushIntervalMs?: number;
  startFlushTimer?: boolean;
  ingestTimeoutMs?: number;
  fetch?: FetchLike;
  now?: () => number;
  random?: () => number;
  logger?: RuntimeLogger;
}

export interface CaseLoopClient {
  report(input: ZeroResultReportInput): void;
  flush(): Promise<number>;
  getPendingCount(): number;
  getDroppedCount(): number;
  start(): void;
  stop(): void;
}

const MAX_BATCH_SIZE = 200;

export function createCaseLoopClient(options: CaseLoopClientOptions): CaseLoopClient {
  const apiBasePath =
    (options.apiBasePath ?? "/v1").trim().replace(/\/+$/u, "") || "/v1";
  const ingestUrl = options.ingestUrl
    ? options.ingestUrl
    : options.baseUrl
      ? joinUrl(options.baseUrl, `${apiBasePath}/ingest/badcases`)
      : null;
  if (!ingestUrl) {
    throw new TypeError("caseloop requires baseUrl or ingestUrl");
  }
  if (!options.ingestToken) {
    throw new TypeError("caseloop requires ingestToken");
  }

  const ingestToken = options.ingestToken;
  const sampleRate = options.zeroResultSampleRate ?? 1;
  const windowThreshold = options.windowThreshold ?? 0;
  const windowMs = options.windowMs ?? 60_000;
  const maxBatchSize = Math.min(Math.max(1, options.maxBatchSize ?? MAX_BATCH_SIZE), MAX_BATCH_SIZE);
  const queueLimit = Math.max(1, options.queueLimit ?? 1_000);
  const flushIntervalMs = options.flushIntervalMs ?? 1_000;
  const ingestTimeoutMs = options.ingestTimeoutMs ?? 5_000;
  const startFlushTimer = options.startFlushTimer ?? true;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const logger = options.logger;

  const queue: ZeroResultIngestItem[] = [];
  const windows = new Map<string, { count: number; startedAt: number }>();
  let droppedCount = 0;
  let flushing: Promise<number> | null = null;
  let counter = 0;
  let flushTimer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;

  function aggregate(input: ZeroResultReportInput): number | null {
    if (windowThreshold > 0) {
      const current = windows.get(input.query_hash);
      if (!current || now() - current.startedAt >= windowMs) {
        windows.set(input.query_hash, { count: 1, startedAt: now() });
      } else {
        current.count += 1;
      }
      const state = windows.get(input.query_hash)!;
      if (state.count < windowThreshold) return null;
      windows.delete(input.query_hash);
      return state.count;
    }

    if (sampleRate <= 0) return null;
    if (random() >= sampleRate) return null;
    return 1;
  }

  function report(input: ZeroResultReportInput): void {
    const affectedPv = aggregate(input);
    if (affectedPv === null) return;

    const item: ZeroResultIngestItem = {
      query: input.query,
      signal_type: "zero_result",
      severity: "high",
      affected_pv: affectedPv,
      description: "线上零结果查询",
      symptom_tags: ["zero_result"],
      reasons: ["未召回任何商品"],
      experiment_id: input.experiment_id,
      variant_key: input.variant_key,
      ruleset_version: input.ruleset_version,
      round_id: null,
      snapshot_items: [],
      metadata: {
        trace_id: input.trace_id,
        query_hash: input.query_hash,
      },
    };

    queue.push(item);
    if (queue.length > queueLimit) {
      const overflow = queue.length - queueLimit;
      queue.splice(0, overflow);
      droppedCount += overflow;
    }
    if (queue.length >= maxBatchSize) {
      void flush();
    }
  }

  async function sendBatch(batch: ZeroResultIngestBatch): Promise<boolean> {
    try {
      const rawBody = JSON.stringify(batch);
      const signature = signHmacSha256(ingestToken, rawBody);
      const response = await fetchWithTimeout(
        fetchImpl,
        ingestUrl!,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${ingestToken}`,
            "x-searchlab-signature": `sha256=${signature}`,
            "x-searchlab-delivery-id": crypto.randomUUID(),
            accept: "application/json",
          },
          body: rawBody,
        },
        ingestTimeoutMs,
      );
      if (!response.ok) {
        logger?.warn?.("caseloop.ingest_rejected", {
          status: response.status,
          batch_id: batch.batch_id,
        });
        return false;
      }
      return true;
    } catch (error) {
      logger?.warn?.("caseloop.ingest_failed", {
        batch_id: batch.batch_id,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  async function doFlush(): Promise<number> {
    let sent = 0;
    while (queue.length > 0) {
      const batch: ZeroResultIngestBatch = {
        source: "online_signal",
        batch_id: `ing_${now()}_${counter++}`,
        items: queue.splice(0, maxBatchSize),
      };
      if (await sendBatch(batch)) {
        sent += batch.items.length;
      }
    }
    return sent;
  }

  function flush(): Promise<number> {
    if (flushing) return flushing;
    flushing = doFlush().finally(() => {
      flushing = null;
    });
    return flushing;
  }

  function start(): void {
    if (stopped || flushIntervalMs <= 0) return;
    flushTimer = setInterval(() => {
      void flush();
    }, flushIntervalMs);
    unrefTimer(flushTimer as unknown as ReturnType<typeof setTimeout>);
  }

  function stop(): void {
    stopped = true;
    if (flushTimer) clearInterval(flushTimer);
    flushTimer = null;
  }

  if (startFlushTimer) {
    start();
  }

  return {
    report,
    flush,
    getPendingCount: () => queue.length,
    getDroppedCount: () => droppedCount,
    start,
    stop,
  };
}
