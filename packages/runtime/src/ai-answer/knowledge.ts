/**
 * Multi-source KnowledgeSourceProvider & context assembler (AA-02).
 * Supports SERP Top-K, external HTTP retrievers (verqua_kb_v1 / opensearch_hybrid / dify / ragflow / custom_json),
 * and structured tool/policy sources (HTTP or configured static records).
 */

import { fetchWithTimeout } from "../http.js";
import type { SearchItem } from "../types.js";
import type {
  AiAnswerCitation,
  AiAnswerContextStrategy,
  AiAnswerSourceType,
  KnowledgeSourceRuntimeConfig,
  StructuredToolEntry,
} from "./types.js";

export interface RawEvidenceChunk {
  source_type: AiAnswerSourceType;
  source_id: string;
  source_slug: string;
  title: string;
  url?: string | null;
  snippet: string;
  score: number;
}

export interface KnowledgeSourceProvider {
  slug: string;
  sourceType: AiAnswerSourceType;
  retrieve(input: {
    query: string;
    serpItems: SearchItem[];
    topK: number;
    maxSnippetChars: number;
    fetchImpl: typeof fetch;
  }): Promise<RawEvidenceChunk[]>;
}

function truncate(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/gu, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(0, maxChars - 1))}…`;
}

function tokenOverlapScore(query: string, text: string): number {
  const q = query.trim().toLowerCase();
  const hay = text.toLowerCase();
  if (!q || !hay) return 0;
  if (hay.includes(q)) return 1;
  const parts = q
    .split(/[\s,，。？?、/|]+/u)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2);
  let hits = 0;
  for (const part of parts) {
    if (hay.includes(part)) hits += 1;
  }
  // CJK bigram fallback for continuous Chinese queries
  if (hits === 0 && q.length >= 2) {
    let bigrams = 0;
    for (let i = 0; i < q.length - 1; i += 1) {
      const bg = q.slice(i, i + 2);
      if (bg.trim().length < 2) continue;
      bigrams += 1;
      if (hay.includes(bg)) hits += 1;
    }
    if (bigrams > 0) return hits / bigrams;
  }
  return parts.length > 0 ? hits / parts.length : 0;
}

export function projectSerpItemSnippet(
  item: SearchItem,
  fieldWhitelist?: string[],
  maxSnippetChars = 240,
): string {
  const allowed =
    fieldWhitelist && fieldWhitelist.length > 0
      ? new Set(fieldWhitelist)
      : new Set(["title", "brand", "category", "price", "score"]);
  const parts: string[] = [];
  if (allowed.has("brand") && item.brand) parts.push(`品牌: ${item.brand}`);
  if (allowed.has("category") && item.category) parts.push(`类目: ${item.category}`);
  if (allowed.has("price") && item.price !== null && item.price !== undefined) {
    parts.push(`价格: ¥${item.price}`);
  }
  if (item.attributes && typeof item.attributes === "object") {
    for (const [k, v] of Object.entries(item.attributes)) {
      if (fieldWhitelist && fieldWhitelist.length > 0 && !allowed.has(k)) continue;
      if (v === null || v === undefined || v === "") continue;
      parts.push(`${k}: ${String(v)}`);
    }
  }
  if (parts.length === 0) {
    parts.push(item.title);
  }
  return truncate(parts.join("；"), maxSnippetChars);
}

function normalizeExternalItems(
  payload: unknown,
  preset: string,
  sourceSlug: string,
  weight: number,
  maxSnippetChars: number,
): RawEvidenceChunk[] {
  let list: unknown[] = [];
  if (Array.isArray(payload)) {
    list = payload;
  } else if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    if (Array.isArray(obj.items)) list = obj.items;
    else if (Array.isArray(obj.documents)) list = obj.documents;
    else if (Array.isArray(obj.records)) list = obj.records;
    else if (Array.isArray(obj.data)) list = obj.data;
    else if (obj.hits && typeof obj.hits === "object" && Array.isArray((obj.hits as { hits?: unknown[] }).hits)) {
      list = (obj.hits as { hits: unknown[] }).hits;
    } else if (obj.data && typeof obj.data === "object" && Array.isArray((obj.data as { chunks?: unknown[] }).chunks)) {
      list = (obj.data as { chunks: unknown[] }).chunks;
    }
  }

  const out: RawEvidenceChunk[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const raw = list[i];
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    const src =
      preset === "opensearch_hybrid" && entry._source && typeof entry._source === "object"
        ? (entry._source as Record<string, unknown>)
        : entry;
    const id = String(src.id ?? entry._id ?? src.doc_id ?? src.document_id ?? `${sourceSlug}_${i + 1}`);
    const title = String(src.title ?? src.document_name ?? src.name ?? id);
    const url = typeof src.url === "string" ? src.url : null;
    const snippetRaw = String(
      src.snippet ?? src.content ?? src.text ?? src.body ?? src.content_with_weight ?? title,
    );
    const rawScore = Number(entry.score ?? entry._score ?? src.score ?? src.similarity ?? 0.7);
    out.push({
      source_type: "external_kb",
      source_id: id,
      source_slug: sourceSlug,
      title,
      url,
      snippet: truncate(snippetRaw, maxSnippetChars),
      score: (Number.isFinite(rawScore) ? rawScore : 0.7) * weight,
    });
  }
  return out;
}

export function createKnowledgeSourceProvider(
  source: KnowledgeSourceRuntimeConfig,
  strategy?: AiAnswerContextStrategy,
): KnowledgeSourceProvider {
  const cfg = source.config ?? {};
  const weight = typeof cfg.weight === "number" && Number.isFinite(cfg.weight) ? cfg.weight : 1;
  const timeoutMs =
    typeof cfg.timeout_ms === "number" && Number.isFinite(cfg.timeout_ms)
      ? Math.max(100, Math.min(10_000, cfg.timeout_ms))
      : 1500;
  const defaultTopK =
    typeof cfg.top_k === "number" && Number.isFinite(cfg.top_k) ? Math.max(1, cfg.top_k) : 5;

  if (source.source_type === "serp_top_k") {
    return {
      slug: source.slug,
      sourceType: "serp_item",
      async retrieve({ serpItems, topK, maxSnippetChars }) {
        const limit = strategy?.serp_top_k ?? topK ?? defaultTopK;
        const whitelist = strategy?.field_whitelist ?? cfg.field_whitelist;
        return serpItems.slice(0, limit).map((item, idx) => ({
          source_type: "serp_item",
          source_id: item.item_id,
          source_slug: source.slug,
          title: item.title,
          url: null,
          snippet: projectSerpItemSnippet(item, whitelist, maxSnippetChars),
          score: (typeof item.score === "number" ? item.score : 1 - idx * 0.05) * weight,
        }));
      },
    };
  }

  if (source.source_type === "structured_tool_source") {
    return {
      slug: source.slug,
      sourceType: "tool",
      async retrieve({ query, topK, maxSnippetChars, fetchImpl }) {
        const limit = topK || defaultTopK;
        if (source.endpoint_url) {
          try {
            const headers: Record<string, string> = {
              "content-type": "application/json",
              accept: "application/json",
            };
            if (source.auth_header) headers.authorization = source.auth_header;
            const res = await fetchWithTimeout(
              fetchImpl,
              source.endpoint_url,
              {
                method: "POST",
                headers,
                body: JSON.stringify({ query, top_k: limit }),
              },
              timeoutMs,
            );
            if (!res.ok) return [];
            const payload = (await res.json()) as unknown;
            return normalizeExternalItems(
              payload,
              "custom_json",
              source.slug,
              weight,
              maxSnippetChars,
            )
              .map((c) => ({ ...c, source_type: "tool" as const }))
              .slice(0, limit);
          } catch {
            return [];
          }
        }
        const entries: StructuredToolEntry[] = Array.isArray(cfg.entries) ? cfg.entries : [];
        return entries
          .map((entry) => {
            const hay = `${entry.title} ${entry.snippet} ${(entry.keywords ?? []).join(" ")}`;
            const overlap = tokenOverlapScore(query, hay);
            return { entry, overlap };
          })
          .filter((row) => row.overlap > 0)
          .sort((a, b) => b.overlap - a.overlap)
          .slice(0, limit)
          .map(({ entry, overlap }) => ({
            source_type: "tool" as const,
            source_id: entry.id,
            source_slug: source.slug,
            title: entry.title,
            url: entry.url ?? null,
            snippet: truncate(entry.snippet, maxSnippetChars),
            score: overlap * weight,
          }));
      },
    };
  }

  // external_http_retriever
  return {
    slug: source.slug,
    sourceType: "external_kb",
    async retrieve({ query, topK, maxSnippetChars, fetchImpl }) {
      const limit = topK || defaultTopK;
      // Support embedded static docs for demo / local testing when no endpoint_url is configured
      if (!source.endpoint_url) {
        const entries: StructuredToolEntry[] = Array.isArray(cfg.entries) ? cfg.entries : [];
        return entries
          .map((entry) => {
            const hay = `${entry.title} ${entry.snippet} ${(entry.keywords ?? []).join(" ")}`;
            const overlap = tokenOverlapScore(query, hay);
            return { entry, overlap };
          })
          .filter((row) => row.overlap > 0)
          .sort((a, b) => b.overlap - a.overlap)
          .slice(0, limit)
          .map(({ entry, overlap }) => ({
            source_type: "external_kb" as const,
            source_id: entry.id,
            source_slug: source.slug,
            title: entry.title,
            url: entry.url ?? null,
            snippet: truncate(entry.snippet, maxSnippetChars),
            score: overlap * weight,
          }));
      }
      try {
        const headers: Record<string, string> = {
          "content-type": "application/json",
          accept: "application/json",
        };
        if (source.auth_header) headers.authorization = source.auth_header;
        const preset = source.provider_preset ?? "verqua_kb_v1";
        const body =
          preset === "dify"
            ? { query, retrieval_model: { top_k: limit } }
            : preset === "ragflow"
              ? { question: query, top_k: limit }
              : preset === "opensearch_hybrid"
                ? { query: { match: { content: query } }, size: limit }
                : { query, top_k: limit };
        const res = await fetchWithTimeout(
          fetchImpl,
          source.endpoint_url,
          { method: "POST", headers, body: JSON.stringify(body) },
          timeoutMs,
        );
        if (!res.ok) return [];
        const payload = (await res.json()) as unknown;
        return normalizeExternalItems(payload, preset, source.slug, weight, maxSnippetChars).slice(
          0,
          limit,
        );
      } catch {
        return [];
      }
    },
  };
}

export interface AssembledContext {
  citations: AiAnswerCitation[];
  serpContextText: string;
  externalKbContextText: string;
  toolContextText: string;
  sourcesUsed: string[];
  warnings: string[];
}

export async function assembleMultiSourceContext(input: {
  query: string;
  serpItems: SearchItem[];
  sources: KnowledgeSourceRuntimeConfig[];
  strategy?: AiAnswerContextStrategy;
  maxContextChars?: number;
  fetchImpl?: typeof fetch;
}): Promise<AssembledContext> {
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  const maxChars = input.strategy?.max_total_chars ?? input.maxContextChars ?? 6000;
  const maxSnippetChars = input.strategy?.max_snippet_chars ?? 320;
  const allowedSlugs =
    input.strategy?.source_slugs && input.strategy.source_slugs.length > 0
      ? new Set(input.strategy.source_slugs)
      : null;

  const activeSources = input.sources.filter(
    (s) => s.enabled && (!allowedSlugs || allowedSlugs.has(s.slug)),
  );

  // If no explicit sources are configured, default to serp_top_k so callers still get grounded output
  const effectiveSources: KnowledgeSourceRuntimeConfig[] =
    activeSources.length > 0
      ? activeSources
      : [
          {
            id: "builtin_serp",
            slug: "serp-top-k",
            name: "SERP Top-K",
            source_type: "serp_top_k",
            enabled: true,
            config: { top_k: input.strategy?.serp_top_k ?? 5, weight: 1 },
          },
        ];

  const warnings: string[] = [];
  const results = await Promise.all(
    effectiveSources.map(async (src) => {
      try {
        const provider = createKnowledgeSourceProvider(src, input.strategy);
        const topK =
          typeof src.config?.top_k === "number" && src.config.top_k > 0 ? src.config.top_k : 5;
        return await provider.retrieve({
          query: input.query,
          serpItems: input.serpItems,
          topK,
          maxSnippetChars,
          fetchImpl,
        });
      } catch (err) {
        warnings.push(
          `source_failed:${src.slug}:${err instanceof Error ? err.message : String(err)}`,
        );
        return [] as RawEvidenceChunk[];
      }
    }),
  );

  const flat = results.flat().sort((a, b) => b.score - a.score);
  const citations: AiAnswerCitation[] = [];
  const sourcesUsed = new Set<string>();
  const serpLines: string[] = [];
  const kbLines: string[] = [];
  const toolLines: string[] = [];

  let usedChars = 0;
  for (const chunk of flat) {
    const line = `[${citations.length + 1}] ${chunk.title}: ${chunk.snippet}`;
    if (citations.length > 0 && usedChars + line.length > maxChars) break;
    const index = citations.length + 1;
    citations.push({
      index,
      source_type: chunk.source_type,
      source_id: chunk.source_id,
      title: chunk.title,
      url: chunk.url ?? null,
      snippet: chunk.snippet,
      score: Math.round(chunk.score * 1000) / 1000,
    });
    sourcesUsed.add(chunk.source_slug);
    usedChars += line.length;
    if (chunk.source_type === "serp_item") serpLines.push(line);
    else if (chunk.source_type === "external_kb") kbLines.push(line);
    else toolLines.push(line);
  }

  return {
    citations,
    serpContextText: serpLines.length > 0 ? serpLines.join("\n") : "（无）",
    externalKbContextText: kbLines.length > 0 ? kbLines.join("\n") : "（无）",
    toolContextText: toolLines.length > 0 ? toolLines.join("\n") : "（无）",
    sourcesUsed: Array.from(sourcesUsed),
    warnings,
  };
}
