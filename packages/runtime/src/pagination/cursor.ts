import { SearchError } from "../errors.js";

export interface CacheCursorPayload {
  v: 1;
  mode: "cache";
  session_key: string;
  next_offset: number;
  query_hash: string;
  sort_values?: unknown[];
  pit_id?: string;
}

export interface SearchAfterCursorPayload {
  v: 1;
  mode: "search_after";
  sort_values: unknown[];
  pit_id?: string;
  offset: number;
  query_hash: string;
  seen_ids?: string[];
}

export type CursorPayload = CacheCursorPayload | SearchAfterCursorPayload;

function utf8ToBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");
}

function base64UrlToUtf8(input: string): string {
  const normalized = input.replace(/-/gu, "+").replace(/_/gu, "/");
  const padding = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  const binary = atob(normalized + padding);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

/** Encodes a pagination cursor into an opaque Base64URL string (pure TS, Workers-safe). */
export function encodeCursor(payload: CursorPayload): string {
  return utf8ToBase64Url(JSON.stringify(payload));
}

/** Decodes and validates a Base64URL pagination cursor. */
export function decodeCursor(cursor: string): CursorPayload {
  if (typeof cursor !== "string" || cursor.trim().length === 0) {
    throw new SearchError("INVALID_REQUEST", "cursor must be a non-empty string");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(base64UrlToUtf8(cursor.trim()));
  } catch {
    throw new SearchError("INVALID_REQUEST", "invalid cursor encoding");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new SearchError("INVALID_REQUEST", "invalid cursor payload");
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.v !== 1 || typeof obj.query_hash !== "string") {
    throw new SearchError("INVALID_REQUEST", "unsupported cursor version");
  }
  if (obj.mode === "cache") {
    if (
      typeof obj.session_key !== "string" ||
      obj.session_key.length === 0 ||
      typeof obj.next_offset !== "number" ||
      !Number.isInteger(obj.next_offset) ||
      obj.next_offset < 0
    ) {
      throw new SearchError("INVALID_REQUEST", "invalid cache cursor payload");
    }
    return {
      v: 1,
      mode: "cache",
      session_key: obj.session_key,
      next_offset: obj.next_offset,
      query_hash: obj.query_hash,
      ...(Array.isArray(obj.sort_values) ? { sort_values: obj.sort_values } : {}),
      ...(typeof obj.pit_id === "string" && obj.pit_id.length > 0 ? { pit_id: obj.pit_id } : {}),
    };
  }
  if (obj.mode === "search_after") {
    if (
      !Array.isArray(obj.sort_values) ||
      typeof obj.offset !== "number" ||
      !Number.isInteger(obj.offset) ||
      obj.offset < 0
    ) {
      throw new SearchError("INVALID_REQUEST", "invalid search_after cursor payload");
    }
    return {
      v: 1,
      mode: "search_after",
      sort_values: obj.sort_values,
      offset: obj.offset,
      query_hash: obj.query_hash,
      ...(typeof obj.pit_id === "string" && obj.pit_id.length > 0 ? { pit_id: obj.pit_id } : {}),
      ...(Array.isArray(obj.seen_ids)
        ? { seen_ids: obj.seen_ids.filter((id): id is string => typeof id === "string") }
        : {}),
    };
  }
  throw new SearchError("INVALID_REQUEST", "unsupported cursor mode");
}
