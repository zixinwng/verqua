import { hasProfileAffinitySignals, type UserProfileV1 } from "@verqua/shared";
import { resolvePersonalizationConfig } from "./config.js";
import type { RerankProvider } from "../pipeline/types.js";

export const BUILTIN_LIGHTWEIGHT_PROVIDER_NAME = "builtin_lightweight";

const SESSION_WINDOW_MS = 30 * 60 * 1000;

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function formatReasonWeight(value: number): string {
  return round6(value).toFixed(4).replace(/0+$/u, "").replace(/\.$/u, "");
}

function weightMap(entries: Array<{ key: string; weight: number }> | undefined): Map<string, number> {
  const map = new Map<string, number>();
  let max = 0;
  for (const entry of entries ?? []) {
    if (!entry || typeof entry.key !== "string") continue;
    const w = Math.min(1, Math.max(0, entry.weight));
    map.set(entry.key, Math.max(map.get(entry.key) ?? 0, w));
    if (w > max) max = w;
  }
  if (max > 0) {
    for (const [key, value] of map) map.set(key, value / max);
  }
  return map;
}

function priceBandScore(
  price: number | null,
  profile: UserProfileV1 | undefined,
): { score: number; inBand: boolean } {
  const band = profile?.price_band;
  if (
    price === null ||
    !band ||
    band.min === undefined ||
    band.max === undefined ||
    !Number.isFinite(price)
  ) {
    return { score: 0.5, inBand: false };
  }
  if (price >= band.min && price <= band.max) return { score: 1, inBand: true };
  const scale =
    band.median !== undefined && band.median > 0
      ? band.median
      : Math.max(1, band.max - band.min);
  const distance = price < band.min ? band.min - price : price - band.max;
  return { score: Math.exp(-distance / scale), inBand: false };
}

export const BUILTIN_LIGHTWEIGHT_RERANK_PROVIDER: RerankProvider = {
  async rerank(input) {
    const params = input.params ?? {};
    const config = resolvePersonalizationConfig(params);
    const mode =
      typeof params.personalization_mode === "string"
        ? params.personalization_mode
        : "builtin_lightweight";
    const baseOrder = input.candidates.map((c) => ({ item_id: c.item_id, score: c.score }));

    if (mode === "off") {
      return {
        order: baseOrder,
        personalization: { skipped: true, skipped_reason: "mode_off" },
      };
    }

    const userContext = input.user_context;
    const profile = userContext?.profile;
    const cohort = userContext?.cohort ?? profile?.cohort;
    const realtime = userContext?.realtime_events ?? [];

    const validTimestamps = realtime
      .map((event) => (event.ts ? Date.parse(event.ts) : NaN))
      .filter((ms) => Number.isFinite(ms));
    const refMs = validTimestamps.length > 0 ? Math.max(...validTimestamps) : 0;

    const sessionCategoryCounts = new Map<string, number>();
    const sessionBrands = new Set<string>();
    const purchasedIds = new Set<string>();
    for (const event of realtime) {
      const eventTs = event.ts ? Date.parse(event.ts) : NaN;
      const isRecent =
        !Number.isFinite(eventTs) || refMs === 0 || refMs - eventTs <= SESSION_WINDOW_MS;
      if (event.event === "conversion" && event.item_id) {
        purchasedIds.add(event.item_id);
      }
      if (!isRecent) continue;
      if (event.event !== "click" && event.event !== "conversion") continue;
      if (event.category) {
        sessionCategoryCounts.set(
          event.category,
          (sessionCategoryCounts.get(event.category) ?? 0) + 1,
        );
      }
      if (event.brand) sessionBrands.add(event.brand);
    }

    const telemetryColdStart =
      profile?.source === "telemetry_builtin" &&
      (profile.interaction_count ?? 0) < 3;
    if (
      cohort === "cold_start" ||
      telemetryColdStart
    ) {
      return {
        order: baseOrder,
        personalization: { skipped: true, skipped_reason: "cold_start" },
      };
    }

    if (profile && cohort === "cold_start" && !hasProfileAffinitySignals(profile)) {
      return {
        order: baseOrder,
        personalization: { skipped: true, skipped_reason: "cold_start" },
      };
    }

    if (!hasProfileAffinitySignals(profile) && sessionCategoryCounts.size === 0) {
      return {
        order: baseOrder,
        personalization: { skipped: true, skipped_reason: "no_profile_signal" },
      };
    }

    const categoryPrefs = weightMap(profile?.preferred_categories);
    const brandPrefs = weightMap(profile?.preferred_brands);

    const details: Record<
      string,
      { personalization_score: number; personalization_reasons: string[] }
    > = {};

    for (const candidate of input.candidates) {
      const category = candidate.category;
      const brand = candidate.brand;
      const catPref = category ? (categoryPrefs.get(category) ?? 0) : 0;
      const brandPref = brand ? (brandPrefs.get(brand) ?? 0) : 0;
      const sessionCatHit = Boolean(category && sessionCategoryCounts.has(category));
      const sessionBrandHit = Boolean(brand && sessionBrands.has(brand));

      const categoryDim = category ? Math.min(1, 0.6 * catPref + 0.4 * (sessionCatHit ? 1 : 0)) : 0;
      const brandDim = brandPref;
      const priceResult = priceBandScore(candidate.price, profile);
      const sessionRaw = Math.min(
        1,
        (sessionCatHit ? 0.7 : 0) + (sessionBrandHit ? 0.3 : 0),
      );
      const purchasedPenalty =
        config.purchased_demote_weight > 0 && purchasedIds.has(candidate.item_id)
          ? config.purchased_demote_weight
          : 0;
      const sessionDim = Math.max(0, sessionRaw - purchasedPenalty);

      const persRaw =
        config.category_weight * categoryDim +
        config.brand_weight * brandDim +
        config.price_band_weight * priceResult.score +
        config.session_intent_weight * sessionDim;

      const weightedReasons: Array<{ text: string; weight: number }> = [];
      if (brand && brandDim > 0) {
        weightedReasons.push({
          text: `brand_affinity:${brand}(+${formatReasonWeight(config.brand_weight * brandDim)})`,
          weight: config.brand_weight * brandDim,
        });
      }
      if (category && categoryDim > 0) {
        weightedReasons.push({
          text: `category_affinity:${category}(+${formatReasonWeight(config.category_weight * categoryDim)})`,
          weight: config.category_weight * categoryDim,
        });
      }
      if (category && sessionCatHit) {
        const contrib = config.session_intent_weight * sessionDim;
        weightedReasons.push({
          text: `recent_click_category:${category}(+${formatReasonWeight(contrib)})`,
          weight: contrib,
        });
      }
      if (priceResult.inBand && config.price_band_weight * priceResult.score > 0) {
        weightedReasons.push({
          text: `price_band_match(+${formatReasonWeight(config.price_band_weight * priceResult.score)})`,
          weight: config.price_band_weight * priceResult.score,
        });
      }
      weightedReasons.sort((a, b) => b.weight - a.weight);
      const reasons = weightedReasons.slice(0, 4).map((entry) => entry.text);
      if (purchasedPenalty > 0) {
        reasons.push(
          `purchased_item_demote(-${formatReasonWeight(config.purchased_demote_weight)})`,
        );
      }

      details[candidate.item_id] = {
        personalization_score: round6(Math.max(0, persRaw)),
        personalization_reasons: reasons,
      };
    }

    return {
      order: baseOrder,
      personalization: { details },
    };
  },
};

export function createBuiltinLightweightRerankProvider(): RerankProvider {
  return BUILTIN_LIGHTWEIGHT_RERANK_PROVIDER;
}
