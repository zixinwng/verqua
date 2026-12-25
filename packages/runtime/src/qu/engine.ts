import type {
  DeliveredQuConfig,
  FieldCondition,
  ParsedQuery,
  ParsedQueryTerm,
  QuDictionaryEntry,
  QueryEntityType,
} from "@verqua/shared";
import { normalizeQuery } from "@verqua/shared";

interface EntityDefaults {
  required: boolean;
  weight: number;
  target_fields?: string[];
}

export const DEFAULT_QU_ENTITY_SETTINGS: Record<QueryEntityType, EntityDefaults> = {
  brand: { required: true, weight: 3.0, target_fields: ["brand", "title"] },
  product: { required: true, weight: 4.0, target_fields: ["title", "category"] },
  category: { required: true, weight: 4.0, target_fields: ["title", "category"] },
  model: { required: true, weight: 3.5, target_fields: ["title"] },
  attribute: { required: false, weight: 1.2, target_fields: ["title", "attributes"] },
  modifier: { required: false, weight: 0 },
  stopword: { required: false, weight: 0 },
};

const DEFAULT_STOPWORDS = ["的", "买", "推荐", "什么", "哪款", "请问"];

const DEFAULT_MODIFIERS: Array<{ term: string; sort_field: string; sort_order: "asc" | "desc" }> = [
  { term: "便宜", sort_field: "price", sort_order: "asc" },
  { term: "低价", sort_field: "price", sort_order: "asc" },
  { term: "最新", sort_field: "publish_time", sort_order: "desc" },
  { term: "新款", sort_field: "publish_time", sort_order: "desc" },
  { term: "高销量", sort_field: "sales_30d", sort_order: "desc" },
  { term: "热销", sort_field: "sales_30d", sort_order: "desc" },
];

export interface QuDictionaryLookupEntry {
  normalized: string;
  term: string;
  entity_type: QueryEntityType;
  required: boolean;
  weight: number;
  target_fields?: string[];
  sort_field?: string | null;
  sort_order?: "asc" | "desc" | null;
}

function buildDictionaryMap(
  entries: readonly QuDictionaryEntry[] | undefined,
): Map<string, QuDictionaryLookupEntry> {
  const map = new Map<string, QuDictionaryLookupEntry>();

  for (const sw of DEFAULT_STOPWORDS) {
    const norm = normalizeQuery(sw);
    map.set(norm, {
      normalized: norm,
      term: sw,
      entity_type: "stopword",
      required: false,
      weight: 0,
    });
  }

  for (const mod of DEFAULT_MODIFIERS) {
    const norm = normalizeQuery(mod.term);
    map.set(norm, {
      normalized: norm,
      term: mod.term,
      entity_type: "modifier",
      required: false,
      weight: 0,
      sort_field: mod.sort_field,
      sort_order: mod.sort_order,
    });
  }

  for (const entry of entries ?? []) {
    if (entry.enabled === false) continue;
    const norm = normalizeQuery(entry.term);
    if (!norm) continue;
    const defaults = DEFAULT_QU_ENTITY_SETTINGS[entry.entity_type] ?? DEFAULT_QU_ENTITY_SETTINGS.product;
    map.set(norm, {
      normalized: norm,
      term: entry.term.trim(),
      entity_type: entry.entity_type,
      required: entry.required ?? defaults.required,
      weight: typeof entry.weight === "number" && Number.isFinite(entry.weight) ? entry.weight : defaults.weight,
      ...(entry.target_fields && entry.target_fields.length > 0
        ? { target_fields: [...entry.target_fields] }
        : defaults.target_fields
          ? { target_fields: [...defaults.target_fields] }
          : {}),
      ...(entry.sort_field ? { sort_field: entry.sort_field } : {}),
      ...(entry.sort_order ? { sort_order: entry.sort_order } : {}),
    });
  }

  return map;
}

const PRICE_RANGE_PATTERNS: Array<{
  regex: RegExp;
  toCondition: (match: RegExpMatchArray) => FieldCondition | null;
}> = [
  {
    regex: /(\d+(?:\.\d+)?)\s*[-~～到]\s*(\d+(?:\.\d+)?)\s*元?/gu,
    toCondition: (m) => {
      const a = Number(m[1]);
      const b = Number(m[2]);
      if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
      return { field: "price", op: "range", gte: Math.min(a, b), lte: Math.max(a, b) };
    },
  },
  {
    regex: /(\d+(?:\.\d+)?)\s*元?\s*以内|低于\s*(\d+(?:\.\d+)?)\s*元?|under\s+(\d+(?:\.\d+)?)/giu,
    toCondition: (m) => {
      const val = Number(m[1] ?? m[2] ?? m[3]);
      return Number.isFinite(val) ? { field: "price", op: "range", lte: val } : null;
    },
  },
  {
    regex: /(\d+(?:\.\d+)?)\s*元?\s*以上|高于\s*(\d+(?:\.\d+)?)\s*元?|over\s+(\d+(?:\.\d+)?)/giu,
    toCondition: (m) => {
      const val = Number(m[1] ?? m[2] ?? m[3]);
      return Number.isFinite(val) ? { field: "price", op: "range", gte: val } : null;
    },
  },
];

function extractNumericFilters(text: string): {
  cleaned: string;
  filters: FieldCondition[];
} {
  let cleaned = text;
  const filters: FieldCondition[] = [];
  for (const pattern of PRICE_RANGE_PATTERNS) {
    cleaned = cleaned.replace(pattern.regex, (full, ...args) => {
      const match = [full, ...args] as unknown as RegExpMatchArray;
      const cond = pattern.toCondition(match);
      if (cond) filters.push(cond);
      return " ";
    });
  }
  return { cleaned: normalizeQuery(cleaned), filters };
}

function isCjk(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return code >= 0x4e00 && code <= 0x9fff;
}

/**
 * Forward maximum matching (FMM) over a normalized segment. Preserves multi-word
 * dictionary phrases (e.g. `"16 pro"`, `"iphone 16 pro"`) and keeps unmatched
 * tokens as `product` terms so user intent is never lost.
 */
function tokenizeSegment(
  segment: string,
  dict: Map<string, QuDictionaryLookupEntry>,
  maxTermLen: number,
  termsOut: ParsedQueryTerm[],
  onModifier: (entry: QuDictionaryLookupEntry) => void,
): void {
  const len = segment.length;
  let pos = 0;

  const flushUnknown = (rawUnknown: string) => {
    const trimmed = rawUnknown.trim();
    if (!trimmed) return;
    // Check if whitespace-split subtokens are in dict individually
    const subParts = trimmed.split(/\s+/u).filter(Boolean);
    for (const part of subParts) {
      const dictEntry = dict.get(part);
      if (dictEntry) {
        if (dictEntry.entity_type === "modifier") onModifier(dictEntry);
        termsOut.push({
          text: dictEntry.term,
          entity_type: dictEntry.entity_type,
          required: dictEntry.required,
          weight: dictEntry.weight,
          ...(dictEntry.target_fields ? { target_fields: [...dictEntry.target_fields] } : {}),
        });
      } else {
        termsOut.push({
          text: part,
          entity_type: "product",
          required: true,
          weight: 2.0,
        });
      }
    }
  };

  let unknownBuf = "";
  while (pos < len) {
    if (segment[pos] === " ") {
      // Allow multi-word dict entries starting inside the remaining text
      let matchedMulti: QuDictionaryLookupEntry | null = null;
      const nextPos = pos + 1;
      const maxEnd = Math.min(len, nextPos + maxTermLen);
      for (let end = maxEnd; end > nextPos; end -= 1) {
        if (end < len && segment[end] !== " " && !isCjk(segment[end]!) && !isCjk(segment[end - 1]!)) {
          continue;
        }
        const candidate = segment.slice(nextPos, end);
        const found = dict.get(candidate);
        if (found) {
          matchedMulti = found;
          flushUnknown(unknownBuf);
          unknownBuf = "";
          if (found.entity_type === "modifier") onModifier(found);
          termsOut.push({
            text: found.term,
            entity_type: found.entity_type,
            required: found.required,
            weight: found.weight,
            ...(found.target_fields ? { target_fields: [...found.target_fields] } : {}),
          });
          pos = end;
          break;
        }
      }
      if (!matchedMulti) {
        flushUnknown(unknownBuf);
        unknownBuf = "";
        pos += 1;
      }
      continue;
    }

    let matched: QuDictionaryLookupEntry | null = null;
    const maxEnd = Math.min(len, pos + maxTermLen);
    for (let end = maxEnd; end > pos; end -= 1) {
      // Avoid cutting inside an ASCII alphanumeric word
      if (
        end < len &&
        segment[end] !== " " &&
        !isCjk(segment[end]!) &&
        !isCjk(segment[end - 1]!)
      ) {
        continue;
      }
      const prevIsAscii =
        pos > 0 && segment[pos - 1] !== " " && !isCjk(segment[pos - 1]!) && !isCjk(segment[pos]!);
      if (prevIsAscii) break;

      const candidate = segment.slice(pos, end);
      const found = dict.get(candidate);
      if (found) {
        matched = found;
        flushUnknown(unknownBuf);
        unknownBuf = "";
        if (found.entity_type === "modifier") onModifier(found);
        termsOut.push({
          text: found.term,
          entity_type: found.entity_type,
          required: found.required,
          weight: found.weight,
          ...(found.target_fields ? { target_fields: [...found.target_fields] } : {}),
        });
        pos = end;
        break;
      }
    }
    if (!matched) {
      unknownBuf += segment[pos]!;
      pos += 1;
    }
  }
  flushUnknown(unknownBuf);
}

/**
 * Lightweight built-in Query Understanding engine (< 2ms, zero Node deps).
 * Uses project dictionary entries (brands, models, categories, products,
 * attributes, modifiers, stopwords) + regex price/range extraction.
 */
export function runBuiltinQu(
  rawQuery: string,
  effectiveQuery: string,
  config?: Partial<Pick<DeliveredQuConfig, "dictionary">> | null,
): ParsedQuery {
  const normalized = normalizeQuery(effectiveQuery);
  const { cleaned, filters } = extractNumericFilters(normalized);
  const dict = buildDictionaryMap(config?.dictionary);
  let maxTermLen = 1;
  for (const key of dict.keys()) {
    if (key.length > maxTermLen) maxTermLen = key.length;
  }

  const terms: ParsedQueryTerm[] = [];
  let extractedSort: { field: string; order: "asc" | "desc" } | null = null;
  const onModifier = (entry: QuDictionaryLookupEntry) => {
    if (!extractedSort && entry.sort_field && entry.sort_order) {
      extractedSort = { field: entry.sort_field, order: entry.sort_order };
    }
  };

  if (cleaned.length > 0) {
    tokenizeSegment(cleaned, dict, maxTermLen, terms, onModifier);
  }

  return {
    raw_query: rawQuery,
    normalized_query: normalized,
    terms,
    ...(filters.length > 0 ? { extracted_filters: filters } : {}),
    extracted_sort: extractedSort,
  };
}
