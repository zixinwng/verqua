/** Deterministic Mulberry32 PRNG and UTC anchor-relative time helpers. */

export const DAY_MS = 24 * 60 * 60 * 1000;
export const HOUR_MS = 60 * 60 * 1000;

export function createSeededRng(seed = 0x5eed1234): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashSeed(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function createNamedRng(namespace: string, seed = 0x5eed1234): () => number {
  return createSeededRng((hashSeed(namespace) ^ seed) >>> 0);
}

export function pickWeighted<T>(
  rng: () => number,
  entries: ReadonlyArray<{ value: T; weight: number }>,
): T {
  const total = entries.reduce((sum, entry) => sum + Math.max(0, entry.weight), 0);
  if (total <= 0) return entries[0]!.value;
  let threshold = rng() * total;
  for (const entry of entries) {
    threshold -= Math.max(0, entry.weight);
    if (threshold <= 0) return entry.value;
  }
  return entries[entries.length - 1]!.value;
}

export function daysAgo(anchor: Date, days: number): Date {
  return new Date(anchor.getTime() - days * DAY_MS);
}

export function hoursAgo(anchor: Date, hours: number): Date {
  return new Date(anchor.getTime() - hours * HOUR_MS);
}

export function utcDayStart(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
}

export function utcHourStart(date: Date): Date {
  return new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate(),
      date.getUTCHours(),
    ),
  );
}

export function utcDayBucket(date: Date): string {
  return utcDayStart(date).toISOString();
}

export function utcHourBucket(date: Date): string {
  return utcHourStart(date).toISOString();
}

export function dayStartAgo(anchor: Date, days: number): Date {
  return new Date(utcDayStart(anchor).getTime() - days * DAY_MS);
}

export function hourStartAgo(anchor: Date, hours: number): Date {
  return new Date(utcHourStart(anchor).getTime() - hours * HOUR_MS);
}

export function utcDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function isWeekendUtc(date: Date): boolean {
  const weekday = date.getUTCDay();
  return weekday === 0 || weekday === 6;
}

/** Returns a timestamp on the given UTC day, guaranteed not after anchor. */
export function timestampWithinDay(
  dayStart: Date,
  anchor: Date,
  fraction: number,
  startHour = 9,
  endHour = 22,
): string {
  const isToday = utcDateKey(dayStart) === utcDateKey(anchor);
  if (isToday) {
    const dayStartMs = dayStart.getTime();
    const windowMs = Math.max(60_000, anchor.getTime() - dayStartMs);
    const offset = Math.min(
      Math.max(0, Math.floor(fraction * windowMs)),
      Math.max(0, windowMs - 1),
    );
    return new Date(dayStartMs + offset).toISOString();
  }
  const startMs = dayStart.getTime() + startHour * HOUR_MS;
  const endMs = dayStart.getTime() + endHour * HOUR_MS;
  return new Date(startMs + Math.floor(fraction * (endMs - startMs))).toISOString();
}

/** Splits an integer total into deterministic non-negative parts by weight. */
export function splitIntegerByWeights(total: number, weights: readonly number[]): number[] {
  if (weights.length === 0) return [];
  if (total <= 0) return weights.map(() => 0);
  const sum = weights.reduce((acc, weight) => acc + Math.max(0, weight), 0);
  if (sum <= 0) {
    const base = Math.floor(total / weights.length);
    const remainder = total - base * weights.length;
    return weights.map((_, index) => base + (index < remainder ? 1 : 0));
  }
  const raw = weights.map((weight) => (total * Math.max(0, weight)) / sum);
  const parts = raw.map((value) => Math.floor(value));
  let remainder = total - parts.reduce((acc, value) => acc + value, 0);
  const order = raw
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((left, right) => right.fraction - left.fraction || left.index - right.index);
  for (let cursor = 0; remainder > 0; cursor += 1) {
    parts[order[cursor % order.length]!.index] += 1;
    remainder -= 1;
  }
  return parts;
}
