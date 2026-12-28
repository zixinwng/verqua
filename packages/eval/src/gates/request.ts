import { sha256Hex } from "@verqua/shared";
import {
  DEFAULT_GATE_THRESHOLDS,
  type GateCreateInput,
  type GateItem,
  type GateMode,
  type GateQueryInput,
  type GateQueryRole,
  type GateSourceRef,
  type GateThresholds,
} from "./types.js";

export type GateValidation =
  | { ok: true; input: GateCreateInput; fingerprint: string }
  | { ok: false; error: "invalid_request"; detail: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(",")}}`;
}

function parseItem(value: unknown): GateItem | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.rank !== "number" ||
    !Number.isInteger(value.rank) ||
    value.rank < 1 ||
    typeof value.product_id !== "string" ||
    value.product_id.trim() === "" ||
    typeof value.title !== "string" ||
    value.title.trim() === ""
  ) {
    return null;
  }
  const category =
    value.category === undefined || value.category === null
      ? null
      : typeof value.category === "string"
        ? value.category
        : null;
  const imageUrl =
    value.image_url === undefined || value.image_url === null
      ? null
      : typeof value.image_url === "string"
        ? value.image_url
        : null;
  const price =
    value.price === undefined || value.price === null
      ? null
      : typeof value.price === "number" || typeof value.price === "string"
        ? String(value.price)
        : null;
  let attrs: string | null = null;
  if (value.attrs !== undefined && value.attrs !== null) {
    attrs =
      typeof value.attrs === "string" ? value.attrs : JSON.stringify(value.attrs);
  }
  return {
    rank: value.rank,
    product_id: value.product_id,
    title: value.title,
    category,
    image_url: imageUrl,
    price,
    attrs,
  };
}

function parseItems(value: unknown): GateItem[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return null;
  const items: GateItem[] = [];
  for (const raw of value) {
    const item = parseItem(raw);
    if (item === null) return null;
    items.push(item);
  }
  return items;
}

function parseThresholds(value: unknown): GateThresholds | null {
  if (value === undefined || value === null) return { ...DEFAULT_GATE_THRESHOLDS };
  if (!isRecord(value)) return null;
  const thresholds: GateThresholds = { ...DEFAULT_GATE_THRESHOLDS };
  for (const field of Object.keys(DEFAULT_GATE_THRESHOLDS) as Array<keyof GateThresholds>) {
    if (value[field] === undefined) continue;
    const raw = value[field];
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > 1) {
      return null;
    }
    thresholds[field] = raw;
  }
  for (const field of [
    "max_relevance_floor_violation_rate",
    "min_inter_persona_diversity",
    "max_cold_start_parity_drop",
  ] as const) {
    const raw = value[field];
    if (raw === undefined) continue;
    if (raw === null) {
      thresholds[field] = null;
      continue;
    }
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0 || raw > 1) {
      return null;
    }
    thresholds[field] = raw;
  }
  return thresholds;
}

function validHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function validateGateRequest(raw: unknown): GateValidation {
  if (!isRecord(raw)) {
    return { ok: false, error: "invalid_request", detail: "body must be an object" };
  }
  if (
    typeof raw.idempotency_key !== "string" ||
    raw.idempotency_key.trim() === "" ||
    raw.idempotency_key.length > 200
  ) {
    return {
      ok: false,
      error: "invalid_request",
      detail: "idempotency_key must be a non-empty string (max 200)",
    };
  }
  if (raw.mode !== "fast_llm" && raw.mode !== "hybrid_async") {
    return {
      ok: false,
      error: "invalid_request",
      detail: "mode must be fast_llm or hybrid_async",
    };
  }
  if (!isRecord(raw.source_ref)) {
    return { ok: false, error: "invalid_request", detail: "source_ref must be an object" };
  }
  const source = raw.source_ref;
  if (
    typeof source.system !== "string" ||
    source.system.trim() === "" ||
    typeof source.ruleset_id !== "string" ||
    source.ruleset_id.trim() === "" ||
    typeof source.ruleset_version !== "string" ||
    source.ruleset_version.trim() === ""
  ) {
    return {
      ok: false,
      error: "invalid_request",
      detail: "source_ref requires system, ruleset_id, and ruleset_version",
    };
  }
  let clusterIds: string[] | undefined;
  if (source.cluster_ids !== undefined) {
    if (
      !Array.isArray(source.cluster_ids) ||
      source.cluster_ids.some((id) => typeof id !== "string")
    ) {
      return { ok: false, error: "invalid_request", detail: "cluster_ids must be strings" };
    }
    clusterIds = source.cluster_ids as string[];
  }
  let sourceQuerySetId: string | undefined;
  if (source.query_set_id !== undefined) {
    if (
      typeof source.query_set_id !== "string" ||
      source.query_set_id.trim() === ""
    ) {
      return {
        ok: false,
        error: "invalid_request",
        detail: "source_ref.query_set_id must be a non-empty string",
      };
    }
    sourceQuerySetId = source.query_set_id.trim();
  }
  const sourceRef: GateSourceRef = {
    system: source.system,
    ruleset_id: source.ruleset_id,
    ruleset_version: source.ruleset_version,
    ...(clusterIds === undefined ? {} : { cluster_ids: clusterIds }),
    ...(sourceQuerySetId === undefined ? {} : { query_set_id: sourceQuerySetId }),
  };
  if (
    raw.baseline_round_id !== undefined &&
    (typeof raw.baseline_round_id !== "string" ||
      raw.baseline_round_id.trim() === "")
  ) {
    return {
      ok: false,
      error: "invalid_request",
      detail: "baseline_round_id must be a non-empty string",
    };
  }
  if (
    raw.callback_url !== undefined &&
    (typeof raw.callback_url !== "string" || !validHttpUrl(raw.callback_url))
  ) {
    return {
      ok: false,
      error: "invalid_request",
      detail: "callback_url must be an http(s) URL",
    };
  }
  const thresholds = parseThresholds(raw.thresholds);
  if (thresholds === null) {
    return {
      ok: false,
      error: "invalid_request",
      detail: "thresholds must be numbers between 0 and 1",
    };
  }
  const querySetId =
    typeof raw.query_set_id === "string" && raw.query_set_id.trim() !== ""
      ? raw.query_set_id.trim()
      : undefined;
  const env =
    raw.env === "primary" || raw.env === "staging" ? raw.env : undefined;
  const topK =
    typeof raw.top_k === "number" && Number.isInteger(raw.top_k) && raw.top_k >= 1 && raw.top_k <= 50
      ? raw.top_k
      : undefined;
  const rawQueries = Array.isArray(raw.queries) ? raw.queries : [];
  if (rawQueries.length === 0 && !querySetId) {
    return {
      ok: false,
      error: "invalid_request",
      detail: "queries must be a non-empty array (or provide query_set_id)",
    };
  }
  const queries: GateQueryInput[] = [];
  for (const rawQuery of rawQueries) {
    if (!isRecord(rawQuery)) {
      return {
        ok: false,
        error: "invalid_request",
        detail: "queries must contain objects",
      };
    }
    if (typeof rawQuery.query !== "string" || rawQuery.query.trim() === "") {
      return {
        ok: false,
        error: "invalid_request",
        detail: "query must be a non-empty string",
      };
    }
    if (rawQuery.role !== "target" && rawQuery.role !== "guardrail") {
      return {
        ok: false,
        error: "invalid_request",
        detail: "query role must be target or guardrail",
      };
    }
    const role = rawQuery.role as GateQueryRole;
    const baseline = parseItems(rawQuery.baseline_items);
    const candidate = parseItems(rawQuery.candidate_items);
    if (baseline === null || candidate === null) {
      return {
        ok: false,
        error: "invalid_request",
        detail: "items require rank, product_id, and title",
      };
    }
    queries.push({
      query: rawQuery.query,
      role,
      baseline_items: baseline,
      candidate_items: candidate,
    });
  }
  const input: GateCreateInput = {
    idempotency_key: raw.idempotency_key,
    source_ref: sourceRef,
    mode: raw.mode as GateMode,
    ...(raw.baseline_round_id === undefined
      ? {}
      : { baseline_round_id: raw.baseline_round_id }),
    ...(querySetId === undefined ? {} : { query_set_id: querySetId }),
    ...(env === undefined ? {} : { env }),
    ...(topK === undefined ? {} : { top_k: topK }),
    thresholds,
    ...(raw.callback_url === undefined ? {} : { callback_url: raw.callback_url }),
    queries,
  };
  return {
    ok: true,
    input,
    fingerprint: sha256Hex(stableStringify(input)),
  };
}
