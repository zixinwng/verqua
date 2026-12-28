import { queryHash as computeQueryHash } from "@verqua/runtime";
import { VerquaSdkError } from "./errors.js";
import type { TelemetryEventInput } from "./telemetry.js";

/**
 * Minimal IntersectionObserver contract used by the viewability tracker.
 * Keeping it structural makes the tracker testable without a browser DOM and
 * lets hosts inject a polyfill/factory.
 */
export interface ViewabilityObserverLike {
  observe(target: Element): void;
  unobserve(target: Element): void;
  disconnect(): void;
}

export interface ViewabilityEntryLike {
  target: Element;
  isIntersecting: boolean;
  intersectionRatio: number;
}

export interface ViewabilityObserverInit {
  threshold: number;
  root?: Element | Document | null;
  rootMargin?: string;
}

export type ViewabilityObserverFactory = (
  callback: (entries: ViewabilityEntryLike[]) => void,
  options: ViewabilityObserverInit,
) => ViewabilityObserverLike;

export interface ViewableImpressionTelemetrySink {
  track(input: TelemetryEventInput): Promise<void> | void;
}

export interface ViewabilityTimers {
  setTimeout(handler: () => void, timeoutMs: number): ReturnType<typeof setTimeout>;
  clearTimeout(handle: ReturnType<typeof setTimeout>): void;
}

export interface ViewableImpressionTrackerOptions {
  /** Telemetry client (or any sink exposing `track`) receiving `impression` events. */
  telemetry: ViewableImpressionTelemetrySink;
  /** Minimum visible area ratio in [0, 1]. Defaults to 0.5 (>= 50% visible). */
  threshold?: number;
  /** Minimum continuous visibility duration in ms. Defaults to 300ms. */
  dwellMs?: number;
  /** Default user/unit id applied to impressions when observe() omits it. */
  unitId?: string;
  /** Default session id applied to impressions when observe() omits it. */
  sessionId?: string;
  root?: Element | Document | null;
  rootMargin?: string;
  observerFactory?: ViewabilityObserverFactory;
  timers?: ViewabilityTimers;
  now?: () => Date;
}

export interface ViewableImpressionTarget {
  element: Element;
  itemId?: string;
  item_id?: string;
  rank: number;
  traceId?: string;
  trace_id?: string;
  queryHash?: string;
  query_hash?: string;
  query?: string;
  unitId?: string;
  unit_id?: string;
  sessionId?: string;
  session_id?: string;
  experimentId?: string;
  experiment_id?: string;
  variantKey?: string;
  variant_key?: string;
  rulesetVersion?: string;
  occurredAt?: string;
  props?: Record<string, unknown>;
  context?: Record<string, unknown>;
}

interface PendingTarget {
  target: ViewableImpressionTarget;
  visible: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

const DEFAULT_THRESHOLD = 0.5;
const DEFAULT_DWELL_MS = 300;

function defaultObserverFactory(
  callback: (entries: ViewabilityEntryLike[]) => void,
  options: ViewabilityObserverInit,
): ViewabilityObserverLike {
  const Ctor = (globalThis as { IntersectionObserver?: new (...args: unknown[]) => ViewabilityObserverLike })
    .IntersectionObserver;
  if (typeof Ctor !== "function") {
    throw new VerquaSdkError(
      "invalid_request",
      "IntersectionObserver is not available; pass observerFactory or use a browser environment",
    );
  }
  const observer = new Ctor(
    (entries: ViewabilityEntryLike[]) => callback(entries),
    {
      threshold: options.threshold,
      ...(options.root !== undefined ? { root: options.root } : {}),
      ...(options.rootMargin !== undefined ? { rootMargin: options.rootMargin } : {}),
    },
  );
  return {
    observe: (target) => observer.observe(target),
    unobserve: (target) => observer.unobserve(target),
    disconnect: () => observer.disconnect(),
  };
}

const defaultTimers: ViewabilityTimers = {
  setTimeout: (handler, timeoutMs) => setTimeout(handler, timeoutMs),
  clearTimeout: (handle) => clearTimeout(handle),
};

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Tracks item cards with `IntersectionObserver` and reports a single
 * viewable `impression` event per `(trace_id, item_id)` pair after the card
 * has remained at least `threshold` visible for `dwellMs`.
 *
 * Required event fields per the Item Viewable CTR contract:
 * `trace_id`, `query_hash`, `item_id`, `rank` (and `unit_id`).
 */
export class ViewableImpressionTracker {
  private readonly observer: ViewabilityObserverLike;
  private readonly threshold: number;
  private readonly dwellMs: number;
  private readonly timers: ViewabilityTimers;
  private readonly targets = new Map<Element, PendingTarget>();
  private readonly seen = new Set<string>();
  private readonly defaultUnitId: string | null;
  private readonly defaultSessionId: string | null;
  private readonly now: (() => Date) | undefined;
  private disconnected = false;

  constructor(private readonly options: ViewableImpressionTrackerOptions) {
    if (!options || typeof options !== "object") {
      throw new VerquaSdkError("invalid_request", "viewability options must be an object");
    }
    if (
      !options.telemetry ||
      typeof options.telemetry !== "object" ||
      typeof options.telemetry.track !== "function"
    ) {
      throw new VerquaSdkError("invalid_request", "telemetry sink with track() is required");
    }
    const threshold = options.threshold ?? DEFAULT_THRESHOLD;
    if (typeof threshold !== "number" || !Number.isFinite(threshold) || threshold <= 0 || threshold > 1) {
      throw new VerquaSdkError("invalid_request", "threshold must be in (0, 1]");
    }
    const dwellMs = options.dwellMs ?? DEFAULT_DWELL_MS;
    if (typeof dwellMs !== "number" || !Number.isFinite(dwellMs) || dwellMs < 0) {
      throw new VerquaSdkError("invalid_request", "dwellMs must be >= 0");
    }
    this.threshold = threshold;
    this.dwellMs = dwellMs;
    this.timers = options.timers ?? defaultTimers;
    this.defaultUnitId = nonEmpty(options.unitId);
    this.defaultSessionId = nonEmpty(options.sessionId);
    this.now = options.now;
    const factory = options.observerFactory ?? defaultObserverFactory;
    this.observer = factory(
      (entries) => this.handleEntries(entries),
      {
        threshold,
        ...(options.root !== undefined ? { root: options.root } : {}),
        ...(options.rootMargin !== undefined ? { rootMargin: options.rootMargin } : {}),
      },
    );
  }

  /**
   * Starts observing an item card. Throws when required impression metadata
   * (`trace_id`, `query_hash` or `query`, `item_id`, `rank`, `unit_id`) is
   * missing so integration mistakes surface early.
   */
  observe(target: ViewableImpressionTarget): void {
    if (this.disconnected) {
      throw new VerquaSdkError("invalid_request", "tracker has been disconnected");
    }
    if (!target || typeof target !== "object" || !target.element) {
      throw new VerquaSdkError("invalid_request", "observe requires an element");
    }
    const normalized = this.normalizeTarget(target);
    if (this.seen.has(this.dedupeKey(normalized))) return;
    const existing = this.targets.get(target.element);
    if (existing) {
      if (this.dedupeKey(existing.target) === this.dedupeKey(normalized)) return;
      this.clearPending(target.element, existing);
      this.observer.unobserve(target.element);
    }
    this.targets.set(target.element, { target: normalized, visible: false, timer: null });
    this.observer.observe(target.element);
  }

  /** Stops observing one element and cancels any pending dwell timer. */
  unobserve(element: Element): void {
    const entry = this.targets.get(element);
    if (!entry) return;
    this.clearPending(element, entry);
    this.targets.delete(element);
    this.observer.unobserve(element);
  }

  /** Number of targets with a confirmed viewable impression (dedupe keys). */
  reportedCount(): number {
    return this.seen.size;
  }

  hasReported(traceId: string, itemId: string): boolean {
    return this.seen.has(`${traceId.trim()}\u0000${itemId.trim()}`);
  }

  /** Clears dedupe memory for a brand new search session when a tracker is reused. */
  reset(): void {
    this.seen.clear();
  }

  /** Cancels pending timers and disconnects the observer. */
  disconnect(): void {
    for (const [element, entry] of this.targets) {
      this.clearPending(element, entry);
    }
    this.targets.clear();
    if (!this.disconnected) {
      this.disconnected = true;
      this.observer.disconnect();
    }
  }

  private normalizeTarget(target: ViewableImpressionTarget): ViewableImpressionTarget {
    const traceId = nonEmpty(target.traceId ?? target.trace_id);
    const itemId = nonEmpty(target.itemId ?? target.item_id);
    const queryHash = nonEmpty(target.queryHash ?? target.query_hash) ??
      (nonEmpty(target.query) ? computeQueryHash(target.query as string) : null);
    const unitId = nonEmpty(target.unitId ?? target.unit_id) ?? this.defaultUnitId;
    if (!traceId) {
      throw new VerquaSdkError("invalid_request", "viewability target requires trace_id");
    }
    if (!itemId) {
      throw new VerquaSdkError("invalid_request", "viewability target requires item_id");
    }
    if (!queryHash) {
      throw new VerquaSdkError(
        "invalid_request",
        "viewability target requires query_hash or query",
      );
    }
    if (typeof target.rank !== "number" || !Number.isInteger(target.rank) || target.rank < 1) {
      throw new VerquaSdkError("invalid_request", "viewability target requires rank >= 1");
    }
    if (!unitId) {
      throw new VerquaSdkError(
        "invalid_request",
        "viewability target requires unit_id (or tracker unitId)",
      );
    }
    return {
      ...target,
      trace_id: traceId,
      item_id: itemId,
      query_hash: queryHash,
      ...(unitId ? { unit_id: unitId } : {}),
      rank: target.rank,
    };
  }

  private dedupeKey(target: ViewableImpressionTarget): string {
    return `${target.trace_id}\u0000${target.item_id}`;
  }

  private handleEntries(entries: ViewabilityEntryLike[]): void {
    if (this.disconnected) return;
    for (const entry of entries) {
      const pending = this.targets.get(entry.target);
      if (!pending) continue;
      const visible =
        entry.isIntersecting === true && entry.intersectionRatio >= this.threshold;
      if (visible) {
        pending.visible = true;
        if (!pending.timer) {
          pending.timer = this.timers.setTimeout(() => {
            const current = this.targets.get(entry.target);
            if (!current || current !== pending) return;
            current.timer = null;
            if (!current.visible) return;
            this.report(current.target);
            this.targets.delete(entry.target);
            this.observer.unobserve(entry.target);
            pending.visible = false;
          }, this.dwellMs);
        }
      } else {
        pending.visible = false;
        if (pending.timer) {
          this.timers.clearTimeout(pending.timer);
          pending.timer = null;
        }
      }
    }
  }

  private report(target: ViewableImpressionTarget): void {
    const traceId = target.trace_id!;
    const itemId = target.item_id!;
    const key = `${traceId}\u0000${itemId}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    const event: TelemetryEventInput = {
      event_name: "impression",
      occurred_at: target.occurredAt ?? (this.now ? this.now().toISOString() : undefined),
      unit_id: target.unit_id!,
      ...(target.sessionId ?? target.session_id ?? this.defaultSessionId
        ? { session_id: target.sessionId ?? target.session_id ?? this.defaultSessionId ?? undefined }
        : {}),
      ...(target.query !== undefined ? { query: target.query } : {}),
      ...(target.query_hash ? { query_hash: target.query_hash } : {}),
      trace_id: traceId,
      item_id: itemId,
      rank: target.rank,
      ...(target.experimentId ?? target.experiment_id
        ? { experiment_id: target.experimentId ?? target.experiment_id }
        : {}),
      ...(target.variantKey ?? target.variant_key
        ? { variant_key: target.variantKey ?? target.variant_key }
        : {}),
      ...(target.rulesetVersion ? { ruleset_version: target.rulesetVersion } : {}),
      ...(target.props ? { props: target.props } : {}),
      ...(target.context ? { context: target.context } : {}),
    };
    try {
      const result = this.options.telemetry.track(event);
      if (result && typeof (result as Promise<void>).catch === "function") {
        void (result as Promise<void>).catch(() => undefined);
      }
    } catch {
      // Fail-open: viewability telemetry must never break the host page.
    }
  }

  private clearPending(element: Element, entry: PendingTarget): void {
    if (entry.timer) {
      this.timers.clearTimeout(entry.timer);
      entry.timer = null;
    }
    entry.visible = false;
    void element;
  }
}

export function createViewableImpressionTracker(
  options: ViewableImpressionTrackerOptions,
): ViewableImpressionTracker {
  return new ViewableImpressionTracker(options);
}
