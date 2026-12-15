import { normalizeQuery } from "@verqua/shared";

const CJK_CHAR = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u;
const CJK_RUN = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]{2,}/gu;
const LATIN_TOKEN = /[a-z0-9]+/g;
const LATIN_WORD = /[a-z0-9]{4,}/g;

export const DEFAULT_RULE_THRESHOLD = 0.65;
export const DEFAULT_VECTOR_THRESHOLD = 0.7;

export function charBigrams(query: string): Set<string> {
  const compact = normalizeQuery(query).replace(/\s+/gu, "");
  const out = new Set<string>();
  for (let index = 0; index + 1 < compact.length; index += 1) {
    out.add(compact.slice(index, index + 2));
  }
  return out;
}

export function tokenSet(query: string): Set<string> {
  const normalized = normalizeQuery(query);
  const out = new Set<string>();
  for (const token of normalized.match(LATIN_TOKEN) ?? []) out.add(token);
  for (const char of normalized) {
    if (CJK_CHAR.test(char)) out.add(char);
  }
  return out;
}

export function jaccard(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): number {
  if (left.size === 0 || right.size === 0) return 0;
  let intersection = 0;
  for (const value of left) {
    if (right.has(value)) intersection += 1;
  }
  const union = left.size + right.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function ruleSimilarity(left: string, right: string): number {
  return Math.max(
    jaccard(charBigrams(left), charBigrams(right)),
    jaccard(tokenSet(left), tokenSet(right)),
  );
}

function commonPrefixLength(left: string, right: string): number {
  const max = Math.min(left.length, right.length);
  let index = 0;
  while (index < max && left[index] === right[index]) index += 1;
  return index;
}

export function hasSharedStem(left: string, right: string): boolean {
  const leftNormalized = normalizeQuery(left);
  const rightNormalized = normalizeQuery(right);
  const leftWords = leftNormalized.match(LATIN_WORD) ?? [];
  const rightWords = rightNormalized.match(LATIN_WORD) ?? [];
  for (const a of leftWords) {
    for (const b of rightWords) {
      if (commonPrefixLength(a, b) >= 4) return true;
    }
  }
  const leftRuns = leftNormalized.match(CJK_RUN) ?? [];
  for (const a of leftRuns) {
    for (let index = 0; index + 2 <= a.length; index += 1) {
      if (rightNormalized.includes(a.slice(index, index + 2))) return true;
    }
  }
  return false;
}

export function isRuleMatch(
  left: string,
  right: string,
  threshold = DEFAULT_RULE_THRESHOLD,
): boolean {
  return (
    ruleSimilarity(left, right) >= threshold || hasSharedStem(left, right)
  );
}

export interface Centroid {
  dim: number;
  vector: number[];
}

const EMBEDDING_DIM = 32;

/** Deterministic lightweight char-bigram embedding used when no embedding LLM is configured. */
export function embedQuery(query: string): number[] {
  const vector = new Array<number>(EMBEDDING_DIM).fill(0);
  const normalized = normalizeQuery(query).replace(/\s+/gu, "");
  for (const gram of charBigrams(normalized)) {
    let hash = 2166136261;
    for (let index = 0; index < gram.length; index += 1) {
      hash ^= gram.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    const bucket = Math.abs(hash) % EMBEDDING_DIM;
    vector[bucket] = (vector[bucket] ?? 0) + 1;
  }
  const norm = Math.sqrt(vector.reduce((acc, value) => acc + value * value, 0));
  if (norm === 0) return vector;
  return vector.map((value) => value / norm);
}

export function centroidFromQueries(queries: readonly string[]): Centroid | null {
  if (queries.length === 0) return null;
  const sum = new Array<number>(EMBEDDING_DIM).fill(0);
  for (const query of queries) {
    const vector = embedQuery(query);
    for (let index = 0; index < EMBEDDING_DIM; index += 1) {
      sum[index] = (sum[index] ?? 0) + (vector[index] ?? 0);
    }
  }
  const norm = Math.sqrt(sum.reduce((acc, value) => acc + value * value, 0));
  if (!Number.isFinite(norm) || norm === 0) return null;
  return { dim: EMBEDDING_DIM, vector: sum.map((value) => value / norm) };
}

export function parseCentroid(raw: string | null | undefined): Centroid | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<Centroid>;
    if (
      typeof parsed.dim === "number" &&
      Array.isArray(parsed.vector) &&
      parsed.vector.length === parsed.dim &&
      parsed.vector.every((value) => typeof value === "number")
    ) {
      return { dim: parsed.dim, vector: parsed.vector };
    }
  } catch {
    // Ignore corrupt centroids.
  }
  return null;
}

export function cosineSimilarity(left: readonly number[], right: readonly number[]): number {
  if (left.length === 0 || left.length !== right.length) return 0;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    dot += a * b;
    leftNorm += a * a;
    rightNorm += b * b;
  }
  if (leftNorm === 0 || rightNorm === 0) return 0;
  return dot / Math.sqrt(leftNorm * rightNorm);
}
