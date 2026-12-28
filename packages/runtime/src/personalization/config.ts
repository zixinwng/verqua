import {
  DEFAULT_PERSONALIZATION_CONFIG,
  type PersonalizationConfigV1,
  type PersonalizationMode,
  type ProfileMergeMode,
} from "@verqua/shared";

const MODES = new Set<PersonalizationMode>([
  "off",
  "builtin_lightweight",
  "external_model",
  "hybrid",
]);

function numberInRange(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export function resolvePersonalizationConfig(
  params: Record<string, unknown> | undefined,
): PersonalizationConfigV1 {
  const p = params ?? {};
  const rawMode = p.personalization_mode ?? p.mode;
  const mode: PersonalizationMode =
    typeof rawMode === "string" && MODES.has(rawMode as PersonalizationMode)
      ? (rawMode as PersonalizationMode)
      : DEFAULT_PERSONALIZATION_CONFIG.mode;
  return {
    mode,
    blend_weight: numberInRange(
      p.blend_weight,
      DEFAULT_PERSONALIZATION_CONFIG.blend_weight,
      0,
      1,
    ),
    min_base_score_ratio: numberInRange(
      p.min_base_score_ratio,
      DEFAULT_PERSONALIZATION_CONFIG.min_base_score_ratio,
      0,
      1,
    ),
    max_rank_boost: Math.floor(
      numberInRange(
        p.max_rank_boost,
        DEFAULT_PERSONALIZATION_CONFIG.max_rank_boost,
        0,
        1000,
      ),
    ),
    exact_intent_guard:
      typeof p.exact_intent_guard === "boolean"
        ? p.exact_intent_guard
        : DEFAULT_PERSONALIZATION_CONFIG.exact_intent_guard,
    exact_intent_factor: numberInRange(
      p.exact_intent_factor,
      DEFAULT_PERSONALIZATION_CONFIG.exact_intent_factor,
      0,
      1,
    ),
    category_weight: numberInRange(
      p.category_weight,
      DEFAULT_PERSONALIZATION_CONFIG.category_weight,
      0,
      10,
    ),
    brand_weight: numberInRange(
      p.brand_weight,
      DEFAULT_PERSONALIZATION_CONFIG.brand_weight,
      0,
      10,
    ),
    price_band_weight: numberInRange(
      p.price_band_weight,
      DEFAULT_PERSONALIZATION_CONFIG.price_band_weight,
      0,
      10,
    ),
    session_intent_weight: numberInRange(
      p.session_intent_weight,
      DEFAULT_PERSONALIZATION_CONFIG.session_intent_weight,
      0,
      10,
    ),
    purchased_demote_weight: numberInRange(
      p.purchased_demote_weight,
      DEFAULT_PERSONALIZATION_CONFIG.purchased_demote_weight,
      0,
      1,
    ),
    profile_merge_mode: (p.profile_merge_mode === "override"
      ? "override"
      : "merge") as ProfileMergeMode,
    builtin_fallback:
      typeof p.builtin_fallback === "boolean"
        ? p.builtin_fallback
        : DEFAULT_PERSONALIZATION_CONFIG.builtin_fallback,
  };
}
