import type { Context, Hono } from "hono";
import {
  RANKING_TRAINING_JOB_COMPLETED_EVENT,
  type RankingTrainingJobCompletedEventPayload,
} from "@verqua/shared";
import {
  randomId,
  requireAuth,
  resolveProjectRole,
  resolveTenantProject,
  testRankingEndpointConnection,
  type DomainEventBus,
  type EncryptionKeyInput,
  type PlatformDatabase,
  type PlatformEnv,
  type RankingEndpointRow,
  type RankingModelRow,
  type RankingModelVersionRow,
  type RankingTrainingJobRow,
} from "@verqua/platform";
import {
  buildRankingDataset,
  serializeDatasetJsonl,
  serializeDatasetParquet,
  type RankingObjectivePreset,
  type RankingObjectiveWeights,
} from "./datasets.js";
import {
  RankingError,
  assertSafeEndpointUrl,
  buildDeploySnippets,
  createTrainingJobWithHealthCheck,
  decryptEndpointRow,
  isRankingError,
  maybeEncryptAuthHeader,
  nextModelVersionLabel,
  prepareArtifactBlob,
  serializeEndpoint,
  serializeModel,
  serializeTrainingJob,
  serializeVersion,
  validateSlug,
} from "./service.js";
import { base64ToBytes } from "@verqua/platform";

export interface RankingRoutesDeps {
  db: PlatformDatabase;
  sessionSecret: string;
  encryptionKey: EncryptionKeyInput;
  eventBus?: DomainEventBus;
  now?: () => Date;
  fetchImpl?: typeof fetch;
  trainerUrl?: string;
}

const VALID_STAGE_KINDS = new Set(["rank", "rerank"]);
const VALID_PROVIDER_MODES = new Set([
  "verqua_ranker",
  "external_http",
  "triton_v2",
  "cohere_compatible",
]);
const VALID_OBJECTIVES = new Set([
  "ctr",
  "cvr",
  "gmv",
  "aov",
  "custom_multi_objective",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function actorIdOf(c: Context<PlatformEnv>): string {
  const actor = c.get("auth");
  return actor.userId ?? actor.id;
}

async function readJsonBody(c: Context<PlatformEnv>): Promise<Record<string, unknown>> {
  try {
    const parsed = await c.req.json();
    if (isRecord(parsed)) return parsed;
  } catch {
    // fall through
  }
  throw new RankingError(400, "invalid_request", "Request body must be a JSON object");
}

function handleError(c: Context<PlatformEnv>, error: unknown) {
  if (isRankingError(error)) {
    return c.json(
      { error: error.code, message: error.message },
      error.status as 400 | 401 | 403 | 404 | 409 | 413 | 422 | 500,
    );
  }
  throw error;
}

export function registerRankingRoutes(
  app: Hono<PlatformEnv>,
  deps: RankingRoutesDeps,
): void {
  const auth = requireAuth({
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    ...(deps.now ? { now: deps.now } : {}),
  });
  const now = () => (deps.now ? deps.now() : new Date());
  const isTrainerConfigured = () =>
    Boolean((deps.trainerUrl ?? process.env.VERQUA_TRAINER_URL)?.trim());

  interface BoundPipelineSummary {
    profile_id: string;
    profile_slug: string;
    profile_name: string;
    pipeline_version: string;
    status: string;
    endpoint_slugs: string[];
  }

  async function listBoundPipelines(
    tenantId: string,
    projectId: string,
    endpointSlugs: string[],
  ): Promise<BoundPipelineSummary[]> {
    if (endpointSlugs.length === 0) return [];
    const wanted = new Set(endpointSlugs);
    try {
      const profiles = await deps.db.all<{ id: string; slug: string; name: string }>(
        "SELECT id, slug, name FROM rule_pipeline_profiles WHERE tenant_id = ? AND project_id = ?",
        [tenantId, projectId],
      );
      const profileById = new Map(profiles.map((row) => [row.id, row]));
      const versions = await deps.db.all<{
        profile_id: string;
        slug: string;
        pipeline_version: string;
        definition_json: string;
        status: string;
      }>(
        `SELECT profile_id, slug, pipeline_version, definition_json, status
         FROM rule_pipeline_versions
         WHERE tenant_id = ? AND project_id = ? AND status IN ('active', 'published_experiment')
         ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END ASC, seq DESC, pipeline_version ASC`,
        [tenantId, projectId],
      );
      const out: BoundPipelineSummary[] = [];
      for (const row of versions) {
        let definition: unknown;
        try {
          definition = JSON.parse(row.definition_json);
        } catch {
          continue;
        }
        const stages =
          isRecord(definition) && Array.isArray(definition.stages) ? definition.stages : [];
        const matched: string[] = [];
        for (const stage of stages) {
          if (!isRecord(stage)) continue;
          const provider = typeof stage.provider === "string" ? stage.provider.trim() : "";
          if (provider && wanted.has(provider) && !matched.includes(provider)) {
            matched.push(provider);
          }
        }
        if (matched.length === 0) continue;
        const profile = profileById.get(row.profile_id);
        out.push({
          profile_id: row.profile_id,
          profile_slug: profile?.slug ?? row.slug,
          profile_name: profile?.name ?? profile?.slug ?? row.slug,
          pipeline_version: row.pipeline_version,
          status: row.status,
          endpoint_slugs: matched,
        });
      }
      return out;
    } catch {
      return [];
    }
  }

  async function requireProject(c: Context<PlatformEnv>, projectKey: string | undefined) {
    const tenant = c.get("tenant");
    const project = await resolveTenantProject(deps.db, tenant.id, projectKey);
    if (!project) {
      throw new RankingError(404, "project_not_found", "Project not found");
    }
    return project;
  }

  async function assertEditor(c: Context<PlatformEnv>, projectId: string) {
    const tenant = c.get("tenant");
    const actor = c.get("auth");
    if (actor.type === "user") {
      const role = await resolveProjectRole(
        deps.db,
        tenant.id,
        projectId,
        actor.userId ?? actor.id,
        actor.role ?? null,
      );
      if (role !== "project_admin" && role !== "editor") {
        throw new RankingError(403, "forbidden", "Project editor or admin role is required");
      }
    }
  }

  async function attachLatestVersion(
    tenantId: string,
    row: RankingModelRow,
  ) {
    let latest: RankingModelVersionRow | undefined;
    if (row.active_version_id) {
      latest = await deps.db.get<RankingModelVersionRow>(
        "SELECT * FROM ranking_model_versions WHERE id = ? AND tenant_id = ?",
        [row.active_version_id, tenantId],
      );
    }
    if (!latest) {
      latest = await deps.db.get<RankingModelVersionRow>(
        `SELECT * FROM ranking_model_versions
         WHERE model_id = ? AND tenant_id = ?
         ORDER BY created_at DESC, id DESC LIMIT 1`,
        [row.id, tenantId],
      );
    }
    return serializeModel(row, latest ? serializeVersion(latest) : null);
  }

  function parseObjectivePreset(raw: unknown): RankingObjectivePreset {
    if (typeof raw === "string" && VALID_OBJECTIVES.has(raw)) {
      return raw as RankingObjectivePreset;
    }
    return "ctr";
  }

  function parseCustomWeights(raw: unknown): RankingObjectiveWeights | undefined {
    if (!isRecord(raw)) return undefined;
    const out: RankingObjectiveWeights = {};
    for (const key of ["ctr", "cvr", "gmv", "aov"] as const) {
      const v = raw[key];
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) out[key] = v;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }

  function parseFeatureFields(raw: unknown): string[] {
    if (Array.isArray(raw)) {
      return [...new Set(raw.filter((f): f is string => typeof f === "string" && f.trim() !== "").map((f) => f.trim()))];
    }
    if (typeof raw === "string" && raw.trim() !== "") {
      return [...new Set(raw.split(",").map((s) => s.trim()).filter(Boolean))];
    }
    return [];
  }

  for (const prefix of ["/v1/platform", "/api/platform"] as const) {
    /* ---------------------------- Endpoints ---------------------------- */

    app.get(`${prefix}/ranking/endpoints`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const projectIdQuery = c.req.query("project_id")?.trim();
        const project = projectIdQuery ? await requireProject(c, projectIdQuery) : null;
        const rows = project
          ? await deps.db.all<RankingEndpointRow>(
              `SELECT * FROM ranking_endpoints WHERE tenant_id = ? AND project_id = ? ORDER BY updated_at DESC, id ASC`,
              [tenant.id, project.id],
            )
          : await deps.db.all<RankingEndpointRow>(
              `SELECT * FROM ranking_endpoints WHERE tenant_id = ? ORDER BY updated_at DESC, id ASC`,
              [tenant.id],
            );
        return c.json({ items: rows.map(serializeEndpoint) });
      } catch (err) {
        return handleError(c, err);
      }
    });

    app.get(`${prefix}/projects/:projectId/ranking/endpoints`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const project = await requireProject(c, c.req.param("projectId"));
        const rows = await deps.db.all<RankingEndpointRow>(
          `SELECT * FROM ranking_endpoints WHERE tenant_id = ? AND project_id = ? ORDER BY updated_at DESC, id ASC`,
          [tenant.id, project.id],
        );
        return c.json({ items: rows.map(serializeEndpoint) });
      } catch (err) {
        return handleError(c, err);
      }
    });

    app.post(`${prefix}/projects/:projectId/ranking/endpoints`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const project = await requireProject(c, c.req.param("projectId"));
        await assertEditor(c, project.id);
        const body = await readJsonBody(c);
        const name = typeof body.name === "string" ? body.name.trim() : "";
        if (!name) throw new RankingError(422, "invalid_request", "name is required");
        const slug = validateSlug(body.slug, name);
        const stageKind =
          typeof body.stage_kind === "string" && VALID_STAGE_KINDS.has(body.stage_kind)
            ? body.stage_kind
            : "rank";
        const providerMode =
          typeof body.provider_mode === "string" && VALID_PROVIDER_MODES.has(body.provider_mode)
            ? body.provider_mode
            : "verqua_ranker";
        if (typeof body.endpoint_url !== "string" || !body.endpoint_url.trim()) {
          throw new RankingError(422, "invalid_request", "endpoint_url is required");
        }
        const endpointUrl = assertSafeEndpointUrl(body.endpoint_url);
        const existing = await deps.db.get<{ id: string }>(
          "SELECT id FROM ranking_endpoints WHERE project_id = ? AND slug = ?",
          [project.id, slug],
        );
        if (existing) {
          throw new RankingError(409, "slug_conflict", `Endpoint slug "${slug}" already exists in this project`);
        }
        const encryptedAuth = await maybeEncryptAuthHeader(deps.encryptionKey, body.auth_header);
        const timeoutMs =
          typeof body.timeout_ms === "number" && Number.isFinite(body.timeout_ms)
            ? Math.max(10, Math.min(10_000, Math.trunc(body.timeout_ms)))
            : 150;
        const failurePolicy = body.failure_policy === "required" ? "required" : "fail_open";
        const featureFields = parseFeatureFields(body.feature_fields);
        const supportsPers = body.supports_personalization === true;
        const profileFields = body.profile_fields !== undefined ? parseFeatureFields(body.profile_fields) : [];
        const transformConfig = isRecord(body.transform_config) ? body.transform_config : {};
        const status = body.status === "inactive" ? "inactive" : "active";
        const boundModelId =
          typeof body.bound_model_id === "string" && body.bound_model_id.trim()
            ? body.bound_model_id.trim()
            : null;
        const boundVersionId =
          typeof body.bound_version_id === "string" && body.bound_version_id.trim()
            ? body.bound_version_id.trim()
            : null;

        const id = randomId("rke");
        const at = now().toISOString();
        await deps.db.run(
          `INSERT INTO ranking_endpoints
             (id, tenant_id, project_id, name, slug, stage_kind, provider_mode, endpoint_url,
              encrypted_auth_header, timeout_ms, failure_policy, feature_fields_json,
              supports_personalization, profile_fields_json,
              transform_config_json, bound_model_id, bound_version_id, status,
              last_health_status, last_latency_ms, last_checked_at, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?)`,
          [
            id,
            tenant.id,
            project.id,
            name,
            slug,
            stageKind,
            providerMode,
            endpointUrl,
            encryptedAuth,
            timeoutMs,
            failurePolicy,
            JSON.stringify(featureFields),
            supportsPers ? 1 : 0,
            JSON.stringify(profileFields),
            JSON.stringify(transformConfig),
            boundModelId,
            boundVersionId,
            status,
            actorIdOf(c),
            at,
            at,
          ],
        );
        const created = (await deps.db.get<RankingEndpointRow>(
          "SELECT * FROM ranking_endpoints WHERE id = ?",
          [id],
        ))!;
        return c.json({ item: serializeEndpoint(created) }, 201);
      } catch (err) {
        return handleError(c, err);
      }
    });

    app.get(`${prefix}/ranking/endpoints/:id`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const row = await deps.db.get<RankingEndpointRow>(
          "SELECT * FROM ranking_endpoints WHERE id = ? AND tenant_id = ?",
          [c.req.param("id"), tenant.id],
        );
        if (!row) throw new RankingError(404, "not_found", "Ranking endpoint not found");
        return c.json({ item: serializeEndpoint(row) });
      } catch (err) {
        return handleError(c, err);
      }
    });

    app.patch(`${prefix}/ranking/endpoints/:id`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const row = await deps.db.get<RankingEndpointRow>(
          "SELECT * FROM ranking_endpoints WHERE id = ? AND tenant_id = ?",
          [c.req.param("id"), tenant.id],
        );
        if (!row) throw new RankingError(404, "not_found", "Ranking endpoint not found");
        await assertEditor(c, row.project_id);
        const body = await readJsonBody(c);

        const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : row.name;
        const stageKind =
          typeof body.stage_kind === "string" && VALID_STAGE_KINDS.has(body.stage_kind)
            ? body.stage_kind
            : row.stage_kind;
        const providerMode =
          typeof body.provider_mode === "string" && VALID_PROVIDER_MODES.has(body.provider_mode)
            ? body.provider_mode
            : row.provider_mode;
        const endpointUrl =
          typeof body.endpoint_url === "string" && body.endpoint_url.trim()
            ? assertSafeEndpointUrl(body.endpoint_url)
            : row.endpoint_url;
        let encryptedAuth = row.encrypted_auth_header;
        if (body.auth_header === null || body.auth_header === "") {
          encryptedAuth = null;
        } else if (typeof body.auth_header === "string") {
          encryptedAuth = await maybeEncryptAuthHeader(deps.encryptionKey, body.auth_header);
        }
        const timeoutMs =
          typeof body.timeout_ms === "number" && Number.isFinite(body.timeout_ms)
            ? Math.max(10, Math.min(10_000, Math.trunc(body.timeout_ms)))
            : row.timeout_ms;
        const failurePolicy =
          body.failure_policy === "required" || body.failure_policy === "fail_open"
            ? body.failure_policy
            : row.failure_policy;
        const featureFieldsJson =
          body.feature_fields !== undefined
            ? JSON.stringify(parseFeatureFields(body.feature_fields))
            : row.feature_fields_json;
        const supportsPers =
          body.supports_personalization !== undefined
            ? body.supports_personalization === true
              ? 1
              : 0
            : row.supports_personalization === true || row.supports_personalization === 1
              ? 1
              : 0;
        const profileFieldsJson =
          body.profile_fields !== undefined
            ? JSON.stringify(parseFeatureFields(body.profile_fields))
            : (row.profile_fields_json ?? "[]");
        const transformConfigJson =
          body.transform_config !== undefined && isRecord(body.transform_config)
            ? JSON.stringify(body.transform_config)
            : row.transform_config_json;
        const boundModelId =
          body.bound_model_id === null
            ? null
            : typeof body.bound_model_id === "string"
              ? body.bound_model_id.trim() || null
              : row.bound_model_id;
        const boundVersionId =
          body.bound_version_id === null
            ? null
            : typeof body.bound_version_id === "string"
              ? body.bound_version_id.trim() || null
              : row.bound_version_id;
        const status =
          body.status === "active" || body.status === "inactive" ? body.status : row.status;
        const at = now().toISOString();

        await deps.db.run(
          `UPDATE ranking_endpoints
           SET name = ?, stage_kind = ?, provider_mode = ?, endpoint_url = ?,
               encrypted_auth_header = ?, timeout_ms = ?, failure_policy = ?,
               feature_fields_json = ?, transform_config_json = ?,
               supports_personalization = ?, profile_fields_json = ?,
               bound_model_id = ?, bound_version_id = ?, status = ?, updated_at = ?
           WHERE id = ? AND tenant_id = ?`,
          [
            name,
            stageKind,
            providerMode,
            endpointUrl,
            encryptedAuth,
            timeoutMs,
            failurePolicy,
            featureFieldsJson,
            transformConfigJson,
            supportsPers,
            profileFieldsJson,
            boundModelId,
            boundVersionId,
            status,
            at,
            row.id,
            tenant.id,
          ],
        );
        const updated = (await deps.db.get<RankingEndpointRow>(
          "SELECT * FROM ranking_endpoints WHERE id = ?",
          [row.id],
        ))!;
        return c.json({ item: serializeEndpoint(updated) });
      } catch (err) {
        return handleError(c, err);
      }
    });

    app.delete(`${prefix}/ranking/endpoints/:id`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const row = await deps.db.get<RankingEndpointRow>(
          "SELECT * FROM ranking_endpoints WHERE id = ? AND tenant_id = ?",
          [c.req.param("id"), tenant.id],
        );
        if (!row) throw new RankingError(404, "not_found", "Ranking endpoint not found");
        await assertEditor(c, row.project_id);
        await deps.db.run(
          "DELETE FROM ranking_endpoints WHERE id = ? AND tenant_id = ?",
          [row.id, tenant.id],
        );
        return c.json({ deleted: true, id: row.id });
      } catch (err) {
        return handleError(c, err);
      }
    });

    app.post(`${prefix}/ranking/endpoints/:id/test`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const row = await deps.db.get<RankingEndpointRow>(
          "SELECT * FROM ranking_endpoints WHERE id = ? AND tenant_id = ?",
          [c.req.param("id"), tenant.id],
        );
        if (!row) throw new RankingError(404, "not_found", "Ranking endpoint not found");
        const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
        const delivered = await decryptEndpointRow(deps.encryptionKey, row);
        const result = await testRankingEndpointConnection(delivered, {
          ...(deps.fetchImpl ? { fetch: deps.fetchImpl } : {}),
          ...(typeof body.query === "string" ? { query: body.query } : {}),
        });
        const healthStatus = result.health.ok && result.score_test.ok
          ? "healthy"
          : result.health.ok || result.score_test.ok
            ? "degraded"
            : "unhealthy";
        const latencyMs = result.score_test.ok
          ? result.score_test.latency_ms
          : result.health.latency_ms;
        const checkedAt = now().toISOString();
        await deps.db.run(
          `UPDATE ranking_endpoints
           SET last_health_status = ?, last_latency_ms = ?, last_checked_at = ?, updated_at = ?
           WHERE id = ? AND tenant_id = ?`,
          [healthStatus, latencyMs, checkedAt, checkedAt, row.id, tenant.id],
        );
        return c.json({
          ...result,
          status: healthStatus,
          checked_at: checkedAt,
        });
      } catch (err) {
        return handleError(c, err);
      }
    });

    app.get(`${prefix}/ranking/endpoints/:id/deploy-snippets`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const row = await deps.db.get<RankingEndpointRow>(
          "SELECT * FROM ranking_endpoints WHERE id = ? AND tenant_id = ?",
          [c.req.param("id"), tenant.id],
        );
        if (!row) throw new RankingError(404, "not_found", "Ranking endpoint not found");
        const dto = serializeEndpoint(row);
        let modelVersion: string | null = null;
        if (row.bound_version_id) {
          const ver = await deps.db.get<{ version: string }>(
            "SELECT version FROM ranking_model_versions WHERE id = ?",
            [row.bound_version_id],
          );
          modelVersion = ver?.version ?? null;
        }
        const origin = new URL(c.req.url).origin;
        const snippets = buildDeploySnippets(dto, {
          apiBaseUrl: process.env.VERQUA_PUBLIC_API_URL || origin,
          modelVersion,
        });
        return c.json({ endpoint: dto, model_version: modelVersion, snippets });
      } catch (err) {
        return handleError(c, err);
      }
    });

    app.get(`${prefix}/ranking/endpoints/by-slug/:slug/manifest`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const slug = c.req.param("slug");
        const projectIdQuery = c.req.query("project_id")?.trim();
        const row = projectIdQuery
          ? await deps.db.get<RankingEndpointRow>(
              "SELECT * FROM ranking_endpoints WHERE tenant_id = ? AND project_id = ? AND slug = ?",
              [tenant.id, projectIdQuery, slug],
            )
          : await deps.db.get<RankingEndpointRow>(
              "SELECT * FROM ranking_endpoints WHERE tenant_id = ? AND slug = ? ORDER BY updated_at DESC LIMIT 1",
              [tenant.id, slug],
            );
        if (!row) throw new RankingError(404, "not_found", "Ranking endpoint not found");
        let versionRow: RankingModelVersionRow | undefined;
        if (row.bound_version_id) {
          versionRow = await deps.db.get<RankingModelVersionRow>(
            "SELECT * FROM ranking_model_versions WHERE id = ? AND tenant_id = ?",
            [row.bound_version_id, tenant.id],
          );
        } else if (row.bound_model_id) {
          const model = await deps.db.get<RankingModelRow>(
            "SELECT * FROM ranking_models WHERE id = ? AND tenant_id = ?",
            [row.bound_model_id, tenant.id],
          );
          if (model?.active_version_id) {
            versionRow = await deps.db.get<RankingModelVersionRow>(
              "SELECT * FROM ranking_model_versions WHERE id = ?",
              [model.active_version_id],
            );
          } else if (model) {
            versionRow = await deps.db.get<RankingModelVersionRow>(
              `SELECT * FROM ranking_model_versions WHERE model_id = ? ORDER BY created_at DESC LIMIT 1`,
              [model.id],
            );
          }
        }
        return c.json({
          endpoint: serializeEndpoint(row),
          version: versionRow ? serializeVersion(versionRow) : null,
          artifact_download_path: versionRow
            ? `${prefix}/ranking/versions/${versionRow.id}/artifact`
            : null,
        });
      } catch (err) {
        return handleError(c, err);
      }
    });

    /* ------------------------------ Models ----------------------------- */

    app.get(`${prefix}/ranking/models`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const projectIdQuery = c.req.query("project_id")?.trim();
        const project = projectIdQuery ? await requireProject(c, projectIdQuery) : null;
        const rows = project
          ? await deps.db.all<RankingModelRow>(
              `SELECT * FROM ranking_models WHERE tenant_id = ? AND project_id = ? ORDER BY updated_at DESC, id ASC`,
              [tenant.id, project.id],
            )
          : await deps.db.all<RankingModelRow>(
              `SELECT * FROM ranking_models WHERE tenant_id = ? ORDER BY updated_at DESC, id ASC`,
              [tenant.id],
            );
        const items = await Promise.all(rows.map((row) => attachLatestVersion(tenant.id, row)));
        return c.json({ items });
      } catch (err) {
        return handleError(c, err);
      }
    });

    app.get(`${prefix}/projects/:projectId/ranking/models`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const project = await requireProject(c, c.req.param("projectId"));
        const rows = await deps.db.all<RankingModelRow>(
          `SELECT * FROM ranking_models WHERE tenant_id = ? AND project_id = ? ORDER BY updated_at DESC, id ASC`,
          [tenant.id, project.id],
        );
        const items = await Promise.all(rows.map((row) => attachLatestVersion(tenant.id, row)));
        return c.json({ items });
      } catch (err) {
        return handleError(c, err);
      }
    });

    app.post(`${prefix}/projects/:projectId/ranking/models`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const project = await requireProject(c, c.req.param("projectId"));
        await assertEditor(c, project.id);
        const body = await readJsonBody(c);
        const name = typeof body.name === "string" ? body.name.trim() : "";
        if (!name) throw new RankingError(422, "invalid_request", "name is required");
        const slug = validateSlug(body.slug, name);
        const existing = await deps.db.get<{ id: string }>(
          "SELECT id FROM ranking_models WHERE project_id = ? AND slug = ?",
          [project.id, slug],
        );
        if (existing) {
          throw new RankingError(409, "slug_conflict", `Model slug "${slug}" already exists`);
        }
        const sourceType =
          body.source_type === "auto_ltr" ||
          body.source_type === "byo_artifact" ||
          body.source_type === "external_service"
            ? body.source_type
            : "external_service";
        const framework =
          typeof body.framework === "string" && body.framework.trim()
            ? body.framework.trim().toLowerCase()
            : sourceType === "byo_artifact"
              ? "onnx"
              : "custom";
        const objectivePreset = parseObjectivePreset(body.objective_preset);
        const description =
          typeof body.description === "string" ? body.description.trim() || null : null;
        const id = randomId("rkm");
        const at = now().toISOString();
        await deps.db.run(
          `INSERT INTO ranking_models
             (id, tenant_id, project_id, name, slug, description, source_type, framework,
              objective_preset, active_version_id, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
          [
            id,
            tenant.id,
            project.id,
            name,
            slug,
            description,
            sourceType,
            framework,
            objectivePreset,
            actorIdOf(c),
            at,
            at,
          ],
        );
        const created = (await deps.db.get<RankingModelRow>(
          "SELECT * FROM ranking_models WHERE id = ?",
          [id],
        ))!;
        return c.json({ item: serializeModel(created, null) }, 201);
      } catch (err) {
        return handleError(c, err);
      }
    });

    app.get(`${prefix}/ranking/models/:id`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const row = await deps.db.get<RankingModelRow>(
          "SELECT * FROM ranking_models WHERE id = ? AND tenant_id = ?",
          [c.req.param("id"), tenant.id],
        );
        if (!row) throw new RankingError(404, "not_found", "Ranking model not found");
        const versions = await deps.db.all<RankingModelVersionRow>(
          `SELECT * FROM ranking_model_versions WHERE model_id = ? AND tenant_id = ? ORDER BY created_at DESC, id DESC`,
          [row.id, tenant.id],
        );
        const jobs = await deps.db.all<RankingTrainingJobRow>(
          `SELECT * FROM ranking_training_jobs WHERE model_id = ? AND tenant_id = ? ORDER BY created_at DESC, id DESC`,
          [row.id, tenant.id],
        );
        const endpoints = await deps.db.all<RankingEndpointRow>(
          `SELECT * FROM ranking_endpoints WHERE bound_model_id = ? AND tenant_id = ? ORDER BY updated_at DESC`,
          [row.id, tenant.id],
        );
        const serializedVersions = versions.map(serializeVersion);
        const boundPipelines = await listBoundPipelines(
          tenant.id,
          row.project_id,
          endpoints
            .map((endpoint) => endpoint.slug)
            .filter((slug): slug is string => typeof slug === "string" && slug.length > 0),
        );
        return c.json({
          item: serializeModel(row, serializedVersions[0] ?? null),
          versions: serializedVersions,
          training_jobs: jobs.map(serializeTrainingJob),
          bound_endpoints: endpoints.map(serializeEndpoint),
          bound_pipelines: boundPipelines,
          trainer_configured: isTrainerConfigured(),
        });
      } catch (err) {
        return handleError(c, err);
      }
    });

    app.patch(`${prefix}/ranking/models/:id`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const row = await deps.db.get<RankingModelRow>(
          "SELECT * FROM ranking_models WHERE id = ? AND tenant_id = ?",
          [c.req.param("id"), tenant.id],
        );
        if (!row) throw new RankingError(404, "not_found", "Ranking model not found");
        await assertEditor(c, row.project_id);
        const body = await readJsonBody(c);
        const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : row.name;
        const description =
          body.description === null
            ? null
            : typeof body.description === "string"
              ? body.description.trim() || null
              : row.description;
        const objectivePreset =
          body.objective_preset !== undefined
            ? parseObjectivePreset(body.objective_preset)
            : row.objective_preset;
        const activeVersionId =
          body.active_version_id === null
            ? null
            : typeof body.active_version_id === "string"
              ? body.active_version_id.trim() || null
              : row.active_version_id;
        const at = now().toISOString();
        await deps.db.run(
          `UPDATE ranking_models
           SET name = ?, description = ?, objective_preset = ?, active_version_id = ?, updated_at = ?
           WHERE id = ? AND tenant_id = ?`,
          [name, description, objectivePreset, activeVersionId, at, row.id, tenant.id],
        );
        const updated = (await deps.db.get<RankingModelRow>(
          "SELECT * FROM ranking_models WHERE id = ?",
          [row.id],
        ))!;
        return c.json({ item: await attachLatestVersion(tenant.id, updated) });
      } catch (err) {
        return handleError(c, err);
      }
    });

    app.delete(`${prefix}/ranking/models/:id`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const row = await deps.db.get<RankingModelRow>(
          "SELECT * FROM ranking_models WHERE id = ? AND tenant_id = ?",
          [c.req.param("id"), tenant.id],
        );
        if (!row) throw new RankingError(404, "not_found", "Ranking model not found");
        await assertEditor(c, row.project_id);
        await deps.db.run(
          "DELETE FROM ranking_models WHERE id = ? AND tenant_id = ?",
          [row.id, tenant.id],
        );
        return c.json({ deleted: true, id: row.id });
      } catch (err) {
        return handleError(c, err);
      }
    });

    app.post(`${prefix}/ranking/models/:id/versions`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const model = await deps.db.get<RankingModelRow>(
          "SELECT * FROM ranking_models WHERE id = ? AND tenant_id = ?",
          [c.req.param("id"), tenant.id],
        );
        if (!model) throw new RankingError(404, "not_found", "Ranking model not found");
        await assertEditor(c, model.project_id);

        const contentType = c.req.header("content-type") ?? "";
        let artifactFormat = "onnx";
        let artifactUri: string | null = null;
        let versionLabel: string | null = null;
        let featureSchema: unknown[] = [];
        let metrics: Record<string, unknown> = {};
        let setActive = true;
        let rawBytes: Uint8Array | null = null;
        let rawBase64: string | null = null;

        if (contentType.includes("multipart/form-data")) {
          const form = await c.req.formData();
          const file = form.get("file");
          if (file && typeof file !== "string") {
            rawBytes = new Uint8Array(await file.arrayBuffer());
          }
          const fmt = form.get("artifact_format");
          if (typeof fmt === "string" && fmt.trim()) artifactFormat = fmt.trim();
          const ver = form.get("version");
          if (typeof ver === "string" && ver.trim()) versionLabel = ver.trim();
          const schemaRaw = form.get("feature_schema");
          if (typeof schemaRaw === "string" && schemaRaw.trim()) {
            try {
              const parsed = JSON.parse(schemaRaw);
              if (Array.isArray(parsed)) featureSchema = parsed;
            } catch {
              // ignore invalid JSON
            }
          }
          const metricsRaw = form.get("metrics");
          if (typeof metricsRaw === "string" && metricsRaw.trim()) {
            try {
              const parsed = JSON.parse(metricsRaw);
              if (isRecord(parsed)) metrics = parsed;
            } catch {
              // ignore invalid JSON
            }
          }
        } else {
          const body = await readJsonBody(c);
          if (typeof body.artifact_format === "string" && body.artifact_format.trim()) {
            artifactFormat = body.artifact_format.trim();
          }
          if (typeof body.artifact_uri === "string" && body.artifact_uri.trim()) {
            artifactUri = body.artifact_uri.trim();
          }
          if (typeof body.version === "string" && body.version.trim()) {
            versionLabel = body.version.trim();
          }
          if (typeof body.artifact_base64 === "string" && body.artifact_base64.trim()) {
            rawBase64 = body.artifact_base64.trim();
          }
          if (Array.isArray(body.feature_schema)) featureSchema = body.feature_schema;
          if (isRecord(body.metrics)) metrics = body.metrics;
          if (typeof body.set_active === "boolean") setActive = body.set_active;
        }

        const version = versionLabel || (await nextModelVersionLabel(deps.db, model.id));
        const existingVer = await deps.db.get<{ id: string }>(
          "SELECT id FROM ranking_model_versions WHERE model_id = ? AND version = ?",
          [model.id, version],
        );
        if (existingVer) {
          throw new RankingError(409, "version_conflict", `Version ${version} already exists`);
        }

        const artifact = await prepareArtifactBlob({ bytes: rawBytes, base64: rawBase64 });
        const id = randomId("rmv");
        const at = now().toISOString();
        await deps.db.run(
          `INSERT INTO ranking_model_versions
             (id, tenant_id, model_id, version, artifact_format, artifact_uri, artifact_sha256,
              artifact_blob_base64, feature_schema_json, metrics_json, training_job_id, status, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'ready', ?, ?)`,
          [
            id,
            tenant.id,
            model.id,
            version,
            artifactFormat,
            artifactUri,
            artifact.sha256,
            artifact.blobBase64,
            JSON.stringify(featureSchema),
            JSON.stringify(metrics),
            actorIdOf(c),
            at,
          ],
        );
        if (setActive || !model.active_version_id) {
          await deps.db.run(
            "UPDATE ranking_models SET active_version_id = ?, updated_at = ? WHERE id = ?",
            [id, at, model.id],
          );
        }
        const created = (await deps.db.get<RankingModelVersionRow>(
          "SELECT * FROM ranking_model_versions WHERE id = ?",
          [id],
        ))!;
        return c.json({ item: serializeVersion(created) }, 201);
      } catch (err) {
        return handleError(c, err);
      }
    });

    app.get(`${prefix}/ranking/versions/:id/artifact`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const row = await deps.db.get<RankingModelVersionRow>(
          "SELECT * FROM ranking_model_versions WHERE id = ? AND tenant_id = ?",
          [c.req.param("id"), tenant.id],
        );
        if (!row) throw new RankingError(404, "not_found", "Model version not found");
        if (!row.artifact_blob_base64) {
          if (row.artifact_uri) {
            return c.json({ artifact_uri: row.artifact_uri, sha256: row.artifact_sha256 }, 200);
          }
          throw new RankingError(404, "artifact_not_found", "No stored artifact binary for this version");
        }
        const bytes = base64ToBytes(row.artifact_blob_base64);
        const arrayBuf = bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength,
        ) as ArrayBuffer;
        const ext =
          row.artifact_format === "onnx"
            ? "onnx"
            : row.artifact_format === "lightgbm_txt"
              ? "txt"
              : row.artifact_format === "catboost_cbm"
                ? "cbm"
                : "json";
        c.header("content-type", "application/octet-stream");
        c.header("content-disposition", `attachment; filename="${row.model_id}-${row.version}.${ext}"`);
        if (row.artifact_sha256) c.header("x-verqua-sha256", row.artifact_sha256);
        return c.body(arrayBuf, 200);
      } catch (err) {
        return handleError(c, err);
      }
    });

    /* ----------------------------- Datasets ---------------------------- */

    app.post(`${prefix}/projects/:projectId/ranking/datasets/health`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const project = await requireProject(c, c.req.param("projectId"));
        const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
        const dataset = await buildRankingDataset(deps.db, {
          tenantId: tenant.id,
          projectId: project.id,
          days: typeof body.days === "number" ? body.days : 30,
          objectivePreset: parseObjectivePreset(body.objective_preset),
          ...(parseCustomWeights(body.custom_weights)
            ? { customWeights: parseCustomWeights(body.custom_weights)! }
            : {}),
          ...(typeof body.min_relevance_guardrail === "number"
            ? { minRelevanceGuardrail: body.min_relevance_guardrail }
            : {}),
          positionDebiasing: body.position_debiasing !== false,
          includeGoldLabels: body.include_gold_labels !== false,
          clusterId: typeof body.cluster_id === "string" ? body.cluster_id : null,
          includeUserContext: body.include_user_context === true,
          now: now(),
        });
        return c.json({
          stats: dataset.stats,
          sample_rows: dataset.rows.slice(0, 5),
        });
      } catch (err) {
        return handleError(c, err);
      }
    });

    app.post(`${prefix}/projects/:projectId/ranking/datasets/export`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const project = await requireProject(c, c.req.param("projectId"));
        const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
        const format = body.format === "parquet" ? "parquet" : "jsonl";
        const mode = body.mode === "summary" ? "summary" : "download";
        const days = typeof body.days === "number" ? body.days : 30;
        const dataset = await buildRankingDataset(deps.db, {
          tenantId: tenant.id,
          projectId: project.id,
          days,
          objectivePreset: parseObjectivePreset(body.objective_preset),
          ...(parseCustomWeights(body.custom_weights)
            ? { customWeights: parseCustomWeights(body.custom_weights)! }
            : {}),
          ...(typeof body.min_relevance_guardrail === "number"
            ? { minRelevanceGuardrail: body.min_relevance_guardrail }
            : {}),
          positionDebiasing: body.position_debiasing !== false,
          includeGoldLabels: body.include_gold_labels !== false,
          clusterId: typeof body.cluster_id === "string" ? body.cluster_id : null,
          now: now(),
        });

        if (mode === "summary") {
          return c.json({
            format,
            filename: `verqua-ranking-${project.slug}-${days}d.${format}`,
            download_path: `${prefix}/projects/${project.id}/ranking/datasets/export`,
            stats: dataset.stats,
            sample_rows: dataset.rows.slice(0, 3),
          });
        }

        if (format === "parquet") {
          const bytes = serializeDatasetParquet(dataset.rows, {
            includeUserContext: body.include_user_context === true,
          });
          const arrayBuf = bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength,
          ) as ArrayBuffer;
          c.header("content-type", "application/octet-stream");
          c.header(
            "content-disposition",
            `attachment; filename="verqua-ranking-${project.slug}-${days}d.parquet"`,
          );
          c.header("x-verqua-dataset-rows", String(dataset.rows.length));
          return c.body(arrayBuf, 200);
        }

        const text = serializeDatasetJsonl(dataset.rows);
        c.header("content-type", "application/x-ndjson; charset=utf-8");
        c.header(
          "content-disposition",
          `attachment; filename="verqua-ranking-${project.slug}-${days}d.jsonl"`,
        );
        c.header("x-verqua-dataset-rows", String(dataset.rows.length));
        return c.body(text, 200);
      } catch (err) {
        return handleError(c, err);
      }
    });

    /* -------------------------- Training Jobs -------------------------- */

    app.get(`${prefix}/projects/:projectId/ranking/training-jobs`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const project = await requireProject(c, c.req.param("projectId"));
        const rows = await deps.db.all<RankingTrainingJobRow>(
          `SELECT * FROM ranking_training_jobs WHERE tenant_id = ? AND project_id = ? ORDER BY created_at DESC, id DESC`,
          [tenant.id, project.id],
        );
        return c.json({
          items: rows.map(serializeTrainingJob),
          trainer_configured: isTrainerConfigured(),
        });
      } catch (err) {
        return handleError(c, err);
      }
    });

    app.post(`${prefix}/projects/:projectId/ranking/training-jobs`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const project = await requireProject(c, c.req.param("projectId"));
        await assertEditor(c, project.id);
        const body = await readJsonBody(c);
        const framework =
          body.framework === "catboost" || body.framework === "xgboost"
            ? body.framework
            : "lightgbm";
        const objectivePreset = parseObjectivePreset(body.objective_preset);

        let modelId =
          typeof body.model_id === "string" && body.model_id.trim()
            ? body.model_id.trim()
            : "";
        if (!modelId) {
          const modelName =
            typeof body.model_name === "string" && body.model_name.trim()
              ? body.model_name.trim()
              : `Auto-LTR ${objectivePreset.toUpperCase()} (${framework})`;
          const slugBase = validateSlug(body.model_slug, `${framework}-${objectivePreset}-${Date.now().toString(36)}`);
          modelId = randomId("rkm");
          const at = now().toISOString();
          await deps.db.run(
            `INSERT INTO ranking_models
               (id, tenant_id, project_id, name, slug, description, source_type, framework,
                objective_preset, active_version_id, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, 'auto_ltr', ?, ?, NULL, ?, ?, ?)`,
            [
              modelId,
              tenant.id,
              project.id,
              modelName,
              slugBase,
              typeof body.description === "string" ? body.description.trim() || null : null,
              framework,
              objectivePreset,
              actorIdOf(c),
              at,
              at,
            ],
          );
        } else {
          const model = await deps.db.get<RankingModelRow>(
            "SELECT * FROM ranking_models WHERE id = ? AND tenant_id = ?",
            [modelId, tenant.id],
          );
          if (!model) throw new RankingError(404, "model_not_found", "Ranking model not found");
          if (model.project_id !== project.id) {
            throw new RankingError(400, "cross_project_forbidden", "Model belongs to another project");
          }
        }

        const job = await createTrainingJobWithHealthCheck({
          db: deps.db,
          tenantId: tenant.id,
          projectId: project.id,
          modelId,
          config: {
            days: typeof body.days === "number" ? body.days : 30,
            objective_preset: objectivePreset,
            ...(parseCustomWeights(body.custom_weights)
              ? { custom_weights: parseCustomWeights(body.custom_weights)! }
              : {}),
            ...(typeof body.min_relevance_guardrail === "number"
              ? { min_relevance_guardrail: body.min_relevance_guardrail }
              : {}),
            framework,
            position_debiasing: body.position_debiasing !== false,
            include_gold_labels: body.include_gold_labels !== false,
            cluster_id: typeof body.cluster_id === "string" ? body.cluster_id : null,
            cv_folds: typeof body.cv_folds === "number" ? Math.max(2, Math.min(10, Math.trunc(body.cv_folds))) : 3,
          },
          createdBy: actorIdOf(c),
          now: now(),
          ...(deps.trainerUrl ? { trainerUrl: deps.trainerUrl } : {}),
          ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
        });
        return c.json({ item: job, trainer_configured: isTrainerConfigured() }, 201);
      } catch (err) {
        return handleError(c, err);
      }
    });

    app.get(`${prefix}/ranking/training-jobs/:id`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const row = await deps.db.get<RankingTrainingJobRow>(
          "SELECT * FROM ranking_training_jobs WHERE id = ? AND tenant_id = ?",
          [c.req.param("id"), tenant.id],
        );
        if (!row) throw new RankingError(404, "not_found", "Training job not found");
        return c.json({ item: serializeTrainingJob(row) });
      } catch (err) {
        return handleError(c, err);
      }
    });

    app.post(`${prefix}/ranking/training-jobs/:id/cancel`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const row = await deps.db.get<RankingTrainingJobRow>(
          "SELECT * FROM ranking_training_jobs WHERE id = ? AND tenant_id = ?",
          [c.req.param("id"), tenant.id],
        );
        if (!row) throw new RankingError(404, "not_found", "Training job not found");
        await assertEditor(c, row.project_id);
        if (row.status === "succeeded" || row.status === "failed" || row.status === "cancelled") {
          return c.json({ item: serializeTrainingJob(row) });
        }
        const at = now().toISOString();
        await deps.db.run(
          `UPDATE ranking_training_jobs SET status = 'cancelled', finished_at = ? WHERE id = ?`,
          [at, row.id],
        );
        const updated = (await deps.db.get<RankingTrainingJobRow>(
          "SELECT * FROM ranking_training_jobs WHERE id = ?",
          [row.id],
        ))!;
        return c.json({ item: serializeTrainingJob(updated) });
      } catch (err) {
        return handleError(c, err);
      }
    });

    /* --------------------- Trainer Worker Protocol --------------------- */

    app.post(`${prefix}/ranking/trainer/claim`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const row = await deps.db.get<RankingTrainingJobRow>(
          `SELECT * FROM ranking_training_jobs
           WHERE tenant_id = ? AND status = 'queued'
           ORDER BY created_at ASC, id ASC LIMIT 1`,
          [tenant.id],
        );
        if (!row) return c.json({ item: null });
        await deps.db.run(
          `UPDATE ranking_training_jobs SET status = 'exporting', progress_pct = 5 WHERE id = ? AND status = 'queued'`,
          [row.id],
        );
        const updated = await deps.db.get<RankingTrainingJobRow>(
          "SELECT * FROM ranking_training_jobs WHERE id = ?",
          [row.id],
        );
        return c.json({ item: updated ? serializeTrainingJob(updated) : null });
      } catch (err) {
        return handleError(c, err);
      }
    });

    app.post(`${prefix}/ranking/training-jobs/:id/progress`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const row = await deps.db.get<RankingTrainingJobRow>(
          "SELECT * FROM ranking_training_jobs WHERE id = ? AND tenant_id = ?",
          [c.req.param("id"), tenant.id],
        );
        if (!row) throw new RankingError(404, "not_found", "Training job not found");
        const body = await readJsonBody(c);
        const allowed = new Set(["exporting", "training", "evaluating"]);
        const status =
          typeof body.status === "string" && allowed.has(body.status) ? body.status : row.status;
        const pct =
          typeof body.progress_pct === "number" && Number.isFinite(body.progress_pct)
            ? Math.max(0, Math.min(99, Math.trunc(body.progress_pct)))
            : row.progress_pct;
        const logs =
          typeof body.logs_tail === "string" ? body.logs_tail.slice(-8000) : row.logs_tail;
        await deps.db.run(
          `UPDATE ranking_training_jobs SET status = ?, progress_pct = ?, logs_tail = ? WHERE id = ?`,
          [status, pct, logs, row.id],
        );
        const updated = (await deps.db.get<RankingTrainingJobRow>(
          "SELECT * FROM ranking_training_jobs WHERE id = ?",
          [row.id],
        ))!;
        return c.json({ item: serializeTrainingJob(updated) });
      } catch (err) {
        return handleError(c, err);
      }
    });

    app.post(`${prefix}/ranking/training-jobs/:id/complete`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const row = await deps.db.get<RankingTrainingJobRow>(
          "SELECT * FROM ranking_training_jobs WHERE id = ? AND tenant_id = ?",
          [c.req.param("id"), tenant.id],
        );
        if (!row) throw new RankingError(404, "not_found", "Training job not found");
        const body = await readJsonBody(c);
        const artifact = await prepareArtifactBlob({
          base64: typeof body.artifact_base64 === "string" ? body.artifact_base64 : null,
        });
        const versionLabel =
          typeof body.version === "string" && body.version.trim()
            ? body.version.trim()
            : await nextModelVersionLabel(deps.db, row.model_id);
        const versionId = randomId("rmv");
        const at = now().toISOString();
        await deps.db.run(
          `INSERT INTO ranking_model_versions
             (id, tenant_id, model_id, version, artifact_format, artifact_uri, artifact_sha256,
              artifact_blob_base64, feature_schema_json, metrics_json, training_job_id, status, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready', ?, ?)`,
          [
            versionId,
            tenant.id,
            row.model_id,
            versionLabel,
            typeof body.artifact_format === "string" ? body.artifact_format : "onnx",
            typeof body.artifact_uri === "string" ? body.artifact_uri : null,
            artifact.sha256 ?? (typeof body.artifact_sha256 === "string" ? body.artifact_sha256 : null),
            artifact.blobBase64,
            JSON.stringify(Array.isArray(body.feature_schema) ? body.feature_schema : []),
            JSON.stringify(isRecord(body.metrics) ? body.metrics : {}),
            row.id,
            row.created_by,
            at,
          ],
        );
        await deps.db.run(
          "UPDATE ranking_models SET active_version_id = ?, updated_at = ? WHERE id = ?",
          [versionId, at, row.model_id],
        );
        await deps.db.run(
          `UPDATE ranking_training_jobs
           SET status = 'succeeded', progress_pct = 100, result_version_id = ?,
               logs_tail = COALESCE(?, logs_tail), finished_at = ?
           WHERE id = ?`,
          [
            versionId,
            typeof body.logs_tail === "string" ? body.logs_tail.slice(-8000) : null,
            at,
            row.id,
          ],
        );
        const updatedJob = (await deps.db.get<RankingTrainingJobRow>(
          "SELECT * FROM ranking_training_jobs WHERE id = ?",
          [row.id],
        ))!;
        const versionRow = (await deps.db.get<RankingModelVersionRow>(
          "SELECT * FROM ranking_model_versions WHERE id = ?",
          [versionId],
        ))!;
        if (deps.eventBus) {
          let clusterId: string | null = null;
          try {
            const parsedConfig = JSON.parse(row.config_json) as unknown;
            if (isRecord(parsedConfig) && typeof parsedConfig.cluster_id === "string" && parsedConfig.cluster_id.trim()) {
              clusterId = parsedConfig.cluster_id.trim();
            }
          } catch {
            clusterId = null;
          }
          const payload: RankingTrainingJobCompletedEventPayload = {
            job_id: row.id,
            model_id: row.model_id,
            version_id: versionId,
            version: versionLabel,
            project_id: row.project_id,
            cluster_id: clusterId,
            ...(isRecord(body.metrics) ? { metrics: body.metrics } : {}),
            completed_at: at,
          };
          await deps.eventBus
            .publish({
              type: RANKING_TRAINING_JOB_COMPLETED_EVENT,
              tenantId: tenant.id,
              projectId: row.project_id,
              source: "ranking",
              payload,
            })
            .catch(() => undefined);
        }
        return c.json({
          item: serializeTrainingJob(updatedJob),
          version: serializeVersion(versionRow),
        });
      } catch (err) {
        return handleError(c, err);
      }
    });

    app.post(`${prefix}/ranking/training-jobs/:id/fail`, auth, async (c) => {
      try {
        const tenant = c.get("tenant");
        const row = await deps.db.get<RankingTrainingJobRow>(
          "SELECT * FROM ranking_training_jobs WHERE id = ? AND tenant_id = ?",
          [c.req.param("id"), tenant.id],
        );
        if (!row) throw new RankingError(404, "not_found", "Training job not found");
        const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
        const at = now().toISOString();
        await deps.db.run(
          `UPDATE ranking_training_jobs
           SET status = 'failed', error_message = ?, logs_tail = COALESCE(?, logs_tail), finished_at = ?
           WHERE id = ?`,
          [
            typeof body.error_message === "string" ? body.error_message : "Training failed",
            typeof body.logs_tail === "string" ? body.logs_tail.slice(-8000) : null,
            at,
            row.id,
          ],
        );
        const updated = (await deps.db.get<RankingTrainingJobRow>(
          "SELECT * FROM ranking_training_jobs WHERE id = ?",
          [row.id],
        ))!;
        return c.json({ item: serializeTrainingJob(updated) });
      } catch (err) {
        return handleError(c, err);
      }
    });
  }
}
