import type { Hono } from "hono";
import {
  randomId,
  requireAuth,
  resolveProjectRole,
  resolveTenantProject,
  type EncryptionKeyInput,
  type PlatformDatabase,
  type PlatformEnv,
  type QuDictionaryEntryRow,
} from "@verqua/platform";
import { createHttpQuProvider, runBuiltinQu } from "@verqua/runtime";
import {
  defaultQuConfigDto,
  getQuConfigRow,
  isQuError,
  listQuDictionaryRows,
  normalizeDictionaryInput,
  parseCsvDictionary,
  serializeQuConfig,
  serializeQuDictionaryEntry,
  testQuConnection,
  toDeliveredQuConfig,
  upsertQuConfig,
} from "./service.js";

export interface QuRoutesDeps {
  db: PlatformDatabase;
  sessionSecret: string;
  encryptionKey: EncryptionKeyInput;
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

export function registerQuRoutes(app: Hono<PlatformEnv>, deps: QuRoutesDeps): void {
  const auth = requireAuth({
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    ...(deps.now ? { now: deps.now } : {}),
  });

  const handleError = (err: unknown, c: { json: (body: unknown, status: number) => Response }) => {
    if (isQuError(err)) {
      return c.json({ error: err.code, message: err.message }, err.status);
    }
    throw err;
  };

  for (const prefix of ["/api", "/v1"]) {
    app.get(`${prefix}/qu/projects/:projectId/config`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!role) return c.json({ error: "forbidden" }, 403);
        const row = await getQuConfigRow(deps.db, tenantId, project.id);
        return c.json({
          item: row ? serializeQuConfig(row) : defaultQuConfigDto(tenantId, project.id),
        });
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });

    app.put(`${prefix}/qu/projects/:projectId/config`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
        const body = await readJson(c);
        const actor = c.get("auth");
        const item = await upsertQuConfig(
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

    app.post(`${prefix}/qu/projects/:projectId/test-connection`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
        const body = await readJson(c);
        const result = await testQuConnection(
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

    app.get(`${prefix}/qu/projects/:projectId/dictionary`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!role) return c.json({ error: "forbidden" }, 403);
        const entityType = c.req.query("entity_type")?.trim() ?? "";
        const search = c.req.query("search")?.trim().toLowerCase() ?? "";
        const rows = await listQuDictionaryRows(deps.db, tenantId, project.id);
        const filtered = rows.filter((row) => {
          if (entityType && row.entity_type !== entityType) return false;
          if (search && !row.term.toLowerCase().includes(search)) return false;
          return true;
        });
        return c.json({ items: filtered.map(serializeQuDictionaryEntry) });
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });

    app.post(`${prefix}/qu/projects/:projectId/dictionary`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
        const body = await readJson(c);
        const input = normalizeDictionaryInput(body);
        const actor = c.get("auth");
        const at = (deps.now ? deps.now() : new Date()).toISOString();
        const existing = await deps.db.get<QuDictionaryEntryRow>(
          "SELECT * FROM qu_dictionary_entries WHERE project_id = ? AND term = ?",
          [project.id, input.term],
        );
        if (existing) {
          await deps.db.run(
            `UPDATE qu_dictionary_entries
             SET entity_type = ?, required = ?, weight = ?, target_fields_json = ?,
                 sort_field = ?, sort_order = ?, enabled = ?, updated_at = ?
             WHERE id = ? AND tenant_id = ?`,
            [
              input.entity_type,
              deps.db.dialect === "sqlite" ? (input.required ? 1 : 0) : input.required,
              input.weight,
              JSON.stringify(input.target_fields),
              input.sort_field,
              input.sort_order,
              deps.db.dialect === "sqlite" ? (input.enabled ? 1 : 0) : input.enabled,
              at,
              existing.id,
              tenantId,
            ],
          );
          const updated = await deps.db.get<QuDictionaryEntryRow>(
            "SELECT * FROM qu_dictionary_entries WHERE id = ?",
            [existing.id],
          );
          return c.json({ item: serializeQuDictionaryEntry(updated!) });
        }
        const id = randomId("qud");
        await deps.db.run(
          `INSERT INTO qu_dictionary_entries
            (id, tenant_id, project_id, term, entity_type, required, weight,
             target_fields_json, sort_field, sort_order, enabled, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            tenantId,
            project.id,
            input.term,
            input.entity_type,
            deps.db.dialect === "sqlite" ? (input.required ? 1 : 0) : input.required,
            input.weight,
            JSON.stringify(input.target_fields),
            input.sort_field,
            input.sort_order,
            deps.db.dialect === "sqlite" ? (input.enabled ? 1 : 0) : input.enabled,
            actor.userId ?? actor.id,
            at,
            at,
          ],
        );
        const created = await deps.db.get<QuDictionaryEntryRow>(
          "SELECT * FROM qu_dictionary_entries WHERE id = ?",
          [id],
        );
        return c.json({ item: serializeQuDictionaryEntry(created!) }, 201);
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });

    app.patch(`${prefix}/qu/projects/:projectId/dictionary/:entryId`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
        const entryId = c.req.param("entryId");
        const existing = await deps.db.get<QuDictionaryEntryRow>(
          "SELECT * FROM qu_dictionary_entries WHERE id = ? AND tenant_id = ? AND project_id = ?",
          [entryId, tenantId, project.id],
        );
        if (!existing) return c.json({ error: "not_found" }, 404);
        const body = await readJson(c);
        const existingDto = serializeQuDictionaryEntry(existing);
        const input = normalizeDictionaryInput({
          term: body.term ?? existingDto.term,
          entity_type: body.entity_type ?? existingDto.entity_type,
          required: body.required ?? existingDto.required,
          weight: body.weight ?? existingDto.weight,
          target_fields: body.target_fields ?? existingDto.target_fields ?? [],
          sort_field: body.sort_field !== undefined ? body.sort_field : existingDto.sort_field,
          sort_order: body.sort_order !== undefined ? body.sort_order : existingDto.sort_order,
          enabled: body.enabled ?? existingDto.enabled,
        });
        const at = (deps.now ? deps.now() : new Date()).toISOString();
        await deps.db.run(
          `UPDATE qu_dictionary_entries
           SET term = ?, entity_type = ?, required = ?, weight = ?, target_fields_json = ?,
               sort_field = ?, sort_order = ?, enabled = ?, updated_at = ?
           WHERE id = ? AND tenant_id = ?`,
          [
            input.term,
            input.entity_type,
            deps.db.dialect === "sqlite" ? (input.required ? 1 : 0) : input.required,
            input.weight,
            JSON.stringify(input.target_fields),
            input.sort_field,
            input.sort_order,
            deps.db.dialect === "sqlite" ? (input.enabled ? 1 : 0) : input.enabled,
            at,
            entryId,
            tenantId,
          ],
        );
        const updated = await deps.db.get<QuDictionaryEntryRow>(
          "SELECT * FROM qu_dictionary_entries WHERE id = ?",
          [entryId],
        );
        return c.json({ item: serializeQuDictionaryEntry(updated!) });
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });

    app.delete(`${prefix}/qu/projects/:projectId/dictionary/:entryId`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
        const entryId = c.req.param("entryId");
        await deps.db.run(
          "DELETE FROM qu_dictionary_entries WHERE id = ? AND tenant_id = ? AND project_id = ?",
          [entryId, tenantId, project.id],
        );
        return c.json({ id: entryId, deleted: true });
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });

    app.post(`${prefix}/qu/projects/:projectId/dictionary/import`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
        const body = await readJson(c);
        const rawEntries = Array.isArray(body.entries)
          ? body.entries.filter(isRecord)
          : typeof body.csv === "string"
            ? parseCsvDictionary(body.csv)
            : [];
        const actor = c.get("auth");
        const at = (deps.now ? deps.now() : new Date()).toISOString();
        let imported = 0;
        let updated = 0;
        for (const raw of rawEntries) {
          const input = normalizeDictionaryInput(raw);
          const existing = await deps.db.get<{ id: string }>(
            "SELECT id FROM qu_dictionary_entries WHERE project_id = ? AND term = ?",
            [project.id, input.term],
          );
          if (existing) {
            await deps.db.run(
              `UPDATE qu_dictionary_entries
               SET entity_type = ?, required = ?, weight = ?, target_fields_json = ?,
                   sort_field = ?, sort_order = ?, enabled = ?, updated_at = ?
               WHERE id = ? AND tenant_id = ?`,
              [
                input.entity_type,
                deps.db.dialect === "sqlite" ? (input.required ? 1 : 0) : input.required,
                input.weight,
                JSON.stringify(input.target_fields),
                input.sort_field,
                input.sort_order,
                deps.db.dialect === "sqlite" ? (input.enabled ? 1 : 0) : input.enabled,
                at,
                existing.id,
                tenantId,
              ],
            );
            updated += 1;
          } else {
            await deps.db.run(
              `INSERT INTO qu_dictionary_entries
                (id, tenant_id, project_id, term, entity_type, required, weight,
                 target_fields_json, sort_field, sort_order, enabled, created_by, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                randomId("qud"),
                tenantId,
                project.id,
                input.term,
                input.entity_type,
                deps.db.dialect === "sqlite" ? (input.required ? 1 : 0) : input.required,
                input.weight,
                JSON.stringify(input.target_fields),
                input.sort_field,
                input.sort_order,
                deps.db.dialect === "sqlite" ? (input.enabled ? 1 : 0) : input.enabled,
                actor.userId ?? actor.id,
                at,
                at,
              ],
            );
            imported += 1;
          }
        }
        return c.json({ imported, updated, total: imported + updated });
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });

    app.post(`${prefix}/qu/projects/:projectId/preview`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!role) return c.json({ error: "forbidden" }, 403);
        const body = await readJson(c);
        const query = typeof body.query === "string" ? body.query.trim() : "";
        if (!query) return c.json({ error: "invalid_request", field: "query" }, 400);

        const delivered = await toDeliveredQuConfig(deps.db, deps.encryptionKey, tenantId, project.id);
        let parsed = null;
        let usedMode: "builtin" | "external" | "hybrid_fallback" = "builtin";
        let warning: string | null = null;
        if (
          delivered &&
          (delivered.mode === "external" || delivered.mode === "hybrid") &&
          delivered.external_endpoint_url
        ) {
          try {
            const provider = createHttpQuProvider({
              endpoint_url: delivered.external_endpoint_url,
              auth_header: delivered.auth_header ?? null,
              timeout_ms: delivered.timeout_ms,
              ...(deps.fetchImpl ? { fetch: deps.fetchImpl } : {}),
            });
            parsed = await provider.parse({ query, raw_query: query });
            usedMode = "external";
          } catch (error) {
            warning = error instanceof Error ? error.message : String(error);
            if (delivered.mode === "hybrid") {
              parsed = runBuiltinQu(query, query, delivered);
              usedMode = "hybrid_fallback";
            }
          }
        } else {
          parsed = runBuiltinQu(query, query, delivered);
        }
        return c.json({ parsed_query: parsed, mode: usedMode, warning });
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });
  }
}
