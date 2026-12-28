import { afterEach, describe, expect, it, vi } from "vitest";
import {
  VerquaSdkError,
  createTelemetryClient,
  createViewableImpressionTracker,
  type TelemetryEventInput,
  type ViewabilityEntryLike,
  type ViewabilityObserverFactory,
} from "../src/index.js";
import { queryHash } from "@verqua/shared";

function fakeObserver() {
  let callback: ((entries: ViewabilityEntryLike[]) => void) | null = null;
  const observed = new Set<Element>();
  const factory: ViewabilityObserverFactory = (cb) => {
    callback = cb;
    return {
      observe: (target) => observed.add(target),
      unobserve: (target) => observed.delete(target),
      disconnect: () => observed.clear(),
    };
  };
  return {
    factory,
    observed,
    emit: (entries: ViewabilityEntryLike[]) => callback?.(entries),
  };
}

function element(name: string): Element {
  return { name } as unknown as Element;
}

function entry(target: Element, ratio: number, intersecting = ratio > 0): ViewabilityEntryLike {
  return { target, isIntersecting: intersecting, intersectionRatio: ratio };
}

const fixedNow = () => new Date("2026-12-28T10:00:00.000Z");

describe("sdk viewable impression tracker", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports an impression only after >=50% visible for >=300ms with required fields", async () => {
    vi.useFakeTimers();
    const observer = fakeObserver();
    const events: TelemetryEventInput[] = [];
    const tracker = createViewableImpressionTracker({
      telemetry: {
        track: (input) => {
          events.push(input);
        },
      },
      observerFactory: observer.factory,
      now: fixedNow,
    });
    const el = element("sku_1");
    tracker.observe({
      element: el,
      traceId: "trace_1",
      query: "降噪耳机",
      itemId: "sku_1",
      rank: 2,
      unitId: "unit_1",
      sessionId: "sess_1",
      props: { position: 2 },
      context: { device: "mobile" },
    });

    // Below threshold: never starts a timer.
    observer.emit([entry(el, 0.49)]);
    vi.advanceTimersByTime(1000);
    expect(events).toHaveLength(0);

    // Visible: waits for the full dwell window.
    observer.emit([entry(el, 0.5)]);
    vi.advanceTimersByTime(299);
    expect(events).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event_name: "impression",
      occurred_at: "2026-12-28T10:00:00.000Z",
      trace_id: "trace_1",
      query_hash: queryHash("降噪耳机"),
      item_id: "sku_1",
      rank: 2,
      unit_id: "unit_1",
      session_id: "sess_1",
      props: { position: 2 },
      context: { device: "mobile" },
    });
    expect(observer.observed.has(el)).toBe(false);
    expect(tracker.hasReported("trace_1", "sku_1")).toBe(true);
    expect(tracker.reportedCount()).toBe(1);
  });

  it("cancels the dwell timer when the item leaves the viewport and restarts on re-entry", () => {
    vi.useFakeTimers();
    const observer = fakeObserver();
    const events: TelemetryEventInput[] = [];
    const tracker = createViewableImpressionTracker({
      telemetry: { track: (input) => void events.push(input) },
      observerFactory: observer.factory,
    });
    const el = element("sku_2");
    tracker.observe({
      element: el,
      trace_id: "trace_2",
      query_hash: queryHash("耳机"),
      item_id: "sku_2",
      rank: 1,
      unit_id: "u1",
    });
    observer.emit([entry(el, 1)]);
    vi.advanceTimersByTime(200);
    observer.emit([entry(el, 0.1, false)]);
    vi.advanceTimersByTime(500);
    expect(events).toHaveLength(0);

    observer.emit([entry(el, 0.8)]);
    vi.advanceTimersByTime(299);
    expect(events).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(events).toHaveLength(1);
  });

  it("deduplicates by (trace_id, item_id) within a search request but not across searches", () => {
    vi.useFakeTimers();
    const observer = fakeObserver();
    const events: TelemetryEventInput[] = [];
    const tracker = createViewableImpressionTracker({
      telemetry: { track: (input) => void events.push(input) },
      observerFactory: observer.factory,
      unitId: "u1",
    });
    const first = element("sku_1");
    const second = element("sku_1_again");
    tracker.observe({
      element: first,
      trace_id: "trace_a",
      query: "手机",
      item_id: "sku_1",
      rank: 1,
    });
    observer.emit([entry(first, 1)]);
    vi.advanceTimersByTime(300);
    expect(events).toHaveLength(1);

    tracker.observe({
      element: second,
      trace_id: "trace_a",
      query: "手机",
      item_id: "sku_1",
      rank: 1,
    });
    observer.emit([entry(second, 1)]);
    vi.advanceTimersByTime(500);
    expect(events).toHaveLength(1);
    expect(observer.observed.has(second)).toBe(false);

    const nextSearch = element("sku_1_next");
    tracker.observe({
      element: nextSearch,
      trace_id: "trace_b",
      query: "手机",
      item_id: "sku_1",
      rank: 1,
    });
    observer.emit([entry(nextSearch, 1)]);
    vi.advanceTimersByTime(300);
    expect(events).toHaveLength(2);
    expect(events[1]?.trace_id).toBe("trace_b");
  });

  it("validates required metadata, options and clears timers on disconnect", () => {
    const observer = fakeObserver();
    const events: TelemetryEventInput[] = [];
    expect(() =>
      createViewableImpressionTracker({
        telemetry: { track: () => undefined },
        observerFactory: observer.factory,
        threshold: 1.5,
      }),
    ).toThrow(VerquaSdkError);
    const tracker = createViewableImpressionTracker({
      telemetry: { track: (input) => void events.push(input) },
      observerFactory: observer.factory,
    });
    const el = element("sku_3");
    expect(() =>
      tracker.observe({ element: el, item_id: "sku_3", rank: 1, query: "a", unitId: "u" }),
    ).toThrow(VerquaSdkError);
    expect(() =>
      tracker.observe({ element: el, trace_id: "t", query: "a", rank: 1, unitId: "u" }),
    ).toThrow(VerquaSdkError);
    expect(() =>
      tracker.observe({ element: el, trace_id: "t", item_id: "i", query: "a", rank: 0, unitId: "u" }),
    ).toThrow(VerquaSdkError);
    expect(() =>
      tracker.observe({ element: el, trace_id: "t", item_id: "i", rank: 1, query: "a" }),
    ).toThrow(VerquaSdkError);

    vi.useFakeTimers();
    tracker.observe({ element: el, trace_id: "t", item_id: "i", rank: 1, query: "a", unitId: "u" });
    observer.emit([entry(el, 1)]);
    tracker.disconnect();
    vi.advanceTimersByTime(1000);
    expect(events).toHaveLength(0);
    expect(observer.observed.size).toBe(0);
  });

  it("adds trackImpression helper on telemetry client", async () => {
    const bodies: Array<{ events: Array<Record<string, unknown>> }> = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(
        JSON.stringify({ accepted: 1, invalid: 0, duplicates: 0, invalid_samples: [] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const client = createTelemetryClient({
      baseUrl: "https://api.verqua.test",
      ingestKey: "vtk_key",
      fetchImpl,
      batchSize: 1,
      now: fixedNow,
    });
    await client.trackImpression({
      unit_id: "u1",
      trace_id: "trace_1",
      query_hash: queryHash("降噪耳机"),
      item_id: "sku_1",
      rank: 1,
    });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]!.events[0]).toMatchObject({
      event_name: "impression",
      trace_id: "trace_1",
      item_id: "sku_1",
      rank: 1,
    });
  });
});
