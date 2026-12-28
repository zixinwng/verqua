import type { UserContext, UserProfileV1 } from "@verqua/shared";

const BASE_CONTEXT_KEYS = [
  "user_id",
  "user_id_hash",
  "session_id",
  "device",
  "locale",
  "market",
  "cohort",
] as const;

/**
 * Filters outgoing `user_context` for HTTP scoring endpoints per endpoint policy:
 * - `supports_personalization === undefined` (unspecified): pass through unchanged for backward compatibility.
 * - `false`: strip `profile`, `realtime_events` and `extra`, keep lightweight identity/context fields.
 * - `true` with non-empty `profile_fields`: keep only whitelisted `profile` keys plus `source`.
 * - `true` with empty `profile_fields`: pass full `profile` (same empty-whitelist convention as `feature_fields`).
 */
export function filterUserContextForRankingEndpoint(
  ctx: UserContext | undefined,
  options: { supports_personalization?: boolean; profile_fields?: string[] },
): UserContext | undefined {
  if (!ctx) return undefined;
  if (options.supports_personalization === undefined) return ctx;

  if (options.supports_personalization !== true) {
    const out: UserContext = {};
    for (const key of BASE_CONTEXT_KEYS) {
      const value = ctx[key];
      if (value !== undefined) {
        (out as Record<string, unknown>)[key] = value;
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }

  const whitelist = options.profile_fields;
  let profile: UserProfileV1 | undefined = ctx.profile;
  if (profile && Array.isArray(whitelist) && whitelist.length > 0) {
    const allowed = new Set(whitelist);
    const source: UserProfileV1["source"] = profile.source ?? "request_inline";
    const nextProfile: Partial<UserProfileV1> = { source };
    if (allowed.has("preferred_categories") && profile.preferred_categories !== undefined) {
      nextProfile.preferred_categories = [...profile.preferred_categories];
    }
    if (allowed.has("preferred_brands") && profile.preferred_brands !== undefined) {
      nextProfile.preferred_brands = [...profile.preferred_brands];
    }
    if (allowed.has("price_band") && profile.price_band !== undefined) {
      nextProfile.price_band = { ...profile.price_band };
    }
    if (allowed.has("tags") && profile.tags !== undefined) {
      nextProfile.tags = [...profile.tags];
    }
    if (allowed.has("custom_features") && profile.custom_features !== undefined) {
      nextProfile.custom_features = { ...profile.custom_features };
    }
    if (allowed.has("interaction_count") && profile.interaction_count !== undefined) {
      nextProfile.interaction_count = profile.interaction_count;
    }
    if (allowed.has("cohort") && profile.cohort !== undefined) {
      nextProfile.cohort = profile.cohort;
    }
    profile = nextProfile as UserProfileV1;
  }

  return {
    ...ctx,
    ...(profile ? { profile } : {}),
  };
}
