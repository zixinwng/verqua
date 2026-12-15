import { sha256Hex } from "./hash.js";

/**
 * The single matrix-wide normalization used by every Verqua/SearchLab product:
 * NFKC → trim → collapse whitespace → lowercase.
 */
export function normalizeQuery(raw: string): string {
  return raw
    .normalize("NFKC")
    .trim()
    .replace(/\s+/gu, " ")
    .toLowerCase();
}

/**
 * `sha256(lowercase(collapseWhitespace(trim(NFKC(raw_query)))))` — 64 lowercase
 * hex characters. This is the only permitted query hash implementation.
 */
export function queryHash(raw: string): string {
  return sha256Hex(normalizeQuery(raw));
}
