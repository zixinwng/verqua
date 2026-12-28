import { randomId, type PlatformDatabase } from "@verqua/platform";
import {
  computeUserIdHash,
  type UserPreferenceWeight,
  type UserPriceBand,
  type UserProfileV1,
  type UserRealtimeEventV1,
} from "@verqua/shared";
import { safeJson } from "./model.js";

export const USER_PROFILE_HALF_LIFE_DAYS = 7;
export const USER_PROFILE_LONG_DWELL_MS = 30_000;
export const USER_PROFILE_DEFAULT_TTL_DAYS = 30;
export const USER_PROFILE_MAX_PRICE_SAMPLES = 60;
export const USER_PROFILE_MAX_RECENT = 10;
export const USER_PROFILE_MAX_PURCHASED = 50;

const DAY_MS = 86_400_000;
const CLICK_WEIGHT = 1;
const LONG_DWELL_CLICK_WEIGHT = 2;
const CONVERSION_WEIGHT = 4;

export type UserCohort = "cold_start" | "warm" | "active";

export interface RecentInteractionEntry {
  item_id: string | null;
  category: string | null;
  brand: string | null;
  price: number | null;
  event: string;
  ts: string;
}

export interface TelemetryUserProfileSnapshot {
  user_id_hash: string;
  cohort: UserCohort;
  interaction_count: number;
  profile: UserProfileV1;
  recent_interactions: RecentInteractionEntry[];
  purchased_item_ids: string[];
  last_event_at: string;
  updated_at: string;
}

export interface UserProfileAggregationEvent {
  unit_id: string;
  event_name: string;
  occurred_at: string;
  item_id?: string | null;
  dwell_ms?: number | null;
  session_id?: string | null;
  props?: Record<string, unknown> | null;
  context?: Record<string, unknown> | null;
}

interface TelUserProfileRow {
  id: string;
  tenant_id: string;
  project_id: string;
  user_id_hash: string;
  cohort: string;
  interaction_count: number;
  category_weights_json: string;
  brand_weights_json: string;
  price_samples_json: string;
  recent_interactions_json: string;
  purchased_item_ids_json: string;
  last_decay_at: string;
  last_event_at: string;
  created_at: string;
  updated_at: string;
}

interface PriceSample {
  p: number;
  ts: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function cohortForInteractionCount(count: number): UserCohort {
  if (count < 3) return "cold_start";
  if (count < 20) return "warm";
  return "active";
}

function halfLifeFactor(fromMs: number, toMs: number): number {
  const elapsedDays = Math.max(0, toMs - fromMs) / DAY_MS;
  if (elapsedDays <= 0) return 1;
  return Math.pow(0.5, elapsedDays / USER_PROFILE_HALF_LIFE_DAYS);
}

function decayWeights(
  map: Record<string, number>,
  factor: number,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(map)) {
    const next = value * factor;
    if (next >= 0.001) out[key] = next;
  }
  return out;
}

function pruneWeightMap(
  map: Record<string, number>,
  limit = 20,
): Record<string, number> {
  return Object.fromEntries(
    Object.entries(map)
      .filter(([, value]) => value >= 0.001)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, limit),
  );
}

function normalizeTopN(
  map: Record<string, number>,
  nowMs: number,
  lastDecayMs: number,
  limit = 5,
): UserPreferenceWeight[] {
  const decayed = decayWeights(map, halfLifeFactor(lastDecayMs, nowMs));
  const entries = Object.entries(decayed).sort(
    (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
  );
  const max = entries[0]?.[1] ?? 0;
  if (max <= 0) return [];
  return entries.slice(0, limit).map(([key, weight]) => ({
    key,
    weight: Math.round((weight / max) * 10000) / 10000,
  }));
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const base = sorted[lo]!;
  const next = sorted[hi]!;
  return base + (next - base) * (pos - lo);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function computePriceBand(samples: PriceSample[]): UserPriceBand | undefined {
  if (samples.length === 0) return undefined;
  const values = samples.map((s) => s.p).sort((a, b) => a - b);
  return {
    min: round2(values[0]!),
    max: round2(values[values.length - 1]!),
    median: round2(quantile(values, 0.5)),
    p25: round2(quantile(values, 0.25)),
    p75: round2(quantile(values, 0.75)),
  };
}

function stringField(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 128);
  }
  return undefined;
}

function numberField(...values: unknown[]): number | undefined {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return undefined;
}

function foldUserEvents(
  row: TelUserProfileRow | undefined,
  orderedEvents: UserProfileAggregationEvent[],
  nowIso: string,
): Omit<TelUserProfileRow, "id" | "tenant_id" | "project_id" | "user_id_hash" | "created_at"> {
  let categoryWeights = row ? safeJson<Record<string, number>>(row.category_weights_json, {}) : {};
  let brandWeights = row ? safeJson<Record<string, number>>(row.brand_weights_json, {}) : {};
  let priceSamples = row ? safeJson<PriceSample[]>(row.price_samples_json, []) : [];
  let recent = row
    ? safeJson<RecentInteractionEntry[]>(row.recent_interactions_json, [])
    : [];
  let purchased = row ? safeJson<string[]>(row.purchased_item_ids_json, []) : [];
  let interactionCount = row?.interaction_count ?? 0;
  let prevDecayMs = row ? Date.parse(row.last_decay_at) || 0 : 0;
  let lastEventMs = row ? Date.parse(row.last_event_at) || 0 : 0;
  if (!Number.isFinite(prevDecayMs)) prevDecayMs = 0;

  for (const event of orderedEvents) {
    if (!["click", "conversion", "search"].includes(event.event_name)) continue;
    const eventMs = Date.parse(event.occurred_at);
    if (!Number.isFinite(eventMs)) continue;
    if (lastEventMs > 0) {
      const factor = halfLifeFactor(prevDecayMs, eventMs);
      categoryWeights = decayWeights(categoryWeights, factor);
      brandWeights = decayWeights(brandWeights, factor);
    }
    prevDecayMs = Math.max(prevDecayMs, eventMs);
    lastEventMs = Math.max(lastEventMs, eventMs);

    if (event.event_name === "search") continue;

    interactionCount += 1;
    const props = event.props ?? {};
    const context = event.context ?? {};
    const dwellMs = numberField(event.dwell_ms, props.dwell_ms) ?? 0;
    const weight =
      event.event_name === "conversion"
        ? CONVERSION_WEIGHT
        : dwellMs >= USER_PROFILE_LONG_DWELL_MS
          ? LONG_DWELL_CLICK_WEIGHT
          : CLICK_WEIGHT;
    const category = stringField(props.category, context.category);
    const brand = stringField(props.brand, context.brand);
    const price = numberField(props.price, props.item_price, context.price);
    if (category) categoryWeights[category] = (categoryWeights[category] ?? 0) + weight;
    if (brand) brandWeights[brand] = (brandWeights[brand] ?? 0) + weight;

    if (price !== undefined && price > 0) {
      priceSamples = [{ p: price, ts: new Date(eventMs).toISOString() }, ...priceSamples]
        .sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts))
        .slice(0, USER_PROFILE_MAX_PRICE_SAMPLES);
    }

    if (event.item_id) {
      recent = [
        {
          item_id: event.item_id,
          category: category ?? null,
          brand: brand ?? null,
          price: price ?? null,
          event: event.event_name,
          ts: new Date(eventMs).toISOString(),
        },
        ...recent,
      ].slice(0, USER_PROFILE_MAX_RECENT);
    }

    if (event.event_name === "conversion" && event.item_id) {
      purchased = [
        event.item_id,
        ...purchased.filter((id) => id !== event.item_id),
      ].slice(0, USER_PROFILE_MAX_PURCHASED);
    }
  }

  categoryWeights = pruneWeightMap(categoryWeights);
  brandWeights = pruneWeightMap(brandWeights);
  const lastEventIso =
    lastEventMs > 0
      ? new Date(lastEventMs).toISOString()
      : row?.last_event_at ?? nowIso;
  return {
    cohort: cohortForInteractionCount(interactionCount),
    interaction_count: interactionCount,
    category_weights_json: JSON.stringify(categoryWeights),
    brand_weights_json: JSON.stringify(brandWeights),
    price_samples_json: JSON.stringify(priceSamples),
    recent_interactions_json: JSON.stringify(recent),
    purchased_item_ids_json: JSON.stringify(purchased),
    last_decay_at: prevDecayMs > 0 ? new Date(prevDecayMs).toISOString() : nowIso,
    last_event_at: lastEventIso,
    updated_at: nowIso,
  };
}

export async function recordTelemetryUserEvents(
  db: PlatformDatabase,
  input: {
    tenantId: string;
    projectId: string;
    events: UserProfileAggregationEvent[];
    nowIso?: string;
  },
): Promise<number> {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const byHash = new Map<string, UserProfileAggregationEvent[]>();
  for (const event of input.events) {
    if (!event || typeof event.unit_id !== "string" || !event.unit_id.trim()) continue;
    if (!["click", "conversion", "search"].includes(event.event_name)) continue;
    const explicitHash = isRecord(event.context) ? event.context.user_id_hash : undefined;
    const key = computeUserIdHash(
      typeof explicitHash === "string" && explicitHash.trim() ? explicitHash : event.unit_id,
    );
    const list = byHash.get(key) ?? [];
    list.push(event);
    byHash.set(key, list);
  }
  if (byHash.size === 0) return 0;

  const hashes = [...byHash.keys()];
  const placeholders = hashes.map(() => "?").join(", ");
  const existing = await db.all<TelUserProfileRow>(
    `SELECT * FROM tel_user_profiles
     WHERE tenant_id = ? AND project_id = ? AND user_id_hash IN (${placeholders})`,
    [input.tenantId, input.projectId, ...hashes],
  );
  const existingByHash = new Map(existing.map((row) => [row.user_id_hash, row]));

  for (const [hash, events] of byHash.entries()) {
    const ordered = [...events].sort(
      (a, b) => Date.parse(a.occurred_at) - Date.parse(b.occurred_at),
    );
    const current = existingByHash.get(hash);
    const folded = foldUserEvents(current, ordered, nowIso);
    await db.run(
      `INSERT INTO tel_user_profiles (
         id, tenant_id, project_id, user_id_hash, cohort, interaction_count,
         category_weights_json, brand_weights_json, price_samples_json,
         recent_interactions_json, purchased_item_ids_json,
         last_decay_at, last_event_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (tenant_id, project_id, user_id_hash) DO UPDATE SET
         cohort = excluded.cohort,
         interaction_count = excluded.interaction_count,
         category_weights_json = excluded.category_weights_json,
         brand_weights_json = excluded.brand_weights_json,
         price_samples_json = excluded.price_samples_json,
         recent_interactions_json = excluded.recent_interactions_json,
         purchased_item_ids_json = excluded.purchased_item_ids_json,
         last_decay_at = excluded.last_decay_at,
         last_event_at = excluded.last_event_at,
         updated_at = excluded.updated_at`,
      [
        current?.id ?? randomId("tup"),
        input.tenantId,
        input.projectId,
        hash,
        folded.cohort,
        folded.interaction_count,
        folded.category_weights_json,
        folded.brand_weights_json,
        folded.price_samples_json,
        folded.recent_interactions_json,
        folded.purchased_item_ids_json,
        folded.last_decay_at,
        folded.last_event_at,
        current?.created_at ?? nowIso,
        folded.updated_at,
      ],
    );
  }
  return hashes.length;
}

function rowToSnapshot(row: TelUserProfileRow, nowMs: number): TelemetryUserProfileSnapshot {
  const interactionCount = Number(row.interaction_count) || 0;
  const lastDecayMs = Date.parse(row.last_decay_at) || Date.parse(row.updated_at) || nowMs;
  const preferredCategories = normalizeTopN(
    safeJson<Record<string, number>>(row.category_weights_json, {}),
    nowMs,
    lastDecayMs,
    5,
  );
  const preferredBrands = normalizeTopN(
    safeJson<Record<string, number>>(row.brand_weights_json, {}),
    nowMs,
    lastDecayMs,
    5,
  );
  const priceBand = computePriceBand(
    safeJson<PriceSample[]>(row.price_samples_json, []),
  );
  const profile: UserProfileV1 = {
    source: "telemetry_builtin",
    preferred_categories: preferredCategories,
    preferred_brands: preferredBrands,
    ...(priceBand ? { price_band: priceBand } : {}),
    tags: [],
    interaction_count: interactionCount,
    cohort: row.cohort,
    updated_at: row.updated_at,
  };
  return {
    user_id_hash: row.user_id_hash,
    cohort: cohortForInteractionCount(interactionCount),
    interaction_count: interactionCount,
    profile: {
      ...profile,
      cohort: cohortForInteractionCount(interactionCount),
    },
    recent_interactions: safeJson<RecentInteractionEntry[]>(
      row.recent_interactions_json,
      [],
    ),
    purchased_item_ids: safeJson<string[]>(row.purchased_item_ids_json, []),
    last_event_at: row.last_event_at,
    updated_at: row.updated_at,
  };
}

export function recentInteractionsToRealtimeEvents(
  recent: RecentInteractionEntry[],
): UserRealtimeEventV1[] {
  return recent.map((entry) => ({
    event: entry.event,
    ...(entry.item_id ? { item_id: entry.item_id } : {}),
    ...(entry.category ? { category: entry.category } : {}),
    ...(entry.brand ? { brand: entry.brand } : {}),
    ...(entry.price !== null ? { price: entry.price } : {}),
    ts: entry.ts,
  }));
}

export async function getTelemetryUserProfile(
  db: PlatformDatabase,
  options: {
    tenantId: string;
    projectId: string;
    userIdHash: string;
    now?: Date;
  },
): Promise<TelemetryUserProfileSnapshot | null> {
  if (!options.userIdHash || !options.userIdHash.trim()) return null;
  const hash = computeUserIdHash(options.userIdHash);
  const row = await db.get<TelUserProfileRow>(
    `SELECT * FROM tel_user_profiles
     WHERE tenant_id = ? AND project_id = ? AND user_id_hash = ?`,
    [options.tenantId, options.projectId, hash],
  );
  if (!row) return null;
  const nowMs = (options.now ?? new Date()).getTime();
  return rowToSnapshot(row, nowMs);
}

export interface UserProfileStats {
  source: "tel_user_profiles";
  known: boolean;
  updated_at: string | null;
  total_profiles: number;
  cold_start_count: number;
  warm_count: number;
  active_count: number;
  cold_start_ratio: number | null;
  warm_ratio: number | null;
  active_ratio: number | null;
  /** Share of tracked users with non-cold-start profiles (>=3 interactions). */
  profile_coverage: number | null;
}

export async function getUserProfileStats(
  db: PlatformDatabase,
  options: { tenantId: string; projectId: string; now?: Date },
): Promise<UserProfileStats> {
  const countFor = async (cohort?: string): Promise<number> => {
    const row = await db.get<{ count: number | string }>(
      cohort
        ? `SELECT COUNT(*) AS count FROM tel_user_profiles WHERE tenant_id = ? AND project_id = ? AND cohort = ?`
        : `SELECT COUNT(*) AS count FROM tel_user_profiles WHERE tenant_id = ? AND project_id = ?`,
      cohort
        ? [options.tenantId, options.projectId, cohort]
        : [options.tenantId, options.projectId],
    );
    return Number(row?.count ?? 0);
  };
  const total = await countFor();
  const [cold, warm, active] = await Promise.all([
    countFor("cold_start"),
    countFor("warm"),
    countFor("active"),
  ]);
  const latest = await db.get<{ updated_at: string | null }>(
    `SELECT MAX(updated_at) AS updated_at FROM tel_user_profiles WHERE tenant_id = ? AND project_id = ?`,
    [options.tenantId, options.projectId],
  );
  const known = total > 0;
  return {
    source: "tel_user_profiles",
    known,
    updated_at: known ? (latest?.updated_at ?? null) : null,
    total_profiles: total,
    cold_start_count: cold,
    warm_count: warm,
    active_count: active,
    cold_start_ratio: known ? Math.round((cold / total) * 10000) / 10000 : null,
    warm_ratio: known ? Math.round((warm / total) * 10000) / 10000 : null,
    active_ratio: known ? Math.round((active / total) * 10000) / 10000 : null,
    profile_coverage: known
      ? Math.round(((warm + active) / total) * 10000) / 10000
      : null,
  };
}

export async function cleanupExpiredUserProfiles(
  db: PlatformDatabase,
  options: {
    tenantId: string;
    projectId?: string;
    ttlDays?: number;
    now?: Date;
  },
): Promise<{ deleted: number; cutoff: string }> {
  const ttlDays = options.ttlDays ?? USER_PROFILE_DEFAULT_TTL_DAYS;
  if (!Number.isFinite(ttlDays) || ttlDays <= 0) {
    throw new Error("ttlDays must be a positive number");
  }
  const nowMs = (options.now ?? new Date()).getTime();
  const cutoff = new Date(nowMs - ttlDays * DAY_MS).toISOString();
  const result = options.projectId
    ? await db.run(
        `DELETE FROM tel_user_profiles WHERE tenant_id = ? AND project_id = ? AND last_event_at < ?`,
        [options.tenantId, options.projectId, cutoff],
      )
    : await db.run(
        `DELETE FROM tel_user_profiles WHERE tenant_id = ? AND last_event_at < ?`,
        [options.tenantId, cutoff],
      );
  return { deleted: result.changes, cutoff };
}

export async function sampleTelemetryUserProfiles(
  db: PlatformDatabase,
  options: {
    tenantId: string;
    projectId: string;
    cohort?: UserCohort;
    limit?: number;
    now?: Date;
  },
): Promise<TelemetryUserProfileSnapshot[]> {
  const limit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 10)));
  const rows = options.cohort
    ? await db.all<TelUserProfileRow>(
        `SELECT * FROM tel_user_profiles
         WHERE tenant_id = ? AND project_id = ? AND cohort = ?
         ORDER BY RANDOM() LIMIT ?`,
        [options.tenantId, options.projectId, options.cohort, limit],
      )
    : await db.all<TelUserProfileRow>(
        `SELECT * FROM tel_user_profiles
         WHERE tenant_id = ? AND project_id = ?
         ORDER BY RANDOM() LIMIT ?`,
        [options.tenantId, options.projectId, limit],
      );
  const nowMs = (options.now ?? new Date()).getTime();
  return rows.map((row) => rowToSnapshot(row, nowMs));
}
