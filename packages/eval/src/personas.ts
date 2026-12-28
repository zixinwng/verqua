import { randomId, type LlmClient, type PlatformDatabase } from "@verqua/platform";
import {
  computeUserIdHash,
  sanitizeUserProfile,
  type UserContext,
  type UserProfileV1,
  type UserRealtimeEventV1,
} from "@verqua/shared";
import { EvalError } from "./errors.js";

export type EvalPersonaSource = "ai_generated" | "telemetry_sampled" | "manual";

export interface EvalPersonaRow {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  description: string | null;
  cohort: string;
  profile_json: string;
  realtime_events_json: string;
  source: string;
  user_id_hash: string | null;
  created_at: string;
  updated_at: string;
}

export interface EvalPersona {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  description: string | null;
  cohort: string;
  profile: UserProfileV1;
  realtime_events: UserRealtimeEventV1[];
  source: EvalPersonaSource;
  user_id_hash: string | null;
  created_at: string;
  updated_at: string;
}

export interface PersonaWriteInput {
  name?: unknown;
  description?: unknown;
  cohort?: unknown;
  profile?: unknown;
  realtime_events?: unknown;
  source?: unknown;
  user_id_hash?: unknown;
}

const SOURCES = new Set<EvalPersonaSource>([
  "ai_generated",
  "telemetry_sampled",
  "manual",
]);

function safeParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function sanitizeRealtimeEvents(raw: unknown, max = 20): UserRealtimeEventV1[] {
  if (!Array.isArray(raw)) return [];
  const out: UserRealtimeEventV1[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const r = entry as Record<string, unknown>;
    if (typeof r.event !== "string" || !r.event.trim()) continue;
    const event: UserRealtimeEventV1 = { event: r.event.trim().slice(0, 32) };
    for (const field of ["item_id", "category", "brand"] as const) {
      if (typeof r[field] === "string" && r[field].trim()) {
        event[field] = (r[field] as string).trim().slice(0, 128);
      }
    }
    if (typeof r.price === "number" && Number.isFinite(r.price)) event.price = r.price;
    if (typeof r.ts === "string" && r.ts.trim()) event.ts = r.ts.trim().slice(0, 40);
    if (typeof r.dwell_ms === "number" && Number.isFinite(r.dwell_ms)) event.dwell_ms = r.dwell_ms;
    out.push(event);
    if (out.length >= max) break;
  }
  return out;
}

export function rowToPersona(row: EvalPersonaRow): EvalPersona {
  const source: EvalPersonaSource = SOURCES.has(row.source as EvalPersonaSource)
    ? (row.source as EvalPersonaSource)
    : "manual";
  const profile = sanitizeUserProfile(safeParse(row.profile_json, {})) ?? {
    source: "request_inline",
    preferred_categories: [],
    preferred_brands: [],
    tags: [],
  };
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    name: row.name,
    description: row.description,
    cohort: row.cohort,
    profile: { ...profile, cohort: profile.cohort ?? row.cohort },
    realtime_events: sanitizeRealtimeEvents(safeParse(row.realtime_events_json, [])),
    source,
    user_id_hash: row.user_id_hash,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function listEvalPersonas(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  opts: { source?: string; cohort?: string } = {},
): Promise<EvalPersona[]> {
  const clauses = ["tenant_id = ?", "project_id = ?"];
  const params: unknown[] = [tenantId, projectId];
  if (opts.source) {
    clauses.push("source = ?");
    params.push(opts.source);
  }
  if (opts.cohort) {
    clauses.push("cohort = ?");
    params.push(opts.cohort);
  }
  const rows = await db.all<EvalPersonaRow>(
    `SELECT * FROM eval_personas WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC, id ASC`,
    params,
  );
  return rows.map(rowToPersona);
}

export async function getEvalPersona(
  db: PlatformDatabase,
  tenantId: string,
  personaId: string,
): Promise<EvalPersona | null> {
  const row = await db.get<EvalPersonaRow>(
    "SELECT * FROM eval_personas WHERE id = ? AND tenant_id = ?",
    [personaId, tenantId],
  );
  return row ? rowToPersona(row) : null;
}

function normalizeName(value: unknown, fallback?: string): string {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== "string" || !value.trim() || value.trim().length > 80) {
    throw new EvalError(400, "invalid_persona_name", "persona name is required and must be <= 80 characters");
  }
  return value.trim();
}

function buildProfileForCohort(raw: unknown, cohort: string): UserProfileV1 {
  const sanitized = sanitizeUserProfile(raw) ?? {
    source: "request_inline" as const,
    preferred_categories: [],
    preferred_brands: [],
    tags: [],
  };
  return { ...sanitized, source: raw && typeof raw === "object" && (raw as { source?: string }).source === "telemetry_builtin" ? "telemetry_builtin" : sanitized.source, cohort };
}

export async function createEvalPersona(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  input: PersonaWriteInput,
  now: Date = new Date(),
): Promise<EvalPersona> {
  const name = normalizeName(input.name);
  const rawCohort = typeof input.cohort === "string" && input.cohort.trim() ? input.cohort.trim().slice(0, 32) : "active";
  const source: EvalPersonaSource =
    typeof input.source === "string" && SOURCES.has(input.source as EvalPersonaSource)
      ? (input.source as EvalPersonaSource)
      : "manual";
  const profile = buildProfileForCohort(input.profile, rawCohort);
  const realtime = sanitizeRealtimeEvents(input.realtime_events);
  const description =
    typeof input.description === "string" ? input.description.slice(0, 500) : null;
  const userIdHash =
    typeof input.user_id_hash === "string" && input.user_id_hash.trim()
      ? computeUserIdHash(input.user_id_hash)
      : null;
  const id = randomId("evp");
  const nowIso = now.toISOString();
  await db.run(
    `INSERT INTO eval_personas (
       id, tenant_id, project_id, name, description, cohort, profile_json,
       realtime_events_json, source, user_id_hash, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      tenantId,
      projectId,
      name,
      description,
      rawCohort,
      JSON.stringify(profile),
      JSON.stringify(realtime),
      source,
      userIdHash,
      nowIso,
      nowIso,
    ],
  );
  return (await getEvalPersona(db, tenantId, id))!;
}

export async function updateEvalPersona(
  db: PlatformDatabase,
  tenantId: string,
  personaId: string,
  input: PersonaWriteInput,
  now: Date = new Date(),
): Promise<EvalPersona> {
  const existing = await getEvalPersona(db, tenantId, personaId);
  if (!existing) throw new EvalError(404, "not_found", "Persona not found");
  const name = normalizeName(input.name, existing.name);
  const cohort =
    typeof input.cohort === "string" && input.cohort.trim()
      ? input.cohort.trim().slice(0, 32)
      : existing.cohort;
  const profile =
    input.profile !== undefined
      ? buildProfileForCohort(input.profile, cohort)
      : { ...existing.profile, cohort };
  const realtime =
    input.realtime_events !== undefined
      ? sanitizeRealtimeEvents(input.realtime_events)
      : existing.realtime_events;
  const description =
    input.description !== undefined
      ? typeof input.description === "string"
        ? input.description.slice(0, 500)
        : null
      : existing.description;
  const userIdHash =
    input.user_id_hash !== undefined
      ? typeof input.user_id_hash === "string" && input.user_id_hash.trim()
        ? computeUserIdHash(input.user_id_hash)
        : null
      : existing.user_id_hash;
  await db.run(
    `UPDATE eval_personas SET
       name = ?, description = ?, cohort = ?, profile_json = ?,
       realtime_events_json = ?, user_id_hash = ?, updated_at = ?
     WHERE id = ? AND tenant_id = ?`,
    [
      name,
      description,
      cohort,
      JSON.stringify(profile),
      JSON.stringify(realtime),
      userIdHash,
      now.toISOString(),
      personaId,
      tenantId,
    ],
  );
  return (await getEvalPersona(db, tenantId, personaId))!;
}

export async function deleteEvalPersona(
  db: PlatformDatabase,
  tenantId: string,
  personaId: string,
): Promise<boolean> {
  const res = await db.run("DELETE FROM eval_personas WHERE id = ? AND tenant_id = ?", [
    personaId,
    tenantId,
  ]);
  return res.changes > 0;
}

export function personaToUserContext(persona: EvalPersona): UserContext {
  return {
    ...(persona.user_id_hash ? { user_id_hash: persona.user_id_hash } : {}),
    cohort: persona.cohort,
    profile: persona.profile,
    ...(persona.realtime_events.length > 0 ? { realtime_events: persona.realtime_events } : {}),
  };
}

export interface PersonaDraft {
  name: string;
  description: string | null;
  cohort: string;
  profile: UserProfileV1;
  realtime_events: UserRealtimeEventV1[];
}

function buildArchetypeTemplates(meta: {
  categories?: string[];
  hotQueries?: string[];
}): PersonaDraft[] {
  const cats = (meta.categories ?? []).filter(Boolean);
  const cat = (fallback: string, idx: number) => cats[idx % Math.max(1, cats.length)] || fallback;
  const templates: Array<{
    name: string;
    description: string;
    cohort: string;
    brands: Array<{ key: string; weight: number }>;
    categoryKey: string;
    price: [number, number, number];
    tags: string[];
    interactions: number;
  }> = [
    {
      name: "高客单数码发烧友",
      description: "偏好旗舰数码产品与品牌，价格敏感度低",
      cohort: "active",
      brands: [
        { key: "Sony", weight: 1 },
        { key: "Apple", weight: 0.8 },
      ],
      categoryKey: cat("headphones", 0),
      price: [2000, 12000, 5500],
      tags: ["premium", "audiophile"],
      interactions: 32,
    },
    {
      name: "价格敏感学生党",
      description: "预算有限，关注低价位高性价比商品",
      cohort: "warm",
      brands: [
        { key: "Anker", weight: 1 },
        { key: "Redmi", weight: 0.7 },
      ],
      categoryKey: cat("earbuds", 1),
      price: [50, 400, 199],
      tags: ["budget_sensitive"],
      interactions: 12,
    },
    {
      name: "母婴复购老客",
      description: "高频复购母婴刚需品，品牌忠诚度高",
      cohort: "active",
      brands: [
        { key: "Pigeon", weight: 1 },
        { key: "Aptamil", weight: 0.9 },
      ],
      categoryKey: cat("baby_care", 2),
      price: [150, 900, 380],
      tags: ["repeat_buyer", "mom_baby"],
      interactions: 45,
    },
    {
      name: "品牌忠诚跑者",
      description: "长跑爱好者，偏好专业跑鞋品牌与适中价位",
      cohort: "active",
      brands: [{ key: "Asics", weight: 1 }],
      categoryKey: cat("running_shoes", 3),
      price: [400, 1000, 680],
      tags: ["marathon", "running"],
      interactions: 28,
    },
    {
      name: "户外露营新客",
      description: "刚接触户外装备的新客，交互记录很少",
      cohort: "cold_start",
      brands: [{ key: "Naturehike", weight: 1 }],
      categoryKey: cat("outdoor_gear", 4),
      price: [200, 1200, 500],
      tags: ["outdoor_beginner"],
      interactions: 1,
    },
    {
      name: "居家咖啡爱好者",
      description: "偏好家用咖啡器具与中高价位咖啡豆",
      cohort: "warm",
      brands: [{ key: "DeLonghi", weight: 1 }],
      categoryKey: cat("coffee_maker", 5),
      price: [300, 3000, 1200],
      tags: ["home_cafe"],
      interactions: 9,
    },
    {
      name: "通勤实用主义者",
      description: "关注通勤箱包与日常耐用单品",
      cohort: "warm",
      brands: [{ key: "90GO", weight: 1 }],
      categoryKey: cat("commuter_bag", 6),
      price: [150, 700, 350],
      tags: ["commute", "practical"],
      interactions: 7,
    },
    {
      name: "新潮数码早鸟",
      description: "热衷尝鲜智能新品，处于兴趣探索期",
      cohort: "cold_start",
      brands: [{ key: "DJI", weight: 1 }],
      categoryKey: cat("smart_devices", 7),
      price: [800, 5000, 2200],
      tags: ["early_adopter"],
      interactions: 2,
    },
  ];

  return templates.map((t) => ({
    name: t.name,
    description: t.description,
    cohort: t.cohort,
    profile: {
      source: "request_inline" as const,
      preferred_categories: [{ key: t.categoryKey, weight: 0.85 }],
      preferred_brands: t.brands,
      price_band: { min: t.price[0], max: t.price[1], median: t.price[2] },
      tags: t.tags,
      interaction_count: t.interactions,
      cohort: t.cohort,
    },
    realtime_events: [
      {
        event: "click",
        category: t.categoryKey,
        brand: t.brands[0]?.key,
        price: t.price[2],
      },
    ],
  }));
}

function parseLlmPersonas(data: unknown): PersonaDraft[] {
  const list =
    data && typeof data === "object" && Array.isArray((data as { personas?: unknown }).personas)
      ? ((data as { personas: unknown[] }).personas)
      : Array.isArray(data)
        ? data
        : [];
  const out: PersonaDraft[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    if (typeof r.name !== "string" || !r.name.trim() || seen.has(r.name.trim())) continue;
    const cohort = typeof r.cohort === "string" && r.cohort.trim() ? r.cohort.trim() : "active";
    const profile = sanitizeUserProfile(r.profile);
    if (!profile) continue;
    seen.add(r.name.trim());
    out.push({
      name: r.name.trim().slice(0, 80),
      description: typeof r.description === "string" ? r.description.slice(0, 300) : null,
      cohort,
      profile: { ...profile, cohort, interaction_count: profile.interaction_count ?? (cohort === "cold_start" ? 1 : cohort === "warm" ? 8 : 25) },
      realtime_events: sanitizeRealtimeEvents(r.realtime_events),
    });
  }
  return out;
}

export async function generatePersonaDrafts(
  meta: { categories?: string[]; hotQueries?: string[] },
  options: { count?: number; llmClient?: LlmClient | null } = {},
): Promise<PersonaDraft[]> {
  const target = Math.min(10, Math.max(5, Math.trunc(options.count ?? 8) || 8));
  const templates = buildArchetypeTemplates(meta);

  if (options.llmClient) {
    try {
      const result = await options.llmClient.generateStructured<unknown>({
        system:
          'Generate search personalization test personas. Return strict JSON {"personas":[...]} with persona objects having string name, string description, cohort (cold_start|warm|active), profile {preferred_categories:[{key,weight}], preferred_brands:[{key,weight}], price_band:{min,max,median}, tags:[string]}, and optional realtime_events array. Weight values MUST be numbers in [0,1].',
        user: JSON.stringify({
          count: target,
          categories: meta.categories ?? [],
          hot_queries: (meta.hotQueries ?? []).slice(0, 20),
        }),
        parse: (value) => value,
      });
      const parsed = parseLlmPersonas(result.data);
      if (parsed.length >= 5) return parsed.slice(0, target);
      if (parsed.length > 0) {
        return [...parsed, ...templates].slice(0, target);
      }
    } catch {
      // Fall back to deterministic archetype templates below.
    }
  }

  if (target <= templates.length) return templates.slice(0, target);
  const extras: PersonaDraft[] = [];
  for (let i = templates.length; extras.length + templates.length < target; i += 1) {
    const base = templates[i % templates.length]!;
    extras.push({
      ...base,
      name: `${base.name} · 细分${i - templates.length + 1}`,
    });
  }
  return [...templates, ...extras].slice(0, target);
}
