import type { Hono } from "hono";
import {
  createAiAnswerEvalRound,
  getNextAiAnswerArbitrationCase,
  getNextAiAnswerRatingTask,
  runAiAnswerRegressionGate,
  submitArbitrationAiAnswerScore,
  submitHumanAiAnswerScore,
  summarizeAiAnswerRound,
  type AiAnswerEvalInputItem,
} from "@verqua/eval";
import {
  checkProjectAiCapability,
  loadQuerySetQueries,
  randomId,
  requireAuth,
  resolveProjectRole,
  resolveTenantProject,
  type EncryptionKeyInput,
  type LlmClient,
  type PlatformDatabase,
  type PlatformEnv,
  type ProjectAdapterResolver,
} from "@verqua/platform";
import { generateAiAnswer, type SearchItem } from "@verqua/runtime";
import { queryHash } from "@verqua/shared";
import { buildDeliveredAiAnswerConfig } from "./service.js";
import { createAiAnswerLlmCallback } from "./routes.js";
import { resolveAiAnswerLlmFromDb } from "./llm.js";

async function loadLockedJudgePrompt(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
): Promise<{ systemPrompt: string | null; promptVersion: string | null; llmConfigId: string | null }> {
  const row = await db.get<{ judge_config: string | null }>(
    `SELECT judge_config FROM eval_project_configs WHERE tenant_id = ? AND project_id = ? LIMIT 1`,
    [tenantId, projectId],
  );
  if (!row?.judge_config) {
    return { systemPrompt: null, promptVersion: null, llmConfigId: null };
  }
  try {
    const jc = JSON.parse(row.judge_config) as {
      llm_prompt?: string;
      scoring_guidelines?: string;
      locked_prompt?: { prompt_version?: string; llm_config_id?: string | null } | null;
    };
    const parts = [jc.scoring_guidelines, jc.llm_prompt]
      .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
      .map((s) => s.trim());
    return {
      systemPrompt: parts.length > 0 ? parts.join("\n\n") : null,
      promptVersion: jc.locked_prompt?.prompt_version ?? null,
      llmConfigId: jc.locked_prompt?.llm_config_id ?? null,
    };
  } catch {
    return { systemPrompt: null, promptVersion: null, llmConfigId: null };
  }
}

export interface AiAnswerEvalRoutesDeps {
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

async function buildEvalItems(input: {
  db: PlatformDatabase;
  encryptionKey: EncryptionKeyInput;
  tenantId: string;
  projectId: string;
  body: Record<string, unknown>;
  adapterResolver?: ProjectAdapterResolver;
  llmClient?: LlmClient | null;
  fetchImpl?: typeof fetch;
  now: Date;
}): Promise<{
  items: AiAnswerEvalInputItem[];
  profileId: string | null;
  promptVersion: string | null;
}> {
  const profileId =
    typeof input.body.profile_id === "string" ? input.body.profile_id : null;
  const versionId =
    typeof input.body.version_id === "string" ? input.body.version_id : null;
  const delivered = await buildDeliveredAiAnswerConfig(
    input.db,
    input.encryptionKey,
    input.tenantId,
    input.projectId,
    { profileId, versionId, now: input.now },
  );
  const resolvedLlm = await resolveAiAnswerLlmFromDb(
    input.db,
    input.encryptionKey,
    input.tenantId,
    {
      providerId: delivered.profile?.model_config?.provider_id ?? null,
      model: delivered.profile?.model_config?.model ?? null,
      fallbackClient: input.llmClient,
      fetchImpl: input.fetchImpl,
    },
  );
  const llmCallback = createAiAnswerLlmCallback(resolvedLlm.client);

  const rawEntries: Array<{ query: string; trigger_expected?: boolean | null }> = [];
  if (Array.isArray(input.body.queries)) {
    for (const q of input.body.queries) {
      if (typeof q === "string" && q.trim()) {
        rawEntries.push({ query: q.trim() });
      } else if (isRecord(q) && typeof q.query === "string" && q.query.trim()) {
        rawEntries.push({
          query: q.query.trim(),
          trigger_expected:
            typeof q.trigger_expected === "boolean" ? q.trigger_expected : null,
        });
      }
    }
  } else if (typeof input.body.query_set_id === "string" && input.body.query_set_id.trim()) {
    const loaded = await loadQuerySetQueries(
      input.db,
      input.tenantId,
      input.body.query_set_id.trim(),
    );
    for (const q of (loaded?.queries ?? []).slice(0, 30)) {
      rawEntries.push({ query: q });
    }
  }

  const out: AiAnswerEvalInputItem[] = [];
  for (const entry of rawEntries.slice(0, 30)) {
    let serpItems: SearchItem[] = [];
    if (input.adapterResolver) {
      try {
        const resolved = await input.adapterResolver.resolve({
          tenantId: input.tenantId,
          projectId: input.projectId,
        });
        const res = await resolved.adapter.search({ query: entry.query, top_k: 6 });
        serpItems = (res.items ?? []).map((it, idx) => ({
          item_id: it.item_id,
          title: it.title ?? it.item_id,
          score: typeof it.score === "number" ? it.score : 1 - idx * 0.05,
          rank: typeof it.rank === "number" ? it.rank : idx + 1,
          category: it.category ?? null,
          brand: it.brand ?? null,
          shop_id: it.shop_id ?? null,
          price: typeof it.price === "number" ? it.price : null,
          image_url: it.image_url ?? null,
          attributes: it.attributes ?? {},
          raw: it.raw ?? {},
        }));
      } catch {
        serpItems = [];
      }
    }

    const gen = await generateAiAnswer(
      { ...delivered, enabled: true },
      {
        query: entry.query,
        serp_items: serpItems,
        ...(llmCallback ? { llmGenerate: llmCallback } : {}),
        ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
      },
    );
    out.push({
      query: entry.query,
      profile_id: delivered.profile?.id ?? profileId,
      prompt_version: gen.prompt_version ?? delivered.version ?? null,
      triggered: gen.eligible,
      trigger_expected: entry.trigger_expected ?? null,
      trigger_reason: gen.trigger_reason,
      abstained: gen.abstained,
      answer_text: gen.answer_text,
      citations: gen.citations.map((c) => ({
        index: c.index,
        source_type: c.source_type,
        source_id: c.source_id,
        title: c.title,
        snippet: c.snippet,
      })),
      context_sources: gen.sources_used,
      ttft_ms: gen.ttft_ms,
      total_ms: gen.total_ms,
      token_count: gen.token_count,
      estimated_cost_usd: gen.estimated_cost_usd,
    });
  }

  return {
    items: out,
    profileId: delivered.profile?.id ?? profileId,
    promptVersion: delivered.version ?? null,
  };
}

export function registerAiAnswerEvalRoutes(
  app: Hono<PlatformEnv>,
  deps: AiAnswerEvalRoutesDeps,
): void {
  const auth = requireAuth({
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    ...(deps.now ? { now: deps.now } : {}),
  });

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
        { error: "ai_capability_disabled", capability: "search_ai_answer" },
        403,
      );
    }
    return null;
  };

  for (const prefix of ["/api", "/v1"]) {
    app.get(`${prefix}/ai-answer/projects/:projectId/eval/rounds`, auth, async (c) => {
      const tenantId = c.get("tenant").id;
      const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
      if (!project) return c.json({ error: "project_not_found" }, 404);
      const rows = await deps.db.all<{
        id: string;
        name: string;
        status: string;
        config: string;
        created_at: string;
      }>(
        `SELECT id, name, status, config, created_at
         FROM eval_rounds
         WHERE tenant_id = ? AND project_id = ? AND eval_target = 'ai_answer'
         ORDER BY created_at DESC LIMIT 50`,
        [tenantId, project.id],
      );
      const items = [];
      for (const r of rows) {
        const summary = await summarizeAiAnswerRound(deps.db, tenantId, r.id);
        if (summary) items.push(summary);
      }
      return c.json({ items, total: items.length });
    });

    app.post(`${prefix}/ai-answer/projects/:projectId/eval/rounds`, auth, async (c) => {
      const tenantId = c.get("tenant").id;
      const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
      if (!project) return c.json({ error: "project_not_found" }, 404);
      const role = await resolveProjectRole(
        deps.db,
        tenantId,
        project.id,
        c.get("auth").userId ?? c.get("auth").id,
        c.get("auth").role ?? null,
      );
      if (c.get("auth").type === "user" && !role) return c.json({ error: "forbidden" }, 403);
      const denied = await ensureOptIn(
        tenantId,
        project.id,
        c as unknown as { json: (body: unknown, status: number) => Response },
      );
      if (denied) return denied;
      const body = await readJson(c);
      const built = await buildEvalItems({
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
      if (built.items.length === 0) {
        return c.json({ error: "empty_queries", message: "queries or query_set_id required" }, 422);
      }
      const judgePrompt = await loadLockedJudgePrompt(deps.db, tenantId, project.id);
      const overrideJudgeProviderId =
        typeof body.judge_provider_id === "string" && body.judge_provider_id.trim()
          ? body.judge_provider_id.trim()
          : null;
      const judgeLlm = await resolveAiAnswerLlmFromDb(deps.db, deps.encryptionKey, tenantId, {
        providerId: overrideJudgeProviderId || judgePrompt.llmConfigId,
        fallbackClient: deps.llmClient,
        fetchImpl: deps.fetchImpl,
      });
      const result = await createAiAnswerEvalRound(deps.db, {
        tenantId,
        projectId: project.id,
        name:
          typeof body.name === "string" && body.name.trim()
            ? body.name.trim()
            : `AI Answer 5-Dim Eval (${built.promptVersion ?? "active"})`,
        profileId: built.profileId,
        promptVersion: built.promptVersion,
        items: built.items,
        llmClient: judgeLlm.client,
        judgeSystemPrompt: judgePrompt.systemPrompt,
        judgePromptVersion: judgePrompt.promptVersion,
        now: deps.now ? deps.now() : new Date(),
      });
      return c.json({ item: result }, 201);
    });

    app.get(`${prefix}/ai-answer/projects/:projectId/eval/rounds/:roundId`, auth, async (c) => {
      const tenantId = c.get("tenant").id;
      const summary = await summarizeAiAnswerRound(
        deps.db,
        tenantId,
        c.req.param("roundId"),
      );
      if (!summary) return c.json({ error: "round_not_found" }, 404);
      return c.json({ item: summary });
    });

    app.post(
      `${prefix}/ai-answer/projects/:projectId/eval/rounds/:roundId/items/:itemId/score`,
      auth,
      async (c) => {
        const tenantId = c.get("tenant").id;
        const body = await readJson(c);
        const actor = c.get("auth");
        const saved = await submitHumanAiAnswerScore(deps.db, {
          tenantId,
          roundId: c.req.param("roundId"),
          answerItemId: c.req.param("itemId"),
          annotatorId: actor.userId ?? actor.id,
          faithfulness: Number(body.faithfulness ?? 1),
          citation_accuracy: Number(body.citation_accuracy ?? 1),
          relevance_completeness: Number(body.relevance_completeness ?? 1),
          trigger_appropriateness: Number(body.trigger_appropriateness ?? 1),
          safety_tone: Number(body.safety_tone ?? 1),
          severe_hallucination: Boolean(body.severe_hallucination),
          rationale: typeof body.rationale === "string" ? body.rationale : null,
          now: deps.now ? deps.now() : new Date(),
        });
        return c.json(saved, 201);
      },
    );

    app.get(`${prefix}/ai-answer/projects/:projectId/eval/tasks/next`, auth, async (c) => {
      const tenantId = c.get("tenant").id;
      const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
      if (!project) return c.json({ error: "project_not_found" }, 404);
      const denied = await ensureOptIn(
        tenantId,
        project.id,
        c as unknown as { json: (body: unknown, status: number) => Response },
      );
      if (denied) return denied;
      const actor = c.get("auth");
      const roundId = c.req.query("round_id")?.trim() || undefined;
      const result = await getNextAiAnswerRatingTask(deps.db, {
        tenantId,
        projectId: project.id,
        annotatorId: actor.userId ?? actor.id,
        roundId,
      });
      return c.json(result);
    });

    app.get(`${prefix}/ai-answer/projects/:projectId/eval/arbitration/next`, auth, async (c) => {
      const tenantId = c.get("tenant").id;
      const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
      if (!project) return c.json({ error: "project_not_found" }, 404);
      const denied = await ensureOptIn(
        tenantId,
        project.id,
        c as unknown as { json: (body: unknown, status: number) => Response },
      );
      if (denied) return denied;
      const roundId = c.req.query("round_id")?.trim() || undefined;
      const result = await getNextAiAnswerArbitrationCase(deps.db, {
        tenantId,
        projectId: project.id,
        roundId,
      });
      return c.json(result);
    });

    app.post(
      `${prefix}/ai-answer/projects/:projectId/eval/rounds/:roundId/items/:itemId/arbitrate`,
      auth,
      async (c) => {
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
        const rationale = typeof body.rationale === "string" ? body.rationale.trim() : "";
        if (!rationale) {
          return c.json({ error: "rationale_required", message: "Arbitration rationale is required" }, 422);
        }
        const actor = c.get("auth");
        const saved = await submitArbitrationAiAnswerScore(deps.db, {
          tenantId,
          roundId: c.req.param("roundId"),
          answerItemId: c.req.param("itemId"),
          annotatorId: actor.userId ?? actor.id,
          faithfulness: Number(body.faithfulness ?? 1),
          citation_accuracy: Number(body.citation_accuracy ?? 1),
          relevance_completeness: Number(body.relevance_completeness ?? 1),
          trigger_appropriateness: Number(body.trigger_appropriateness ?? 1),
          safety_tone: Number(body.safety_tone ?? 1),
          severe_hallucination: Boolean(body.severe_hallucination),
          rationale,
          now: deps.now ? deps.now() : new Date(),
        });
        return c.json(saved, 201);
      },
    );

    app.get(`${prefix}/ai-answer/projects/:projectId/eval/gates`, auth, async (c) => {
      const tenantId = c.get("tenant").id;
      const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
      if (!project) return c.json({ error: "project_not_found" }, 404);
      const rows = await deps.db.all<{
        id: string;
        verdict: string | null;
        status: string;
        source_ref: string;
        thresholds: string;
        metrics: string | null;
        failed_checks: string;
        regressed_queries: string;
        candidate_round_id: string | null;
        created_at: string;
      }>(
        `SELECT id, verdict, status, source_ref, thresholds, metrics, failed_checks,
                regressed_queries, candidate_round_id, created_at
         FROM eval_gate_runs
         WHERE tenant_id = ? AND project_id = ? AND mode = 'ai_answer_5dim'
         ORDER BY created_at DESC LIMIT 50`,
        [tenantId, project.id],
      );
      const parse = <T,>(raw: string | null, fb: T): T => {
        if (!raw) return fb;
        try {
          return JSON.parse(raw) as T;
        } catch {
          return fb;
        }
      };
      return c.json({
        items: rows.map((r) => ({
          gate_run_id: r.id,
          verdict: r.verdict,
          status: r.status,
          source_ref: parse(r.source_ref, {}),
          thresholds: parse(r.thresholds, {}),
          metrics: parse(r.metrics, {}),
          failed_checks: parse(r.failed_checks, []),
          regressed_queries: parse(r.regressed_queries, []),
          candidate_round_id: r.candidate_round_id,
          created_at: r.created_at,
        })),
      });
    });

    app.post(`${prefix}/ai-answer/projects/:projectId/eval/gates`, auth, async (c) => {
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
      const now = deps.now ? deps.now() : new Date();
      const built = await buildEvalItems({
        db: deps.db,
        encryptionKey: deps.encryptionKey,
        tenantId,
        projectId: project.id,
        body,
        adapterResolver: deps.adapterResolver,
        llmClient: deps.llmClient,
        fetchImpl: deps.fetchImpl,
        now,
      });
      if (built.items.length === 0) {
        return c.json({ error: "empty_queries", message: "queries or query_set_id required" }, 422);
      }
      const judgePrompt = await loadLockedJudgePrompt(deps.db, tenantId, project.id);
      const overrideJudgeProviderId =
        typeof body.judge_provider_id === "string" && body.judge_provider_id.trim()
          ? body.judge_provider_id.trim()
          : null;
      const judgeLlm = await resolveAiAnswerLlmFromDb(deps.db, deps.encryptionKey, tenantId, {
        providerId: overrideJudgeProviderId || judgePrompt.llmConfigId,
        fallbackClient: deps.llmClient,
        fetchImpl: deps.fetchImpl,
      });
      const gate = await runAiAnswerRegressionGate(deps.db, {
        tenantId,
        projectId: project.id,
        idempotencyKey:
          typeof body.idempotency_key === "string" ? body.idempotency_key : undefined,
        name: typeof body.name === "string" ? body.name : undefined,
        profileId: built.profileId,
        promptVersion: built.promptVersion,
        items: built.items,
        thresholds: isRecord(body.thresholds) ? body.thresholds : undefined,
        llmClient: judgeLlm.client,
        judgeSystemPrompt: judgePrompt.systemPrompt,
        judgePromptVersion: judgePrompt.promptVersion,
        now,
      });
      if (typeof body.version_id === "string" && body.version_id.trim()) {
        await deps.db.run(
          `UPDATE ai_answer_versions SET gate_run_id = ?, gate_status = ?, updated_at = ?
           WHERE id = ? AND tenant_id = ? AND project_id = ?`,
          [gate.gate_run_id, gate.verdict, now.toISOString(), body.version_id.trim(), tenantId, project.id],
        );
      }
      return c.json({ item: gate }, 201);
    });

    app.post(
      `${prefix}/ai-answer/projects/:projectId/eval/gates/:gateId/push-to-cases`,
      auth,
      async (c) => {
        const tenantId = c.get("tenant").id;
        const project = await resolveTenantProject(deps.db, tenantId, c.req.param("projectId"));
        if (!project) return c.json({ error: "project_not_found" }, 404);
        const gateRow = await deps.db.get<{ regressed_queries: string }>(
          `SELECT regressed_queries FROM eval_gate_runs
           WHERE id = ? AND tenant_id = ? AND project_id = ?`,
          [c.req.param("gateId"), tenantId, project.id],
        );
        if (!gateRow) return c.json({ error: "gate_not_found" }, 404);
        let regressed: Array<{ query: string; severe_hallucination?: boolean; trigger_appropriateness?: number }> = [];
        try {
          regressed = JSON.parse(gateRow.regressed_queries) as typeof regressed;
        } catch {
          regressed = [];
        }
        const nowIso = (deps.now ? deps.now() : new Date()).toISOString();
        let created = 0;
        for (const r of regressed) {
          const signal = r.severe_hallucination
            ? "ai_answer_hallucination"
            : r.trigger_appropriateness !== undefined && r.trigger_appropriateness < 1
              ? "ai_answer_trigger_mismatch"
              : "ai_answer_unsolved";
          await deps.db.run(
            `INSERT INTO case_items
              (id, tenant_id, project_id, query, query_hash, source, signal_type, severity, status, affected_pv, description, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'queryjudge', ?, ?, 'new', 1, ?, ?, ?)`,
            [
              randomId("cas"),
              tenantId,
              project.id,
              r.query,
              queryHash(r.query),
              signal,
              r.severe_hallucination ? "critical" : "medium",
              `Pushed from AI Answer regression gate ${c.req.param("gateId")}`,
              nowIso,
              nowIso,
            ],
          );
          created += 1;
        }
        return c.json({ pushed: created });
      },
    );
  }
}
