import { normalizeQuery } from "@verqua/shared";
import { isBlockedQuery } from "../pipeline/hooks.js";
import type { CompiledBlocklist } from "../types.js";
import { buildPinyinKeys, isAsciiPinyinPrefix } from "./pinyin.js";
import {
  DEFAULT_SUGGEST_WEIGHTS,
  type SuggestItem,
  type SuggestSnapshotEntry,
  type SuggestWeights,
} from "./types.js";

function normalizePrefix(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/gu, " ");
}

function normalizeWeights(weights?: Partial<SuggestWeights>): SuggestWeights {
  const pv = Number.isFinite(weights?.pv) ? Math.max(0, weights!.pv!) : DEFAULT_SUGGEST_WEIGHTS.pv;
  const ctr = Number.isFinite(weights?.ctr) ? Math.max(0, weights!.ctr!) : DEFAULT_SUGGEST_WEIGHTS.ctr;
  const manual = Number.isFinite(weights?.manual)
    ? Math.max(0, weights!.manual!)
    : DEFAULT_SUGGEST_WEIGHTS.manual;
  const sum = pv + ctr + manual;
  if (sum <= 0) return { ...DEFAULT_SUGGEST_WEIGHTS };
  return { pv: pv / sum, ctr: ctr / sum, manual: manual / sum };
}

export function roundSuggestScore(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function isSuggestTermBlocked(
  text: string,
  blocklist: CompiledBlocklist | null | undefined,
): boolean {
  if (!blocklist) return false;
  return isBlockedQuery(blocklist, normalizeQuery(text));
}

export function matchBuiltinSuggest(
  snapshot: readonly SuggestSnapshotEntry[],
  rawPrefix: string,
  limit: number,
  blocklist: CompiledBlocklist | null | undefined,
  weights?: Partial<SuggestWeights>,
): SuggestItem[] {
  const prefix = normalizePrefix(rawPrefix);
  if (!prefix || limit <= 0 || snapshot.length === 0) return [];

  const w = normalizeWeights(weights);
  const checkPinyin = isAsciiPinyinPrefix(prefix);
  const maxLogPv = Math.max(
    1,
    ...snapshot.map((entry) => Math.log1p(Math.max(0, entry.pv || 0))),
  );
  const maxBoost = Math.max(
    1,
    ...snapshot.map((entry) => Math.max(0, entry.manual_boost || 0)),
  );

  const scored: Array<{ item: SuggestItem; rankScore: number }> = [];
  const seen = new Set<string>();

  for (const entry of snapshot) {
    const text = entry.text.trim();
    if (!text) continue;
    const lowered = text.toLowerCase();
    if (seen.has(lowered)) continue;
    if (isSuggestTermBlocked(text, blocklist)) continue;

    let tier = 0;
    if (lowered.startsWith(prefix)) {
      tier = 3;
    } else if (lowered.includes(prefix)) {
      tier = 2;
    } else if (checkPinyin || (entry.pinyin_override && entry.pinyin_override.trim().length > 0)) {
      const keys = buildPinyinKeys(text, entry.pinyin_override);
      if (
        (keys.initials && keys.initials.startsWith(prefix)) ||
        (keys.full && keys.full.startsWith(prefix))
      ) {
        tier = 1;
      }
    }

    if (tier === 0) continue;
    seen.add(lowered);

    const normLogPv = Math.log1p(Math.max(0, entry.pv || 0)) / maxLogPv;
    const normCtr = Math.min(1, Math.max(0, entry.ctr || 0));
    const normBoost = Math.min(1, Math.max(0, entry.manual_boost || 0) / maxBoost);
    const quality = w.pv * normLogPv + w.ctr * normCtr + w.manual * normBoost;
    const score = roundSuggestScore(tier + quality);

    const item: SuggestItem = {
      text,
      score,
      source: entry.source === "dictionary" ? "builtin_dictionary" : "builtin_telemetry",
      ...(entry.category ? { metadata: { category: entry.category } } : {}),
    };
    scored.push({ item, rankScore: score });
  }

  scored.sort((a, b) => {
    if (b.rankScore !== a.rankScore) return b.rankScore - a.rankScore;
    if (a.item.text.length !== b.item.text.length) {
      return a.item.text.length - b.item.text.length;
    }
    return a.item.text.localeCompare(b.item.text);
  });

  return scored.slice(0, limit).map((row) => row.item);
}
