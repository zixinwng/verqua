import { resolveUserIdHash, sanitizeUserProfile } from "@verqua/shared";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function shortString(value: unknown, max = 128): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;
}

/**
 * Produces a de-identified user context snapshot containing ONLY `user_id_hash`,
 * `cohort`, sanitized `profile` and bounded `realtime_events`. Raw `user_id`,
 * phone, email and name fields are never included.
 */
export function buildSanitizedUserSnapshot(
  input: unknown,
): Record<string, unknown> | null {
  if (!isRecord(input)) return null;
  const src = isRecord(input.user_context) ? input.user_context : input;
  const profile = src.profile !== undefined ? sanitizeUserProfile(src.profile) : null;
  const cohort = shortString(src.cohort, 32) ?? profile?.cohort;
  const userIdHash = resolveUserIdHash({
    ...(shortString(src.user_id_hash, 128) ? { user_id_hash: shortString(src.user_id_hash, 128)! } : {}),
    ...(shortString(src.user_id, 128) ? { user_id: shortString(src.user_id, 128)! } : {}),
  });

  const realtimeRaw = Array.isArray(src.realtime_events) ? src.realtime_events.slice(0, 10) : [];
  const realtime: Array<Record<string, unknown>> = [];
  for (const entry of realtimeRaw) {
    if (!isRecord(entry) || !shortString(entry.event, 32)) continue;
    const ev: Record<string, unknown> = { event: shortString(entry.event, 32) };
    for (const key of ["item_id", "category", "brand"] as const) {
      const v = shortString(entry[key], 128);
      if (v) ev[key] = v;
    }
    const price = finiteNumber(entry.price);
    if (price !== undefined) ev.price = price;
    const ts = shortString(entry.ts, 40);
    if (ts) ev.ts = ts;
    realtime.push(ev);
  }

  return {
    ...(userIdHash ? { user_id_hash: userIdHash } : {}),
    ...(cohort ? { cohort } : {}),
    ...(profile ? { profile: { ...profile, ...(cohort ? { cohort } : {}) } } : {}),
    ...(realtime.length > 0 ? { realtime_events: realtime } : {}),
  };
}

/**
 * Whitelists numeric rank/score deltas and short reason strings from
 * personalization trace entries, stripping any unexpected metadata fields.
 */
export function buildSanitizedPersonalizationTrace(
  input: unknown,
): Array<Record<string, unknown>> | null {
  const arr = Array.isArray(input) ? input : isRecord(input) && Array.isArray(input.items) ? input.items : null;
  if (!arr || arr.length === 0) return null;
  const out: Array<Record<string, unknown>> = [];
  for (const entry of arr) {
    if (!isRecord(entry)) continue;
    const row: Record<string, unknown> = {};
    const itemId = shortString(entry.item_id, 128);
    if (itemId) row.item_id = itemId;
    for (const key of [
      "base_rank",
      "final_rank",
      "rank_delta",
      "base_score",
      "personalization_score",
      "personalization_delta",
    ] as const) {
      const n = finiteNumber(entry[key]);
      if (n !== undefined) row[key] = n;
    }
    if (Array.isArray(entry.personalization_reasons)) {
      row.personalization_reasons = entry.personalization_reasons
        .map((r) => shortString(r, 120))
        .filter((r): r is string => Boolean(r))
        .slice(0, 6);
    }
    if (typeof entry.floor_blocked === "boolean") row.floor_blocked = entry.floor_blocked;
    if (Object.keys(row).length > 0) out.push(row);
    if (out.length >= 50) break;
  }
  return out.length > 0 ? out : null;
}
