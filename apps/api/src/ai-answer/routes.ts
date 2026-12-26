import type { Hono } from "hono";
import {
  checkProjectAiCapability,
  requireAuth,
  resolveProjectRole,
  resolveTenantProject,
  type EncryptionKeyInput,
  type LlmClient,
  type PlatformDatabase,
  type PlatformEnv,
  type ProjectAdapterResolver,
} from "@verqua/platform";
import {
  formatSseEvent,
  generateAiAnswer,
  streamAiAnswer,
  type SearchItem,
} from "@verqua/runtime";
import { queryHash } from "@verqua/shared";
import { randomId } from "@verqua/platform";
import { createOpenAiStreamingCallback, resolveAiAnswerLlmFromDb } from "./llm.js";
import {
  buildDeliveredAiAnswerConfig,
  createKnowledgeSource,
  createProfile,
  deleteKnowledgeSource,
  isAiAnswerError,
  listKnowledgeSources,
  listProfiles,
  recordAiAnswerUsage,
  testExternalProfileConnection,
  testKnowledgeSource,
  updateKnowledgeSource,
  updateProfile,
} from "./service.js";
import {
  approveVersion,
  createVersion,
  diffVersions,
  getVersion,
  listVersions,
  publishVersion,
  rejectVersion,
  rollbackVersion,
  submitVersionForApproval,
} from "./versions.js";
import { runSandboxCompare } from "./sandbox.js";
import { listAiAnswerBadcaseClusters, patrolAiAnswerBadcases } from "./patrol.js";

export interface AiAnswerRoutesDeps {
  db: PlatformDatabase;
  sessionSecret: string;
  encryptionKey: EncryptionKeyInput;
  adapterResolver?: ProjectAdapterResolver;
  llmClient?: LlmClient | null;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function readJson(c: {
  req: { json: () => Promise<unknown> };
}): Promise<Record<string, unknown>> {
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

async function fetchSerpForQuery(
  adapterResolver: ProjectAdapterResolver | undefined,
  tenantId: string,
  projectId: string,
  query: string,
  topK = 8,
): Promise<SearchItem[]> {
  if (!adapterResolver) return [];
  try {
    const resolved = await adapterResolver.resolve({ tenantId, projectId });
    const res = await resolved.adapter.search({ query, top_k: topK });
    return (res.items ?? []).map((item, idx) => ({
      item_id: item.item_id,
      title: item.title ?? item.item_id,
      score: typeof item.score === "number" ? item.score : 1 - idx * 0.05,
      rank: typeof item.rank === "number" ? item.rank : idx + 1,
      category: item.category ?? null,
      brand: item.brand ?? null,
      shop_id: item.shop_id ?? null,
      price: typeof item.price === "number" ? item.price : null,
      image_url: item.image_url ?? null,
      attributes: item.attributes ?? {},
      raw: item.raw ?? {},
    }));
  } catch {
    return [];
  }
}

export function createAiAnswerLlmCallback(llmClient?: LlmClient | null) {
  if (!llmClient) return undefined;
  return async (input: {
    systemPrompt: string;
    userPrompt: string;
    temperature?: number;
    maxTokens?: number;
    model?: string | null;
  }) => {
    const res = await llmClient.generateStructured<{ text?: string; answer?: string }>({
      system: input.systemPrompt,
      user: `${input.userPrompt}\n\n请以 JSON 格式返回：{"text": "..."}。若证据不足请返回 {"text": "[ABSTAIN]"}。`,
      ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
      ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
    });
    const text =
      typeof res.data?.text === "string"
        ? res.data.text
        : typeof res.data?.answer === "string"
          ? res.data.answer
          : res.raw;
    return {
      text,
      ...(res.usage ? { tokens: res.usage.input + res.usage.output } : {}),
    };
  };
}

export function registerAiAnswerRoutes(
  app: Hono<PlatformEnv>,
  deps: AiAnswerRoutesDeps,
): void {
  const auth = requireAuth({
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    ...(deps.now ? { now: deps.now } : {}),
  });

  const handleError = (
    err: unknown,
    c: { json: (body: unknown, status: number) => Response },
  ) => {
    if (isAiAnswerError(err)) {
      return c.json({ error: err.code, message: err.message }, err.status);
    }
    throw err;
  };

  const ensureOptIn = async (
    tenantId: string,
    projectId: string,
    c: { json: (body: unknown, status: number) => Response },
  ): Promise<Response | null> => {
    const cap = await checkProjectAiCapability(
      deps.db,
      tenantId,
      projectId,
      "search_ai_answer",
    );
    if (!cap.allowed) {
      return c.json(
        {
          error: "ai_capability_disabled",
          capability: "search_ai_answer",
          master_disabled: cap.master_disabled,
          message: "Search AI Answer capability is disabled for this project.",
        },
        403,
      );
    }
    return null;
  };

  for (const prefix of ["/api", "/v1"]) {
    app.get(`${prefix}/ai-answer/projects/:projectId/status`, auth, async (c) => {
      const tenantId = c.get("tenant").id;
      const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
      if (!project) return c.json({ error: "project_not_found" }, 404);
      const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
      if (!role) return c.json({ error: "forbidden" }, 403);
      const cap = await checkProjectAiCapability(
        deps.db,
        tenantId,
        project.id,
        "search_ai_answer",
      );
      const profiles = await listProfiles(deps.db, tenantId, project.id);
      const sources = await listKnowledgeSources(deps.db, tenantId, project.id);
      return c.json({
        enabled: cap.allowed,
        master_disabled: cap.allowed ? false : cap.master_disabled,
        profiles_count: profiles.length,
        sources_count: sources.length,
        active_profile: profiles.find((p) => p.enabled) ?? profiles[0] ?? null,
      });
    });

    // Knowledge sources CRUD
    app.get(`${prefix}/ai-answer/projects/:projectId/sources`, auth, async (c) => {
      const tenantId = c.get("tenant").id;
      const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
      if (!project) return c.json({ error: "project_not_found" }, 404);
      const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
      if (!role) return c.json({ error: "forbidden" }, 403);
      const items = await listKnowledgeSources(deps.db, tenantId, project.id);
      return c.json({ items, total: items.length });
    });

    app.post(`${prefix}/ai-answer/projects/:projectId/sources`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
        const denied = await ensureOptIn(
          tenantId,
          project.id,
          c as unknown as { json: (body: unknown, status: number) => Response },
        );
        if (denied) return denied;
        const body = await readJson(c);
        const actor = c.get("auth");
        const item = await createKnowledgeSource(
          deps.db,
          deps.encryptionKey,
          tenantId,
          project.id,
          actor.userId ?? actor.id,
          body,
          deps.now ? deps.now() : new Date(),
        );
        return c.json({ item }, 201);
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });

    app.patch(`${prefix}/ai-answer/projects/:projectId/sources/:sourceId`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
        const denied = await ensureOptIn(
          tenantId,
          project.id,
          c as unknown as { json: (body: unknown, status: number) => Response },
        );
        if (denied) return denied;
        const body = await readJson(c);
        const item = await updateKnowledgeSource(
          deps.db,
          deps.encryptionKey,
          tenantId,
          project.id,
          c.req.param("sourceId"),
          body,
          deps.now ? deps.now() : new Date(),
        );
        return c.json({ item });
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });

    app.delete(`${prefix}/ai-answer/projects/:projectId/sources/:sourceId`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
        const denied = await ensureOptIn(
          tenantId,
          project.id,
          c as unknown as { json: (body: unknown, status: number) => Response },
        );
        if (denied) return denied;
        const result = await deleteKnowledgeSource(
          deps.db,
          tenantId,
          project.id,
          c.req.param("sourceId"),
        );
        return c.json(result);
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });

    app.post(`${prefix}/ai-answer/projects/:projectId/sources/:sourceId/test`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
        const denied = await ensureOptIn(
          tenantId,
          project.id,
          c as unknown as { json: (body: unknown, status: number) => Response },
        );
        if (denied) return denied;
        const body = await readJson(c);
        const result = await testKnowledgeSource(
          deps.db,
          deps.encryptionKey,
          tenantId,
          project.id,
          c.req.param("sourceId"),
          typeof body.query === "string" ? body.query : "",
          deps.fetchImpl,
          deps.now ? deps.now() : new Date(),
        );
        return c.json(result);
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });

    // Profiles CRUD
    app.get(`${prefix}/ai-answer/projects/:projectId/profiles`, auth, async (c) => {
      const tenantId = c.get("tenant").id;
      const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
      if (!project) return c.json({ error: "project_not_found" }, 404);
      const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
      if (!role) return c.json({ error: "forbidden" }, 403);
      const items = await listProfiles(deps.db, tenantId, project.id);
      return c.json({ items, total: items.length });
    });

    app.post(`${prefix}/ai-answer/projects/:projectId/profiles`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
        const denied = await ensureOptIn(
          tenantId,
          project.id,
          c as unknown as { json: (body: unknown, status: number) => Response },
        );
        if (denied) return denied;
        const body = await readJson(c);
        const actor = c.get("auth");
        const item = await createProfile(
          deps.db,
          deps.encryptionKey,
          tenantId,
          project.id,
          actor.userId ?? actor.id,
          body,
          deps.now ? deps.now() : new Date(),
        );
        return c.json({ item }, 201);
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });

    app.patch(`${prefix}/ai-answer/projects/:projectId/profiles/:profileId`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
        const denied = await ensureOptIn(
          tenantId,
          project.id,
          c as unknown as { json: (body: unknown, status: number) => Response },
        );
        if (denied) return denied;
        const body = await readJson(c);
        const item = await updateProfile(
          deps.db,
          deps.encryptionKey,
          tenantId,
          project.id,
          c.req.param("profileId"),
          body,
          deps.now ? deps.now() : new Date(),
        );
        return c.json({ item });
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });

    app.post(
      `${prefix}/ai-answer/projects/:projectId/profiles/:profileId/test-external`,
      auth,
      async (c) => {
        try {
          const tenantId = c.get("tenant").id;
          const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
          if (!project) return c.json({ error: "project_not_found" }, 404);
          const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
          if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
          const denied = await ensureOptIn(
            tenantId,
            project.id,
            c as unknown as { json: (body: unknown, status: number) => Response },
          );
          if (denied) return denied;
          const result = await testExternalProfileConnection(
            deps.db,
            deps.encryptionKey,
            tenantId,
            project.id,
            c.req.param("profileId"),
            deps.fetchImpl,
          );
          return c.json(result);
        } catch (err) {
          return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
        }
      },
    );

    // Live JSON Preview
    app.post(`${prefix}/ai-answer/projects/:projectId/preview`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!role) return c.json({ error: "forbidden" }, 403);
        const denied = await ensureOptIn(
          tenantId,
          project.id,
          c as unknown as { json: (body: unknown, status: number) => Response },
        );
        if (denied) return denied;
        const body = await readJson(c);
        const query = typeof body.query === "string" ? body.query.trim() : "";
        if (!query) return c.json({ error: "invalid_query", message: "query is required" }, 422);
        const delivered = await buildDeliveredAiAnswerConfig(
          deps.db,
          deps.encryptionKey,
          tenantId,
          project.id,
          {
            profileId: typeof body.profile_id === "string" ? body.profile_id : null,
            profileSlug: typeof body.profile_slug === "string" ? body.profile_slug : null,
            versionId: typeof body.version_id === "string" ? body.version_id : null,
            now: deps.now ? deps.now() : new Date(),
          },
        );
        const serpItems =
          Array.isArray(body.serp_items) && body.serp_items.length > 0
            ? (body.serp_items as SearchItem[])
            : await fetchSerpForQuery(deps.adapterResolver, tenantId, project.id, query);
        const resolvedLlm = await resolveAiAnswerLlmFromDb(
          deps.db,
          deps.encryptionKey,
          tenantId,
          {
            providerId: delivered.profile?.model_config?.provider_id ?? null,
            model: delivered.profile?.model_config?.model ?? null,
            fallbackClient: deps.llmClient,
            fetchImpl: deps.fetchImpl,
          },
        );
        const llmCallback = createAiAnswerLlmCallback(resolvedLlm.client);
        const result = await generateAiAnswer(delivered, {
          query,
          serp_items: serpItems,
          user_context: isRecord(body.user_context) ? body.user_context : { locale: "zh-CN" },
          ...(llmCallback ? { llmGenerate: llmCallback } : {}),
          ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
          ...(deps.now ? { now: () => deps.now!().getTime() } : {}),
        });
        if (delivered.profile?.id) {
          await recordAiAnswerUsage(
            deps.db,
            tenantId,
            project.id,
            delivered.profile.id,
            {
              triggered: result.eligible,
              abstained: result.abstained,
              tokens: result.token_count,
              costUsd: result.estimated_cost_usd,
            },
            deps.now ? deps.now() : new Date(),
          ).catch(() => {});
        }
        return c.json(result, 200);
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });

    // Live SSE Streaming Preview
    app.post(`${prefix}/ai-answer/projects/:projectId/stream`, auth, async (c) => {
      const tenantId = c.get("tenant").id;
      const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
      if (!project) return c.json({ error: "project_not_found" }, 404);
      const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
      if (!role) return c.json({ error: "forbidden" }, 403);
      const denied = await ensureOptIn(
        tenantId,
        project.id,
        c as unknown as { json: (body: unknown, status: number) => Response },
      );
      if (denied) return denied;
      const body = await readJson(c);
      const query = typeof body.query === "string" ? body.query.trim() : "";
      if (!query) return c.json({ error: "invalid_query", message: "query is required" }, 422);
      const delivered = await buildDeliveredAiAnswerConfig(
        deps.db,
        deps.encryptionKey,
        tenantId,
        project.id,
        {
          profileId: typeof body.profile_id === "string" ? body.profile_id : null,
          profileSlug: typeof body.profile_slug === "string" ? body.profile_slug : null,
          versionId: typeof body.version_id === "string" ? body.version_id : null,
          now: deps.now ? deps.now() : new Date(),
        },
      );
      const serpItems =
        Array.isArray(body.serp_items) && body.serp_items.length > 0
          ? (body.serp_items as SearchItem[])
          : await fetchSerpForQuery(deps.adapterResolver, tenantId, project.id, query);
      const resolvedLlm = await resolveAiAnswerLlmFromDb(
        deps.db,
        deps.encryptionKey,
        tenantId,
        {
          providerId: delivered.profile?.model_config?.provider_id ?? null,
          model: delivered.profile?.model_config?.model ?? null,
          fallbackClient: deps.llmClient,
          fetchImpl: deps.fetchImpl,
        },
      );
      const llmStream = createOpenAiStreamingCallback(resolvedLlm, deps.fetchImpl);
      const llmCallback = createAiAnswerLlmCallback(resolvedLlm.client);
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          let triggered = false;
          try {
            for await (const ev of streamAiAnswer(delivered, {
              query,
              serp_items: serpItems,
              user_context: isRecord(body.user_context) ? body.user_context : { locale: "zh-CN" },
              ...(llmStream ? { llmStream } : {}),
              ...(llmCallback ? { llmGenerate: llmCallback } : {}),
              ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
              ...(deps.now ? { now: () => deps.now!().getTime() } : {}),
            })) {
              if (ev.type === "meta") triggered = true;
              controller.enqueue(encoder.encode(formatSseEvent(ev)));
              if (ev.type === "done" && delivered.profile?.id) {
                await recordAiAnswerUsage(
                  deps.db,
                  tenantId,
                  project.id,
                  delivered.profile.id,
                  {
                    triggered,
                    abstained: ev.abstained,
                    tokens: ev.token_count,
                    costUsd: ev.estimated_cost_usd,
                  },
                  deps.now ? deps.now() : new Date(),
                ).catch(() => {});
              }
            }
          } catch (error) {
            controller.enqueue(
              encoder.encode(
                formatSseEvent({
                  type: "abstain",
                  reason: error instanceof Error ? error.message : "fail_open_error",
                }),
              ),
            );
          } finally {
            controller.close();
          }
        },
      });
      return new Response(stream, {
        status: 200,
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
        },
      });
    });

    // Immutable Prompt Version Registry & Approval Flow (AA-03)
    app.get(
      `${prefix}/ai-answer/projects/:projectId/profiles/:profileId/versions`,
      auth,
      async (c) => {
        try {
          const tenantId = c.get("tenant").id;
          const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
          if (!project) return c.json({ error: "project_not_found" }, 404);
          const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
          if (!role) return c.json({ error: "forbidden" }, 403);
          const items = await listVersions(
            deps.db,
            tenantId,
            project.id,
            c.req.param("profileId"),
          );
          return c.json({ items, total: items.length });
        } catch (err) {
          return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
        }
      },
    );

    app.post(
      `${prefix}/ai-answer/projects/:projectId/profiles/:profileId/versions`,
      auth,
      async (c) => {
        try {
          const tenantId = c.get("tenant").id;
          const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
          if (!project) return c.json({ error: "project_not_found" }, 404);
          const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
          if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
          const denied = await ensureOptIn(
            tenantId,
            project.id,
            c as unknown as { json: (body: unknown, status: number) => Response },
          );
          if (denied) return denied;
          const body = await readJson(c);
          const actor = c.get("auth");
          const item = await createVersion(
            deps.db,
            tenantId,
            project.id,
            c.req.param("profileId"),
            actor.userId ?? actor.id,
            body,
            deps.now ? deps.now() : new Date(),
          );
          return c.json({ item }, 201);
        } catch (err) {
          return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
        }
      },
    );

    app.get(
      `${prefix}/ai-answer/projects/:projectId/profiles/:profileId/versions/:versionId`,
      auth,
      async (c) => {
        try {
          const tenantId = c.get("tenant").id;
          const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
          if (!project) return c.json({ error: "project_not_found" }, 404);
          const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
          if (!role) return c.json({ error: "forbidden" }, 403);
          const item = await getVersion(deps.db, tenantId, project.id, c.req.param("versionId"));
          return c.json({ item });
        } catch (err) {
          return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
        }
      },
    );

    app.get(
      `${prefix}/ai-answer/projects/:projectId/profiles/:profileId/versions/:versionId/diff`,
      auth,
      async (c) => {
        try {
          const tenantId = c.get("tenant").id;
          const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
          if (!project) return c.json({ error: "project_not_found" }, 404);
          const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
          if (!role) return c.json({ error: "forbidden" }, 403);
          const diff = await diffVersions(
            deps.db,
            tenantId,
            project.id,
            c.req.param("profileId"),
            c.req.param("versionId"),
            c.req.query("against") ?? "active",
          );
          return c.json(diff);
        } catch (err) {
          return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
        }
      },
    );

    app.post(
      `${prefix}/ai-answer/projects/:projectId/profiles/:profileId/versions/:versionId/submit`,
      auth,
      async (c) => {
        try {
          const tenantId = c.get("tenant").id;
          const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
          if (!project) return c.json({ error: "project_not_found" }, 404);
          const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
          if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
          const denied = await ensureOptIn(
            tenantId,
            project.id,
            c as unknown as { json: (body: unknown, status: number) => Response },
          );
          if (denied) return denied;
          const actor = c.get("auth");
          const result = await submitVersionForApproval(
            deps.db,
            tenantId,
            project.id,
            c.req.param("versionId"),
            actor.userId ?? actor.id,
            deps.now ? deps.now() : new Date(),
          );
          return c.json(result);
        } catch (err) {
          return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
        }
      },
    );

    app.post(
      `${prefix}/ai-answer/projects/:projectId/profiles/:profileId/versions/:versionId/approve`,
      auth,
      async (c) => {
        try {
          const tenantId = c.get("tenant").id;
          const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
          if (!project) return c.json({ error: "project_not_found" }, 404);
          const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
          if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
          const denied = await ensureOptIn(
            tenantId,
            project.id,
            c as unknown as { json: (body: unknown, status: number) => Response },
          );
          if (denied) return denied;
          const body = await readJson(c);
          const actor = c.get("auth");
          const item = await approveVersion(
            deps.db,
            tenantId,
            project.id,
            c.req.param("versionId"),
            actor.userId ?? actor.id,
            typeof body.review_note === "string" ? body.review_note : null,
            deps.now ? deps.now() : new Date(),
          );
          return c.json({ item });
        } catch (err) {
          return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
        }
      },
    );

    app.post(
      `${prefix}/ai-answer/projects/:projectId/profiles/:profileId/versions/:versionId/reject`,
      auth,
      async (c) => {
        try {
          const tenantId = c.get("tenant").id;
          const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
          if (!project) return c.json({ error: "project_not_found" }, 404);
          const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
          if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
          const denied = await ensureOptIn(
            tenantId,
            project.id,
            c as unknown as { json: (body: unknown, status: number) => Response },
          );
          if (denied) return denied;
          const body = await readJson(c);
          const actor = c.get("auth");
          const item = await rejectVersion(
            deps.db,
            tenantId,
            project.id,
            c.req.param("versionId"),
            actor.userId ?? actor.id,
            typeof body.review_note === "string" ? body.review_note : null,
            deps.now ? deps.now() : new Date(),
          );
          return c.json({ item });
        } catch (err) {
          return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
        }
      },
    );

    app.post(
      `${prefix}/ai-answer/projects/:projectId/profiles/:profileId/versions/:versionId/publish`,
      auth,
      async (c) => {
        try {
          const tenantId = c.get("tenant").id;
          const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
          if (!project) return c.json({ error: "project_not_found" }, 404);
          const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
          if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
          const denied = await ensureOptIn(
            tenantId,
            project.id,
            c as unknown as { json: (body: unknown, status: number) => Response },
          );
          if (denied) return denied;
          const body = await readJson(c);
          const target =
            body.target === "published_experiment" ? "published_experiment" : "active";
          const actor = c.get("auth");
          const item = await publishVersion(
            deps.db,
            tenantId,
            project.id,
            c.req.param("profileId"),
            c.req.param("versionId"),
            target,
            actor.userId ?? actor.id,
            deps.now ? deps.now() : new Date(),
          );
          return c.json({ item });
        } catch (err) {
          return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
        }
      },
    );

    app.post(
      `${prefix}/ai-answer/projects/:projectId/profiles/:profileId/versions/:versionId/rollback`,
      auth,
      async (c) => {
        try {
          const tenantId = c.get("tenant").id;
          const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
          if (!project) return c.json({ error: "project_not_found" }, 404);
          const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
          if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
          const denied = await ensureOptIn(
            tenantId,
            project.id,
            c as unknown as { json: (body: unknown, status: number) => Response },
          );
          if (denied) return denied;
          const actor = c.get("auth");
          const item = await rollbackVersion(
            deps.db,
            tenantId,
            project.id,
            c.req.param("profileId"),
            c.req.param("versionId"),
            actor.userId ?? actor.id,
            deps.now ? deps.now() : new Date(),
          );
          return c.json({ item });
        } catch (err) {
          return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
        }
      },
    );

    // Batch Sandbox A/B Comparison (AA-03)
    app.post(`${prefix}/ai-answer/projects/:projectId/sandbox/compare`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!role) return c.json({ error: "forbidden" }, 403);
        const denied = await ensureOptIn(
          tenantId,
          project.id,
          c as unknown as { json: (body: unknown, status: number) => Response },
        );
        if (denied) return denied;
        const body = await readJson(c);
        const result = await runSandboxCompare({
          db: deps.db,
          encryptionKey: deps.encryptionKey,
          tenantId,
          projectId: project.id,
          body,
          adapterResolver: deps.adapterResolver,
          llmClient: deps.llmClient,
          fetchImpl: deps.fetchImpl,
          now: deps.now ? deps.now() : new Date(),
        });
        return c.json(result);
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });

    // Explicit feedback telemetry ingestion (thumbs up / down + reason)
    app.post(`${prefix}/ai-answer/projects/:projectId/feedback`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const denied = await ensureOptIn(
          tenantId,
          project.id,
          c as unknown as { json: (body: unknown, status: number) => Response },
        );
        if (denied) return denied;
        const body = await readJson(c);
        const query = typeof body.query === "string" ? body.query.trim() : "";
        const rating =
          body.rating === "up" || body.rating === "down" ? body.rating : null;
        if (!query || !rating) {
          return c.json(
            { error: "invalid_feedback", message: "query and rating (up|down) are required" },
            422,
          );
        }
        const nowIso = (deps.now ? deps.now() : new Date()).toISOString();
        const actor = c.get("auth");
        const eventId = randomId("evt");
        const reason = typeof body.reason === "string" && body.reason.trim() ? body.reason.trim() : undefined;
        await deps.db.run(
          `INSERT INTO tel_events
            (id, tenant_id, project_id, event_id, event_name, occurred_at, received_at,
             unit_id, session_id, query, query_hash, props_json, source)
           VALUES (?, ?, ?, ?, 'ai_answer_feedback', ?, ?, ?, ?, ?, ?, ?, 'console')`,
          [
            randomId("tev"),
            tenantId,
            project.id,
            eventId,
            nowIso,
            nowIso,
            actor.userId ?? actor.id,
            typeof body.session_id === "string" ? body.session_id : `console_${eventId}`,
            query,
            queryHash(query),
            JSON.stringify({
              rating,
              ...(reason ? { reason } : {}),
              ...(typeof body.prompt_version === "string"
                ? { prompt_version: body.prompt_version }
                : {}),
            }),
          ],
        );
        return c.json({ accepted: true, event_id: eventId }, 201);
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });

    // Badcase Patrol & 4-Track Attribution (AA-06)
    app.post(`${prefix}/ai-answer/projects/:projectId/patrol-badcases`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!isEditorOrAdmin(role)) return c.json({ error: "forbidden" }, 403);
        const denied = await ensureOptIn(
          tenantId,
          project.id,
          c as unknown as { json: (body: unknown, status: number) => Response },
        );
        if (denied) return denied;
        const body = await readJson(c);
        const result = await patrolAiAnswerBadcases(deps.db, {
          tenantId,
          projectId: project.id,
          days: typeof body.days === "number" ? body.days : 7,
          now: deps.now ? deps.now() : new Date(),
        });
        return c.json(result);
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });

    app.get(`${prefix}/ai-answer/projects/:projectId/badcase-clusters`, auth, async (c) => {
      try {
        const tenantId = c.get("tenant").id;
        const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const role = await resolveActorProjectRole(deps.db, tenantId, project.id, c.get("auth"));
        if (!role) return c.json({ error: "forbidden" }, 403);
        const items = await listAiAnswerBadcaseClusters(deps.db, tenantId, project.id);
        return c.json({ items, total: items.length });
      } catch (err) {
        return handleError(err, c as unknown as { json: (body: unknown, status: number) => Response });
      }
    });
  }
}
