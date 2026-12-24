export const TIME_RANGE_PRESETS = [7, 14, 30, 90, 180] as const;

export const DEFAULT_TIME_RANGE_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface UtcTimeWindow {
  days: number;
  /** Inclusive UTC start date, formatted as YYYY-MM-DD. */
  from: string;
  /** Inclusive UTC end date, formatted as YYYY-MM-DD. */
  to: string;
  /** Inclusive UTC start date of the previous equal-length window. */
  previous_from: string;
  /** Inclusive UTC end date of the previous equal-length window. */
  previous_to: string;
}

export function formatUtcDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function utcDayMs(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

export function resolveUtcTimeWindow(days: number, now: Date = new Date()): UtcTimeWindow {
  const safeDays = Number.isFinite(days) && days >= 1 ? Math.trunc(days) : DEFAULT_TIME_RANGE_DAYS;
  const today = utcDayMs(now);
  const fromMs = today - (safeDays - 1) * DAY_MS;
  const previousToMs = fromMs - DAY_MS;
  const previousFromMs = previousToMs - (safeDays - 1) * DAY_MS;
  return {
    days: safeDays,
    from: formatUtcDate(new Date(fromMs)),
    to: formatUtcDate(new Date(today)),
    previous_from: formatUtcDate(new Date(previousFromMs)),
    previous_to: formatUtcDate(new Date(previousToMs)),
  };
}

/**
 * Dashboard APIs express UTC day windows as half-open `[from, to)` ISO
 * timestamps where `to` is midnight of the day after the last included day.
 * Labels use inclusive dates, so convert the exclusive midnight end back one day.
 */
export function inclusiveUtcWindowDates(window: {
  from?: string | null;
  to?: string | null;
}): { from: string; to: string } | null {
  const from = window.from?.trim() ?? "";
  const to = window.to?.trim() ?? "";
  if (!from || !to) return null;
  if (/^\d{4}-\d{2}-\d{2}$/u.test(from) && /^\d{4}-\d{2}-\d{2}$/u.test(to)) {
    return { from, to };
  }
  const fromDate = new Date(from);
  const toDate = new Date(to);
  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) return null;
  const toIncludesDay = /^\d{4}-\d{2}-\d{2}$/u.test(to);
  const inclusiveToMs = toIncludesDay ? utcDayMs(toDate) : utcDayMs(toDate) - DAY_MS;
  const result = {
    from: formatUtcDate(fromDate),
    to: formatUtcDate(new Date(inclusiveToMs)),
  };
  if (result.from > result.to) return { from: result.from, to: result.from };
  return result;
}

export function normalizeTimeWindowDays(
  value: unknown,
  presets: readonly number[] = TIME_RANGE_PRESETS,
): number {
  const parsed = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  const fallback = presets.includes(DEFAULT_TIME_RANGE_DAYS)
    ? DEFAULT_TIME_RANGE_DAYS
    : (presets[0] ?? DEFAULT_TIME_RANGE_DAYS);
  if (typeof parsed !== "number" || !Number.isFinite(parsed)) return fallback;
  const candidate = Math.trunc(parsed);
  return presets.includes(candidate) ? candidate : fallback;
}

export function windowRangeText(from: string, to: string): string {
  return `${from} ~ ${to}`;
}
