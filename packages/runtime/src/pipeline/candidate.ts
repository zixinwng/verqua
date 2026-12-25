import type { SearchAdapterItem, SearchItem } from "../types.js";
import type { Candidate, CandidateView } from "./types.js";

export function cloneSearchItem(item: SearchItem): SearchItem {
  return {
    ...item,
    attributes: { ...item.attributes },
    raw: { ...item.raw },
  };
}

export function normalizeAdapterItem(raw: SearchAdapterItem, rank = 1): SearchItem {
  return {
    item_id: raw.item_id,
    title: raw.title ?? raw.item_id,
    score: typeof raw.score === "number" && Number.isFinite(raw.score) ? raw.score : 0,
    rank,
    category: raw.category ?? null,
    brand: raw.brand ?? null,
    shop_id: raw.shop_id ?? null,
    price: typeof raw.price === "number" ? raw.price : null,
    image_url: raw.image_url ?? null,
    attributes: raw.attributes ?? {},
    raw: raw.raw ?? {},
  };
}

export function candidateFromItem(
  item: SearchItem,
  source: string,
  sourceOrder: number,
  origin: "organic" | "ad" = "organic",
): Candidate {
  return {
    item: cloneSearchItem(item),
    source,
    source_order: sourceOrder,
    score: item.score,
    origin,
  };
}

export function candidatesFromAdapterItems(
  rawItems: SearchAdapterItem[],
  source: string,
  startOrder: number,
  origin: "organic" | "ad" = "organic",
): Candidate[] {
  const candidates: Candidate[] = [];
  let order = startOrder;
  for (const raw of rawItems) {
    if (!raw || typeof raw.item_id !== "string" || raw.item_id === "") continue;
    candidates.push(
      candidateFromItem(normalizeAdapterItem(raw), source, order, origin),
    );
    order += 1;
  }
  return candidates;
}

export function mergeCandidateBatch(
  existing: Candidate[],
  incoming: Candidate[],
): Candidate[] {
  const merged = existing.map((candidate) => ({ ...candidate }));
  const index = new Map<string, number>();
  merged.forEach((candidate, i) => index.set(candidate.item.item_id, i));
  for (const candidate of incoming) {
    const id = candidate.item.item_id;
    const at = index.get(id);
    if (at === undefined) {
      index.set(id, merged.length);
      merged.push(candidate);
      continue;
    }
    const current = merged[at]!;
    if (candidate.score > current.score) {
      merged[at] = {
        ...candidate,
        source_order: current.source_order,
        origin: current.origin,
      };
    }
  }
  return merged;
}

export function toCandidateView(candidate: Candidate): CandidateView {
  return {
    item_id: candidate.item.item_id,
    title: candidate.item.title,
    score: candidate.score,
    category: candidate.item.category,
    brand: candidate.item.brand,
    shop_id: candidate.item.shop_id,
    price: candidate.item.price,
    attributes: { ...candidate.item.attributes },
    origin: candidate.origin,
    source_order: candidate.source_order,
    ...(candidate.demoted ? { demoted: true } : {}),
  };
}

export function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function finalizeCandidates(candidates: Candidate[], topK: number): SearchItem[] {
  const limit = Math.max(1, Math.trunc(topK));
  return candidates.slice(0, limit).map((candidate, index) => {
    const item = cloneSearchItem(candidate.item);
    item.score = round6(candidate.score);
    item.rank = index + 1;
    if (candidate.sub_scores) {
      item.sub_scores = { ...candidate.sub_scores };
    }
    return item;
  });
}
