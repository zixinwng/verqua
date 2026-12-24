export const RULE_CONDITION_KEYS = ["device", "category_l1", "user_segment"] as const;
export type RuleConditionKey = (typeof RULE_CONDITION_KEYS)[number];

export interface RuleConditionRow {
  key: string;
  values: string;
}

export interface RulePinRow {
  item_id: string;
  position: string;
}

export type ConditionSerializeError = "condition_key_required" | "condition_values_required";
export type PinSerializeError = "pin_item_required" | "pin_position_invalid" | "pins_required";
export type TimeRangeError = "invalid_start" | "invalid_expiry" | "expiry_before_start";

function splitValues(raw: string): string[] {
  return raw
    .split(/[,，]/u)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function deserializeConditions(conditions: unknown): RuleConditionRow[] {
  if (!conditions || typeof conditions !== "object" || Array.isArray(conditions)) return [];
  const rows: RuleConditionRow[] = [];
  for (const [key, rawValues] of Object.entries(conditions as Record<string, unknown>)) {
    if (!key) continue;
    const values = Array.isArray(rawValues)
      ? rawValues
          .filter((value): value is string => typeof value === "string")
          .map((value) => value.trim())
          .filter(Boolean)
      : typeof rawValues === "string" && rawValues.trim()
        ? [rawValues.trim()]
        : [];
    if (values.length === 0) continue;
    rows.push({ key, values: values.join(", ") });
  }
  return rows;
}

export function serializeConditionRows(rows: RuleConditionRow[]): {
  conditions: Record<string, string[]>;
  error?: ConditionSerializeError;
} {
  const conditions: Record<string, string[]> = {};
  for (const row of rows) {
    const key = row.key.trim();
    const values = splitValues(row.values);
    if (!key && values.length === 0) continue;
    if (!key) return { conditions: {}, error: "condition_key_required" };
    if (values.length === 0) return { conditions: {}, error: "condition_values_required" };
    const existing = conditions[key] ?? [];
    const merged = [...existing];
    for (const value of values) {
      if (!merged.includes(value)) merged.push(value);
    }
    conditions[key] = merged;
  }
  return { conditions };
}

export function deserializePins(payload: unknown): RulePinRow[] {
  const rawPins = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object" && !Array.isArray(payload)
      ? (payload as Record<string, unknown>).pins
      : null;
  if (!Array.isArray(rawPins)) return [];
  const rows: RulePinRow[] = [];
  for (const entry of rawPins) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const itemId = typeof record.item_id === "string" ? record.item_id.trim() : "";
    const position =
      typeof record.position === "number" || typeof record.position === "string"
        ? String(record.position).trim()
        : "";
    if (!itemId && !position) continue;
    rows.push({ item_id: itemId, position });
  }
  return rows;
}

export function serializePinRows(rows: RulePinRow[]): {
  pins: Array<{ item_id: string; position: number }>;
  error?: PinSerializeError;
} {
  const pins: Array<{ item_id: string; position: number }> = [];
  for (const row of rows) {
    const itemId = row.item_id.trim();
    const positionRaw = String(row.position ?? "").trim();
    if (!itemId && !positionRaw) continue;
    if (!itemId) return { pins: [], error: "pin_item_required" };
    if (!/^\d+$/u.test(positionRaw)) return { pins: [], error: "pin_position_invalid" };
    const position = Number(positionRaw);
    if (!Number.isInteger(position) || position < 1) {
      return { pins: [], error: "pin_position_invalid" };
    }
    pins.push({ item_id: itemId, position });
  }
  if (pins.length === 0) return { pins: [], error: "pins_required" };
  return { pins };
}

function parseDateValue(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

export function toIsoDateTime(value: unknown): string | null {
  const ms = parseDateValue(value);
  return ms === null ? null : new Date(ms).toISOString();
}

export function validateRuleTimeRange(
  startsAt: unknown,
  expiresAt: unknown,
): {
  starts_at: string | null;
  expires_at: string | null;
  error?: TimeRangeError;
} {
  const hasStart = !(startsAt === null || startsAt === undefined || String(startsAt).trim() === "");
  const hasExpiry = !(
    expiresAt === null ||
    expiresAt === undefined ||
    String(expiresAt).trim() === ""
  );
  const startMs = parseDateValue(startsAt);
  const expiryMs = parseDateValue(expiresAt);
  if (hasStart && startMs === null) {
    return { starts_at: null, expires_at: null, error: "invalid_start" };
  }
  if (hasExpiry && expiryMs === null) {
    return { starts_at: null, expires_at: null, error: "invalid_expiry" };
  }
  if (startMs !== null && expiryMs !== null && expiryMs <= startMs) {
    return { starts_at: null, expires_at: null, error: "expiry_before_start" };
  }
  return {
    starts_at: startMs === null ? null : new Date(startMs).toISOString(),
    expires_at: expiryMs === null ? null : new Date(expiryMs).toISOString(),
  };
}

export function parseLegacyPins(raw: string): RulePinRow[] {
  const rows: RulePinRow[] = [];
  for (const line of raw.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^(.+?)[:,]\s*(\d+)$/u);
    if (!match) continue;
    rows.push({ item_id: match[1]!.trim(), position: match[2]! });
  }
  return rows;
}

export function parseConditionsJson(raw: string): Record<string, string[]> | null {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const out: Record<string, string[]> = {};
    for (const [key, rawValues] of Object.entries(parsed as Record<string, unknown>)) {
      if (!key) continue;
      if (!Array.isArray(rawValues)) return null;
      const values = rawValues
        .filter((value): value is string => typeof value === "string")
        .map((value) => value.trim())
        .filter(Boolean);
      if (values.length !== rawValues.length) return null;
      if (values.length > 0) out[key] = values;
    }
    return out;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Structured scope helpers (UX-RU-02)                                 */
/* ------------------------------------------------------------------ */

/** Splits a word-pack input (comma / newline / semicolon / 、) into unique trigger terms. */
export function splitTriggerTerms(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\n,，;；、]+/u)) {
    const term = part.trim();
    if (!term || seen.has(term)) continue;
    seen.add(term);
    out.push(term);
  }
  return out;
}

export interface CategoryScopeFields {
  parentCategory: string;
  subCategories: string[];
}

export function deserializeCategoryScope(payload: unknown): CategoryScopeFields {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { parentCategory: "", subCategories: [] };
  }
  const record = payload as Record<string, unknown>;
  const parentCategory =
    typeof record.parent_category === "string" ? record.parent_category.trim() : "";
  const subCategories = Array.isArray(record.sub_categories)
    ? record.sub_categories
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter(Boolean)
    : [];
  return { parentCategory, subCategories };
}

export function deserializeShopScope(payload: unknown): string[] {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
  const record = payload as Record<string, unknown>;
  const scope = typeof record.scope === "string" ? record.scope.trim() : "";
  const raw = scope === "shops" || scope === "" ? record.values ?? record.shops : record.shops;
  return Array.isArray(raw)
    ? raw
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter(Boolean)
    : [];
}

export function serializeCategoryScope(
  parentCategory: string,
  subCategories: readonly string[],
): { parent_category: string; sub_categories: string[] } | { error: "parent_required" | "subs_required" } {
  const parent = parentCategory.trim();
  if (!parent) return { error: "parent_required" };
  const subs = [...new Set(subCategories.map((entry) => entry.trim()).filter(Boolean))];
  if (subs.length === 0) return { error: "subs_required" };
  return { parent_category: parent, sub_categories: subs };
}
