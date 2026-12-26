import { describe, expect, it } from "vitest";
import {
  TELEMETRY_EVENT_NAMES,
  TELEMETRY_LIMITS,
  isTelemetryEventName,
  validateTelemetryEventShape,
  type MetricsReader,
  type TelemetryEventV1,
} from "../src/index.js";

function validEvent(overrides: Partial<TelemetryEventV1> = {}): TelemetryEventV1 {
  return {
    event_id: "evt_1",
    event_name: "search",
    occurred_at: "2026-12-23T00:00:00.000Z",
    unit_id: "unit_1",
    query: "降噪耳机",
    result_count: 10,
    ...overrides,
  };
}

describe("telemetry contracts", () => {
  it("exposes the telemetry event names including AI Answer events", () => {
    expect(TELEMETRY_EVENT_NAMES).toEqual([
      "search",
      "impression",
      "click",
      "conversion",
      "zero_result",
      "feedback",
      "ai_answer_impression",
      "ai_answer_expand",
      "ai_answer_copy",
      "ai_answer_citation_click",
      "ai_answer_feedback",
      "ai_answer_followup",
      "error",
      "custom",
    ]);
    expect(isTelemetryEventName("click")).toBe(true);
    expect(isTelemetryEventName("ai_answer_impression")).toBe(true);
    expect(isTelemetryEventName("error")).toBe(true);
    expect(isTelemetryEventName("custom")).toBe(true);
    expect(isTelemetryEventName("purchase")).toBe(false);
  });

  it("requires custom_event_name for custom events", () => {
    expect(
      validateTelemetryEventShape(
        validEvent({ event_name: "custom", props: { custom_event_name: "add_to_cart" } }),
      ),
    ).toEqual([]);
    expect(
      validateTelemetryEventShape(validEvent({ event_name: "custom", props: {} })).map(
        (issue) => issue.field,
      ),
    ).toContain("props.custom_event_name");
  });

  it("accepts a valid event with raw query text and optional bounded props", () => {
    expect(
      validateTelemetryEventShape(
        validEvent({ props: { page: "search" }, context: { sdk: "web" } }),
      ),
    ).toEqual([]);
  });

  it("reports invalid shapes without throwing", () => {
    const issues = validateTelemetryEventShape({
      event_id: "",
      event_name: "unknown",
      occurred_at: "not-a-date",
      unit_id: 42,
      query: "x".repeat(TELEMETRY_LIMITS.maxQueryChars + 1),
      query_hash: "ABCDEF",
      result_count: -1,
      props: { blob: "x".repeat(TELEMETRY_LIMITS.maxPropsBytes + 1) },
    });
    const fields = issues.map((issue) => issue.field);
    expect(fields).toEqual(
      expect.arrayContaining([
        "event_id",
        "event_name",
        "occurred_at",
        "unit_id",
        "query",
        "query_hash",
        "result_count",
        "props",
      ]),
    );
    expect(validateTelemetryEventShape(null)).toEqual([
      { field: "event", message: "must be an object" },
    ]);
  });

  it("validates optional non-negative latency_ms", () => {
    expect(validateTelemetryEventShape(validEvent({ latency_ms: 120 }))).toEqual([]);
    const fields = validateTelemetryEventShape(validEvent({ latency_ms: -1 })).map(
      (issue) => issue.field,
    );
    expect(fields).toContain("latency_ms");
  });

  it("declares a provenance-aware MetricsReader contract", () => {
    const reader: MetricsReader = {
      async getQueryMetrics(input) {
        return {
          items: [
            {
              query_hash: input.queryHashes?.[0] ?? "h",
              query: input.query ?? null,
              granularity: input.granularity,
              known: false,
              buckets: [],
              provenance: { sources: [], updated_at: null },
            },
          ],
        };
      },
    };
    expect(typeof reader.getQueryMetrics).toBe("function");
  });
});
