import { createI18n } from "vue-i18n";
import enUS from "./locales/en-US";
import zhCN from "./locales/zh-CN";

export const SUPPORTED_LOCALES = ["zh-CN", "en-US"] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];
export const DEFAULT_LOCALE: SupportedLocale = "zh-CN";
export const LOCALE_STORAGE_KEY = "verqua-locale";

export function isSupportedLocale(value: unknown): value is SupportedLocale {
  return (
    typeof value === "string" && (SUPPORTED_LOCALES as readonly string[]).includes(value)
  );
}

export function getStoredLocale(): SupportedLocale {
  try {
    if (typeof window === "undefined") return DEFAULT_LOCALE;
    const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    return isSupportedLocale(stored) ? stored : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

export function nextLocale(locale: SupportedLocale): SupportedLocale {
  return locale === "zh-CN" ? "en-US" : "zh-CN";
}

export function applyDocumentLocale(locale: SupportedLocale): void {
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
  }
}

const initialLocale = getStoredLocale();
applyDocumentLocale(initialLocale);

export const i18n = createI18n({
  legacy: false,
  locale: initialLocale,
  fallbackLocale: "zh-CN",
  messages: {
    "zh-CN": zhCN,
    "en-US": enUS,
  },
});

export function setLocale(locale: SupportedLocale): SupportedLocale {
  const next = isSupportedLocale(locale) ? locale : DEFAULT_LOCALE;
  i18n.global.locale.value = next;
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    }
  } catch {
    // storage unavailable
  }
  applyDocumentLocale(next);
  return next;
}

export function toggleLocale(): SupportedLocale {
  const current = isSupportedLocale(i18n.global.locale.value)
    ? i18n.global.locale.value
    : DEFAULT_LOCALE;
  return setLocale(nextLocale(current));
}

export type LocaleMessages = typeof zhCN;
