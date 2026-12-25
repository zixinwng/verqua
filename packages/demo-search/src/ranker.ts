/**
 * Deterministic in-process ranking model used by the local demo-search HTTP
 * server. Implements Verqua Scoring Protocol v1 (`POST /ranking/v1/score` and
 * `POST /ranking/v1/rerank`) so sandbox model comparisons work without any
 * external trainer or Docker container.
 */

export const DEMO_RANKER_RUNTIME = "verqua-demo-ranker";
export const DEMO_RANKER_LOADED_MODELS: readonly string[] = [
  "main-gmv-ltr:v3",
  "bge-semantic-reranker:v2",
  "shop-flagship-ltr:v1",
];

export interface DemoRankerHealth {
  ok: true;
  runtime: typeof DEMO_RANKER_RUNTIME;
  loaded_models: string[];
}

export interface DemoRankerOrderEntry {
  item_id: string;
  score: number;
  sub_scores: Record<string, number>;
}

export interface DemoRankerResponse {
  model_version: string;
  took_ms: number;
  order: DemoRankerOrderEntry[];
}

export class DemoRankerInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DemoRankerInputError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function num(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function unit(hash: number, salt: number): number {
  let next = (hash ^ Math.imul(salt + 1, 0x9e3779b1)) >>> 0;
  next ^= next >>> 16;
  next = Math.imul(next, 0x7feb352d) >>> 0;
  next ^= next >>> 15;
  next = Math.imul(next, 0x846ca68b) >>> 0;
  next ^= next >>> 16;
  return (next >>> 0) / 4294967296;
}

function normalizeText(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ");
}

function compactText(value: string): string {
  return normalizeText(value).replace(/\s+/gu, "");
}

function queryTokens(query: string): string[] {
  const normalized = normalizeText(query);
  if (!normalized) return [];
  const tokens = new Set<string>();
  for (const word of normalized.split(" ")) {
    if (!word) continue;
    tokens.add(word);
    if (/[\u3400-\u9fff]/u.test(word) && word.length >= 3) {
      for (let index = 0; index < word.length - 1; index += 1) {
        tokens.add(word.slice(index, index + 2));
      }
    }
  }
  return [...tokens];
}

function queryCoverage(tokens: string[], title: string): number {
  if (tokens.length === 0) return 0;
  const compactTitle = compactText(title);
  const spacedTitle = normalizeText(title);
  let matched = 0;
  for (const token of tokens) {
    if (spacedTitle.includes(token) || compactTitle.includes(token.replace(/\s+/gu, ""))) {
      matched += 1;
    }
  }
  return matched / tokens.length;
}

interface AnalyzedCandidate {
  itemId: string;
  title: string;
  category: string;
  brand: string;
  shopId: string;
  price: number;
  sourceOrder: number;
  baseScore: number;
  sales30d: number;
  ctr7d: number;
  cvr7d: number;
  rating: number;
  shopType: string;
  coverage: number;
  phraseMatch: boolean;
  accessoryPenalty: boolean;
}

function analyzeCandidate(
  raw: unknown,
  index: number,
  tokens: string[],
  queryCompact: string,
  accessoryIntent: boolean,
): AnalyzedCandidate | null {
  if (!isRecord(raw)) return null;
  const itemId = str(raw.item_id);
  if (!itemId) return null;
  const attributes = isRecord(raw.attributes) ? raw.attributes : {};
  const title = str(raw.title) || itemId;
  const category = str(raw.category);
  const brand = str(raw.brand);
  const shopId = str(raw.shop_id);
  const baseScore = Math.max(0, num(raw.base_score, num(raw.score, 1)));
  const price = Math.max(0, num(raw.price, 0));
  const hash = hashString(itemId);
  const sales30d = Math.max(0, num(attributes.sales_30d, 120 + (hash % 3800)));
  const ctr7d = clamp(num(attributes.ctr_7d, 0.045 + unit(hash, 1) * 0.12), 0, 1);
  const cvr7d = clamp(num(attributes.cvr_7d, 0.012 + unit(hash, 2) * 0.038), 0, 1);
  const rating = clamp(num(attributes.rating, 4.15 + unit(hash, 3) * 0.75), 1, 5);
  const shopType =
    str(attributes.shop_type) ||
    (shopId.includes("official") ? "official_flagship" : "third_party");
  const coverage = queryCoverage(tokens, title);
  const compactTitle = compactText(title);
  const phraseMatch = queryCompact.length > 0 && compactTitle.includes(queryCompact);
  return {
    itemId,
    title,
    category,
    brand,
    shopId,
    price,
    sourceOrder: Math.trunc(num(raw.source_order, index)),
    baseScore,
    sales30d,
    ctr7d,
    cvr7d,
    rating,
    shopType,
    coverage,
    phraseMatch,
    accessoryPenalty: category === "配件" && !accessoryIntent,
  };
}

const ACCESSORY_INTENT_RE = /(配件|键帽|清洁|保护|膜|支架|收纳|挂绳|贴膜|数据线|充电|鼠标垫|腕托)/u;

function buildOrder(
  input: unknown,
  mode: "score" | "rerank",
): DemoRankerResponse {
  if (!isRecord(input)) {
    throw new DemoRankerInputError("request body must be a JSON object");
  }
  if (typeof input.query !== "string") {
    throw new DemoRankerInputError("query must be a string");
  }
  if (!Array.isArray(input.candidates)) {
    throw new DemoRankerInputError("candidates must be an array");
  }
  const query = input.query;
  const tokens = queryTokens(query);
  const queryCompact = compactText(query);
  const accessoryIntent = ACCESSORY_INTENT_RE.test(normalizeText(query));
  const analyzed: AnalyzedCandidate[] = [];
  for (let index = 0; index < input.candidates.length; index += 1) {
    const candidate = analyzeCandidate(
      input.candidates[index],
      index,
      tokens,
      queryCompact,
      accessoryIntent,
    );
    if (!candidate) {
      throw new DemoRankerInputError("each candidate requires a non-empty item_id");
    }
    analyzed.push(candidate);
  }

  const scored = analyzed.map((candidate) => {
    const quality = clamp((candidate.rating - 4) / 1, 0, 1);
    const popularity = clamp(Math.log1p(candidate.sales30d) / Math.log1p(4000), 0, 1);
    const ctrSignal = clamp((candidate.ctr7d - 0.03) / 0.15, 0, 1);
    const cvrSignal = clamp((candidate.cvr7d - 0.01) / 0.05, 0, 1);
    const officialBonus = candidate.shopType === "official_flagship" ? 1 : 0;
    if (mode === "score") {
      const multiplier = candidate.accessoryPenalty ? 0.72 : 1;
      const adjustedCtr = clamp(
        candidate.ctr7d * (0.8 + 0.35 * candidate.coverage) * multiplier,
        0,
        1,
      );
      const adjustedCvr = clamp(
        candidate.cvr7d * (0.78 + 0.4 * candidate.coverage) * (candidate.accessoryPenalty ? 0.75 : 1),
        0,
        1,
      );
      const gmv = round2(candidate.price * adjustedCvr);
      const subScores: Record<string, number> = {
        ctr: round4(adjustedCtr),
        cvr: round4(adjustedCvr),
        gmv,
      };
      const score = round4(
        candidate.baseScore * 0.42 +
          candidate.coverage * 10 +
          ctrSignal * 2.2 +
          cvrSignal * 1.6 +
          quality * 1.1 +
          popularity * 0.9 +
          Math.min(1, Math.log1p(gmv) / 6) * 1.2 +
          officialBonus * 0.25 -
          (candidate.accessoryPenalty ? 2.5 : 0),
      );
      return {
        item: candidate,
        order: {
          item_id: candidate.itemId,
          score,
          sub_scores: subScores,
        },
      };
    }
    const semantic = round4(
      clamp(
        candidate.coverage * 0.62 +
          (candidate.phraseMatch ? 0.16 : 0) +
          quality * 0.12 +
          ctrSignal * 0.1 +
          popularity * 0.08 +
          officialBonus * 0.05 -
          (candidate.accessoryPenalty ? 0.35 : 0),
        0,
        1,
      ),
    );
    const adjustedCtr = clamp(
      candidate.ctr7d * (0.82 + 0.32 * semantic) * (candidate.accessoryPenalty ? 0.78 : 1),
      0,
      1,
    );
    const adjustedCvr = clamp(
      candidate.cvr7d * (0.8 + 0.34 * semantic) * (candidate.accessoryPenalty ? 0.8 : 1),
      0,
      1,
    );
    const subScores: Record<string, number> = {
      semantic,
      ctr: round4(adjustedCtr),
      cvr: round4(adjustedCvr),
    };
    const score = round4(
      candidate.baseScore * 0.28 +
        semantic * 12 +
        ctrSignal * 1.8 +
        cvrSignal * 1.4 +
        popularity * 0.75 +
        quality * 0.8 +
        officialBonus * 0.8 -
        (candidate.accessoryPenalty ? 3.2 : 0),
    );
    return {
      item: candidate,
      order: {
        item_id: candidate.itemId,
        score,
        sub_scores: subScores,
      },
    };
  });

  scored.sort(
    (left, right) =>
      right.order.score - left.order.score ||
      left.item.sourceOrder - right.item.sourceOrder ||
      left.item.itemId.localeCompare(right.item.itemId),
  );

  return {
    model_version:
      mode === "score" ? "main-gmv-ltr:v3" : "bge-semantic-reranker:v2",
    took_ms: mode === "score" ? 11.4 : 29.6,
    order: scored.map((entry) => entry.order),
  };
}

export function scoreDemoRanking(input: unknown): DemoRankerResponse {
  return buildOrder(input, "score");
}

export function rerankDemoRanking(input: unknown): DemoRankerResponse {
  return buildOrder(input, "rerank");
}

export function demoRankerHealth(): DemoRankerHealth {
  return {
    ok: true,
    runtime: DEMO_RANKER_RUNTIME,
    loaded_models: [...DEMO_RANKER_LOADED_MODELS],
  };
}
