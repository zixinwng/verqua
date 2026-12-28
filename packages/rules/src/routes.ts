import { Hono, type Context } from "hono";
import type {
  DeliveredPersonalizationConfig,
  DeliveredQuConfig,
  DeliveredUserProfileResponse,
  UserProfileV1,
  UserRealtimeEventV1,
} from "@verqua/shared";
import {
  checkProjectAiCapability,
  requireAuth,
  requireModule,
  requireScope,
  resolveProjectRole,
  resolveTenantProject,
  type PlatformEnv,
} from "@verqua/platform";
import type {
  DeliveredAiAnswerConfig,
  DeliveredRankingEndpoint,
  DeliveredSuggestConfig,
  ProviderRegistry,
} from "@verqua/runtime";
import { RulesError, isRulesError } from "./errors.js";
import { type RulesRouteDeps, RulesService } from "./service.js";
import { isRecord } from "./model.js";
import { buildPipelineCatalog } from "./pipeline-catalog.js";
import {
  activatePipelineVersion,
  approvePipelineVersion,
  createPipelineProfile,
  createPipelineRelease,
  deletePipelineProfile,
  deliveryActivePipelineProfiles,
  getEligibleOptions,
  getPipelineProfile,
  listPipelineProfiles,
  listPipelineReleases,
  listPipelineVersions,
  rejectPipelineVersion,
  rollbackPipelineVersion,
  setDefaultPipelineProfile,
  submitPipelineApproval,
  updatePipelineProfile,
} from "./pipelines.js";
import { buildSandboxPreviewInput, resolveSandboxPreviewContext } from "./sandbox-context.js";
import {
  disablePersonalizationInPipeline,
  personaToUserContext,
} from "./sandbox-personalization.js";
import type { SandboxPreviewInput } from "./sandbox.js";
import { runSandboxBatchPreview, type SandboxBatchResolver } from "./sandbox-batch.js";
import { runSandboxReleaseHandoff } from "./sandbox-release.js";
import type { RuleScopeOptionsResponse } from "./scope-options.js";

export interface RegisteredRankingEndpointSummary {
  slug: string;
  name: string;
  stage_kind: "rank" | "rerank";
  provider_mode: string;
  status: string;
  last_health_status: string | null;
  last_latency_ms: number | null;
}

export interface RulesRoutesDeps extends RulesRouteDeps {
  service?: RulesService;
  sandboxBatchResolver?: SandboxBatchResolver;
  pipelineOverview?: (
    tenantId: string,
    projectId?: string,
  ) => Promise<import("./pipeline-overview.js").PipelineOverviewResponse>;
  /** Optional shop/category option provider for rule scope pickers. */
  scopeOptions?: (
    tenantId?: string,
    projectId?: string,
  ) => RuleScopeOptionsResponse | Promise<RuleScopeOptionsResponse>;
  /** Optional control-plane ranking endpoints summary for pipeline catalog. */
  listRankingEndpoints?: (
    tenantId: string,
    projectId?: string,
  ) => Promise<RegisteredRankingEndpointSummary[]>;
  /** Optional provider registry resolver for live sandbox ranking model replay. */
  resolveRankingProviders?: (
    tenantId: string,
    projectId?: string,
  ) => Promise<ProviderRegistry>;
  /** Optional active personalization delivery payload for gateway profile hydration. */
  deliveryPersonalizationConfig?: (
    tenantId: string,
    projectId?: string,
  ) => Promise<{ config: DeliveredPersonalizationConfig | null; etag: string }>;
  /** Optional builtin telemetry user profile delivery payload for gateway. */
  deliveryUserProfile?: (
    tenantId: string,
    projectId: string | undefined,
    userIdHash: string,
  ) => Promise<DeliveredUserProfileResponse>;
  /** Optional telemetry profile loader for sandbox replay by user_id_hash. */
  loadSandboxUserProfile?: (
    tenantId: string,
    projectId: string,
    userIdHash: string,
  ) => Promise<{ profile: UserProfileV1; realtime_events?: UserRealtimeEventV1[] } | null>;
  /** Optional active ranking endpoints delivery payload for gateway hot-sync. */
  deliveryRankingEndpoints?: (
    tenantId: string,
    projectId?: string,
  ) => Promise<{ endpoints: DeliveredRankingEndpoint[]; etag: string }>;
  /** Optional active autocomplete config delivery payload for gateway hot-sync. */
  deliverySuggestConfig?: (
    tenantId: string,
    projectId?: string,
  ) => Promise<{ config: DeliveredSuggestConfig | null; etag: string }>;
  /** Optional active query understanding (QU) config delivery payload for gateway hot-sync. */
  deliveryQuConfig?: (
    tenantId: string,
    projectId?: string,
  ) => Promise<{ config: DeliveredQuConfig | null; etag: string }>;
  /** Optional active AI Answer config delivery payload for gateway hot-sync. */
  deliveryAiAnswerConfig?: (
    tenantId: string,
    projectId?: string,
  ) => Promise<{ config: DeliveredAiAnswerConfig | null; etag: string }>;
  /** Optional active project Search API Keys delivery payload for gateway auth sync. */
  deliverySearchKeys?: (
    tenantId: string,
    projectId?: string,
  ) => Promise<{
    version: string;
    etag: string;
    items: Array<{
      key_hash: string;
      project_slug: string;
      scopes: string[];
      expires_at: string | null;
    }>;
  }>;
  /** Optional approved/published/active AI Answer versions for opt-in experiments. */
  listEligibleAiAnswerVersions?: (
    tenantId: string,
    projectId?: string | null,
  ) => Promise<
    Array<{
      id: string;
      profile_id: string;
      profile_slug: string;
      version: string;
      status: string;
    }>
  >;
}

async function readJson(c: Context<PlatformEnv>): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await c.req.json();
    if (body && typeof body === "object" && !Array.isArray(body)) {
      return body as Record<string, unknown>;
    }
  } catch {
    // fall through
  }
  throw new RulesError(400, "invalid_json", "Request body must be a JSON object");
}

function actorIdOf(c: Context<PlatformEnv>): string {
  const actor = c.get("auth");
  return actor.userId ?? actor.id;
}

function tenantIdOf(c: Context<PlatformEnv>): string {
  return c.get("tenant").id;
}

function statusList(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined;
  const list = raw.split(",").map((value) => value.trim()).filter(Boolean);
  return list.length > 0 ? list : undefined;
}

function ifNoneMatchMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header
    .split(",")
    .map((value) => value.trim())
    .some((value) => value === etag || value === "*");
}

export function createRulesRoutes(deps: RulesRoutesDeps): Hono<PlatformEnv> {
  const app = new Hono<PlatformEnv>();
  const service =
    deps.service ??
    new RulesService({
      db: deps.db,
      ...(deps.eventBus ? { eventBus: deps.eventBus } : {}),
      ...(deps.llmClient ? { llmClient: deps.llmClient } : {}),
      ...(deps.llmClientResolver ? { llmClientResolver: deps.llmClientResolver } : {}),
      ...(deps.now ? { now: deps.now } : {}),
      ...(deps.adapter ? { adapter: deps.adapter } : {}),
      ...(deps.adapterResolver ? { adapterResolver: deps.adapterResolver } : {}),
      ...(deps.autopilotPorts ? { autopilotPorts: deps.autopilotPorts } : {}),
    });

  async function assertProjectEditor(c: Context<PlatformEnv>, projectKey?: string | null) {
    const tenant = c.get("tenant");
    const actor = c.get("auth");
    const project = await resolveTenantProject(deps.db, tenant.id, projectKey ?? undefined);
    if (!project) {
      throw new RulesError(404, "project_not_found", "Project not found");
    }
    if (actor.type === "user") {
      const userId = actor.userId ?? actor.id;
      const role = await resolveProjectRole(
        deps.db,
        tenant.id,
        project.id,
        userId,
        actor.role ?? null,
      );
      if (role !== "project_admin" && role !== "editor") {
        throw new RulesError(403, "forbidden", "Project editor role is required");
      }
    }
    return project;
  }

  async function assertRunEditor(c: Context<PlatformEnv>) {
    const tenant = c.get("tenant");
    const row = await deps.db.get<{ project_id: string }>(
      "SELECT project_id FROM rule_autopilot_runs WHERE id = ? AND tenant_id = ? AND kind = 'run'",
      [c.req.param("id"), tenant.id],
    );
    if (!row) throw new RulesError(404, "run_not_found", "Autopilot run not found");
    await assertProjectEditor(c, row.project_id);
    return row.project_id;
  }

  async function guardAutopilotCapability(
    c: Context<PlatformEnv>,
    projectId: string,
  ): Promise<Response | null> {
    const check = await checkProjectAiCapability(
      deps.db,
      tenantIdOf(c),
      projectId,
      "autopilot",
    );
    if (!check.allowed) {
      return c.json(
        {
          error: "ai_capability_disabled",
          project_id: projectId,
          capability: "autopilot",
          master_disabled: check.master_disabled,
        },
        403,
      );
    }
    return null;
  }

  async function resolveRulesProjectIdForAi(
    tenantId: string,
    body: Record<string, unknown>,
    opts: { includeSuggestion?: boolean } = {},
  ): Promise<string | null> {
    if (typeof body.project_id === "string" && body.project_id.trim()) {
      const project = await resolveTenantProject(deps.db, tenantId, body.project_id);
      return project?.id ?? null;
    }
    if (typeof body.ruleset_id === "string" && body.ruleset_id.trim()) {
      const rs = await deps.db.get<{ project_id: string }>(
        "SELECT project_id FROM rule_sets WHERE id = ? AND tenant_id = ?",
        [body.ruleset_id, tenantId],
      );
      return rs?.project_id ?? null;
    }
    if (
      opts.includeSuggestion &&
      typeof body.suggestion_id === "string" &&
      body.suggestion_id.trim()
    ) {
      const sug = await deps.db.get<{ project_id: string }>(
        "SELECT project_id FROM rule_autopilot_runs WHERE id = ? AND tenant_id = ? AND kind = 'suggestion'",
        [body.suggestion_id, tenantId],
      );
      return sug?.project_id ?? null;
    }
    const project = await resolveTenantProject(deps.db, tenantId, undefined);
    return project?.id ?? null;
  }

  app.use(
    "*",
    requireAuth({
      db: deps.db,
      sessionSecret: deps.sessionSecret,
      ...(deps.now ? { now: deps.now } : {}),
    }),
    requireModule("rules"),
  );
  app.use("/delivery/*", requireScope("delivery:read"));

  app.onError((error, c) => {
    if (isRulesError(error)) {
      return c.json(
        {
          error: error.code,
          message: error.message,
          ...(error.details === undefined ? {} : { details: error.details }),
        },
        error.status as 400 | 401 | 403 | 404 | 409 | 413 | 422 | 500,
      );
    }
    return c.json({ error: "internal_error" }, 500);
  });

  /* ----------------------------- Rulesets ----------------------------- */

  app.get("/pipeline/catalog", async (c) => {
    const base = buildPipelineCatalog();
    const projectId = c.req.query("project_id")?.trim();
    if (!projectId || !deps.listRankingEndpoints) {
      return c.json(base);
    }
    const endpoints = await deps.listRankingEndpoints(tenantIdOf(c), projectId);
    const active = endpoints.filter((ep) => ep.status === "active");
    const slots = base.provider_slots.map((slot) => {
      if (slot.kind !== "rank" && slot.kind !== "rerank") return slot;
      const slugs = active
        .filter((ep) => ep.stage_kind === slot.kind)
        .map((ep) => ep.slug);
      return {
        ...slot,
        external: [...new Set([...slot.external, ...slugs])],
      };
    });
    return c.json({
      ...base,
      provider_slots: slots,
      registered_endpoints: active,
    });
  });

  app.get("/pipeline/overview", async (c) => {
    if (!deps.pipelineOverview) {
      return c.json(
        { error: "pipeline_overview_unavailable", message: "pipeline overview provider is not configured" },
        503,
      );
    }
    const projectId = c.req.query("project_id");
    return c.json(
      await deps.pipelineOverview(
        tenantIdOf(c),
        projectId && projectId.trim() !== "" ? projectId : undefined,
      ),
    );
  });

  app.get("/pipeline/profiles", async (c) => {
    const items = await listPipelineProfiles(service.runtime, tenantIdOf(c), {
      ...(c.req.query("project_id") ? { project_id: c.req.query("project_id")! } : {}),
    });
    return c.json({ items });
  });

  app.post("/pipeline/profiles", async (c) => {
    const body = await readJson(c);
    const profile = await createPipelineProfile(service.runtime, tenantIdOf(c), {
      ...body,
      created_by: actorIdOf(c),
    });
    return c.json(profile, 201);
  });

  app.get("/pipeline/profiles/:id", async (c) => {
    return c.json(await getPipelineProfile(service.runtime, tenantIdOf(c), c.req.param("id")));
  });

  app.patch("/pipeline/profiles/:id", async (c) => {
    const body = await readJson(c);
    return c.json(
      await updatePipelineProfile(service.runtime, tenantIdOf(c), c.req.param("id"), body),
    );
  });

  app.delete("/pipeline/profiles/:id", async (c) => {
    await deletePipelineProfile(service.runtime, tenantIdOf(c), c.req.param("id"));
    return c.json({ deleted: true });
  });

  app.post("/pipeline/profiles/:id/releases", async (c) => {
    return c.json(
      await createPipelineRelease(
        service.runtime,
        tenantIdOf(c),
        c.req.param("id"),
        actorIdOf(c),
      ),
      201,
    );
  });

  app.post("/pipeline/profiles/:id/set-default", async (c) => {
    return c.json(
      await setDefaultPipelineProfile(service.runtime, tenantIdOf(c), c.req.param("id")),
    );
  });

  app.get("/pipeline/releases", async (c) => {
    const items = await listPipelineReleases(service.runtime, tenantIdOf(c), {
      ...(c.req.query("project_id") ? { project_id: c.req.query("project_id")! } : {}),
      ...(c.req.query("profile_id") ? { profile_id: c.req.query("profile_id")! } : {}),
      ...(statusList(c.req.query("status"))
        ? { statuses: statusList(c.req.query("status"))! }
        : {}),
    });
    return c.json({ items });
  });

  app.post("/pipeline/versions/:version/submit-approval", async (c) => {
    return c.json(
      await submitPipelineApproval(
        service.runtime,
        tenantIdOf(c),
        c.req.param("version"),
        actorIdOf(c),
      ),
    );
  });

  app.post("/pipeline/versions/:version/approve", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const comment =
      body && typeof body === "object" && typeof (body as { comment?: unknown }).comment === "string"
        ? (body as { comment: string }).comment
        : undefined;
    return c.json(
      await approvePipelineVersion(
        service.runtime,
        tenantIdOf(c),
        c.req.param("version"),
        actorIdOf(c),
        comment,
        { actorType: c.get("auth").type },
      ),
    );
  });

  app.post("/pipeline/versions/:version/reject", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const comment =
      body && typeof body === "object" && typeof (body as { comment?: unknown }).comment === "string"
        ? (body as { comment: string }).comment
        : undefined;
    return c.json(
      await rejectPipelineVersion(
        service.runtime,
        tenantIdOf(c),
        c.req.param("version"),
        actorIdOf(c),
        comment,
      ),
    );
  });

  app.post("/pipeline/versions/:version/activate", async (c) => {
    return c.json(
      await activatePipelineVersion(service.runtime, tenantIdOf(c), null, c.req.param("version")),
    );
  });

  app.post("/pipeline/versions/:version/rollback", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const reason =
      body && typeof body === "object" && typeof (body as { reason?: unknown }).reason === "string"
        ? (body as { reason: string }).reason
        : undefined;
    return c.json(
      await rollbackPipelineVersion(
        service.runtime,
        tenantIdOf(c),
        c.req.param("version"),
        reason,
      ),
    );
  });

  app.get("/eligible-options", async (c) => {
    const projectId = c.req.query("project_id") ?? null;
    const base = await getEligibleOptions(service.runtime, tenantIdOf(c), projectId);
    if (!deps.listEligibleAiAnswerVersions) return c.json(base);
    const aiVersions = await deps.listEligibleAiAnswerVersions(tenantIdOf(c), projectId);
    if (aiVersions.length === 0) return c.json(base);
    return c.json({ ...base, ai_answer_versions: aiVersions });
  });

  app.get("/pipeline/profiles/:id/versions", async (c) => {
    const items = await listPipelineVersions(service.runtime, tenantIdOf(c), c.req.param("id"));
    return c.json({ items });
  });

  app.post("/pipeline/profiles/:id/versions/:version/activate", async (c) => {
    return c.json(
      await activatePipelineVersion(
        service.runtime,
        tenantIdOf(c),
        c.req.param("id"),
        c.req.param("version"),
      ),
    );
  });

  app.get("/delivery/pipelines/active", async (c) => {
    const response = await deliveryActivePipelineProfiles(
      service.runtime,
      tenantIdOf(c),
      c.req.query("project_id") ?? null,
    );
    c.header("ETag", response.etag);
    c.header("Cache-Control", "private, max-age=5");
    c.header("Vary", "Authorization");
    if (ifNoneMatchMatches(c.req.header("if-none-match"), response.etag)) {
      return c.body(null, 304);
    }
    return c.json({
      profiles: response.profiles,
      experiment_versions: response.experiment_versions,
    });
  });

  app.get("/scope-options", async (c) => {
    const options: RuleScopeOptionsResponse = deps.scopeOptions
      ? await deps.scopeOptions(tenantIdOf(c), c.req.query("project_id"))
      : { shops: [], categories: [] };
    return c.json(options);
  });

  app.get("/rulesets", async (c) => {
    const kindParam = c.req.query("kind");
    const lifecycleParam = c.req.query("lifecycle_status") ?? c.req.query("status");
    const items = await service.listRulesets(tenantIdOf(c), {
      ...(c.req.query("project_id") ? { project_id: c.req.query("project_id")! } : {}),
      ...(kindParam === "main" || kindParam === "overlay" ? { kind: kindParam } : {}),
      ...(lifecycleParam ? { lifecycle_status: lifecycleParam } : {}),
    });
    return c.json({ items });
  });

  app.get("/rulesets/:id", async (c) => {
    return c.json(await service.getRulesetDetail(tenantIdOf(c), c.req.param("id")));
  });

  app.post("/rulesets", async (c) => {
    const body = await readJson(c);
    const created = await service.createRuleset(tenantIdOf(c), {
      ...(typeof body.project_id === "string" ? { project_id: body.project_id } : {}),
      ...(typeof body.slug === "string" ? { slug: body.slug } : {}),
      ...(typeof body.name === "string" ? { name: body.name } : {}),
      ...(body.kind === "main" || body.kind === "overlay" ? { kind: body.kind } : {}),
      ...(typeof body.base_main_version === "string"
        ? { base_main_version: body.base_main_version }
        : body.base_main_version === null
          ? { base_main_version: null }
          : {}),
      ...(typeof body.is_ephemeral === "boolean" ? { is_ephemeral: body.is_ephemeral } : {}),
      ...(typeof body.expires_at === "string"
        ? { expires_at: body.expires_at }
        : body.expires_at === null
          ? { expires_at: null }
          : {}),
    });
    return c.json(created, 201);
  });

  app.post("/rulesets/:id/archive", async (c) => {
    return c.json(await service.archiveRuleset(tenantIdOf(c), c.req.param("id")));
  });

  app.post("/rulesets/:id/absorb/preview", async (c) => {
    return c.json(await service.previewAbsorbOverlay(tenantIdOf(c), c.req.param("id")));
  });

  app.post("/rulesets/:id/absorb", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const record = isRecord(body) ? body : {};
    const result = await service.createAbsorbRelease(
      tenantIdOf(c),
      c.req.param("id"),
      actorIdOf(c),
      {
        ...(typeof record.linked_experiment_id === "string"
          ? { linked_experiment_id: record.linked_experiment_id }
          : {}),
        ...(typeof record.submit_approval === "boolean"
          ? { submit_approval: record.submit_approval }
          : {}),
        ...(typeof record.target === "string" ? { target: record.target } : {}),
      },
    );
    return c.json(result, 201);
  });

  app.get("/rulesets/:id/merge-batches", async (c) => {
    const items = await service.listMergeBatches(tenantIdOf(c), c.req.param("id"));
    return c.json({ items });
  });

  app.post("/rulesets/:id/merge-batches/:batchId/revert/preview", async (c) => {
    return c.json(
      await service.previewRevertMergeBatch(
        tenantIdOf(c),
        c.req.param("id"),
        c.req.param("batchId"),
      ),
    );
  });

  app.post("/rulesets/:id/merge-batches/:batchId/revert", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const record = isRecord(body) ? body : {};
    const conflictResolutions = isRecord(record.conflict_resolutions)
      ? (record.conflict_resolutions as Record<string, "keep_current" | "restore_before">)
      : undefined;
    const result = await service.createRevertBatchRelease(
      tenantIdOf(c),
      c.req.param("id"),
      c.req.param("batchId"),
      actorIdOf(c),
      {
        ...(conflictResolutions ? { conflict_resolutions: conflictResolutions } : {}),
        ...(typeof record.submit_approval === "boolean"
          ? { submit_approval: record.submit_approval }
          : {}),
        ...(typeof record.target === "string" ? { target: record.target } : {}),
      },
    );
    return c.json(result, 201);
  });

  app.post("/rulesets/:id/merge-batches/:batchId/split", async (c) => {
    const body = await readJson(c);
    const dropRuleIds = Array.isArray(body.drop_rule_ids)
      ? body.drop_rule_ids.filter((id): id is string => typeof id === "string")
      : undefined;
    const editRules = Array.isArray(body.edit_rules)
      ? (body.edit_rules.filter(
          (entry): entry is { rule_id: string; patch: Record<string, unknown> } =>
            isRecord(entry) && typeof entry.rule_id === "string" && isRecord(entry.patch),
        ))
      : undefined;
    const result = await service.createSplitBatchRelease(
      tenantIdOf(c),
      c.req.param("id"),
      c.req.param("batchId"),
      actorIdOf(c),
      {
        ...(dropRuleIds ? { drop_rule_ids: dropRuleIds } : {}),
        ...(editRules ? { edit_rules: editRules } : {}),
        ...(typeof body.submit_approval === "boolean"
          ? { submit_approval: body.submit_approval }
          : {}),
        ...(typeof body.target === "string" ? { target: body.target } : {}),
      },
    );
    return c.json(result, 201);
  });

  app.get("/rulesets/:id/diagnostics", async (c) => {
    const result = await service.diagnoseRuleset(tenantIdOf(c), c.req.param("id"));
    return c.json(result);
  });

  app.get("/rulesets/:id/rules", async (c) => {
    const items = await service.listRules(tenantIdOf(c), c.req.param("id"));
    return c.json({ items });
  });

  app.post("/rulesets/:id/rules", async (c) => {
    const body = await readJson(c);
    const created = await service.addRule(tenantIdOf(c), c.req.param("id"), body);
    return c.json(created, 201);
  });

  app.patch("/rulesets/:id/rules/:ruleId", async (c) => {
    const body = await readJson(c);
    const updated = await service.updateRule(
      tenantIdOf(c),
      c.req.param("id"),
      c.req.param("ruleId"),
      body,
    );
    return c.json(updated);
  });

  app.delete("/rulesets/:id/rules/:ruleId", async (c) => {
    const deleted = await service.deleteRule(
      tenantIdOf(c),
      c.req.param("id"),
      c.req.param("ruleId"),
    );
    if (!deleted) {
      throw new RulesError(404, "rule_not_found", "Rule not found");
    }
    return c.json({ deleted: true });
  });

  app.post("/rulesets/:id/releases", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const target =
      body && typeof body === "object" && typeof (body as { target?: unknown }).target === "string"
        ? (body as { target: string }).target
        : undefined;
    const release = await service.createReleaseDraft(tenantIdOf(c), c.req.param("id"), {
      ...(target ? { target } : {}),
    });
    return c.json(release, 201);
  });

  /* ----------------------------- Releases ----------------------------- */

  app.get("/releases", async (c) => {
    const items = await service.listReleases(tenantIdOf(c), {
      ...(c.req.query("project_id") ? { project_id: c.req.query("project_id")! } : {}),
      ...(c.req.query("ruleset_id") ? { ruleset_id: c.req.query("ruleset_id")! } : {}),
      ...(statusList(c.req.query("status"))
        ? { statuses: statusList(c.req.query("status"))! }
        : {}),
    });
    return c.json({ items });
  });

  app.get("/releases/:version", async (c) => {
    const release = await service.getRelease(tenantIdOf(c), c.req.param("version"));
    return c.json(release);
  });

  const requestGateHandler = async (c: Context<PlatformEnv>) => {
    const body = await c.req.json().catch(() => ({}));
    const record =
      body && typeof body === "object" && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : {};
    const projectId =
      typeof record.project_id === "string" && record.project_id.trim() !== ""
        ? record.project_id
        : undefined;
    const gateRequest =
      record.request && typeof record.request === "object" && !Array.isArray(record.request)
        ? (record.request as Record<string, unknown>)
        : record.gate && typeof record.gate === "object" && !Array.isArray(record.gate)
          ? (record.gate as Record<string, unknown>)
          : typeof record.idempotency_key === "string"
            ? Object.fromEntries(
                Object.entries(record).filter(([key]) => key !== "project_id"),
              )
            : undefined;
    const result = await service.requestGate(
      tenantIdOf(c),
      c.req.param("version")!,
      actorIdOf(c),
      {
        ...(projectId ? { projectId } : {}),
        ...(gateRequest ? { gateRequest } : {}),
      },
    );
    return c.json(result);
  };
  app.post("/releases/:version/gate/request", requestGateHandler);
  app.post("/releases/:version/gate-request", requestGateHandler);

  app.post("/releases/:version/submit-approval", async (c) => {
    const release = await service.submitReleaseForApproval(
      tenantIdOf(c),
      c.req.param("version"),
      actorIdOf(c),
    );
    return c.json({ release });
  });

  app.post("/releases/:version/approve", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const comment =
      body && typeof body === "object" && typeof (body as { comment?: unknown }).comment === "string"
        ? (body as { comment: string }).comment
        : undefined;
    const result = await service.approveRelease(
      tenantIdOf(c),
      c.req.param("version"),
      actorIdOf(c),
      comment,
      { actorType: c.get("auth").type },
    );
    return c.json(result);
  });

  app.post("/releases/:version/reject", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const comment =
      body && typeof body === "object" && typeof (body as { comment?: unknown }).comment === "string"
        ? (body as { comment: string }).comment
        : undefined;
    const release = await service.rejectRelease(
      tenantIdOf(c),
      c.req.param("version"),
      actorIdOf(c),
      comment,
    );
    return c.json({ release });
  });

  app.post("/releases/:version/activate", async (c) => {
    const release = await service.activateRelease(tenantIdOf(c), c.req.param("version"));
    return c.json({ release });
  });

  app.post("/releases/:version/rollback", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const reason =
      body && typeof body === "object" && typeof (body as { reason?: unknown }).reason === "string"
        ? (body as { reason: string }).reason
        : undefined;
    const result = await service.rollbackRelease(
      tenantIdOf(c),
      c.req.param("version"),
      reason,
    );
    return c.json(result);
  });

  /* ----------------------------- Blocklist ---------------------------- */

  app.get("/blocklist/active", async (c) => {
    const projectId = c.req.query("project_id");
    const envelope = await service.getActiveBlocklist(
      tenantIdOf(c),
      projectId === "null" ? null : projectId,
    );
    return c.json(envelope);
  });

  app.post("/blocklist/impact", async (c) => {
    const body = await readJson(c);
    if (typeof body.dimension !== "string" || typeof body.value !== "string") {
      throw new RulesError(422, "invalid_params", "dimension and value are required");
    }
    const result = await service.estimateBlocklistImpact(tenantIdOf(c), {
      ...(body.project_id === null
        ? { project_id: null }
        : typeof body.project_id === "string"
          ? { project_id: body.project_id }
          : {}),
      dimension: body.dimension,
      value: body.value,
      ...(body.match_mode === "exact" || body.match_mode === "contains"
        ? { match_mode: body.match_mode }
        : {}),
    });
    return c.json(result);
  });

  app.get("/blocklist/entries", async (c) => {
    const scopeParam = c.req.query("scope");
    const scope = scopeParam === "org" ? "org" : scopeParam === "project" ? "project" : undefined;
    const projectId = c.req.query("project_id");
    const result = await service.listBlocklistEntries(tenantIdOf(c), {
      ...(scope ? { scope } : {}),
      ...(projectId === "null"
        ? { project_id: null }
        : projectId !== undefined
          ? { project_id: projectId }
          : {}),
    });
    return c.json(result);
  });

  app.delete("/blocklist/entries/:entryId", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const record = isRecord(body) ? body : {};
    const scopeParam = c.req.query("scope") ?? (typeof record.scope === "string" ? record.scope : undefined);
    const scope = scopeParam === "org" ? "org" : scopeParam === "project" ? "project" : undefined;
    const projectQuery = c.req.query("project_id");
    const projectId =
      projectQuery === "null" || record.project_id === null
        ? null
        : projectQuery !== undefined
          ? projectQuery
          : typeof record.project_id === "string"
            ? record.project_id
            : undefined;
    const isOrg = scope === "org" || projectId === null;
    if (isOrg) {
      const actor = c.get("auth");
      if (actor.type === "user" && actor.role !== "owner" && actor.role !== "admin") {
        return c.json({ error: "forbidden", message: "Org-level blocklist requires admin role" }, 403);
      }
    }
    const result = await service.removeBlocklistEntry(tenantIdOf(c), {
      entry_id: c.req.param("entryId"),
      ...(scope ? { scope } : {}),
      ...(projectId !== undefined ? { project_id: projectId } : {}),
      removed_by: actorIdOf(c),
    });
    return c.json(result);
  });

  app.post("/blocklist/entries", async (c) => {
    const body = await readJson(c);
    const scope = body.scope === "org" ? "org" : body.scope === "project" ? "project" : undefined;
    const isOrg = scope === "org" || body.project_id === null;
    if (isOrg) {
      const actor = c.get("auth");
      if (actor.type === "user" && actor.role !== "owner" && actor.role !== "admin") {
        return c.json({ error: "forbidden", message: "Org-level blocklist requires admin role" }, 403);
      }
    }
    const entries = Array.isArray(body.entries) ? body.entries : [];
    const result = await service.addBlocklistEntries(tenantIdOf(c), {
      ...(scope ? { scope } : {}),
      ...(body.project_id === null
        ? { project_id: null }
        : typeof body.project_id === "string"
          ? { project_id: body.project_id }
          : {}),
      entries: entries as Parameters<RulesService["addBlocklistEntries"]>[1]["entries"],
      created_by: actorIdOf(c),
    });
    return c.json(result, 201);
  });

  /* ----------------------------- Sandbox ------------------------------ */

  app.post("/sandbox/preview", async (c) => {
    const body = await readJson(c);
    const query = typeof body.query === "string" ? body.query : "";
    if (!query.trim()) throw new RulesError(422, "invalid_params", "query is required");
    const context = await resolveSandboxPreviewContext(service, tenantIdOf(c), body);
    const previewInput = buildSandboxPreviewInput(context, tenantIdOf(c), query);
    const endpointSlug =
      typeof body.ranking_endpoint_slug === "string" && body.ranking_endpoint_slug.trim() !== ""
        ? body.ranking_endpoint_slug.trim()
        : null;
    if (deps.resolveRankingProviders) {
      previewInput.providers = await deps.resolveRankingProviders(
        tenantIdOf(c),
        context.projectId,
      );
    }
    if (endpointSlug && !previewInput.pipeline) {
      let stageKind: "rank" | "rerank" =
        body.ranking_stage_kind === "rerank" ? "rerank" : "rank";
      if (deps.listRankingEndpoints) {
        const list = await deps.listRankingEndpoints(tenantIdOf(c), context.projectId);
        const match = list.find((ep) => ep.slug === endpointSlug);
        if (match) stageKind = match.stage_kind;
      }
      previewInput.pipeline = {
        schema_version: "1.0",
        pipeline_id: "sandbox-model-preview",
        pipeline_version: "pl-sandbox-model-v1",
        stages: [
          { stage_id: "query_rules", kind: "rule_hook", hook: "pre_recall" },
          { stage_id: "primary_recall", kind: "recall", provider: "adapter" },
          { stage_id: "recall_rules", kind: "rule_hook", hook: "post_recall" },
          { stage_id: "score_rules", kind: "rule_hook", hook: "score_adjust" },
          {
            stage_id: `candidate_${stageKind}`,
            kind: stageKind,
            provider: endpointSlug,
            failure_policy: "fail_open",
            timeout_ms: 1500,
          },
          { stage_id: "finalize_rules", kind: "rule_hook", hook: "finalize" },
        ],
      };
    } else if (endpointSlug && previewInput.pipeline) {
      let stageKind: "rank" | "rerank" =
        body.ranking_stage_kind === "rerank" ? "rerank" : "rank";
      if (deps.listRankingEndpoints) {
        const list = await deps.listRankingEndpoints(tenantIdOf(c), context.projectId);
        const match = list.find((ep) => ep.slug === endpointSlug);
        if (match) stageKind = match.stage_kind;
      }
      const nextStages = [...previewInput.pipeline.stages];
      const existingIdx = nextStages.findIndex(
        (s) => s.kind === stageKind && s.provider !== "builtin_lightweight",
      );
      const stageDef = {
        stage_id: `candidate_${stageKind}`,
        kind: stageKind,
        provider: endpointSlug,
        failure_policy: "fail_open" as const,
        timeout_ms: 1500,
      };
      if (existingIdx >= 0) nextStages[existingIdx] = stageDef;
      else {
        const finalizeIdx = nextStages.findIndex((s) => s.hook === "finalize");
        if (finalizeIdx >= 0) nextStages.splice(finalizeIdx, 0, stageDef);
        else nextStages.push(stageDef);
      }
      previewInput.pipeline = { ...previewInput.pipeline, stages: nextStages };
    }
    const result = await service.preview(previewInput);
    return c.json(result);
  });

  app.post("/sandbox/batch-preview", async (c) => {
    const body = await readJson(c);
    const result = await runSandboxBatchPreview(
      service,
      tenantIdOf(c),
      body,
      deps.sandboxBatchResolver,
    );
    return c.json(result);
  });

  app.post("/sandbox/release", async (c) => {
    const body = await readJson(c);
    const actor = c.get("auth");
    const result = await runSandboxReleaseHandoff(
      service,
      tenantIdOf(c),
      body,
      deps.sandboxBatchResolver,
      actorIdOf(c),
      actor.type,
    );
    return c.json(result);
  });

  /* ------------------------------- AI -------------------------------- */

  app.post("/ai/suggestions", async (c) => {
    const body = await readJson(c);
    const resolvedProjectId = await resolveRulesProjectIdForAi(tenantIdOf(c), body);
    if (resolvedProjectId) {
      const blocked = await guardAutopilotCapability(c, resolvedProjectId);
      if (blocked) return blocked;
    }
    const suggestion = await service.generateSuggestion(tenantIdOf(c), {
      ...(typeof body.project_id === "string" ? { project_id: body.project_id } : {}),
      ...(typeof body.source_cluster_id === "string"
        ? { source_cluster_id: body.source_cluster_id }
        : {}),
      ...(typeof body.source_case_id === "string"
        ? { source_case_id: body.source_case_id }
        : {}),
      ...(typeof body.query === "string" ? { query: body.query } : {}),
      ...(typeof body.ruleset_id === "string" ? { ruleset_id: body.ruleset_id } : {}),
      ...(body.cluster_context &&
      typeof body.cluster_context === "object" &&
      !Array.isArray(body.cluster_context)
        ? { cluster_context: body.cluster_context as Record<string, unknown> }
        : {}),
      ...(Array.isArray(body.anomalies)
        ? { anomalies: body.anomalies.filter((value): value is string => typeof value === "string") }
        : {}),
      ...(typeof body.idempotency_key === "string"
        ? { idempotency_key: body.idempotency_key }
        : {}),
      ...(body.origin === "autopilot" || body.origin === "sandbox_manual"
        ? { origin: body.origin }
        : {}),
      ...(typeof body.enqueue_autopilot === "boolean"
        ? { enqueue_autopilot: body.enqueue_autopilot }
        : {}),
      actor_id: actorIdOf(c),
    });
    return c.json(suggestion, 201);
  });

  app.get("/ai/suggestions", async (c) => {
    const originParam = c.req.query("origin");
    const enqueueParam = c.req.query("enqueue_autopilot");
    const origin =
      originParam === "autopilot" ||
      originParam === "sandbox_manual" ||
      originParam === "legacy_suggestion"
        ? originParam
        : undefined;
    const enqueueAutopilot =
      enqueueParam === "true" ? true : enqueueParam === "false" ? false : undefined;
    const items = await service.listSuggestions(tenantIdOf(c), {
      ...(c.req.query("project_id") ? { project_id: c.req.query("project_id")! } : {}),
      ...(c.req.query("source_cluster_id")
        ? { source_cluster_id: c.req.query("source_cluster_id")! }
        : {}),
      ...(c.req.query("status") ? { status: c.req.query("status")! } : {}),
      ...(origin !== undefined ? { origin } : {}),
      ...(enqueueAutopilot !== undefined ? { enqueue_autopilot: enqueueAutopilot } : {}),
    });
    return c.json({ items });
  });

  app.get("/ai/suggestions/:id", async (c) => {
    const suggestion = await service.getSuggestion(tenantIdOf(c), c.req.param("id"));
    return c.json(suggestion);
  });

  app.post("/ai/suggestions/:id/accept", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const accepted = await service.acceptSuggestion(tenantIdOf(c), c.req.param("id"), {
      ...(body && typeof body === "object" && typeof (body as { ruleset_id?: unknown }).ruleset_id === "string"
        ? { ruleset_id: (body as { ruleset_id: string }).ruleset_id }
        : {}),
      ...(body &&
      typeof body === "object" &&
      Array.isArray((body as { accepted_indexes?: unknown }).accepted_indexes)
        ? {
            accepted_indexes: (body as { accepted_indexes: number[] }).accepted_indexes,
          }
        : {}),
      actor_id: actorIdOf(c),
    });
    return c.json(accepted);
  });

  app.post("/ai/suggestions/:id/dismiss", async (c) => {
    const suggestion = await service.dismissSuggestion(tenantIdOf(c), c.req.param("id"));
    return c.json(suggestion);
  });

  /* ----------------------------- Autopilot ---------------------------- */

  app.get("/autopilot/settings", async (c) => {
    const tenant = c.get("tenant");
    const project = await resolveTenantProject(
      deps.db,
      tenant.id,
      c.req.query("project_id") ?? undefined,
    );
    if (!project) throw new RulesError(404, "project_not_found", "Project not found");
    return c.json(await service.getAutopilotSettings(tenant.id, project.id));
  });

  app.patch("/autopilot/settings", async (c) => {
    const body = await readJson(c);
    const project = await assertProjectEditor(
      c,
      typeof body.project_id === "string" ? body.project_id : undefined,
    );
    return c.json(
      await service.updateAutopilotSettings(tenantIdOf(c), {
        project_id: project.id,
        mode: body.mode,
        actor_id: actorIdOf(c),
      }),
    );
  });

  app.post("/autopilot/patrol", async (c) => {
    const body = await readJson(c);
    const project = await assertProjectEditor(
      c,
      typeof body.project_id === "string" ? body.project_id : undefined,
    );
    const blocked = await guardAutopilotCapability(c, project.id);
    if (blocked) return blocked;
    const clusterIds = Array.isArray(body.cluster_ids)
      ? body.cluster_ids.filter((value): value is string => typeof value === "string")
      : undefined;
    return c.json(
      await service.patrolAutopilot(tenantIdOf(c), {
        project_id: project.id,
        ...(clusterIds && clusterIds.length > 0 ? { cluster_ids: clusterIds } : {}),
        actor_id: actorIdOf(c),
      }),
    );
  });

  app.post("/autopilot/runs", async (c) => {
    const body = await readJson(c);
    const projectId =
      typeof body.project_id === "string" ? body.project_id : undefined;
    const resolvedProjectId = projectId
      ? (await assertProjectEditor(c, projectId)).id
      : await resolveRulesProjectIdForAi(tenantIdOf(c), body, {
          includeSuggestion: true,
        });
    if (resolvedProjectId) {
      const blocked = await guardAutopilotCapability(c, resolvedProjectId);
      if (blocked) return blocked;
    }
    const run = await service.startAutopilot(tenantIdOf(c), {
      ...(projectId ? { project_id: projectId } : {}),
      ...(typeof body.ruleset_id === "string" ? { ruleset_id: body.ruleset_id } : {}),
      ...(typeof body.suggestion_id === "string" ? { suggestion_id: body.suggestion_id } : {}),
      ...(typeof body.source_cluster_id === "string"
        ? { source_cluster_id: body.source_cluster_id }
        : {}),
      ...(typeof body.source_case_id === "string"
        ? { source_case_id: body.source_case_id }
        : {}),
      ...(typeof body.query === "string" ? { query: body.query } : {}),
      ...(typeof body.query_set_id === "string" ? { query_set_id: body.query_set_id } : {}),
      ...(typeof body.mode === "string" ? { mode: body.mode } : {}),
      ...(typeof body.force_rule === "boolean" ? { force_rule: body.force_rule } : {}),
      ...(typeof body.force_fallback === "boolean"
        ? { force_fallback: body.force_fallback }
        : {}),
      ...(body.cluster_context &&
      typeof body.cluster_context === "object" &&
      !Array.isArray(body.cluster_context)
        ? { cluster_context: body.cluster_context as Record<string, unknown> }
        : {}),
      ...(Array.isArray(body.anomalies)
        ? { anomalies: body.anomalies.filter((value): value is string => typeof value === "string") }
        : {}),
      ...(typeof body.idempotency_key === "string"
        ? { idempotency_key: body.idempotency_key }
        : {}),
      ...(typeof body.request_gate === "boolean" ? { request_gate: body.request_gate } : {}),
      actor_id: actorIdOf(c),
    });
    return c.json(run, 201);
  });

  app.get("/autopilot/runs", async (c) => {
    const items = await service.listAutopilotRuns(tenantIdOf(c), {
      ...(c.req.query("project_id") ? { project_id: c.req.query("project_id")! } : {}),
      ...(c.req.query("ruleset_id") ? { ruleset_id: c.req.query("ruleset_id")! } : {}),
      ...(c.req.query("status") ? { status: c.req.query("status")! } : {}),
    });
    return c.json({ items });
  });

  app.get("/autopilot/runs/:id", async (c) => {
    const run = await service.getAutopilotRun(tenantIdOf(c), c.req.param("id"));
    return c.json(run);
  });

  app.post("/autopilot/runs/:id/resume", async (c) => {
    const runRow = await deps.db.get<{ project_id: string }>(
      "SELECT project_id FROM rule_autopilot_runs WHERE id = ? AND tenant_id = ? AND kind = 'run'",
      [c.req.param("id"), tenantIdOf(c)],
    );
    if (runRow) {
      const blocked = await guardAutopilotCapability(c, runRow.project_id);
      if (blocked) return blocked;
    }
    const body = await c.req.json().catch(() => ({}));
    const forceGate =
      body && typeof body === "object" && (body as { force_gate?: unknown }).force_gate === true;
    const run = await service.resumeAutopilot(
      tenantIdOf(c),
      c.req.param("id"),
      actorIdOf(c),
      forceGate ? { forceGate: true } : {},
    );
    return c.json(run);
  });

  app.post("/autopilot/runs/:id/cancel", async (c) => {
    await assertRunEditor(c);
    const run = await service.cancelAutopilotRun(tenantIdOf(c), c.req.param("id"));
    return c.json(run);
  });

  app.post("/autopilot/runs/:id/complete", async (c) => {
    await assertRunEditor(c);
    const body = await c.req.json().catch(() => ({}));
    const record = isRecord(body) ? body : {};
    const run = await service.completeAutopilotRun(tenantIdOf(c), c.req.param("id"), {
      ...(typeof record.note === "string" ? { note: record.note } : {}),
      ...(typeof record.external_ref === "string" ? { external_ref: record.external_ref } : {}),
      actor_id: actorIdOf(c),
    });
    return c.json(run);
  });

  app.post("/autopilot/runs/:id/adopt", async (c) => {
    await assertRunEditor(c);
    const body = await readJson(c);
    const run = await service.adoptAutopilotRun(tenantIdOf(c), c.req.param("id"), {
      ...(typeof body.ruleset_id === "string" ? { ruleset_id: body.ruleset_id } : {}),
      ...(Array.isArray(body.accepted_indexes)
        ? {
            accepted_indexes: body.accepted_indexes.filter(
              (value): value is number => typeof value === "number" && Number.isInteger(value),
            ),
          }
        : {}),
      ...(typeof body.request_gate === "boolean" ? { request_gate: body.request_gate } : {}),
      actor_id: actorIdOf(c),
    });
    return c.json(run);
  });

  app.post("/autopilot/runs/:id/tune", async (c) => {
    const runProjectId = await assertRunEditor(c);
    const blocked = await guardAutopilotCapability(c, runProjectId);
    if (blocked) return blocked;
    const body = await readJson(c);
    const rules = Array.isArray(body.rules)
      ? body.rules
          .filter((entry): entry is Record<string, unknown> => isRecord(entry))
          .map((entry) => ({
            index: Number(entry.index),
            ...(typeof entry.enabled === "boolean" ? { enabled: entry.enabled } : {}),
            ...(typeof entry.priority === "number" ? { priority: entry.priority } : {}),
            ...(isRecord(entry.match)
              ? {
                  match: {
                    ...(typeof entry.match.mode === "string" ? { mode: entry.match.mode } : {}),
                    ...(typeof entry.match.pattern === "string"
                      ? { pattern: entry.match.pattern }
                      : {}),
                  },
                }
              : {}),
            ...(isRecord(entry.payload) ? { payload: entry.payload } : {}),
          }))
      : [];
    const run = await service.tuneAutopilotRun(tenantIdOf(c), c.req.param("id"), {
      rules,
      actor_id: actorIdOf(c),
    });
    return c.json(run);
  });

  app.post("/autopilot/runs/:id/dismiss", async (c) => {
    await assertRunEditor(c);
    const body = await c.req.json().catch(() => ({}));
    const record = isRecord(body) ? body : {};
    const run = await service.dismissAutopilotRun(tenantIdOf(c), c.req.param("id"), {
      ...(typeof record.reason === "string" ? { reason: record.reason } : {}),
      actor_id: actorIdOf(c),
    });
    return c.json(run);
  });

  app.post("/autopilot/runs/:id/submit-approval", async (c) => {
    await assertRunEditor(c);
    return c.json(
      await service.submitAutopilotApproval(tenantIdOf(c), c.req.param("id"), {
        actor_id: actorIdOf(c),
      }),
    );
  });

  app.post("/autopilot/runs/:id/experiment-link", async (c) => {
    await assertRunEditor(c);
    const body = await readJson(c);
    return c.json(
      await service.linkAutopilotExperiment(tenantIdOf(c), c.req.param("id"), {
        ...(typeof body.experiment_id === "string" ? { experiment_id: body.experiment_id } : {}),
        ...(typeof body.project_id === "string" ? { project_id: body.project_id } : {}),
        actor_id: actorIdOf(c),
      }),
    );
  });

  app.post("/autopilot/runs/:id/triage", async (c) => {
    await assertRunEditor(c);
    const body = await readJson(c);
    const action =
      body.action === "generate_brief" || body.action === "temporary_rule"
        ? body.action
        : undefined;
    if (!action) {
      throw new RulesError(422, "invalid_params", "action must be generate_brief or temporary_rule");
    }
    return c.json(
      await service.triageAutopilotRun(tenantIdOf(c), c.req.param("id"), {
        action,
        ...(typeof body.note === "string" ? { note: body.note } : {}),
        actor_id: actorIdOf(c),
      }),
    );
  });

  /* ------------------------------ Delivery ---------------------------- */

  app.get("/delivery/rulesets", async (c) => {
    const items = await service.deliveryListRulesets(
      tenantIdOf(c),
      statusList(c.req.query("status")),
      c.req.query("project_id"),
    );
    return c.json({ items });
  });

  app.get("/delivery/rulesets/active", async (c) => {
    const selector: { project_id?: string; ruleset_id?: string; ruleset_slug?: string } = {};
    if (c.req.query("project_id")) selector.project_id = c.req.query("project_id")!;
    if (c.req.query("ruleset_id")) selector.ruleset_id = c.req.query("ruleset_id")!;
    if (c.req.query("ruleset_slug")) selector.ruleset_slug = c.req.query("ruleset_slug")!;
    const response = await service.deliveryActiveRuleset(tenantIdOf(c), selector);
    c.header("ETag", response.etag);
    c.header("Cache-Control", "private, max-age=60");
    c.header("Vary", "Authorization");
    if (ifNoneMatchMatches(c.req.header("if-none-match"), response.etag)) {
      return c.body(null, 304);
    }
    return c.json(response.envelope);
  });

  app.get("/delivery/rulesets/:version", async (c) => {
    const response = await service.deliveryRuleset(tenantIdOf(c), c.req.param("version"));
    c.header("ETag", response.etag);
    c.header("Cache-Control", "private, max-age=31536000, immutable");
    c.header("Vary", "Authorization");
    if (ifNoneMatchMatches(c.req.header("if-none-match"), response.etag)) {
      return c.body(null, 304);
    }
    return c.json(response.envelope);
  });

  app.get("/delivery/blocklist/active", async (c) => {
    const response = await service.deliveryBlocklist(
      tenantIdOf(c),
      c.req.query("project_id"),
    );
    c.header("ETag", response.etag);
    c.header("Cache-Control", "private, max-age=5");
    c.header("Vary", "Authorization");
    if (ifNoneMatchMatches(c.req.header("if-none-match"), response.etag)) {
      return c.body(null, 304);
    }
    return c.json(response.envelope);
  });

  app.get("/delivery/ranking/endpoints/active", async (c) => {
    if (!deps.deliveryRankingEndpoints) {
      return c.json({ endpoints: [] });
    }
    const response = await deps.deliveryRankingEndpoints(
      tenantIdOf(c),
      c.req.query("project_id"),
    );
    c.header("ETag", response.etag);
    c.header("Cache-Control", "private, max-age=30");
    c.header("Vary", "Authorization");
    if (ifNoneMatchMatches(c.req.header("if-none-match"), response.etag)) {
      return c.body(null, 304);
    }
    return c.json({ endpoints: response.endpoints });
  });

  app.get("/delivery/suggest/active", async (c) => {
    if (!deps.deliverySuggestConfig) {
      return c.json({ config: null });
    }
    const response = await deps.deliverySuggestConfig(
      tenantIdOf(c),
      c.req.query("project_id"),
    );
    c.header("ETag", response.etag);
    c.header("Cache-Control", "private, max-age=30");
    c.header("Vary", "Authorization");
    if (ifNoneMatchMatches(c.req.header("if-none-match"), response.etag)) {
      return c.body(null, 304);
    }
    return c.json({ config: response.config });
  });

  app.get("/delivery/qu/active", async (c) => {
    if (!deps.deliveryQuConfig) {
      return c.json({ config: null });
    }
    const response = await deps.deliveryQuConfig(
      tenantIdOf(c),
      c.req.query("project_id"),
    );
    c.header("ETag", response.etag);
    c.header("Cache-Control", "private, max-age=30");
    c.header("Vary", "Authorization");
    if (ifNoneMatchMatches(c.req.header("if-none-match"), response.etag)) {
      return c.body(null, 304);
    }
    return c.json({ config: response.config });
  });

  app.get("/delivery/ai-answer", async (c) => {
    if (!deps.deliveryAiAnswerConfig) {
      return c.json({ config: { enabled: false } });
    }
    const response = await deps.deliveryAiAnswerConfig(
      tenantIdOf(c),
      c.req.query("project_id"),
    );
    c.header("ETag", response.etag);
    c.header("Cache-Control", "private, max-age=30");
    c.header("Vary", "Authorization");
    if (ifNoneMatchMatches(c.req.header("if-none-match"), response.etag)) {
      return c.body(null, 304);
    }
    return c.json({ config: response.config });
  });

  app.get("/delivery/search-keys/active", async (c) => {
    if (!deps.deliverySearchKeys) {
      return c.json({ version: "sak-empty", etag: '"sak-empty"', items: [] });
    }
    const response = await deps.deliverySearchKeys(
      tenantIdOf(c),
      c.req.query("project_id") ?? c.req.query("project_slug"),
    );
    c.header("ETag", response.etag);
    c.header("Cache-Control", "private, max-age=15");
    c.header("Vary", "Authorization");
    if (ifNoneMatchMatches(c.req.header("if-none-match"), response.etag)) {
      return c.body(null, 304);
    }
    return c.json(response);
  });

  app.get("/delivery/personalization/active", async (c) => {
    const response = deps.deliveryPersonalizationConfig
      ? await deps.deliveryPersonalizationConfig(tenantIdOf(c), c.req.query("project_id"))
      : { config: null, etag: '"pers-none"' };
    c.header("ETag", response.etag);
    c.header("Cache-Control", "private, max-age=30");
    c.header("Vary", "Authorization");
    if (ifNoneMatchMatches(c.req.header("if-none-match"), response.etag)) {
      return c.body(null, 304);
    }
    return c.json({ config: response.config });
  });

  app.get("/delivery/personalization/profile", async (c) => {
    const userIdHash = c.req.query("user_id_hash")?.trim() ?? "";
    if (!userIdHash) {
      return c.json({ error: "invalid_params", message: "user_id_hash is required" }, 422);
    }
    if (!deps.deliveryUserProfile) {
      return c.json({ user_id_hash: userIdHash, profile: null, known: false, updated_at: null });
    }
    const payload = await deps.deliveryUserProfile(
      tenantIdOf(c),
      c.req.query("project_id"),
      userIdHash,
    );
    const etag = `"up-${userIdHash.slice(0, 32)}-${payload.updated_at ?? "none"}"`;
    c.header("ETag", etag);
    c.header("Cache-Control", "private, max-age=10");
    c.header("Vary", "Authorization");
    if (ifNoneMatchMatches(c.req.header("if-none-match"), etag)) {
      return c.body(null, 304);
    }
    return c.json(payload);
  });

  app.post("/sandbox/personalization-compare", async (c) => {
    const body = await readJson(c);
    const query = typeof body.query === "string" ? body.query : "";
    if (!query.trim()) throw new RulesError(422, "invalid_params", "query is required");
    const mode = body.mode === "strategy" ? "strategy" : body.mode === "models" ? "models" : "personas";
    const rawPersonas = Array.isArray(body.personas) ? body.personas : [];
    if (mode === "personas" && (rawPersonas.length < 1 || rawPersonas.length > 4)) {
      throw new RulesError(422, "invalid_params", "personas must contain between 1 and 4 items");
    }

    const contextBody: Record<string, unknown> = {
      ...body,
      user_context: isRecord(body.user_context)
        ? body.user_context
        : { device: "desktop" },
    };
    const context = await resolveSandboxPreviewContext(
      service,
      tenantIdOf(c),
      contextBody,
    );
    const tenantId = tenantIdOf(c);
    const providers = deps.resolveRankingProviders
      ? await deps.resolveRankingProviders(tenantId, context.projectId)
      : undefined;

    const buildColumnPreview = (
      userContext: Record<string, unknown>,
      personalization: Record<string, unknown> | undefined,
      pipeline = context.pipeline,
    ): SandboxPreviewInput => {
      const previewInput = buildSandboxPreviewInput(context, tenantId, query);
      if (pipeline) previewInput.pipeline = pipeline;
      else delete previewInput.pipeline;
      if (personalization) previewInput.personalization = personalization;
      else delete previewInput.personalization;
      previewInput.user_context = userContext;
      if (providers) previewInput.providers = providers;
      return previewInput;
    };

    type CompareColumnDef = {
      key: string;
      label: string;
      userContext: Record<string, unknown>;
      personalization?: Record<string, unknown>;
      pipeline?: import("@verqua/runtime").PipelineDefinition;
    };

    const columnDefs: CompareColumnDef[] = [];
    if (mode === "models") {
      const externalSlug =
        typeof body.external_endpoint_slug === "string" ? body.external_endpoint_slug.trim() : "";
      if (!externalSlug) {
        throw new RulesError(422, "invalid_params", "external_endpoint_slug is required for models mode");
      }
      let personaCtx: Record<string, unknown> = isRecord(body.user_context)
        ? { ...body.user_context }
        : isRecord(body.persona)
          ? personaToUserContext(body.persona)
          : rawPersonas.length > 0 && isRecord(rawPersonas[0])
            ? personaToUserContext(rawPersonas[0]!)
            : { device: "desktop" };
      const hashToLoad =
        typeof body.user_id_hash === "string" && body.user_id_hash.trim()
          ? body.user_id_hash.trim()
          : typeof personaCtx.user_id_hash === "string"
            ? (personaCtx.user_id_hash as string)
            : null;
      if (!personaCtx.profile && hashToLoad && deps.loadSandboxUserProfile && context.projectId) {
        const loaded = await deps.loadSandboxUserProfile(tenantId, context.projectId, hashToLoad).catch(() => null);
        if (loaded) {
          personaCtx = {
            ...personaCtx,
            profile: loaded.profile,
            ...(loaded.profile.cohort ? { cohort: loaded.profile.cohort } : {}),
            ...(loaded.realtime_events ? { realtime_events: loaded.realtime_events } : {}),
          };
        }
      }
      const basePers = isRecord(body.personalization) ? { ...body.personalization } : {};
      const genericPipeline = disablePersonalizationInPipeline(context.pipeline);
      genericPipeline.stages = genericPipeline.stages.filter((st) => st.kind !== "rerank");
      const externalPers: Record<string, unknown> = {
        ...basePers,
        personalization_mode: "external_model",
        external_endpoint_slug: externalSlug,
      };
      const builtinPers: Record<string, unknown> = {
        ...basePers,
        personalization_mode: "builtin_lightweight",
      };
      delete builtinPers.external_endpoint_slug;
      columnDefs.push(
        {
          key: "generic",
          label: "Generic Rank",
          userContext: personaCtx,
          pipeline: genericPipeline,
        },
        {
          key: "external",
          label: `External (${externalSlug})`,
          userContext: personaCtx,
          personalization: externalPers,
          pipeline: genericPipeline,
        },
        {
          key: "builtin",
          label: "Builtin Lightweight",
          userContext: personaCtx,
          personalization: builtinPers,
          pipeline: genericPipeline,
        },
      );
    } else if (mode === "strategy") {
      let personaCtx: Record<string, unknown> = isRecord(body.user_context)
        ? { ...body.user_context }
        : isRecord(body.persona)
          ? personaToUserContext(body.persona)
          : { device: "desktop" };
      const hashToLoad =
        typeof body.user_id_hash === "string" && body.user_id_hash.trim()
          ? body.user_id_hash.trim()
          : typeof personaCtx.user_id_hash === "string"
            ? (personaCtx.user_id_hash as string)
            : null;
      if (!personaCtx.profile && hashToLoad && deps.loadSandboxUserProfile && context.projectId) {
        const loaded = await deps.loadSandboxUserProfile(tenantId, context.projectId, hashToLoad).catch(() => null);
        if (loaded) {
          personaCtx = {
            ...personaCtx,
            profile: loaded.profile,
            ...(loaded.profile.cohort ? { cohort: loaded.profile.cohort } : {}),
            ...(loaded.realtime_events ? { realtime_events: loaded.realtime_events } : {}),
          };
        }
      }
      const candidatePersonalization = isRecord(body.personalization)
        ? body.personalization
        : { personalization_mode: "builtin_lightweight" };
      columnDefs.push(
        {
          key: "baseline",
          label: "Baseline",
          userContext: personaCtx,
          pipeline: disablePersonalizationInPipeline(context.pipeline),
        },
        {
          key: "candidate",
          label: "Candidate",
          userContext: personaCtx,
          personalization: candidatePersonalization,
          ...(context.pipeline ? { pipeline: context.pipeline } : {}),
        },
      );
    } else {
      columnDefs.push({
        key: "anonymous",
        label: "Anonymous",
        userContext: { device: "desktop" },
        ...(isRecord(body.personalization) ? { personalization: body.personalization } : {}),
        ...(context.pipeline ? { pipeline: context.pipeline } : {}),
      });
      for (let index = 0; index < rawPersonas.length; index += 1) {
        const rawEntry = rawPersonas[index];
        if (!isRecord(rawEntry)) {
          throw new RulesError(422, "invalid_params", "each persona must be an object");
        }
        let ctx = personaToUserContext(rawEntry);
        const uidHash = typeof ctx.user_id_hash === "string" ? ctx.user_id_hash : null;
        if (!ctx.profile && uidHash && deps.loadSandboxUserProfile && context.projectId) {
          const loaded = await deps.loadSandboxUserProfile(tenantId, context.projectId, uidHash).catch(() => null);
          if (loaded) {
            ctx = {
              ...ctx,
              profile: loaded.profile,
              ...(loaded.profile.cohort && !ctx.cohort ? { cohort: loaded.profile.cohort } : {}),
              ...(loaded.realtime_events ? { realtime_events: loaded.realtime_events } : {}),
            };
          }
        }
        const name =
          typeof rawEntry.name === "string" && rawEntry.name.trim()
            ? rawEntry.name.trim()
            : typeof rawEntry.id === "string" && rawEntry.id
              ? rawEntry.id
              : `Persona ${index + 1}`;
        columnDefs.push({
          key: typeof rawEntry.id === "string" && rawEntry.id ? `persona:${rawEntry.id}` : `persona:${index}`,
          label: name,
          userContext: ctx,
          ...(isRecord(body.personalization) ? { personalization: body.personalization } : {}),
          ...(context.pipeline ? { pipeline: context.pipeline } : {}),
        });
      }
    }

    const columns = [];
    for (const def of columnDefs) {
      const previewInput = buildColumnPreview(def.userContext, def.personalization, def.pipeline);
      const result = await service.preview(previewInput);
      const traces = result.result.stage_traces ?? [];
      const personalizationItems = traces.flatMap((t) => t.personalization_items ?? []);
      const profileStatus = traces.find((t) => t.profile_status)?.profile_status;
      const skippedReason = traces.find((t) => t.skipped_reason)?.skipped_reason;
      columns.push({
        key: def.key,
        label: def.label,
        items: result.result.items,
        total: result.result.total,
        pipeline_id: result.result.pipeline_id,
        pipeline_version: result.result.pipeline_version,
        stage_traces: traces,
        personalization_items: personalizationItems,
        ...(profileStatus ? { profile_status: profileStatus } : {}),
        ...(skippedReason ? { skipped_reason: skippedReason } : {}),
        serp_diff: result.serp_diff,
      });
    }

    return c.json({
      mode,
      query,
      baseline_key: columns[0]?.key ?? "baseline",
      columns,
    });
  });

  return app;
}
