import type { Hono } from "hono";
import {
  randomId,
  requireAuth,
  resolveProjectRole,
  resolveTenantProject,
  type EncryptionKeyInput,
  type PlatformDatabase,
  type PlatformEnv,
  type SuggestDictionaryEntryRow,
} from "@verqua/platform";
import {
  executeSuggest,
  type CompiledBlocklist,
  type DeliveredSuggestConfig,
} from "@verqua/runtime";
import {
  defaultSuggestConfigDto,
  getSuggestConfigRow,
  isSuggestError,
  rebuildSuggestSnapshot,
  serializeDictionaryEntry,
  serializeSuggestConfig,
  SuggestError,
  testSuggestConnection,
  toDeliveredSuggestConfig,
  upsertSuggestConfig,
} from "./service.js";

export interface SuggestRoutesDeps {
  db: PlatformDatabase;
  sessionSecret: string;
  encryptionKey: EncryptionKeyInput;
  resolveBlocklist?: (tenantId: string, projectId: string) => Promise<CompiledBlocklist | null>;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  try {
    const body = await c.req.json();
    if (isRecord(body)) return body;
  } catch {
    // ignore
  }
  return {};
}

function isEditorOrAdmin(role: string | null): boolean {
  return role === "project_admin" || role === "editor";
}

async function resolveActorProjectRole(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  actor: { type: string; userId?: string; id: string; role?: string },
): Promise<string | null> {
  if (actor.type === "token") return "project_admin";
  return resolveProjectRole(db, tenantId, projectId, actor.userId ?? actor.id, actor.role ?? null);
}

export function registerSuggestRoutes(app: Hono<PlatformEnv>, deps: SuggestRoutesDeps): void {
  const auth = requireAuth({
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    ...(deps.now ? { now: deps.now } : {}),
  });

  const handleError = (err: unknown, c: { json: (body: unknown, status: number) => Response }) => {
    if (isSuggestError(err)) {
      return c.json({ error: err.code, message: err.message }, err.status);
    }
    throw err;
  };

  for (const prefix of ["/api", "/v1"]) {
    app.get(`${prefix}/suggest/projects/:projectId/config`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const projectId = c.req.param("projectId");
        const project = await resolveTenantProject(deps.db, tenantId, projectId);
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!role) return c.json({ error: "forbidden" }, 403);
        const row = await getSuggestConfigRow(deps.db, tenantId, project.id);
        return c.json({
          item: row
            ? serializeSuggestConfig(row)
            : defaultSuggestConfigDto(tenantId, project.id),
        });
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });

    app.put(`${prefix}/suggest/projects/:projectId/config`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const projectId = c.req.param("projectId");
        const project = await resolveTenantProject(deps.db, tenantId, projectId);
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
        const body = await readJson(c);
        const actor = c.get("auth");
        const item = await upsertSuggestConfig(
          deps.db,
          deps.encryptionKey,
          tenantId,
          project.id,
          actor.userId ?? actor.id,
          body,
          deps.now ? deps.now() : new Date(),
        );
        return c.json({ item });
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });

    app.post(`${prefix}/suggest/projects/:projectId/snapshot/rebuild`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const projectId = c.req.param("projectId");
        const project = await resolveTenantProject(deps.db, tenantId, projectId);
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
        const actor = c.get("auth");
        const result = await rebuildSuggestSnapshot(
          deps.db,
          tenantId,
          project.id,
          actor.userId ?? actor.id,
          deps.now ? deps.now() : new Date(),
        );
        return c.json(result);
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });

    app.post(`${prefix}/suggest/projects/:projectId/test-connection`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const projectId = c.req.param("projectId");
        const project = await resolveTenantProject(deps.db, tenantId, projectId);
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
        const body = await readJson(c);
        const result = await testSuggestConnection(
          deps.db,
          deps.encryptionKey,
          tenantId,
          project.id,
          {
            ...(typeof body.external_endpoint_url === "string"
              ? { external_endpoint_url: body.external_endpoint_url }
              : {}),
            ...(typeof body.auth_header === "string" ? { auth_header: body.auth_header } : {}),
            ...(typeof body.timeout_ms === "number" ? { timeout_ms: body.timeout_ms } : {}),
          },
          deps.fetchImpl,
          deps.now ? deps.now() : new Date(),
        );
        return c.json(result);
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });

    app.get(`${prefix}/suggest/projects/:projectId/dictionary`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const projectId = c.req.param("projectId");
        const project = await resolveTenantProject(deps.db, tenantId, projectId);
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!role) return c.json({ error: "forbidden" }, 403);
        const search = c.req.query("search")?.trim().toLowerCase() ?? "";
        const rows = await deps.db.all<SuggestDictionaryEntryRow>(
          `SELECT * FROM suggest_dictionary_entries
           WHERE tenant_id = ? AND project_id = ?
           ORDER BY manual_boost DESC, updated_at DESC`,
          [tenantId, project.id],
        );
        const filtered = search
          ? rows.filter(
              (r) =>
                r.term.toLowerCase().includes(search) ||
                (r.category ?? "").toLowerCase().includes(search) ||
                (r.pinyin_override ?? "").toLowerCase().includes(search),
            )
          : rows;
        return c.json({
          items: filtered.map(serializeDictionaryEntry),
          total: filtered.length,
        });
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });

    app.post(`${prefix}/suggest/projects/:projectId/dictionary`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const projectId = c.req.param("projectId");
        const project = await resolveTenantProject(deps.db, tenantId, projectId);
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
        const body = await readJson(c);
        const term = typeof body.term === "string" ? body.term.trim() : "";
        if (!term) {
          throw new SuggestError(422, "invalid_term", "term must be a non-empty string");
        }
        const existing = await deps.db.get<SuggestDictionaryEntryRow>(
          `SELECT * FROM suggest_dictionary_entries WHERE project_id = ? AND term = ?`,
          [project.id, term],
        );
        if (existing) {
          throw new SuggestError(409, "duplicate_term", `term "${term}" already exists`);
        }
        const id = randomId("sgd");
        const nowIso = (deps.now ? deps.now() : new Date()).toISOString();
        const actor = c.get("auth");
        const pinyinOverride =
          typeof body.pinyin_override === "string" && body.pinyin_override.trim().length > 0
            ? body.pinyin_override.trim()
            : null;
        const manualBoost =
          typeof body.manual_boost === "number" && Number.isFinite(body.manual_boost)
            ? Math.max(0, body.manual_boost)
            : 1;
        const category =
          typeof body.category === "string" && body.category.trim().length > 0
            ? body.category.trim()
            : null;
        const enabled = body.enabled !== undefined ? Boolean(body.enabled) : true;
        await deps.db.run(
          `INSERT INTO suggest_dictionary_entries
            (id, tenant_id, project_id, term, pinyin_override, manual_boost, category, enabled, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            tenantId,
            project.id,
            term,
            pinyinOverride,
            manualBoost,
            category,
            deps.db.dialect === "sqlite" ? (enabled ? 1 : 0) : enabled,
            actor.userId ?? actor.id,
            nowIso,
            nowIso,
          ],
        );
        const row = await deps.db.get<SuggestDictionaryEntryRow>(
          `SELECT * FROM suggest_dictionary_entries WHERE id = ?`,
          [id],
        );
        return c.json({ item: serializeDictionaryEntry(row!) }, 201);
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });

    app.patch(`${prefix}/suggest/projects/:projectId/dictionary/:entryId`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const projectId = c.req.param("projectId");
        const entryId = c.req.param("entryId");
        const project = await resolveTenantProject(deps.db, tenantId, projectId);
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
        const existing = await deps.db.get<SuggestDictionaryEntryRow>(
          `SELECT * FROM suggest_dictionary_entries WHERE id = ? AND tenant_id = ? AND project_id = ?`,
          [entryId, tenantId, project.id],
        );
        if (!existing) return c.json({ error: "not_found" }, 404);
        const body = await readJson(c);
        const term =
          typeof body.term === "string" && body.term.trim().length > 0
            ? body.term.trim()
            : existing.term;
        const pinyinOverride =
          body.pinyin_override === null || body.pinyin_override === ""
            ? null
            : typeof body.pinyin_override === "string"
              ? body.pinyin_override.trim()
              : existing.pinyin_override;
        const manualBoost =
          typeof body.manual_boost === "number" && Number.isFinite(body.manual_boost)
            ? Math.max(0, body.manual_boost)
            : Number(existing.manual_boost) || 1;
        const category =
          body.category === null || body.category === ""
            ? null
            : typeof body.category === "string"
              ? body.category.trim()
              : existing.category;
        const enabled =
          body.enabled !== undefined
            ? Boolean(body.enabled)
            : existing.enabled === true || existing.enabled === 1;
        const nowIso = (deps.now ? deps.now() : new Date()).toISOString();
        await deps.db.run(
          `UPDATE suggest_dictionary_entries
           SET term = ?, pinyin_override = ?, manual_boost = ?, category = ?, enabled = ?, updated_at = ?
           WHERE id = ? AND tenant_id = ? AND project_id = ?`,
          [
            term,
            pinyinOverride,
            manualBoost,
            category,
            deps.db.dialect === "sqlite" ? (enabled ? 1 : 0) : enabled,
            nowIso,
            entryId,
            tenantId,
            project.id,
          ],
        );
        const updated = await deps.db.get<SuggestDictionaryEntryRow>(
          `SELECT * FROM suggest_dictionary_entries WHERE id = ?`,
          [entryId],
        );
        return c.json({ item: serializeDictionaryEntry(updated!) });
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });

    app.delete(`${prefix}/suggest/projects/:projectId/dictionary/:entryId`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const projectId = c.req.param("projectId");
        const entryId = c.req.param("entryId");
        const project = await resolveTenantProject(deps.db, tenantId, projectId);
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
        const existing = await deps.db.get<SuggestDictionaryEntryRow>(
          `SELECT id FROM suggest_dictionary_entries WHERE id = ? AND tenant_id = ? AND project_id = ?`,
          [entryId, tenantId, project.id],
        );
        if (!existing) return c.json({ error: "not_found" }, 404);
        await deps.db.run(
          `DELETE FROM suggest_dictionary_entries WHERE id = ? AND tenant_id = ? AND project_id = ?`,
          [entryId, tenantId, project.id],
        );
        return c.json({ deleted: true, id: entryId });
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });

    app.post(`${prefix}/suggest/projects/:projectId/preview`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const projectId = c.req.param("projectId");
        const project = await resolveTenantProject(deps.db, tenantId, projectId);
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!role) return c.json({ error: "forbidden" }, 403);
        const body = await readJson(c);
        if (typeof body.prefix !== "string") {
          throw new SuggestError(400, "INVALID_REQUEST", "prefix must be a string");
        }
        let limit: number | undefined;
        if (body.limit !== undefined) {
          if (
            typeof body.limit !== "number" ||
            !Number.isInteger(body.limit) ||
            body.limit < 1 ||
            body.limit > 20
          ) {
            throw new SuggestError(400, "INVALID_REQUEST", "limit must be an integer between 1 and 20");
          }
          limit = body.limit;
        }
        const row = await getSuggestConfigRow(deps.db, tenantId, project.id);
        const delivered: DeliveredSuggestConfig | null = await toDeliveredSuggestConfig(
          row,
          project.id,
          deps.encryptionKey,
        );
        const blocklist = deps.resolveBlocklist
          ? await deps.resolveBlocklist(tenantId, project.id)
          : null;
        const result = await executeSuggest(
          delivered,
          {
            prefix: body.prefix,
            ...(limit !== undefined ? { limit } : {}),
            ...(typeof body.locale === "string" ? { locale: body.locale } : {}),
            ...(isRecord(body.user_context) ? { user_context: body.user_context } : {}),
          },
          blocklist,
          {
            ...(deps.fetchImpl ? { fetch: deps.fetchImpl } : {}),
          },
        );
        return c.json(result);
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });
  }
}
