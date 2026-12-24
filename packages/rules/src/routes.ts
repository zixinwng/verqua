import { Hono, type Context } from "hono";
import {
  requireAuth,
  requireModule,
  requireScope,
  resolveProjectRole,
  resolveTenantProject,
  type PlatformEnv,
} from "@verqua/platform";
import { RulesError, isRulesError } from "./errors.js";
import { type RulesRouteDeps, RulesService } from "./service.js";
import { isRecord, rowToRuleSource, type RuleItemRow } from "./model.js";
import { loadRulesetItemRows } from "./rulesets.js";
import type { RuleSource } from "./rules/compiler.js";
import type { AppliedRulesetInfo, SandboxPreviewInput } from "./sandbox.js";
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
  getPipelineRulesets,
  getPipelineVersionByVersion,
  listPipelineProfiles,
  listPipelineReleases,
  listPipelineVersions,
  rejectPipelineVersion,
  resolvePipelineProfileByIdOrSlug,
  rollbackPipelineVersion,
  setPipelineRulesets,
  submitPipelineApproval,
  updatePipelineProfile,
} from "./pipelines.js";
import { DEFAULT_PIPELINE, validatePipelineDefinition, type PipelineDefinition } from "@verqua/runtime";
import { parseRuleInput } from "./rules/schemas.js";
import type { RuleSource as RuleSourceType } from "./rules/compiler.js";

export interface RulesRoutesDeps extends RulesRouteDeps {
  service?: RulesService;
  pipelineOverview?: (
    tenantId: string,
    projectId?: string,
  ) => Promise<import("./pipeline-overview.js").PipelineOverviewResponse>;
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

  app.get("/pipeline/catalog", (c) => c.json(buildPipelineCatalog()));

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

  app.get("/pipeline/profiles/:id/rulesets", async (c) => {
    const items = await getPipelineRulesets(service.runtime, tenantIdOf(c), c.req.param("id"));
    return c.json({ items });
  });

  app.put("/pipeline/profiles/:id/rulesets", async (c) => {
    const body = await readJson(c);
    const items = await setPipelineRulesets(
      service.runtime,
      tenantIdOf(c),
      c.req.param("id"),
      body.ruleset_ids ?? [],
    );
    return c.json({ items });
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
    return c.json(
      await getEligibleOptions(service.runtime, tenantIdOf(c), c.req.query("project_id") ?? null),
    );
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

  app.get("/rulesets", async (c) => {
    const items = await service.listRulesets(tenantIdOf(c), {
      ...(c.req.query("project_id") ? { project_id: c.req.query("project_id")! } : {}),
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
    });
    return c.json(created, 201);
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

    let selectedPipeline: PipelineDefinition | undefined;
    let pipelineProjectId: string | undefined;
    let pipelineBoundRulesetIds: string[] = [];
    const explicitProjectId =
      typeof body.project_id === "string" && body.project_id.trim() !== ""
        ? body.project_id.trim()
        : undefined;

    const pipelineVersionParam =
      typeof body.pipeline_version === "string" && body.pipeline_version.trim() !== ""
        ? body.pipeline_version.trim()
        : undefined;
    const explicitProfileIdParam =
      typeof body.pipeline_profile_id === "string" && body.pipeline_profile_id.trim() !== ""
        ? body.pipeline_profile_id.trim()
        : undefined;
    const pipelineAliasIdParam =
      typeof body.pipeline_id === "string" && body.pipeline_id.trim() !== ""
        ? body.pipeline_id.trim()
        : undefined;
    const pipelineProfileIdParam = explicitProfileIdParam ?? pipelineAliasIdParam;
    const pipelineMode = body.pipeline_mode === "active" ? "active" : "draft";

    if (pipelineVersionParam) {
      if (pipelineVersionParam === DEFAULT_PIPELINE.pipeline_version && !pipelineProfileIdParam) {
        selectedPipeline = DEFAULT_PIPELINE;
      } else {
        const versionRow = await getPipelineVersionByVersion(
          service.runtime,
          tenantIdOf(c),
          pipelineVersionParam,
        );
        pipelineProjectId = versionRow.project_id;
        selectedPipeline = validatePipelineDefinition(JSON.parse(versionRow.definition_json));
        pipelineBoundRulesetIds = selectedPipeline.ruleset_bindings
          ? [...selectedPipeline.ruleset_bindings]
          : [];
      }
    } else if (pipelineProfileIdParam) {
      const profile = explicitProfileIdParam
        ? await getPipelineProfile(service.runtime, tenantIdOf(c), explicitProfileIdParam)
        : await resolvePipelineProfileByIdOrSlug(
            service.runtime,
            tenantIdOf(c),
            pipelineProfileIdParam,
            explicitProjectId,
          );
      pipelineProjectId = profile.project_id;
      if (pipelineMode === "active" && profile.active_version) {
        const versionRow = await getPipelineVersionByVersion(
          service.runtime,
          tenantIdOf(c),
          profile.active_version,
        );
        selectedPipeline = validatePipelineDefinition(JSON.parse(versionRow.definition_json));
        pipelineBoundRulesetIds = selectedPipeline.ruleset_bindings
          ? [...selectedPipeline.ruleset_bindings]
          : [];
      } else {
        selectedPipeline = profile.draft;
        pipelineBoundRulesetIds = profile.ruleset_bindings.map((b) => b.ruleset_id);
      }
    }

    let rules: RuleSource[] | undefined;
    let rulesetProjectId: string | undefined;
    const appliedRulesets: AppliedRulesetInfo[] = [];

    const explicitRulesetIds = Array.isArray(body.ruleset_ids)
      ? body.ruleset_ids.filter((id): id is string => typeof id === "string" && id.trim() !== "")
      : undefined;

    if (Array.isArray(body.rules)) {
      rules = body.rules.map((entry, index) => {
        if (!isRecord(entry)) throw new RulesError(422, "invalid_params", "rule must be an object");
        if ("match" in entry || !("match_mode" in entry)) {
          const parsed = parseRuleInput(entry);
          return {
            id: typeof entry.id === "string" ? entry.id : `rul_preview_${index + 1}`,
            type: parsed.type,
            match_mode: parsed.match.mode,
            match_pattern: parsed.match.pattern,
            priority: parsed.priority,
            payload: parsed.payload,
            starts_at: parsed.starts_at,
            expires_at: parsed.expires_at,
            enabled: parsed.enabled,
            ...(Object.keys(parsed.conditions ?? {}).length > 0
              ? { conditions: parsed.conditions }
              : {}),
          } satisfies RuleSourceType;
        }
        return entry as unknown as RuleSourceType;
      });
    } else if (typeof body.ruleset_id === "string" && body.ruleset_id.trim() !== "") {
      const rulesetRow = await service.getRuleset(tenantIdOf(c), body.ruleset_id);
      rulesetProjectId = rulesetRow.project_id;
      const rows = await loadRulesetItemRows({ db: deps.db }, tenantIdOf(c), body.ruleset_id);
      rules = rows
        .filter((row: RuleItemRow) => Boolean(row.enabled))
        .map(rowToRuleSource);
      appliedRulesets.push({
        ruleset_id: rulesetRow.id,
        ruleset_slug: rulesetRow.slug,
        ruleset_version: rulesetRow.active_ruleset_version ?? `draft:${rulesetRow.slug}`,
        binding_order: 0,
      });
    } else if (
      (explicitRulesetIds && explicitRulesetIds.length > 0) ||
      pipelineProfileIdParam ||
      pipelineVersionParam
    ) {
      const idsToLoad =
        explicitRulesetIds && explicitRulesetIds.length > 0
          ? explicitRulesetIds
          : pipelineBoundRulesetIds;
      const merged: RuleSource[] = [];
      for (let bindingOrder = 0; bindingOrder < idsToLoad.length; bindingOrder += 1) {
        const rsId = idsToLoad[bindingOrder]!;
        const rsRow = await service.getRuleset(tenantIdOf(c), rsId);
        if (!rulesetProjectId) rulesetProjectId = rsRow.project_id;
        else if (rulesetProjectId !== rsRow.project_id) {
          throw new RulesError(
            400,
            "cross_project_operation_forbidden",
            "All preview rulesets must belong to the same project",
          );
        }
        if (rsRow.active_ruleset_version) {
          const release = await service.getRelease(tenantIdOf(c), rsRow.active_ruleset_version);
          const payload = release.compiled_payload as { rules?: Array<Record<string, unknown>> } | null;
          if (payload && Array.isArray(payload.rules)) {
            for (const rawRule of payload.rules) {
              const match = isRecord(rawRule.match) ? rawRule.match : {};
              merged.push({
                id: String(rawRule.rule_id ?? rawRule.id ?? ""),
                type: rawRule.type as RuleSourceType["type"],
                match_mode: String(match.mode ?? "any") as RuleSourceType["match_mode"],
                match_pattern: String(match.pattern ?? ""),
                priority: Number(rawRule.priority ?? 0),
                payload: (rawRule.payload ?? {}) as RuleSourceType["payload"],
                starts_at: typeof rawRule.starts_at === "string" ? rawRule.starts_at : null,
                expires_at: typeof rawRule.expires_at === "string" ? rawRule.expires_at : null,
                enabled: true,
                ...(isRecord(rawRule.conditions)
                  ? { conditions: rawRule.conditions as Record<string, string[]> }
                  : {}),
              });
            }
          }
          appliedRulesets.push({
            ruleset_id: rsRow.id,
            ruleset_slug: rsRow.slug,
            ruleset_version: rsRow.active_ruleset_version,
            binding_order: bindingOrder,
          });
        } else {
          const rows = await loadRulesetItemRows({ db: deps.db }, tenantIdOf(c), rsId);
          for (const row of rows.filter((entry: RuleItemRow) => Boolean(entry.enabled))) {
            merged.push(rowToRuleSource(row));
          }
          appliedRulesets.push({
            ruleset_id: rsRow.id,
            ruleset_slug: rsRow.slug,
            ruleset_version: `draft:${rsRow.slug}`,
            binding_order: bindingOrder,
          });
        }
      }
      merged.sort((left, right) => right.priority - left.priority || left.id.localeCompare(right.id));
      rules = merged;
    }

    if (!rules) {
      throw new RulesError(422, "invalid_params", "rules or ruleset_id is required");
    }
    if (explicitProjectId && rulesetProjectId && explicitProjectId !== rulesetProjectId) {
      throw new RulesError(
        400,
        "cross_project_operation_forbidden",
        "ruleset belongs to a different project",
      );
    }
    if (explicitProjectId && pipelineProjectId && explicitProjectId !== pipelineProjectId) {
      throw new RulesError(
        400,
        "cross_project_operation_forbidden",
        "pipeline belongs to a different project",
      );
    }
    const env =
      body.env === "primary" || body.env === "staging" ? body.env : undefined;
    const input: SandboxPreviewInput = {
      rules,
      query,
      tenant_id: tenantIdOf(c),
      ...((explicitProjectId ?? rulesetProjectId ?? pipelineProjectId)
        ? { project_id: explicitProjectId ?? rulesetProjectId ?? pipelineProjectId }
        : {}),
      ...(env ? { env } : {}),
      ...(selectedPipeline ? { pipeline: selectedPipeline } : {}),
      applied_rulesets: appliedRulesets,
      ...(typeof body.connector_id === "string" && body.connector_id.trim() !== ""
        ? { connector_id: body.connector_id.trim() }
        : {}),
      ...(typeof body.top_k === "number" ? { top_k: body.top_k } : {}),
      ...(typeof body.ruleset_id === "string" ? { ruleset_id: body.ruleset_id } : {}),
      ...(typeof body.ruleset_slug === "string" ? { ruleset_slug: body.ruleset_slug } : {}),
      ...(typeof body.ruleset_version === "string"
        ? { ruleset_version: body.ruleset_version }
        : {}),
    };
    const result = await service.preview(input);
    return c.json(result);
  });

  /* ------------------------------- AI -------------------------------- */

  app.post("/ai/suggestions", async (c) => {
    const body = await readJson(c);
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
      actor_id: actorIdOf(c),
    });
    return c.json(suggestion, 201);
  });

  app.get("/ai/suggestions", async (c) => {
    const items = await service.listSuggestions(tenantIdOf(c), {
      ...(c.req.query("project_id") ? { project_id: c.req.query("project_id")! } : {}),
      ...(c.req.query("source_cluster_id")
        ? { source_cluster_id: c.req.query("source_cluster_id")! }
        : {}),
      ...(c.req.query("status") ? { status: c.req.query("status")! } : {}),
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
    if (projectId) await assertProjectEditor(c, projectId);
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
    await assertRunEditor(c);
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

  return app;
}
