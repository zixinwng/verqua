import type { AdapterHealth, FetchLike } from "@verqua/runtime";
import { AdapterError } from "./errors.js";

/** Capabilities every built-in adapter declares to the runtime. */
export interface AdapterCapabilities {
  fetchByIds: boolean;
  exclude_item_ids: boolean;
  synonym_expansion: boolean;
  category_filter: boolean;
  /** Supports pushing structured block filters (category/brand/shop/custom/ids) to recall. */
  pushdown_block_filters?: boolean;
  /** Supports pushing structured boost/bury conditions (e.g. ES function_score) to recall. */
  pushdown_boost_bury?: boolean;
  /** Supports structured QU term lists (must/should + per-term boost). */
  structured_query_terms?: boolean;
  /** Supports cursor-based deep pagination (e.g. ES search_after + PIT). */
  cursor_pagination?: boolean;
  [capability: string]: boolean | undefined;
}

export const DEFAULT_ADAPTER_TIMEOUT_MS = 800;
const BODY_SUMMARY_LIMIT = 200;

/** Field-level configuration problem surfaced during adapter construction. */
export interface ConfigIssue {
  path: string;
  message: string;
}

export function configError(issues: ConfigIssue[]): AdapterError {
  return new AdapterError("config_error", "invalid adapter configuration", {
    details: { issues },
  });
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  (timer as unknown as { unref?: () => void }).unref?.();
}

async function readSummary(response: Response): Promise<string> {
  try {
    return (await response.text()).slice(0, BODY_SUMMARY_LIMIT);
  } catch {
    return "";
  }
}

export interface JsonRequestOptions {
  /** Label used in error messages, e.g. `rest_json`. */
  label: string;
  timeoutMs?: number;
}

/**
 * Performs one JSON request and converts every failure mode into a structured
 * `AdapterError`: timeout, transport failure, non-2xx response, invalid JSON.
 */
export async function requestJson(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  options: JsonRequestOptions,
): Promise<unknown> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_ADAPTER_TIMEOUT_MS;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(
        new AdapterError("timeout", `${options.label} request timed out after ${timeoutMs}ms`, {
          retryable: true,
        }),
      );
    }, timeoutMs);
    unrefTimer(timer);
  });

  let response: Response;
  try {
    response = await Promise.race([
      fetchImpl(url, { ...init, signal: controller.signal }),
      timedOut,
    ]);
  } catch (error) {
    if (error instanceof AdapterError) throw error;
    if (controller.signal.aborted) {
      throw new AdapterError("timeout", `${options.label} request timed out after ${timeoutMs}ms`, {
        retryable: true,
      });
    }
    throw new AdapterError("request_failed", `${options.label} request to ${url} failed`, {
      retryable: true,
      cause: error,
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }

  if (!response.ok) {
    const summary = await readSummary(response);
    throw new AdapterError("http_error", `${options.label} responded with HTTP ${response.status}`, {
      status: response.status,
      retryable: response.status >= 500 || response.status === 429,
      details: { status: response.status, summary },
    });
  }

  try {
    return await response.json();
  } catch (error) {
    throw new AdapterError("invalid_response", `${options.label} returned invalid JSON`, {
      cause: error,
    });
  }
}

/** `healthCheck()` implementation shared by the HTTP-based adapters. Never throws. */
export async function probeHealth(
  fetchImpl: FetchLike,
  url: string,
  timeoutMs: number | undefined,
  label: string,
): Promise<AdapterHealth> {
  try {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("timeout"));
      }, timeoutMs ?? DEFAULT_ADAPTER_TIMEOUT_MS);
      unrefTimer(timer);
    });
    let response: Response;
    try {
      response = await Promise.race([
        fetchImpl(url, { method: "GET", signal: controller.signal }),
        timedOut,
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    return {
      healthy: response.ok,
      details: { probe: url, status: response.status, adapter: label },
    };
  } catch (error) {
    return {
      healthy: false,
      details: {
        probe: url,
        adapter: label,
        error: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function toStringOrNull(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return typeof value === "string" ? value : String(value);
}
