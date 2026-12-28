import { i18n } from "../i18n";

export function formatTime(value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const locale = String(i18n.global.locale.value || "zh-CN");
  return date.toLocaleString(locale, { hour12: false });
}

export function prettyJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}
