import { randomId, type PlatformDatabase, type ProjectAdapterResolver } from "@verqua/platform";
import type { UserContext } from "@verqua/shared";
import { EvalError } from "./errors.js";
import { getProject, type EvalProject } from "./projects.js";
import type {
  CreateRoundInput,
  EvalItemRow,
  EvalQueryRow,
  EvalRoundRow,
  EvalJudgment,
  RoundInputItem,
  RoundInputQuery,
} from "./rounds.js";
import { listEvalPersonas, personaToUserContext, type EvalPersona } from "./personas.js";

export type PersonaSerpExecutor = (input: {
  tenantId: string;
  projectId: string;
  query: string;
  persona: EvalPersona;
  userContext: UserContext;
  topK: number;
  env?: "primary" | "staging";
}) => Promise<{ items: RoundInputItem[] }>;

interface PersonaRoundHelpers {
  ensureQuery: (
    db: PlatformDatabase,
    input: {
      tenantId: string;
      projectId: string;
      text: string;
      category?: string | null;
      dailyPv?: number | null;
      now?: string;
    },
  ) => Promise<EvalQueryRow>;
  insertRoundItems: (
    db: PlatformDatabase,
    input: {
      tenantId: string;
      projectId: string;
      roundId: string;
      queryId: string;
      project: EvalProject;
      items: RoundInputItem[];
      personaId?: string;
      now?: string;
    },
  ) => Promise<EvalItemRow[]>;
  submitJudgment: (typeof import("./rounds.js"))["submitJudgment"];
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await fn(items[idx]!, idx);
    }
  });
  await Promise.all(workers);
  return results;
}

export async function createPersonaRound(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  input: CreateRoundInput,
  deps: PersonaRoundHelpers & {
    adapterResolver?: ProjectAdapterResolver;
    personaSerpExecutor?: PersonaSerpExecutor;
  },
): Promise<{ roundId: string; reusedJudgments: EvalJudgment[] }> {
  const project: EvalProject | null = await getProject(db, tenantId, projectId);
  if (!project) throw new EvalError(404, "not_found");
  if (typeof input.name !== "string" || !input.name.trim()) {
    throw new EvalError(400, "invalid_request", "name is required");
  }
  const personaIds = Array.isArray(input.persona_ids) ? [...new Set(input.persona_ids)] : [];
  if (personaIds.length === 0 || personaIds.length > 50) {
    throw new EvalError(400, "invalid_request", "persona_ids must contain 1-50 persona ids");
  }

  const allPersonas = await listEvalPersonas(db, tenantId, project.id);
  const byId = new Map(allPersonas.map((p) => [p.id, p]));
  const personas: EvalPersona[] = [];
  for (const id of personaIds) {
    const p = byId.get(id);
    if (!p || p.project_id !== project.id || p.tenant_id !== tenantId) {
      throw new EvalError(400, "cross_project_operation_forbidden", "persona does not belong to project");
    }
    personas.push(p);
  }

  const sourceMode = input.source_mode === "connector" ? "connector" : "manual";
  const topK = Math.min(Math.max(Number.isInteger(input.top_k) ? input.top_k! : 10, 1), 50);
  const now = new Date().toISOString();

  let rawQueries: Array<RoundInputQuery | string> = Array.isArray(input.queries) ? input.queries : [];
  let querySetId: string | null = null;
  let querySetName: string | null = null;
  if (typeof input.query_set_id === "string" && input.query_set_id.trim()) {
    const qset = await db.get<{ id: string; project_id: string; name: string }>(
      "SELECT id, project_id, name FROM query_sets WHERE id = ? AND tenant_id = ?",
      [input.query_set_id.trim(), tenantId],
    );
    if (!qset) throw new EvalError(404, "query_set_not_found");
    if (qset.project_id !== project.id) {
      throw new EvalError(400, "cross_project_operation_forbidden", "query set belongs to another project");
    }
    querySetId = qset.id;
    querySetName = qset.name;
    if (rawQueries.length === 0) {
      const qsItems = await db.all<{ query: string; category: string | null; daily_pv: number | null }>(
        `SELECT query, category, daily_pv FROM query_set_items WHERE tenant_id = ? AND query_set_id = ? ORDER BY created_at ASC, id ASC`,
        [tenantId, qset.id],
      );
      rawQueries = qsItems.map((row) => ({
        query: row.query,
        ...(row.category ? { category: row.category } : {}),
        ...(row.daily_pv !== null ? { daily_pv: Number(row.daily_pv) } : {}),
      }));
    }
  }

  const normalizedQueries: RoundInputQuery[] = rawQueries.map((entry) =>
    typeof entry === "string" ? { query: entry } : { ...entry },
  );
  for (const q of normalizedQueries) {
    if (typeof q.query !== "string" || !q.query.trim()) {
      throw new EvalError(400, "invalid_request", "query text is required");
    }
  }
  if (normalizedQueries.length === 0) {
    throw new EvalError(400, "invalid_request", "queries are required");
  }

  let adapter: Awaited<ReturnType<ProjectAdapterResolver["resolve"]>>["adapter"] | null = null;
  let connectorMeta: { id: string; name: string; type: string } | undefined;
  if (sourceMode === "connector" && !deps.personaSerpExecutor) {
    if (!deps.adapterResolver) {
      throw new EvalError(422, "project_connector_not_configured", "adapter resolver is not configured");
    }
    const resolved = await deps.adapterResolver.resolve({
      tenantId,
      projectId: project.id,
      ...(input.env ? { env: input.env } : {}),
      ...(input.connector_id ? { connectorId: input.connector_id } : {}),
    });
    adapter = resolved.adapter;
    connectorMeta = resolved.connector;
  }

  const pairTasks: Array<{ persona: EvalPersona; queryInput: RoundInputQuery }> = [];
  for (const persona of personas) {
    for (const queryInput of normalizedQueries) pairTasks.push({ persona, queryInput });
  }

  const failedQueries: Array<{ query: string; error: string }> = [];
  const outcomes = await mapLimit(pairTasks, 4, async ({ persona, queryInput }) => {
    const userContext = personaToUserContext(persona);
    try {
      if (deps.personaSerpExecutor) {
        const res = await deps.personaSerpExecutor({
          tenantId,
          projectId: project.id,
          query: queryInput.query.trim(),
          persona,
          userContext,
          topK,
          ...(input.env ? { env: input.env } : {}),
        });
        return { persona, queryInput, items: Array.isArray(res?.items) ? res.items : [] };
      }
      if (adapter) {
        const res = await adapter.search({
          query: queryInput.query.trim(),
          top_k: topK,
          user_context: userContext,
        });
        return {
          persona,
          queryInput,
          items: res.items.map((item, idx) => ({
            item_id: item.item_id,
            title: item.title && item.title.trim() ? item.title : item.item_id,
            category: item.category ?? null,
            image_url: item.image_url ?? null,
            price: item.price ?? null,
            attrs: item.attributes ?? null,
            score: typeof item.score === "number" ? item.score : null,
            rank: typeof item.rank === "number" && item.rank >= 1 ? item.rank : idx + 1,
          })),
        };
      }
      return { persona, queryInput, items: queryInput.items ?? [] };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      failedQueries.push({ query: queryInput.query, error: message });
      return { persona, queryInput, items: [] as RoundInputItem[] };
    }
  });

  const queryRows = new Map<string, EvalQueryRow>();
  for (const q of normalizedQueries) {
    const row = await deps.ensureQuery(db, {
      tenantId,
      projectId: project.id,
      text: q.query,
      category: q.category ?? null,
      dailyPv: q.daily_pv ?? null,
      now,
    });
    queryRows.set(q.query.trim(), row);
  }
  const queryIds = [...queryRows.values()].map((r) => r.id);

  const roundId = randomId("evr");
  const status = input.status ?? "draft";
  const roundConfig = JSON.stringify({
    ...(input.config ?? {}),
    eval_mode: "persona",
    persona_ids: personas.map((p) => p.id),
    ...(querySetId ? { query_set_id: querySetId, query_set_name: querySetName } : {}),
    query_ids: queryIds,
  });
  await db.run(
    `INSERT INTO eval_rounds
      (id, tenant_id, project_id, name, status, mode, source_mode, connector_id, config, created_at, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      roundId,
      tenantId,
      project.id,
      input.name.trim(),
      status,
      input.mode ?? "human",
      sourceMode,
      connectorMeta?.id ?? null,
      roundConfig,
      now,
      null,
    ],
  );

  const reusedJudgments: EvalJudgment[] = [];
  const reuseGold = input.reuse_gold_labels === true;

  for (const outcome of outcomes) {
    const qRow = queryRows.get(outcome.queryInput.query.trim())!;
    const inserted = await deps.insertRoundItems(db, {
      tenantId,
      projectId: project.id,
      roundId,
      queryId: qRow.id,
      project,
      items: outcome.items,
      personaId: outcome.persona.id,
      now,
    });
    if (reuseGold) {
      for (const item of inserted) {
        const gold = await db.get<{ grade: number; version: number }>(
          `SELECT grade, version FROM eval_gold_labels
           WHERE project_id = ? AND query_id = ? AND item_id = ? AND fingerprint = ? AND active = ?
           ORDER BY version DESC LIMIT 1`,
          [project.id, qRow.id, item.item_id, item.fingerprint, true],
        );
        if (gold) {
          const j = await deps.submitJudgment(db, {
            tenantId,
            roundId,
            itemRowId: item.id,
            source: "reused",
            grade: Number(gold.grade),
            reason: `复用自第 ${gold.version} 版标签`,
          });
          reusedJudgments.push(j);
        }
      }
    }
  }

  void ({} as EvalRoundRow);
  void failedQueries;
  return { roundId, reusedJudgments };
}
