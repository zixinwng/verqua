import type { Context, Hono, MiddlewareHandler } from "hono";
import { queryHash } from "@verqua/shared";
import type { PlatformEnv } from "./auth.js";
import type { PlatformDatabase } from "./db/database.js";
import { randomId } from "./ids.js";
import { resolveTenantProject } from "./projects.js";
import {
  safeJsonParse,
  type QuerySetItemRow,
  type QuerySetRow,
} from "./types.js";

export const QUERY_SET_KINDS = [
  "head",
  "torso",
  "tail",
  "zero_result",
  "regression",
  "custom",
] as const;

export type QuerySetKind = (typeof QUERY_SET_KINDS)[number];

export interface QuerySetItemInput {
  query: string;
  category?: string | null;
  daily_pv?: number | null;
  stratum?: string | null;
  inclusion_prob?: number | null;
  tags?: unknown;
}

export function serializeQuerySet(row: QuerySetRow, extra: { item_count?: number } = {}) {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    name: row.name,
    slug: row.slug,
    kind: row.kind,
    version: Number(row.version ?? 1),
    method: row.method ?? "manual",
    spec: row.spec_json ? safeJsonParse<Record<string, unknown> | null>(row.spec_json, null) : null,
    description: row.description ?? null,
    created_by: row.created_by ?? null,
    ...(extra.item_count === undefined ? {} : { item_count: extra.item_count }),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function serializeQuerySetItem(row: QuerySetItemRow) {
  const parsed = safeJsonParse<unknown>(row.tags_json, []);
  return {
    id: row.id,
    query_set_id: row.query_set_id,
    query: row.query,
    query_hash: row.query_hash,
    category: row.category ?? null,
    daily_pv: row.daily_pv === null ? null : Number(row.daily_pv),
    stratum: row.stratum ?? null,
    inclusion_prob:
      row.inclusion_prob === null || row.inclusion_prob === undefined
        ? null
        : Number(row.inclusion_prob),
    tags: Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [],
    created_at: row.created_at,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function slugify(value: string): string {
  return (
    value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^-+|-+$/gu, "") || `set-${Date.now()}`
  );
}

export function normalizeQuerySetItems(raw: unknown): QuerySetItemInput[] | null {
  if (!Array.isArray(raw)) return null;
  const out: QuerySetItemInput[] = [];
  for (const entry of raw) {
    if (typeof entry === "string") {
      if (!entry.trim()) continue;
      out.push({ query: entry.trim() });
      continue;
    }
    if (!isRecord(entry) || !isNonEmptyString(entry.query)) return null;
    const item: QuerySetItemInput = { query: entry.query.trim() };
    if (entry.category !== undefined) {
      item.category =
        typeof entry.category === "string" && entry.category.trim().length > 0
          ? entry.category.trim()
          : null;
    }
    if (entry.daily_pv !== undefined) {
      if (entry.daily_pv === null) item.daily_pv = null;
      else if (typeof entry.daily_pv === "number" && Number.isFinite(entry.daily_pv)) {
        item.daily_pv = Math.max(0, Math.trunc(entry.daily_pv));
      } else {
        return null;
      }
    }
    if (entry.tags !== undefined) {
      const tags = Array.isArray(entry.tags)
        ? entry.tags.filter((tag): tag is string => typeof tag === "string")
        : null;
      if (!tags) return null;
      item.tags = tags;
    }
    out.push(item);
  }
  return out;
}

async function loadItems(
  db: PlatformDatabase,
  tenantId: string,
  querySetId: string,
): Promise<QuerySetItemRow[]> {
  return db.all<QuerySetItemRow>(
    `SELECT id, tenant_id, query_set_id, query, query_hash, category, daily_pv, stratum, inclusion_prob, tags_json, created_at
     FROM query_set_items WHERE tenant_id = ? AND query_set_id = ?
     ORDER BY created_at ASC, id ASC`,
    [tenantId, querySetId],
  );
}

async function insertItems(
  db: PlatformDatabase,
  tenantId: string,
  querySetId: string,
  items: QuerySetItemInput[],
  at: string,
): Promise<{ added: number; updated: number }> {
  let added = 0;
  let updated = 0;
  for (const item of items) {
    const hash = queryHash(item.query);
    const existing = await db.get<QuerySetItemRow>(
      `SELECT id, tenant_id, query_set_id, query, query_hash, category, daily_pv, stratum, inclusion_prob, tags_json, created_at
       FROM query_set_items WHERE query_set_id = ? AND query_hash = ?`,
      [querySetId, hash],
    );
    if (existing) {
      const sets: string[] = [];
      const params: unknown[] = [];
      if (item.category !== undefined) {
        sets.push("category = ?");
        params.push(item.category);
      }
      if (item.daily_pv !== undefined) {
        sets.push("daily_pv = ?");
        params.push(item.daily_pv);
      }
      if (item.stratum !== undefined) {
        sets.push("stratum = ?");
        params.push(item.stratum);
      }
      if (item.inclusion_prob !== undefined) {
        sets.push("inclusion_prob = ?");
        params.push(item.inclusion_prob);
      }
      if (item.tags !== undefined) {
        sets.push("tags_json = ?");
        params.push(JSON.stringify(item.tags));
      }
      if (sets.length > 0) {
        params.push(existing.id, tenantId);
        await db.run(
          `UPDATE query_set_items SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`,
          params,
        );
      }
      updated += 1;
      continue;
    }
    await db.run(
      `INSERT INTO query_set_items
        (id, tenant_id, query_set_id, query, query_hash, category, daily_pv, stratum, inclusion_prob, tags_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        randomId("qsi"),
        tenantId,
        querySetId,
        item.query,
        hash,
        item.category ?? null,
        item.daily_pv ?? null,
        item.stratum ?? null,
        item.inclusion_prob ?? null,
        JSON.stringify(item.tags ?? []),
        at,
      ],
    );
    added += 1;
  }
  return { added, updated };
}

async function getQuerySetRow(
  db: PlatformDatabase,
  tenantId: string,
  id: string,
): Promise<QuerySetRow | null> {
  return (
    (await db.get<QuerySetRow>(
      `SELECT id, tenant_id, project_id, name, slug, kind, version, method, spec_json, description, created_by, created_at, updated_at
       FROM query_sets WHERE id = ? AND tenant_id = ?`,
      [id, tenantId],
    )) ?? null
  );
}

export interface EnsureClusterQuerySetInput {
  tenantId: string;
  projectId: string;
  clusterId: string;
  name: string;
  queries: Array<{ query: string; daily_pv?: number | null; category?: string | null }>;
  actorId?: string | null;
  now?: Date;
}

/**
 * Idempotently materializes a project QuerySet for a cluster's representative
 * queries so Autopilot -> Experiment handoffs can reference `query_set_id`.
 */
export async function ensureClusterQuerySet(
  db: PlatformDatabase,
  input: EnsureClusterQuerySetInput,
): Promise<string | null> {
  const normalized = normalizeQuerySetItems(
    input.queries.filter((entry) => typeof entry.query === "string" && entry.query.trim()),
  );
  if (!normalized || normalized.length === 0) return null;
  const slug = `autopilot-cluster-${slugify(input.clusterId)}`.slice(0, 120);
  const existing = await db.get<QuerySetRow>(
    `SELECT id, tenant_id, project_id, name, slug, kind, version, method, spec_json, description, created_by, created_at, updated_at
     FROM query_sets WHERE tenant_id = ? AND project_id = ? AND slug = ?`,
    [input.tenantId, input.projectId, slug],
  );
  const now = (input.now ?? new Date()).toISOString();
  if (existing) {
    await insertItems(db, input.tenantId, existing.id, normalized, now);
    return existing.id;
  }
  const id = randomId("qset");
  await db.run(
    `INSERT INTO query_sets
      (id, tenant_id, project_id, name, slug, kind, version, method, spec_json, description, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'custom', 1, 'manual', NULL, ?, ?, ?, ?)`,
    [
      id,
      input.tenantId,
      input.projectId,
      input.name.slice(0, 200),
      slug,
      `Autopilot cluster query set for ${input.clusterId}`,
      input.actorId ?? null,
      now,
      now,
    ],
  );
  await insertItems(db, input.tenantId, id, normalized, now);
  return id;
}

export interface CreateSampledQuerySetInput {
  tenantId: string;
  projectId: string;
  name: string;
  slug?: string;
  kind?: QuerySetKind;
  method: string;
  spec: Record<string, unknown>;
  description?: string | null;
  createdBy?: string | null;
  items: QuerySetItemInput[];
  now?: Date;
}

export async function createSampledQuerySet(
  db: PlatformDatabase,
  input: CreateSampledQuerySetInput,
): Promise<{
  item: ReturnType<typeof serializeQuerySet>;
  items: Array<ReturnType<typeof serializeQuerySetItem>>;
}> {
  const kind: QuerySetKind = input.kind ?? "custom";
  let slug = isNonEmptyString(input.slug) ? slugify(input.slug) : slugify(input.name);
  const existing = await db.get<{ id: string }>(
    "SELECT id FROM query_sets WHERE tenant_id = ? AND project_id = ? AND slug = ?",
    [input.tenantId, input.projectId, slug],
  );
  if (existing) {
    slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
  }
  const id = randomId("qset");
  const at = (input.now ?? new Date()).toISOString();
  await db.run(
    `INSERT INTO query_sets
      (id, tenant_id, project_id, name, slug, kind, version, method, spec_json, description, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.tenantId,
      input.projectId,
      input.name.trim(),
      slug,
      kind,
      input.method,
      JSON.stringify(input.spec),
      input.description?.trim() ? input.description.trim() : null,
      input.createdBy ?? null,
      at,
      at,
    ],
  );
  await insertItems(db, input.tenantId, id, input.items, at);
  const row = (await getQuerySetRow(db, input.tenantId, id))!;
  const items = await loadItems(db, input.tenantId, id);
  return {
    item: serializeQuerySet(row, { item_count: items.length }),
    items: items.map(serializeQuerySetItem),
  };
}

async function bumpVersion(
  db: PlatformDatabase,
  tenantId: string,
  id: string,
  at: string,
): Promise<QuerySetRow> {
  await db.run(
    `UPDATE query_sets SET version = version + 1, updated_at = ? WHERE id = ? AND tenant_id = ?`,
    [at, id, tenantId],
  );
  return (await getQuerySetRow(db, tenantId, id))!;
}

/** Loads a tenant-scoped query set and up to `limit` ordered query strings for read-only consumers. */
export async function loadQuerySetQueries(
  db: PlatformDatabase,
  tenantId: string,
  querySetId: string,
  limit?: number,
): Promise<{
  querySet: ReturnType<typeof serializeQuerySet>;
  queries: string[];
} | null> {
  const row = await getQuerySetRow(db, tenantId, querySetId);
  if (!row) return null;
  const items = await loadItems(db, tenantId, row.id);
  const capped =
    typeof limit === "number" && Number.isFinite(limit) && limit > 0
      ? items.slice(0, Math.floor(limit))
      : items;
  return {
    querySet: serializeQuerySet(row, { item_count: items.length }),
    queries: capped.map((item) => item.query),
  };
}

export function mountQuerySetRoutes(
  app: Hono<PlatformEnv>,
  deps: {
    db: PlatformDatabase;
    now: () => Date;
    audit: (
      c: Context<PlatformEnv>,
      action: string,
      resourceType: string,
      resourceId: string | null,
      detail?: Record<string, unknown>,
    ) => Promise<void>;
  },
  auth: MiddlewareHandler<PlatformEnv>,
): void {
  const db = deps.db;
  const now = deps.now;

  app.get("/query-sets", auth, async (c) => {
    const tenant = c.get("tenant");
    const clauses = ["tenant_id = ?"];
    const params: unknown[] = [tenant.id];
    const projectQuery = c.req.query("project_id");
    if (projectQuery) {
      const project = await resolveTenantProject(db, tenant.id, projectQuery);
      if (!project) return c.json({ error: "project_not_found" }, 404);
      clauses.push("project_id = ?");
      params.push(project.id);
    }
    const kind = c.req.query("kind");
    if (kind) {
      if (!(QUERY_SET_KINDS as readonly string[]).includes(kind)) {
        return c.json({ error: "invalid_request", field: "kind" }, 400);
      }
      clauses.push("kind = ?");
      params.push(kind);
    }
    const rows = await db.all<QuerySetRow>(
      `SELECT id, tenant_id, project_id, name, slug, kind, version, method, spec_json, description, created_by, created_at, updated_at
       FROM query_sets WHERE ${clauses.join(" AND ")} ORDER BY created_at ASC, id ASC`,
      params,
    );
    const search = c.req.query("search")?.trim().toLowerCase() ?? "";
    const filteredRows = search
      ? rows.filter(
          (row) =>
            row.name.toLowerCase().includes(search) ||
            row.slug.toLowerCase().includes(search) ||
            (row.description ?? "").toLowerCase().includes(search),
        )
      : rows;
    const items = [];
    for (const row of filteredRows) {
      const count = await db.get<{ total: number | string }>(
        "SELECT COUNT(*) AS total FROM query_set_items WHERE tenant_id = ? AND query_set_id = ?",
        [tenant.id, row.id],
      );
      items.push(serializeQuerySet(row, { item_count: Number(count?.total ?? 0) }));
    }
    return c.json({ items });
  });

  app.post("/query-sets", auth, async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_request" }, 400);
    }
    if (!isRecord(body) || !isNonEmptyString(body.name)) {
      return c.json({ error: "invalid_request", field: "name" }, 400);
    }
    const tenant = c.get("tenant");
    const project = await resolveTenantProject(
      db,
      tenant.id,
      typeof body.project_id === "string" ? body.project_id : null,
    );
    if (!project) return c.json({ error: "project_not_found" }, 404);
    const kind = body.kind === undefined ? "custom" : body.kind;
    if (typeof kind !== "string" || !(QUERY_SET_KINDS as readonly string[]).includes(kind)) {
      return c.json({ error: "invalid_request", field: "kind" }, 400);
    }
    const slug = isNonEmptyString(body.slug)
      ? slugify(body.slug)
      : slugify(body.name);
    const existing = await db.get<{ id: string }>(
      "SELECT id FROM query_sets WHERE tenant_id = ? AND project_id = ? AND slug = ?",
      [tenant.id, project.id, slug],
    );
    if (existing) return c.json({ error: "query_set_slug_conflict" }, 409);
    const inputItems = body.queries === undefined ? [] : normalizeQuerySetItems(body.queries);
    if (inputItems === null) {
      return c.json({ error: "invalid_request", field: "queries" }, 400);
    }
    const actor = c.get("auth");
    const id = randomId("qset");
    const at = now().toISOString();
    await db.run(
      `INSERT INTO query_sets
        (id, tenant_id, project_id, name, slug, kind, version, method, spec_json, description, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, 'manual', NULL, ?, ?, ?, ?)`,
      [
        id,
        tenant.id,
        project.id,
        body.name.trim(),
        slug,
        kind,
        typeof body.description === "string" && body.description.trim().length > 0
          ? body.description.trim()
          : null,
        actor.userId ?? actor.id,
        at,
        at,
      ],
    );
    await insertItems(db, tenant.id, id, inputItems, at);
    const row = (await getQuerySetRow(db, tenant.id, id))!;
    const items = await loadItems(db, tenant.id, id);
    await deps.audit(c, "query_set.created", "query_set", id, {
      project_id: project.id,
      kind,
    });
    return c.json(
      {
        item: serializeQuerySet(row, { item_count: items.length }),
        items: items.map(serializeQuerySetItem),
      },
      201,
    );
  });

  app.get("/query-sets/:id", auth, async (c) => {
    const tenant = c.get("tenant");
    const row = await getQuerySetRow(db, tenant.id, c.req.param("id"));
    if (!row) return c.json({ error: "not_found" }, 404);
    const items = await loadItems(db, tenant.id, row.id);
    return c.json({
      item: serializeQuerySet(row, { item_count: items.length }),
      items: items.map(serializeQuerySetItem),
    });
  });

  app.patch("/query-sets/:id", auth, async (c) => {
    const tenant = c.get("tenant");
    const id = c.req.param("id");
    const existing = await getQuerySetRow(db, tenant.id, id);
    if (!existing) return c.json({ error: "not_found" }, 404);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_request" }, 400);
    }
    if (!isRecord(body)) return c.json({ error: "invalid_request" }, 400);
    const sets: string[] = [];
    const params: unknown[] = [];
    if (body.name !== undefined) {
      if (!isNonEmptyString(body.name)) {
        return c.json({ error: "invalid_request", field: "name" }, 400);
      }
      sets.push("name = ?");
      params.push(body.name.trim());
    }
    if (body.slug !== undefined) {
      if (!isNonEmptyString(body.slug)) {
        return c.json({ error: "invalid_request", field: "slug" }, 400);
      }
      const slug = slugify(body.slug);
      const conflict = await db.get<{ id: string }>(
        "SELECT id FROM query_sets WHERE tenant_id = ? AND project_id = ? AND slug = ? AND id != ?",
        [tenant.id, existing.project_id, slug, id],
      );
      if (conflict) return c.json({ error: "query_set_slug_conflict" }, 409);
      sets.push("slug = ?");
      params.push(slug);
    }
    if (body.kind !== undefined) {
      if (
        typeof body.kind !== "string" ||
        !(QUERY_SET_KINDS as readonly string[]).includes(body.kind)
      ) {
        return c.json({ error: "invalid_request", field: "kind" }, 400);
      }
      sets.push("kind = ?");
      params.push(body.kind);
    }
    if (body.description !== undefined) {
      sets.push("description = ?");
      params.push(
        typeof body.description === "string" && body.description.trim().length > 0
          ? body.description.trim()
          : null,
      );
    }
    if (sets.length === 0) return c.json({ error: "invalid_request" }, 400);
    sets.push("updated_at = ?");
    params.push(now().toISOString(), id, tenant.id);
    await db.run(
      `UPDATE query_sets SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`,
      params,
    );
    const updated = (await getQuerySetRow(db, tenant.id, id))!;
    const items = await loadItems(db, tenant.id, id);
    await deps.audit(c, "query_set.updated", "query_set", id);
    return c.json({
      item: serializeQuerySet(updated, { item_count: items.length }),
      items: items.map(serializeQuerySetItem),
    });
  });

  app.delete("/query-sets/:id", auth, async (c) => {
    const tenant = c.get("tenant");
    const id = c.req.param("id");
    const existing = await getQuerySetRow(db, tenant.id, id);
    if (!existing) return c.json({ error: "not_found" }, 404);
    await db.run("DELETE FROM query_set_items WHERE query_set_id = ? AND tenant_id = ?", [
      id,
      tenant.id,
    ]);
    await db.run("DELETE FROM query_sets WHERE id = ? AND tenant_id = ?", [id, tenant.id]);
    await deps.audit(c, "query_set.deleted", "query_set", id);
    return c.json({ id, deleted: true });
  });

  app.post("/query-sets/:id/items", auth, async (c) => {
    const tenant = c.get("tenant");
    const id = c.req.param("id");
    const existing = await getQuerySetRow(db, tenant.id, id);
    if (!existing) return c.json({ error: "not_found" }, 404);
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid_request" }, 400);
    }
    const rawItems = isRecord(body)
      ? Array.isArray(body.queries)
        ? body.queries
        : Array.isArray(body.items)
          ? body.items
          : null
      : Array.isArray(body)
        ? body
        : null;
    const inputItems = normalizeQuerySetItems(rawItems);
    if (inputItems === null) {
      return c.json({ error: "invalid_request", field: "queries" }, 400);
    }
    const at = now().toISOString();
    const { added, updated } = await insertItems(db, tenant.id, id, inputItems, at);
    let row = existing;
    if (inputItems.length > 0) {
      row = await bumpVersion(db, tenant.id, id, at);
    }
    const items = await loadItems(db, tenant.id, id);
    await deps.audit(c, "query_set.items_added", "query_set", id, { added, updated });
    return c.json({
      item: serializeQuerySet(row, { item_count: items.length }),
      items: items.map(serializeQuerySetItem),
      added,
      updated,
      version: Number(row.version),
    });
  });

  app.get("/query-sets/:id/export", auth, async (c) => {
    const tenant = c.get("tenant");
    const row = await getQuerySetRow(db, tenant.id, c.req.param("id"));
    if (!row) return c.json({ error: "not_found" }, 404);
    const items = await loadItems(db, tenant.id, row.id);
    return c.json({
      item: serializeQuerySet(row, { item_count: items.length }),
      items: items.map(serializeQuerySetItem),
      queries: items.map((item) => item.query),
    });
  });

  app.delete("/query-sets/:id/items/:itemId", auth, async (c) => {
    const tenant = c.get("tenant");
    const id = c.req.param("id");
    const existing = await getQuerySetRow(db, tenant.id, id);
    if (!existing) return c.json({ error: "not_found" }, 404);
    const itemId = c.req.param("itemId");
    const result = await db.run(
      "DELETE FROM query_set_items WHERE id = ? AND query_set_id = ? AND tenant_id = ?",
      [itemId, id, tenant.id],
    );
    if (result.changes === 0) return c.json({ error: "not_found" }, 404);
    const at = now().toISOString();
    const row = await bumpVersion(db, tenant.id, id, at);
    await deps.audit(c, "query_set.item_deleted", "query_set", id, { item_id: itemId });
    return c.json({ id: itemId, deleted: true, version: Number(row.version) });
  });
}
