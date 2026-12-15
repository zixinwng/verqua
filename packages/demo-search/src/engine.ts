import type { SearchAdapterItem, SearchAdapterResponse, SearchRequest } from "@verqua/runtime";
import {
  DEMO_CATALOG_VERSION,
  getDemoCatalog,
  type DemoProduct,
} from "./catalog.js";

export interface DemoCategoryStat {
  category: string;
  count: number;
}

export interface DemoSearchStats {
  catalog_version: string;
  total: number;
  categories: DemoCategoryStat[];
}

export interface DemoSearchEngine {
  readonly catalog_version: string;
  search(request: SearchRequest): Promise<SearchAdapterResponse>;
  fetchByIds(ids: string[]): Promise<SearchAdapterItem[]>;
  stats(): DemoSearchStats;
}

export interface DemoSearchEngineOptions {
  catalog?: readonly DemoProduct[];
}

interface IndexedProduct {
  product: DemoProduct;
  compact_title: string;
  compact_all: string;
  keyword_compacts: string[];
}

const DEFAULT_TOP_K = 20;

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

function indexProduct(product: DemoProduct): IndexedProduct {
  const keywordText = product.keywords.join(" ");
  return {
    product,
    compact_title: compactText(product.title),
    compact_all: compactText(
      `${product.title} ${keywordText} ${product.category} ${product.brand} ${product.shop_id}`,
    ),
    keyword_compacts: product.keywords.map((keyword) => compactText(keyword)),
  };
}

/**
 * Raw relevance model: a keyword-stuffed accessory earns a large exact-keyword
 * bonus, while a product that only mentions the phrase in its title earns the
 * smaller substring weight. This is what makes the `iphone16pro` badcase
 * reproducible instead of hand-coded.
 */
function scoreProduct(indexed: IndexedProduct, terms: string[], phrase: string): number | null {
  if (terms.length === 1) {
    if (phrase.length === 0 || !indexed.compact_all.includes(phrase)) return null;
    let score = 1;
    if (indexed.compact_title.includes(phrase)) score += 1;
    if (indexed.keyword_compacts.includes(phrase)) score += 3;
    return score;
  }

  let score = 0;
  for (const term of terms) {
    if (indexed.keyword_compacts.includes(term)) {
      score += 2;
    } else if (indexed.compact_title.includes(term)) {
      score += 1;
    } else if (indexed.compact_all.includes(term)) {
      score += 0.5;
    } else {
      return null;
    }
  }
  return score;
}

function toItem(product: DemoProduct, score: number, rank: number): SearchAdapterItem {
  return {
    item_id: product.item_id,
    title: product.title,
    score,
    rank,
    category: product.category,
    brand: product.brand,
    shop_id: product.shop_id,
    price: product.price,
    image_url: product.image_url,
    attributes: { ...product.attributes },
    raw: {
      item_id: product.item_id,
      title: product.title,
      category: product.category,
      brand: product.brand,
      shop_id: product.shop_id,
      price: product.price,
      image_url: product.image_url,
      keywords: [...product.keywords],
    },
  };
}

function categoryFilter(request: SearchRequest): Set<string> | null {
  const category = request.filters?.category;
  const values = (
    Array.isArray(category) ? category : category === undefined ? [] : [category]
  ).filter((value): value is string => typeof value === "string" && value.length > 0);
  return values.length > 0 ? new Set(values) : null;
}

function queryVariants(request: SearchRequest): string[] {
  const raw = request.extra?.expanded_queries;
  const expanded = Array.isArray(raw)
    ? raw.filter((query): query is string => typeof query === "string" && normalizeText(query).length > 0)
    : [];
  return [request.query, ...expanded];
}

export function createDemoSearchEngine(options: DemoSearchEngineOptions = {}): DemoSearchEngine {
  const catalog = options.catalog ?? getDemoCatalog();
  const indexed = catalog.map(indexProduct);
  const byId = new Map(catalog.map((product) => [product.item_id, product] as const));

  const categoryStats = (() => {
    const counts = new Map<string, number>();
    for (const product of catalog) {
      counts.set(product.category, (counts.get(product.category) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([category, count]) => ({ category, count }))
      .sort((left, right) => left.category.localeCompare(right.category));
  })();

  return {
    catalog_version: DEMO_CATALOG_VERSION,
    async search(request: SearchRequest): Promise<SearchAdapterResponse> {
      const startedAt = Date.now();
      const variants = queryVariants(request);
      const prepared = variants
        .map((query) => {
          const normalized = normalizeText(query);
          return {
            terms: normalized.length === 0 ? [] : normalized.split(" "),
            phrase: compactText(query),
          };
        })
        .filter((variant) => variant.terms.length > 0);

      if (prepared.length === 0) {
        return { total: 0, took_ms: 0, items: [] };
      }

      const categories = categoryFilter(request);
      const excluded = new Set(request.exclude_item_ids ?? []);
      const matched: Array<{ product: DemoProduct; score: number }> = [];

      for (const entry of indexed) {
        if (categories && !categories.has(entry.product.category)) continue;
        if (excluded.has(entry.product.item_id)) continue;
        let best: number | null = null;
        for (const variant of prepared) {
          const score = scoreProduct(entry, variant.terms, variant.phrase);
          if (score !== null && (best === null || score > best)) best = score;
        }
        if (best !== null) matched.push({ product: entry.product, score: best });
      }

      matched.sort(
        (left, right) =>
          right.score - left.score ||
          right.product.rank_weight - left.product.rank_weight ||
          left.product.item_id.localeCompare(right.product.item_id),
      );

      const topK = Number.isInteger(request.top_k) && (request.top_k as number) > 0
        ? (request.top_k as number)
        : DEFAULT_TOP_K;
      const offset = Number.isInteger(request.offset) && (request.offset as number) > 0
        ? (request.offset as number)
        : 0;

      const page = matched.slice(offset, offset + topK);
      return {
        total: matched.length,
        took_ms: Math.max(0, Date.now() - startedAt),
        items: page.map((entry, index) => toItem(entry.product, entry.score, index + 1)),
      };
    },
    async fetchByIds(ids: string[]): Promise<SearchAdapterItem[]> {
      const items: SearchAdapterItem[] = [];
      for (const id of ids) {
        const product = byId.get(id);
        if (product) items.push(toItem(product, 0, items.length + 1));
      }
      return items;
    },
    stats(): DemoSearchStats {
      return {
        catalog_version: DEMO_CATALOG_VERSION,
        total: catalog.length,
        categories: categoryStats.map((entry) => ({ ...entry })),
      };
    },
  };
}
