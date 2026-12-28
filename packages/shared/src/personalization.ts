import { sha256Hex } from "./hash.js";

export type PersonalizationMode =
  | "off"
  | "builtin_lightweight"
  | "external_model"
  | "hybrid";

export type ProfileMergeMode = "merge" | "override";

export type UserProfileSource =
  | "external_http"
  | "telemetry_builtin"
  | "request_inline"
  | "none";

export type PersonalizationProfileMode =
  | "telemetry_builtin"
  | "external_http"
  | "request_inline";

export type ProfileResolutionStatus = "hit" | "miss" | "timeout_fallback";

export interface UserPreferenceWeight {
  key: string;
  weight: number;
}

export interface UserPriceBand {
  min?: number;
  max?: number;
  median?: number;
  p25?: number;
  p75?: number;
}

export interface UserProfileV1 {
  source: UserProfileSource;
  preferred_categories: UserPreferenceWeight[];
  preferred_brands: UserPreferenceWeight[];
  price_band?: UserPriceBand;
  tags: string[];
  custom_features?: Record<string, unknown>;
  interaction_count?: number;
  cohort?: string;
  /** Epoch ms of most recent interaction contributing to this profile. */
  updated_at?: string;
}

export interface UserRealtimeEventV1 {
  event: string;
  item_id?: string;
  category?: string;
  brand?: string;
  price?: number;
  ts?: string;
  dwell_ms?: number;
}

export interface PersonalizationConfigV1 {
  mode: PersonalizationMode;
  blend_weight: number;
  min_base_score_ratio: number;
  max_rank_boost: number;
  exact_intent_guard: boolean;
  exact_intent_factor: number;
  category_weight: number;
  brand_weight: number;
  price_band_weight: number;
  session_intent_weight: number;
  purchased_demote_weight: number;
  profile_merge_mode: ProfileMergeMode;
  builtin_fallback: boolean;
}

export type PersonalizationPresetName =
  | "conservative"
  | "balanced"
  | "exploratory";

export const DEFAULT_PERSONALIZATION_CONFIG: PersonalizationConfigV1 = {
  mode: "off",
  blend_weight: 0.3,
  min_base_score_ratio: 0.55,
  max_rank_boost: 10,
  exact_intent_guard: true,
  exact_intent_factor: 0.25,
  category_weight: 0.35,
  brand_weight: 0.35,
  price_band_weight: 0.15,
  session_intent_weight: 0.15,
  purchased_demote_weight: 0,
  profile_merge_mode: "merge",
  builtin_fallback: true,
};

export const PERSONALIZATION_PRESETS: Record<
  PersonalizationPresetName,
  Partial<PersonalizationConfigV1> & { blend_weight: number }
> = {
  conservative: {
    blend_weight: 0.2,
    min_base_score_ratio: 0.6,
    max_rank_boost: 6,
    exact_intent_guard: true,
    exact_intent_factor: 0.2,
  },
  balanced: {
    blend_weight: 0.35,
    min_base_score_ratio: 0.55,
    max_rank_boost: 10,
    exact_intent_guard: true,
    exact_intent_factor: 0.25,
  },
  exploratory: {
    blend_weight: 0.5,
    min_base_score_ratio: 0.55,
    max_rank_boost: 12,
    exact_intent_guard: true,
    exact_intent_factor: 0.3,
  },
};

export interface DeliveredPersonalizationProvider {
  id: string;
  name?: string;
  mode: PersonalizationProfileMode;
  endpoint_url?: string | null;
  /** Decrypted auth header string included only in scoped delivery payloads. */
  auth_header?: string | null;
  timeout_ms: number;
  cache_ttl_sec: number;
  failure_policy: "fail_open";
  status: "active" | "inactive";
}

export interface DeliveredPersonalizationConfig {
  project_id: string;
  enabled: boolean;
  profile_merge_mode: ProfileMergeMode;
  builtin_enabled: boolean;
  builtin_fallback: boolean;
  providers: DeliveredPersonalizationProvider[];
  version: string;
}

export interface DeliveredUserProfileResponse {
  user_id_hash: string;
  profile: UserProfileV1 | null;
  realtime_events?: UserRealtimeEventV1[];
  known: boolean;
  updated_at: string | null;
}

export interface ItemPersonalizationTrace {
  item_id: string;
  base_rank: number;
  final_rank: number;
  /** Positive value means moved up (`base_rank - final_rank`). */
  rank_delta: number;
  base_score: number;
  personalization_score: number;
  personalization_delta: number;
  personalization_reasons: string[];
  floor_blocked?: boolean;
}

const HEX_64_RE = /^[0-9a-f]{64}$/iu;
const PII_KEY_RE =
  /^(?:phone|phone_number|mobile|mobile_number|email|e_mail|name|full_name|first_name|last_name|real_name|id_card|national_id|address|user_id|raw_user_id)$/iu;

/**
 * Deterministic user hash for `tel_user_profiles` keys:
 * - accepts a raw user/unit id (returns its SHA-256 hex digest), or
 * - accepts an already SHA-256 64-hex digest (lowercased, idempotent).
 */
export function computeUserIdHash(input: string): string {
  const trimmed = input.trim();
  if (HEX_64_RE.test(trimmed)) return trimmed.toLowerCase();
  return sha256Hex(trimmed);
}

export function resolveUserIdHash(
  ctx: { user_id_hash?: string; user_id?: string } | null | undefined,
): string | null {
  if (!ctx) return null;
  if (typeof ctx.user_id_hash === "string" && ctx.user_id_hash.trim() !== "") {
    return computeUserIdHash(ctx.user_id_hash);
  }
  if (typeof ctx.user_id === "string" && ctx.user_id.trim() !== "") {
    return computeUserIdHash(ctx.user_id);
  }
  return null;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function sanitizePreferences(raw: unknown): UserPreferenceWeight[] {
  if (!Array.isArray(raw)) return [];
  const byKey = new Map<string, number>();
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.key !== "string") continue;
    const key = entry.key.trim().slice(0, 128);
    if (!key || typeof entry.weight !== "number" || !Number.isFinite(entry.weight)) continue;
    const weight = clamp01(entry.weight);
    byKey.set(key, Math.max(byKey.get(key) ?? 0, weight));
  }
  return [...byKey.entries()]
    .map(([key, weight]) => ({ key, weight: Math.round(weight * 10000) / 10000 }))
    .sort((a, b) => b.weight - a.weight || a.key.localeCompare(b.key))
    .slice(0, 20);
}

function sanitizePriceBand(raw: unknown): UserPriceBand | undefined {
  if (!isRecord(raw)) return undefined;
  const band: UserPriceBand = {};
  for (const key of ["min", "max", "median", "p25", "p75"] as const) {
    const value = raw[key];
    if (typeof value === "number" && Number.isFinite(value)) band[key] = value;
  }
  return Object.keys(band).length > 0 ? band : undefined;
}

function sanitizeCustomFeatures(raw: unknown): Record<string, unknown> | undefined {
  if (!isRecord(raw)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (PII_KEY_RE.test(key)) continue;
    if (value === null || ["string", "number", "boolean"].includes(typeof value)) {
      if (typeof value !== "number" || Number.isFinite(value)) out[key] = value;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

const PROFILE_SOURCES = new Set<UserProfileSource>([
  "external_http",
  "telemetry_builtin",
  "request_inline",
  "none",
]);

export function sanitizeUserProfile(input: unknown): UserProfileV1 | null {
  if (!isRecord(input)) return null;
  const source: UserProfileSource =
    typeof input.source === "string" && PROFILE_SOURCES.has(input.source as UserProfileSource)
      ? (input.source as UserProfileSource)
      : "request_inline";
  const tags = Array.isArray(input.tags)
    ? [
        ...new Set(
          input.tags
            .filter((t): t is string => typeof t === "string")
            .map((t) => t.trim().slice(0, 64))
            .filter(Boolean),
        ),
      ].slice(0, 20)
    : [];
  const priceBand = sanitizePriceBand(input.price_band);
  const customFeatures = sanitizeCustomFeatures(input.custom_features);
  const profile: UserProfileV1 = {
    source,
    preferred_categories: sanitizePreferences(input.preferred_categories),
    preferred_brands: sanitizePreferences(input.preferred_brands),
    ...(priceBand ? { price_band: priceBand } : {}),
    tags,
  };
  if (customFeatures) profile.custom_features = customFeatures;
  if (
    typeof input.interaction_count === "number" &&
    Number.isFinite(input.interaction_count) &&
    input.interaction_count >= 0
  ) {
    profile.interaction_count = Math.floor(input.interaction_count);
  }
  if (typeof input.cohort === "string" && input.cohort.trim()) {
    profile.cohort = input.cohort.trim().slice(0, 32);
  }
  if (typeof input.updated_at === "string" && input.updated_at.trim()) {
    profile.updated_at = input.updated_at;
  }
  return profile;
}

export function mergeUserProfiles(
  base: UserProfileV1,
  inline: UserProfileV1,
  mode: ProfileMergeMode,
): UserProfileV1 {
  if (mode === "override") {
    return { ...inline, preferred_categories: [...inline.preferred_categories], preferred_brands: [...inline.preferred_brands], tags: [...inline.tags] };
  }
  return {
    ...base,
    source: inline.source,
    preferred_categories: sanitizePreferences([
      ...inline.preferred_categories,
      ...base.preferred_categories,
    ]),
    preferred_brands: sanitizePreferences([
      ...inline.preferred_brands,
      ...base.preferred_brands,
    ]),
    price_band: inline.price_band ?? base.price_band,
    tags: [...new Set([...base.tags, ...inline.tags])].slice(0, 20),
    ...(inline.custom_features || base.custom_features
      ? { custom_features: { ...base.custom_features, ...inline.custom_features } }
      : {}),
    ...(inline.interaction_count !== undefined
      ? { interaction_count: inline.interaction_count }
      : base.interaction_count !== undefined
        ? { interaction_count: base.interaction_count }
        : {}),
    ...(inline.cohort ? { cohort: inline.cohort } : base.cohort ? { cohort: base.cohort } : {}),
  };
}

export function hasProfileAffinitySignals(profile: UserProfileV1 | null | undefined): boolean {
  if (!profile) return false;
  return (
    (profile.preferred_categories?.length ?? 0) > 0 ||
    (profile.preferred_brands?.length ?? 0) > 0
  );
}

export interface UserItemCrossFeatures {
  brand_match_score: number;
  category_match_score: number;
  price_zscore_to_user: number | null;
}

function matchPreferenceWeight(
  prefs: UserPreferenceWeight[] | undefined,
  target: string | null | undefined,
): number {
  if (!Array.isArray(prefs) || prefs.length === 0 || !target) return 0;
  const needle = target.trim().toLowerCase();
  if (!needle) return 0;
  for (const pref of prefs) {
    if (pref && typeof pref.key === "string" && pref.key.trim().toLowerCase() === needle) {
      return Math.round(clamp01(Number.isFinite(pref.weight) ? pref.weight : 0) * 10000) / 10000;
    }
  }
  return 0;
}

/**
 * Computes de-identified user-item cross features for personalized LTR sample export:
 * - `brand_match_score` / `category_match_score`: normalized preference weight in [0,1] (0 on miss/unknown)
 * - `price_zscore_to_user`: standardized deviation from user's preferred price band median, or null when insufficient
 */
export function computeUserItemCrossFeatures(
  profile: UserProfileV1 | null | undefined,
  item: { brand?: string | null; category?: string | null; price?: number | null },
): UserItemCrossFeatures {
  const brandMatch = matchPreferenceWeight(profile?.preferred_brands, item.brand);
  const categoryMatch = matchPreferenceWeight(profile?.preferred_categories, item.category);
  let priceZ: number | null = null;
  const band = profile?.price_band;
  const price = item.price;
  if (band && typeof price === "number" && Number.isFinite(price)) {
    const median =
      typeof band.median === "number" && Number.isFinite(band.median)
        ? band.median
        : typeof band.min === "number" && typeof band.max === "number"
          ? (band.min + band.max) / 2
          : null;
    if (median !== null && median > 0) {
      let scale = median * 0.2;
      if (typeof band.p75 === "number" && typeof band.p25 === "number" && band.p75 > band.p25) {
        scale = (band.p75 - band.p25) / 1.349;
      } else if (typeof band.max === "number" && typeof band.min === "number" && band.max > band.min) {
        scale = (band.max - band.min) / 4;
      }
      scale = Math.max(1, scale);
      priceZ = Math.round(((price - median) / scale) * 10000) / 10000;
    }
  }
  return {
    brand_match_score: brandMatch,
    category_match_score: categoryMatch,
    price_zscore_to_user: priceZ,
  };
}
