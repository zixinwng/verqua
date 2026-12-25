import { bucketFor, resolveUnitId } from "../bucketing.js";
import { SearchError } from "../errors.js";
import { fetchWithTimeout, joinUrl, readJson, unrefTimer } from "../http.js";
import { normalizeQuery } from "../query-hash.js";
import type {
  AssignmentConfig,
  AssignmentUnit,
  ExperimentConfig,
  FetchLike,
  LocalAssignment,
  QuerySetConfig,
  RuntimeLogger,
  TargetingConfig,
  TelemetryEvent,
  UserContext,
  VariantConfig,
} from "../types.js";

export interface TrafficLabClientOptions {
  baseUrl: string;
  /** Path prefix for assignment/event endpoints. Defaults to `/v1`. */
  apiBasePath?: string;
  token: string;
  layerId?: string;
  pollIntervalMs?: number;
  resolveTimeoutMs?: number;
  requestTimeoutMs?: number;
  flushIntervalMs?: number;
  maxBatchSize?: number;
  bufferLimit?: number;
  startPolling?: boolean;
  fetch?: FetchLike;
  now?: () => number;
  random?: () => number;
  logger?: RuntimeLogger;
}

export interface AssignInput {
  query: string;
  queryHash: string;
  traceId: string;
  userContext?: UserContext;
}

export interface TrafficLabClient {
  refreshConfig(): Promise<boolean>;
  getSnapshot(): AssignmentConfig | null;
  getConfigVersion(): number | null;
  getRetryDelayMs(): number;
  assign(input: AssignInput): LocalAssignment | null;
  assignForRequest(input: AssignInput): Promise<LocalAssignment | null>;
  trackEvent(event: TelemetryEvent): void;
  submitUserEvent(event: TelemetryEvent): void;
  flushEvents(): Promise<number>;
  getBufferSize(): number;
  getDroppedCount(): number;
  start(): void;
  stop(): void;
}

const MAX_REGEX_LENGTH = 512;
const ASSIGNMENT_UNITS: AssignmentUnit[] = ["user", "session", "query", "request"];
const WIRE_PROP_KEYS = ["result_count", "took_ms", "rank", "item_id", "ruleset_version"] as const;

/** Wire shape accepted by TrafficLab `POST /v1/events`. */
interface WireTelemetryEvent {
  event_name: string;
  unit_id: string;
  experiment_id?: string;
  variant_id?: string;
  config_version?: number;
  ts: number;
  props?: Record<string, unknown>;
  context?: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function asInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : undefined;
}

function firstString(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = asString(record[key]);
    if (value !== undefined) return value;
  }
  return undefined;
}

function firstNumber(record: Record<string, unknown>, keys: readonly string[]): number | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return undefined;
}

function firstBoolean(record: Record<string, unknown>, keys: readonly string[]): boolean | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "boolean") return value;
  }
  return undefined;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

/**
 * Projects a buffered telemetry event onto the real TrafficLab envelope:
 * `event_name` / `unit_id` / `experiment_id` / `variant_id` / `ts` / `props` /
 * `context`. Unattributed events are still forwarded so the server can decide
 * per-row validity (it stays row-level tolerant).
 */
function toWireTelemetryEvent(
  event: TelemetryEvent,
  fallbackConfigVersion: number | null,
  nowMs: number,
): WireTelemetryEvent | null {
  const eventName = asString(event.event) ?? asString(event.event_name);
  if (eventName === undefined) return null;

  const props: Record<string, unknown> = isRecord(event.props) ? { ...event.props } : {};
  for (const key of WIRE_PROP_KEYS) {
    const value = event[key];
    if (value !== undefined && value !== null) props[key] = value;
  }
  if (eventName === "zero_result") {
    if (typeof props.result_count !== "number") props.result_count = 0;
    if (typeof props.policy_blocked !== "boolean") props.policy_blocked = false;
  }

  const context: Record<string, unknown> = isRecord(event.context) ? { ...event.context } : {};
  const queryHash = asString(event.query_hash);
  if (queryHash !== undefined) context.query_hash = queryHash;
  const traceId = asString(event.trace_id);
  if (traceId !== undefined) context.trace_id = traceId;

  const observedAt = asString(event.observed_at);
  const observedMs = observedAt === undefined ? Number.NaN : Date.parse(observedAt);
  const ts = asInteger(event.ts) ?? (Number.isFinite(observedMs) ? observedMs : nowMs);
  const unitId =
    asString(event.unit_id) ??
    traceId ??
    asString(event.user_id) ??
    asString(event.session_id) ??
    "unknown";
  const experimentId = asString(event.experiment_id);
  const variantId = asString(event.variant_key) ?? asString(event.variant_id);
  const configVersion = asInteger(event.config_version) ?? fallbackConfigVersion ?? undefined;

  return {
    event_name: eventName,
    unit_id: unitId,
    ...(experimentId === undefined ? {} : { experiment_id: experimentId }),
    ...(variantId === undefined ? {} : { variant_id: variantId }),
    ...(configVersion === undefined ? {} : { config_version: configVersion }),
    ts,
    ...(Object.keys(props).length === 0 ? {} : { props }),
    ...(Object.keys(context).length === 0 ? {} : { context }),
  };
}

export function createTrafficLabClient(options: TrafficLabClientOptions): TrafficLabClient {
  const baseUrl = options.baseUrl;
  const apiBasePath = (options.apiBasePath ?? "/v1").trim().replace(/\/+$/u, "") || "/v1";
  const token = options.token;
  const layerId = options.layerId ?? "default";
  const pollIntervalMs = options.pollIntervalMs ?? 30_000;
  const resolveTimeoutMs = options.resolveTimeoutMs ?? 150;
  const requestTimeoutMs = options.requestTimeoutMs ?? 1_000;
  const flushIntervalMs = options.flushIntervalMs ?? 1_000;
  const maxBatchSize = Math.max(1, options.maxBatchSize ?? 50);
  const bufferLimit = Math.max(1, options.bufferLimit ?? 1_000);
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const logger = options.logger;
  const startPolling = options.startPolling ?? true;

  let snapshot: AssignmentConfig | null = null;
  let etag: string | null = null;
  let retryDelayMs = 1_000;
  let consecutiveFailures = 0;
  let buffer: TelemetryEvent[] = [];
  let droppedCount = 0;
  let flushing: Promise<number> | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let flushTimer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;

  const configUrl = `${joinUrl(
    baseUrl,
    `${apiBasePath}/assignment/config`,
  )}?layer_id=${encodeURIComponent(layerId)}&capabilities=local_resolve`;

  function normalizeTargeting(raw: unknown): TargetingConfig | null {
    if (!isRecord(raw)) return null;
    const queryMatch = isRecord(raw.query_match)
      ? raw.query_match
      : isRecord(raw.queryMatch)
        ? raw.queryMatch
        : null;
    if (queryMatch === null) return null;
    const mode = firstString(queryMatch, ["mode"]);
    if (
      mode === undefined ||
      !["exact", "contains", "regex", "query_set_hashes"].includes(mode)
    ) {
      return null;
    }
    const patterns = queryMatch.patterns;
    const hashes = queryMatch.query_hashes ?? queryMatch.queryHashes;
    return {
      query_match: {
        mode: mode as NonNullable<TargetingConfig["query_match"]>["mode"],
        ...(Array.isArray(patterns) ? { patterns: stringArray(patterns) } : {}),
        ...(Array.isArray(hashes) ? { query_hashes: stringArray(hashes) } : {}),
      },
    };
  }

  function normalizeQuerySet(raw: unknown): QuerySetConfig | null {
    if (!isRecord(raw)) return null;
    const id = firstString(raw, ["id"]);
    const version = firstNumber(raw, ["version"]);
    return {
      ...(id === undefined ? {} : { id }),
      ...(version === undefined ? {} : { version }),
      query_hashes: stringArray(raw.query_hashes ?? raw.queryHashes),
      holdout_hashes: stringArray(raw.holdout_hashes ?? raw.holdoutHashes),
    };
  }

  function normalizeVariant(
    variant: unknown,
    experimentIndex: number,
    variantIndex: number,
  ): VariantConfig {
    if (!isRecord(variant)) {
      throw new SearchError(
        "ASSIGNMENT_CONFIG_INVALID",
        `invalid variant at experiments[${experimentIndex}].variants[${variantIndex}]`,
      );
    }
    const key = firstString(variant, ["variant_key", "variantKey", "key"]);
    const subStart = firstNumber(variant, ["sub_start", "subStart"]);
    const subEnd = firstNumber(variant, ["sub_end", "subEnd"]);
    let weight = firstNumber(variant, ["weight"]);
    if (weight === undefined && subStart !== undefined && subEnd !== undefined) {
      weight = subEnd - subStart;
    }
    if (key === undefined || (weight !== undefined && weight < 0)) {
      throw new SearchError(
        "ASSIGNMENT_CONFIG_INVALID",
        `invalid variant at experiments[${experimentIndex}].variants[${variantIndex}]`,
      );
    }
    const isControl = firstBoolean(variant, ["is_control", "isControl"]);
    const algorithmParams = isRecord(variant.algorithm_params)
      ? variant.algorithm_params
      : isRecord(variant.algorithmParams)
        ? variant.algorithmParams
        : null;
    const overlayRulesetVersion =
      firstString(variant, ["overlay_ruleset_version", "overlayRulesetVersion"]) ??
      (algorithmParams
        ? firstString(algorithmParams, ["overlay_ruleset_version", "overlayRulesetVersion"])
        : undefined) ??
      null;
    return {
      variant_key: key,
      ...(weight === undefined ? {} : { weight }),
      ...(subStart === undefined ? {} : { sub_start: subStart }),
      ...(subEnd === undefined ? {} : { sub_end: subEnd }),
      ...(isControl === undefined ? {} : { is_control: isControl }),
      ruleset_version: firstString(variant, ["ruleset_version", "rulesetVersion"]) ?? null,
      ...(overlayRulesetVersion ? { overlay_ruleset_version: overlayRulesetVersion } : {}),
      payload: isRecord(variant.payload) ? variant.payload : null,
      algorithm_params: algorithmParams,
    };
  }

  function validateConfig(raw: unknown): AssignmentConfig {
    if (!isRecord(raw) || !Array.isArray(raw.experiments)) {
      throw new SearchError("ASSIGNMENT_CONFIG_INVALID", "invalid assignment config envelope");
    }
    const envelopeSalt = firstString(raw, ["salt"]);
    const experiments = raw.experiments.map((entry, index): ExperimentConfig => {
      if (!isRecord(entry)) {
        throw new SearchError("ASSIGNMENT_CONFIG_INVALID", `invalid experiment at index ${index}`);
      }
      const experimentId = firstString(entry, ["experiment_id", "experimentId", "id"]);
      const salt = firstString(entry, ["salt"]) ?? envelopeSalt;
      const assignmentUnit = (firstString(entry, ["assignment_unit", "assignmentUnit"]) ??
        "user") as AssignmentUnit;
      const requiresServerResolve =
        firstBoolean(entry, ["requires_server_resolve", "requiresServerResolve"]) ?? false;
      if (
        experimentId === undefined ||
        salt === undefined ||
        !ASSIGNMENT_UNITS.includes(assignmentUnit) ||
        !Array.isArray(entry.variants)
      ) {
        throw new SearchError(
          "ASSIGNMENT_CONFIG_INVALID",
          `invalid experiment at index ${index}`,
        );
      }
      const variants = entry.variants.map((variant, variantIndex): VariantConfig =>
        normalizeVariant(variant, index, variantIndex),
      );
      if (variants.length === 0 && !requiresServerResolve) {
        throw new SearchError(
          "ASSIGNMENT_CONFIG_INVALID",
          `invalid experiment at index ${index}`,
        );
      }
      const configVersion = firstNumber(entry, ["config_version", "configVersion"]);
      const rangeStart = firstNumber(entry, ["range_start", "rangeStart"]);
      const rangeEnd = firstNumber(entry, ["range_end", "rangeEnd"]);
      const status = firstString(entry, ["status"]);
      const experimentMode = firstString(entry, ["experiment_mode", "experimentMode"]);
      const unallocated = firstString(entry, ["unallocated"]);
      const triggerType = isRecord(entry.trigger)
        ? firstString(entry.trigger, ["type"])
        : undefined;
      return {
        experiment_id: experimentId,
        layer_id: firstString(entry, ["layer_id", "layerId"]) ?? layerId,
        salt,
        assignment_unit: assignmentUnit,
        ...(status === undefined ? {} : { status }),
        ...(experimentMode === undefined ? {} : { experiment_mode: experimentMode }),
        ...(rangeStart === undefined ? {} : { range_start: rangeStart }),
        ...(rangeEnd === undefined ? {} : { range_end: rangeEnd }),
        ...(unallocated === undefined ? {} : { unallocated }),
        ...(configVersion === undefined ? {} : { config_version: configVersion }),
        targeting: normalizeTargeting(entry.targeting),
        trigger: isRecord(entry.trigger)
          ? { ...(triggerType === undefined ? {} : { type: triggerType }) }
          : null,
        query_set: normalizeQuerySet(entry.query_set ?? entry.querySet),
        requiresServerResolve,
        variants,
      };
    });
    const declaredVersion = firstNumber(raw, ["config_version", "configVersion"]);
    const configVersion =
      declaredVersion ??
      experiments.reduce((max, experiment) => Math.max(max, experiment.config_version ?? 0), 0);
    if (!Number.isSafeInteger(configVersion)) {
      throw new SearchError("ASSIGNMENT_CONFIG_INVALID", "invalid assignment config envelope");
    }
    return {
      config_version: configVersion,
      ...(envelopeSalt === undefined ? {} : { salt: envelopeSalt }),
      experiments,
    };
  }

  async function refreshConfig(): Promise<boolean> {
    try {
      const headers: Record<string, string> = {
        authorization: `Bearer ${token}`,
        accept: "application/json",
      };
      if (etag) headers["if-none-match"] = etag;
      const response = await fetchWithTimeout(
        fetchImpl,
        configUrl,
        { method: "GET", headers },
        requestTimeoutMs,
      );
      if (response.status === 304) {
        consecutiveFailures = 0;
        retryDelayMs = pollIntervalMs;
        return true;
      }
      if (!response.ok) {
        throw new SearchError("ASSIGNMENT_CONFIG_HTTP", `status ${response.status}`, {
          status: response.status,
          retryable: true,
        });
      }
      const parsed = validateConfig(await readJson(response, "ASSIGNMENT_CONFIG_INVALID"));
      snapshot = parsed;
      etag = response.headers.get("etag");
      consecutiveFailures = 0;
      retryDelayMs = pollIntervalMs;
      return true;
    } catch (error) {
      consecutiveFailures += 1;
      retryDelayMs = Math.min(1_000 * 2 ** Math.min(consecutiveFailures - 1, 5), 30_000);
      logger?.warn?.("trafficlab.config_refresh_failed", {
        error: error instanceof Error ? error.message : String(error),
        consecutiveFailures,
      });
      return false;
    }
  }

  function matchesTargeting(targeting: TargetingConfig | null | undefined, input: AssignInput): boolean {
    const queryMatch = targeting?.query_match;
    if (!queryMatch) return true;
    const normalized = normalizeQuery(input.query);
    const patterns = queryMatch.patterns ?? [];
    switch (queryMatch.mode) {
      case "exact":
        return patterns.some((pattern) => normalizeQuery(pattern) === normalized);
      case "contains":
        return patterns.some((pattern) => normalized.includes(normalizeQuery(pattern)));
      case "regex":
        return patterns.some((pattern) => {
          if (pattern.length > MAX_REGEX_LENGTH) return false;
          try {
            return new RegExp(pattern, "i").test(normalized);
          } catch {
            return false;
          }
        });
      case "query_set_hashes":
        return (queryMatch.query_hashes ?? []).includes(input.queryHash);
      default:
        return false;
    }
  }

  function selectVariant(
    experiment: ExperimentConfig,
    bucket: number,
  ): VariantConfig | null {
    const subRanged = experiment.variants.filter(
      (variant) => variant.sub_start !== undefined && variant.sub_end !== undefined,
    );
    if (subRanged.length > 0) {
      const covering = subRanged.find(
        (variant) => bucket >= variant.sub_start! && bucket < variant.sub_end!,
      );
      if (covering) return covering;
      if (experiment.unallocated === "control") {
        return experiment.variants.find((variant) => variant.is_control === true) ?? null;
      }
      return null;
    }
    const weighted = experiment.variants.filter((variant) => (variant.weight ?? 1) > 0);
    if (weighted.length === 0) return null;
    const total = weighted.reduce((sum, variant) => sum + (variant.weight ?? 1), 0);
    let cursor = bucket % total;
    for (const variant of weighted) {
      cursor -= variant.weight ?? 1;
      if (cursor < 0) return variant;
    }
    return weighted[weighted.length - 1] ?? null;
  }

  function assign(input: AssignInput): LocalAssignment | null {
    if (!snapshot) return null;
    for (const experiment of snapshot.experiments) {
      if (experiment.status !== undefined && experiment.status !== "running") continue;
      if (
        experiment.trigger?.type !== undefined &&
        experiment.trigger.type !== "always" &&
        !experiment.requiresServerResolve
      ) {
        continue;
      }
      if (!matchesTargeting(experiment.targeting, input)) continue;
      const querySet = experiment.query_set ?? null;
      if (querySet !== null) {
        if (!querySet.query_hashes.includes(input.queryHash)) continue;
        if (querySet.holdout_hashes.includes(input.queryHash)) continue;
      }
      const unitId = resolveUnitId({
        assignmentUnit: experiment.assignment_unit,
        queryHash: input.queryHash,
        traceId: input.traceId,
        userContext: input.userContext,
      });
      const bucket = bucketFor(unitId, experiment.layer_id || layerId, experiment.salt);
      if (experiment.range_start !== undefined && bucket < experiment.range_start) continue;
      if (experiment.range_end !== undefined && bucket >= experiment.range_end) continue;
      const variant = selectVariant(experiment, bucket);
      if (!variant) return null;
      return {
        experiment_id: experiment.experiment_id,
        variant_key: variant.variant_key,
        config_version: experiment.config_version ?? snapshot.config_version,
        unit_id: unitId,
        layer_id: experiment.layer_id,
        bucket,
        ruleset_version: variant.ruleset_version ?? null,
        ...(variant.overlay_ruleset_version
          ? { overlay_ruleset_version: variant.overlay_ruleset_version }
          : {}),
        payload: variant.payload ?? null,
        algorithm_params: variant.algorithm_params ?? null,
        requiresServerResolve: Boolean(experiment.requiresServerResolve),
        source: "local",
      };
    }
    return null;
  }

  function controlFallback(local: LocalAssignment): LocalAssignment {
    return {
      ...local,
      variant_key: "control",
      ruleset_version: null,
      overlay_ruleset_version: null,
      algorithm_params: null,
      source: "fallback",
    };
  }

  async function resolveOnServer(local: LocalAssignment, input: AssignInput): Promise<LocalAssignment> {
    if (!local.requiresServerResolve) return local;
    try {
      const response = await fetchWithTimeout(
        fetchImpl,
        joinUrl(baseUrl, `${apiBasePath}/assignment/resolve`),
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({
            experiment_id: local.experiment_id,
            layer_id: local.layer_id,
            unit_id: local.unit_id,
            bucket: local.bucket,
            config_version: local.config_version,
            query_hash: input.queryHash,
            trace_id: input.traceId,
          }),
        },
        resolveTimeoutMs,
      );
      if (!response.ok) throw new SearchError("ASSIGNMENT_RESOLVE_HTTP", "resolve failed");
      const parsed = await readJson(response, "ASSIGNMENT_RESOLVE_INVALID");
      if (!isRecord(parsed)) {
        throw new SearchError("ASSIGNMENT_RESOLVE_INVALID", "resolve response missing variant_key");
      }
      const assignment = isRecord(parsed.assignment) ? parsed.assignment : parsed;
      const variantKey =
        typeof parsed.variant_key === "string"
          ? parsed.variant_key
          : typeof assignment.variant_key === "string"
            ? assignment.variant_key
            : undefined;
      if (variantKey === undefined) {
        throw new SearchError("ASSIGNMENT_RESOLVE_INVALID", "resolve response missing variant_key");
      }
      return {
        ...local,
        experiment_id:
          typeof assignment.experiment_id === "string"
            ? assignment.experiment_id
            : local.experiment_id,
        variant_key: variantKey,
        config_version: Number.isInteger(assignment.config_version)
          ? (assignment.config_version as number)
          : local.config_version,
        ruleset_version:
          typeof assignment.ruleset_version === "string"
            ? assignment.ruleset_version
            : local.ruleset_version,
        overlay_ruleset_version:
          typeof assignment.overlay_ruleset_version === "string"
            ? assignment.overlay_ruleset_version
            : typeof assignment.overlayRulesetVersion === "string"
              ? assignment.overlayRulesetVersion
              : local.overlay_ruleset_version ?? null,
        payload: isRecord(assignment.payload) ? assignment.payload : local.payload,
        algorithm_params: isRecord(assignment.algorithm_params)
          ? assignment.algorithm_params
          : isRecord(assignment.algorithmParams)
            ? assignment.algorithmParams
            : local.algorithm_params ?? null,
        source: "server",
      };
    } catch (error) {
      logger?.warn?.("trafficlab.resolve_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return controlFallback(local);
    }
  }

  function trackEvent(event: TelemetryEvent): void {
    buffer.push({ ...event, observed_at: new Date(now()).toISOString() });
    if (buffer.length > bufferLimit) {
      const overflow = buffer.length - bufferLimit;
      buffer.splice(0, overflow);
      droppedCount += overflow;
    }
    if (buffer.length >= maxBatchSize) {
      void flushEvents();
    }
  }

  function submitUserEvent(event: TelemetryEvent): void {
    if (event.event !== "click" && event.event !== "conversion") {
      throw new SearchError("INVALID_EVENT", "only click and conversion events are accepted");
    }
    const hasTrace = typeof event.trace_id === "string" && event.trace_id !== "";
    const hasExperimentIdentity =
      typeof event.experiment_id === "string" &&
      event.experiment_id !== "" &&
      typeof event.variant_key === "string" &&
      event.variant_key !== "" &&
      typeof event.rank === "number" &&
      typeof event.item_id === "string" &&
      event.item_id !== "";
    if (!hasTrace && !hasExperimentIdentity) {
      throw new SearchError(
        "INVALID_EVENT",
        "click/conversion requires trace_id or experiment_id + variant_key + rank + item_id",
      );
    }
    trackEvent(event);
  }

  async function sendBatch(events: TelemetryEvent[]): Promise<number> {
    try {
      const nowMs = now();
      const wireEvents = events
        .map((event) => toWireTelemetryEvent(event, snapshot?.config_version ?? null, nowMs))
        .filter((event): event is WireTelemetryEvent => event !== null);
      if (wireEvents.length === 0) return 0;
      const response = await fetchWithTimeout(
        fetchImpl,
        joinUrl(baseUrl, `${apiBasePath}/events`),
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify({ events: wireEvents }),
        },
        requestTimeoutMs,
      );
      if (!response.ok) {
        logger?.warn?.("trafficlab.events_rejected", { status: response.status });
        return 0;
      }
      return wireEvents.length;
    } catch (error) {
      logger?.warn?.("trafficlab.events_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return 0;
    }
  }

  async function doFlush(): Promise<number> {
    let sent = 0;
    while (buffer.length > 0) {
      const batch = buffer.splice(0, maxBatchSize);
      sent += await sendBatch(batch);
    }
    return sent;
  }

  function flushEvents(): Promise<number> {
    if (flushing) return flushing;
    flushing = doFlush().finally(() => {
      flushing = null;
    });
    return flushing;
  }

  function start(): void {
    if (stopped) return;
    if (pollIntervalMs > 0) {
      const scheduleNext = () => {
        if (stopped) return;
        const delay = consecutiveFailures > 0 ? retryDelayMs : pollIntervalMs;
        pollTimer = setTimeout(() => {
          void refreshConfig().finally(scheduleNext);
        }, delay);
        unrefTimer(pollTimer);
      };
      scheduleNext();
    }
    if (flushIntervalMs > 0) {
      flushTimer = setInterval(() => {
        void flushEvents();
      }, flushIntervalMs);
      unrefTimer(flushTimer as unknown as ReturnType<typeof setTimeout>);
    }
  }

  function stop(): void {
    stopped = true;
    if (pollTimer) clearTimeout(pollTimer);
    if (flushTimer) clearInterval(flushTimer);
    pollTimer = null;
    flushTimer = null;
  }

  if (startPolling) {
    start();
  }

  return {
    refreshConfig,
    getSnapshot: () => snapshot,
    getConfigVersion: () => snapshot?.config_version ?? null,
    getRetryDelayMs: () => retryDelayMs,
    assign,
    assignForRequest: async (input) => {
      const local = assign(input);
      if (!local) return null;
      return resolveOnServer(local, input);
    },
    trackEvent,
    submitUserEvent,
    flushEvents,
    getBufferSize: () => buffer.length,
    getDroppedCount: () => droppedCount,
    start,
    stop,
  };
}
