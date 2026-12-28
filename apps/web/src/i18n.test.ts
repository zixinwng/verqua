import { afterEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "vue-i18n";
import enUS from "./locales/en-US";
import zhCN from "./locales/zh-CN";
import {
  DEFAULT_LOCALE,
  LOCALE_STORAGE_KEY,
  SUPPORTED_LOCALES,
  getStoredLocale,
  i18n,
  setLocale,
  toggleLocale,
} from "./i18n";

afterEach(() => {
  vi.restoreAllMocks();
  setLocale("zh-CN");
  window.localStorage.clear();
  document.documentElement.lang = "zh-CN";
});

function flatten(value: unknown, prefix = "", out = new Map<string, string>()): Map<string, string> {
  if (typeof value === "string") {
    out.set(prefix, value);
  } else if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      flatten((value as Record<string, unknown>)[key], prefix ? `${prefix}.${key}` : key, out);
    }
  } else {
    out.set(prefix, `<<non-string:${typeof value}>>`);
  }
  return out;
}

function placeholders(text: string): string[] {
  return (text.match(/\{[^{}]+\}/g) ?? []).sort();
}

describe("locale message catalogs", () => {
  it("en-US covers exactly the same keys as zh-CN", () => {
    const zh = flatten(zhCN);
    const en = flatten(enUS);
    expect([...en.keys()].sort()).toEqual([...zh.keys()].sort());
    expect(zh.size).toBeGreaterThan(3000);
  });

  it("preserves interpolation placeholders, keeps values non-empty and leaves no Chinese in en-US", () => {
    const zh = flatten(zhCN);
    const en = flatten(enUS);
    const problems: string[] = [];
    for (const [key, zhValue] of zh) {
      const enValue = en.get(key);
      if (typeof enValue !== "string" || enValue.trim().length === 0) {
        problems.push(`empty/non-string en-US value for ${key}`);
        continue;
      }
      if (placeholders(zhValue).join("|") !== placeholders(enValue).join("|")) {
        problems.push(`placeholder mismatch for ${key}: ${zhValue} vs ${enValue}`);
      }
      if (/[\u3400-\u9fff\uf900-\ufaff\u3000-\u303f\uff00-\uffef]/.test(enValue)) {
        problems.push(`Chinese characters remain in en-US for ${key}: ${enValue}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("compiles every message in both locales without vue-i18n syntax errors", () => {
    const errors: string[] = [];
    const instance = createI18n({
      legacy: false,
      locale: "zh-CN",
      fallbackLocale: "zh-CN",
      missingWarn: false,
      fallbackWarn: false,
      messages: { "zh-CN": zhCN, "en-US": enUS },
      onError: (err) => {
        errors.push(`i18n onError: ${err.message}`);
      },
    });
    for (const locale of ["zh-CN", "en-US"] as const) {
      instance.global.locale.value = locale;
      for (const key of flatten(locale === "zh-CN" ? zhCN : enUS).keys()) {
        try {
          instance.global.t(key);
        } catch (err) {
          errors.push(`${locale}:${key}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    expect(errors).toEqual([]);
  });
});

describe("locale state management", () => {
  it("exposes supported locales and reads valid stored preferences", () => {
    expect([...SUPPORTED_LOCALES]).toEqual(["zh-CN", "en-US"]);
    expect(DEFAULT_LOCALE).toBe("zh-CN");
    expect(getStoredLocale()).toBe("zh-CN");

    window.localStorage.setItem(LOCALE_STORAGE_KEY, "en-US");
    expect(getStoredLocale()).toBe("en-US");

    window.localStorage.setItem(LOCALE_STORAGE_KEY, "fr-FR");
    expect(getStoredLocale()).toBe("zh-CN");
  });

  it("falls back to zh-CN when localStorage access throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage unavailable");
    });
    expect(getStoredLocale()).toBe("zh-CN");
  });

  it("setLocale and toggleLocale update i18n, localStorage and document lang", () => {
    expect(i18n.global.locale.value).toBe("zh-CN");
    expect(document.documentElement.lang).toBe("zh-CN");

    expect(toggleLocale()).toBe("en-US");
    expect(i18n.global.locale.value).toBe("en-US");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("en-US");
    expect(document.documentElement.lang).toBe("en-US");
    expect(i18n.global.t("login.title")).toBe("Sign in to Verqua");

    expect(toggleLocale()).toBe("zh-CN");
    expect(i18n.global.locale.value).toBe("zh-CN");
    expect(window.localStorage.getItem(LOCALE_STORAGE_KEY)).toBe("zh-CN");
    expect(document.documentElement.lang).toBe("zh-CN");
    expect(i18n.global.t("login.title")).toBe("登录 Verqua");
  });

  it("restores a persisted en-US locale when the i18n module initializes", async () => {
    vi.resetModules();
    window.localStorage.setItem(LOCALE_STORAGE_KEY, "en-US");
    const fresh = await import("./i18n");
    expect(fresh.i18n.global.locale.value).toBe("en-US");
    expect(document.documentElement.lang).toBe("en-US");
    expect(fresh.i18n.global.t("nav.top.eval")).toBe("Offline Evaluation");
    fresh.setLocale("zh-CN");
  });
});
