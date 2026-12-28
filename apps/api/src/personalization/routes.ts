import type { Context, Hono } from "hono";
import {
  requireAuth,
  requireModule,
  resolveProjectRole,
  resolveTenantProject,
  type EncryptionKeyInput,
  type PlatformDatabase,
  type PlatformEnv,
} from "@verqua/platform";
import { PERSONALIZATION_PRESETS } from "@verqua/shared";
import {
  cleanupExpiredUserProfiles,
  getUserProfileStats,
} from "@verqua/telemetry";
import {
  applyPersonalizationToPipeline,
  getPipelineProfile,
  isRulesError,
  updatePipelineProfile,
  type RulesService,
} from "@verqua/rules";
import { resolvePersonalizationConfig } from "@verqua/runtime";
import type { PersonalizationMode } from "@verqua/shared";
import {
  PersonalizationError,
  createProfileProvider,
  deleteProfileProvider,
  getPersonalizationSettings,
  isPersonalizationError,
  listProfileProviders,
  testProfileProvider,
  updateProfileProvider,
  upsertPersonalizationSettings,
  buildStagePersonalizationConfig,
} from "./service.js";

export interface PersonalizationRoutesDeps {
  db: PlatformDatabase;
  sessionSecret: string;
  encryptionKey: EncryptionKeyInput;
  rulesService: RulesService;
  now?: () => Date;
  fetchImpl?: typeof fetch;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

async function readJson(c: Context): Promise<Record<string, unknown>> {
  try {
    const body = await c.req.json();
    return isRecord(body) ? body : {};
  } catch {
    return {};
  }
}

function isEditorOrAdmin(role: string | null): boolean {
  return role === "project_admin" || role === "editor" || role === "owner" || role === "admin";
}

export function registerPersonalizationRoutes(
  app: Hono<PlatformEnv>,
  deps: PersonalizationRoutesDeps,
): void {
  const auth = requireAuth({
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    ...(deps.now ? { now: deps.now } : {}),
  });
  const moduleGuard = requireModule("rules");

  const handleError = (err: unknown, c: Context) => {
    if (isPersonalizationError(err)) {
      return c.json({ error: err.code, message: err.message }, err.status as 400 | 404 | 422);
    }
    if (isRulesError(err)) {
      return c.json(
        { error: err.code, message: err.message },
        err.status as 400 | 404 | 409 | 422,
      );
    }
    const status = (err as { status?: unknown } | undefined)?.status;
    if (typeof status === "number" && status >= 400 && status < 500) {
      return c.json({ error: "request_error", message: (err as Error).message }, status as 400);
    }
    return c.json({ error: "internal_error", message: err instanceof Error ? err.message : "unknown" }, 500);
  };

  async function guardProject(c: Context, projectIdParam: string, write: boolean) {
    const tenantId = c.get("tenant")?.id;
    if (!tenantId) return { response: c.json({ error: "unauthorized" }, 401) };
    const project = await resolveTenantProject(deps.db, tenantId, projectIdParam);
    if (!project) {
      return { response: c.json({ error: "project_not_found" }, 404) };
    }
    const actor = c.get("auth");
    const role =
      actor.type === "token"
        ? "project_admin"
        : await resolveProjectRole(
            deps.db,
            tenantId,
            project.id,
            actor.userId ?? actor.id,
            actor.role ?? null,
          );
    if (!role) {
      return { response: c.json({ error: "forbidden" }, 403) };
    }
    if (write && !isEditorOrAdmin(role)) {
      return { response: c.json({ error: "forbidden", reason: "insufficient_role" }, 403) };
    }
    return { tenantId, project, actor, role };
  }

  for (const prefix of ["/v1", "/api"]) {
    const base = `${prefix}/personalization`;

    app.get(`${base}/presets`, auth, moduleGuard, async (c) => {
      return c.json({ items: PERSONALIZATION_PRESETS });
    });

    app.get(`${base}/projects/:projectId/settings`, auth, moduleGuard, async (c) => {
      const g = await guardProject(c, c.req.param("projectId"), false);
      if ("response" in g) return g.response;
      try {
        const item = await getPersonalizationSettings(deps.db, g.tenantId, g.project.id);
        return c.json({ item });
      } catch (err) {
        return handleError(err, c);
      }
    });

    app.get(`${base}/projects/:projectId/status`, auth, moduleGuard, async (c) => {
      const g = await guardProject(c, c.req.param("projectId"), false);
      if ("response" in g) return g.response;
      try {
        const settings = await getPersonalizationSettings(deps.db, g.tenantId, g.project.id);
        const stats = await getUserProfileStats(deps.db, {
          tenantId: g.tenantId,
          projectId: g.project.id,
          now: deps.now ? deps.now() : new Date(),
        });
        const providers = await listProfileProviders(deps.db, g.tenantId, g.project.id);
        return c.json({
          project_id: g.project.id,
          mode: settings.mode,
          personalization_mode: settings.mode,
          blend_weight: settings.config.blend_weight,
          min_base_score_ratio: settings.config.min_base_score_ratio,
          max_rank_boost: settings.config.max_rank_boost,
          exact_intent_guard: settings.config.exact_intent_guard,
          builtin_enabled: settings.builtin_enabled,
          active_provider_id: settings.active_provider_id,
          providers: {
            total: providers.length,
            active: providers.filter((p) => p.status === "active").length,
          },
          profile_stats: {
            known: stats.known,
            total_profiles: stats.total_profiles,
            profile_coverage: stats.profile_coverage,
            cold_start_ratio: stats.cold_start_ratio,
            updated_at: stats.updated_at,
          },
          source: "personalization_settings",
          updated_at: settings.updated_at,
        });
      } catch (err) {
        return handleError(err, c);
      }
    });

    app.put(`${base}/projects/:projectId/settings`, auth, moduleGuard, async (c) => {
      const g = await guardProject(c, c.req.param("projectId"), true);
      if ("response" in g) return g.response;
      try {
        const body = await readJson(c);
        const item = await upsertPersonalizationSettings(
          deps.db,
          g.tenantId,
          g.project.id,
          body,
          g.actor.userId ?? g.actor.id ?? null,
          deps.now ? deps.now() : new Date(),
        );
        return c.json({ item });
      } catch (err) {
        return handleError(err, c);
      }
    });

    app.get(`${base}/projects/:projectId/providers`, auth, moduleGuard, async (c) => {
      const g = await guardProject(c, c.req.param("projectId"), false);
      if ("response" in g) return g.response;
      const items = await listProfileProviders(deps.db, g.tenantId, g.project.id);
      return c.json({ items });
    });

    app.post(`${base}/projects/:projectId/providers`, auth, moduleGuard, async (c) => {
      const g = await guardProject(c, c.req.param("projectId"), true);
      if ("response" in g) return g.response;
      try {
        const body = await readJson(c);
        const item = await createProfileProvider(
          deps.db,
          deps.encryptionKey,
          g.tenantId,
          g.project.id,
          body,
          g.actor.userId ?? g.actor.id ?? null,
          deps.now ? deps.now() : new Date(),
        );
        return c.json({ item }, 201);
      } catch (err) {
        return handleError(err, c);
      }
    });

    app.patch(`${base}/projects/:projectId/providers/:providerId`, auth, moduleGuard, async (c) => {
      const g = await guardProject(c, c.req.param("projectId"), true);
      if ("response" in g) return g.response;
      try {
        const body = await readJson(c);
        const item = await updateProfileProvider(
          deps.db,
          deps.encryptionKey,
          g.tenantId,
          g.project.id,
          c.req.param("providerId"),
          body,
          deps.now ? deps.now() : new Date(),
        );
        return c.json({ item });
      } catch (err) {
        return handleError(err, c);
      }
    });

    app.delete(`${base}/projects/:projectId/providers/:providerId`, auth, moduleGuard, async (c) => {
      const g = await guardProject(c, c.req.param("projectId"), true);
      if ("response" in g) return g.response;
      try {
        await deleteProfileProvider(
          deps.db,
          g.tenantId,
          g.project.id,
          c.req.param("providerId"),
        );
        return c.json({ deleted: true });
      } catch (err) {
        return handleError(err, c);
      }
    });

    app.post(`${base}/projects/:projectId/providers/:providerId/test`, auth, moduleGuard, async (c) => {
      const g = await guardProject(c, c.req.param("projectId"), true);
      if ("response" in g) return g.response;
      try {
        const result = await testProfileProvider(
          deps.db,
          deps.encryptionKey,
          g.tenantId,
          g.project.id,
          c.req.param("providerId"),
          {
            ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
            now: deps.now ? deps.now() : new Date(),
          },
        );
        return c.json(result);
      } catch (err) {
        return handleError(err, c);
      }
    });

    app.get(`${base}/projects/:projectId/profiles/stats`, auth, moduleGuard, async (c) => {
      const g = await guardProject(c, c.req.param("projectId"), false);
      if ("response" in g) return g.response;
      const settings = await getPersonalizationSettings(deps.db, g.tenantId, g.project.id);
      const stats = await getUserProfileStats(deps.db, {
        tenantId: g.tenantId,
        projectId: g.project.id,
        now: deps.now ? deps.now() : new Date(),
      });
      return c.json({
        ...stats,
        ttl_days: settings.ttl_days,
        builtin_enabled: settings.builtin_enabled,
      });
    });

    app.post(`${base}/projects/:projectId/profiles/cleanup`, auth, moduleGuard, async (c) => {
      const g = await guardProject(c, c.req.param("projectId"), true);
      if ("response" in g) return g.response;
      try {
        const body = await readJson(c);
        const settings = await getPersonalizationSettings(deps.db, g.tenantId, g.project.id);
        const ttlDays =
          typeof body.ttl_days === "number" && Number.isFinite(body.ttl_days) && body.ttl_days > 0
            ? body.ttl_days
            : settings.ttl_days;
        const result = await cleanupExpiredUserProfiles(deps.db, {
          tenantId: g.tenantId,
          projectId: g.project.id,
          ttlDays,
          now: deps.now ? deps.now() : new Date(),
        });
        return c.json(result);
      } catch (err) {
        return handleError(err, c);
      }
    });

    app.post(`${base}/projects/:projectId/apply-to-pipeline`, auth, moduleGuard, async (c) => {
      const g = await guardProject(c, c.req.param("projectId"), true);
      if ("response" in g) return g.response;
      try {
        const body = await readJson(c);
        const profileId = typeof body.profile_id === "string" ? body.profile_id.trim() : "";
        if (!profileId) {
          throw new PersonalizationError(422, "invalid_params", "profile_id is required");
        }
        const profile = await getPipelineProfile(
          deps.rulesService.runtime,
          g.tenantId,
          profileId,
        );
        if (profile.project_id !== g.project.id) {
          throw new PersonalizationError(422, "cross_project_forbidden", "pipeline profile belongs to another project");
        }
        const settings = await getPersonalizationSettings(deps.db, g.tenantId, g.project.id);
        const bodyCfg = isRecord(body.config) ? body.config : {};
        const modeCandidate =
          (typeof body.mode === "string" ? body.mode : null) ??
          (typeof bodyCfg.personalization_mode === "string" ? bodyCfg.personalization_mode : null) ??
          settings.mode;
        const config = resolvePersonalizationConfig({
          ...settings.config,
          ...bodyCfg,
          personalization_mode: modeCandidate,
        });
        const stageConfig = buildStagePersonalizationConfig(config, modeCandidate as PersonalizationMode);
        if (typeof body.external_endpoint_slug === "string" && body.external_endpoint_slug.trim()) {
          stageConfig.external_endpoint_slug = body.external_endpoint_slug.trim();
        }
        const nextDef = applyPersonalizationToPipeline(profile.draft, stageConfig);
        const updated = await updatePipelineProfile(
          deps.rulesService.runtime,
          g.tenantId,
          profile.id,
          { stages: nextDef.stages, budget: nextDef.budget },
        );
        return c.json({
          item: updated,
          applied_to_draft_only: true,
          active_version: updated.active_version ?? null,
        });
      } catch (err) {
        return handleError(err, c);
      }
    });
  }
}
