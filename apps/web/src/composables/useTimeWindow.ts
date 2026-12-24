import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import {
  DEFAULT_TIME_RANGE_DAYS,
  TIME_RANGE_PRESETS,
  normalizeTimeWindowDays,
  resolveUtcTimeWindow,
  windowRangeText,
} from "../utils/timeWindow";

export interface UseTimeWindowOptions {
  initial?: number;
  presets?: readonly number[];
  now?: () => Date;
}

export function useTimeWindow(options: UseTimeWindowOptions = {}) {
  const { t } = useI18n();
  const presets = [...(options.presets ?? TIME_RANGE_PRESETS)];
  const days = ref(normalizeTimeWindowDays(options.initial ?? DEFAULT_TIME_RANGE_DAYS, presets));
  const window = computed(() => resolveUtcTimeWindow(days.value, options.now?.() ?? new Date()));

  function setDays(value: number) {
    const next = normalizeTimeWindowDays(value, presets);
    if (next !== days.value) days.value = next;
  }

  function presetLabel(value: number): string {
    return t("common.timeRange.preset", { days: value });
  }

  function rangeLabel(from?: string, to?: string): string {
    return windowRangeText(from ?? window.value.from, to ?? window.value.to);
  }

  function windowLabel(from?: string, to?: string, value: number = days.value): string {
    return t("common.timeRange.windowWithDays", {
      from: from ?? window.value.from,
      to: to ?? window.value.to,
      days: value,
    });
  }

  function snapshotLabel(date?: string): string {
    return date
      ? t("common.metricWindow.snapshotAt", { date })
      : t("common.metricWindow.snapshot");
  }

  return {
    days,
    presets,
    window,
    setDays,
    presetLabel,
    rangeLabel,
    windowLabel,
    snapshotLabel,
  };
}
