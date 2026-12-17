import type { Context, Hono } from "hono";
import {
  parseEnabledModules,
  ProjectAdapterError,
  requireAuth,
  resolveTenantProject,
  type PlatformDatabase,
  type PlatformEnv,
  type ProjectAdapterResolver,
} from "@verqua/platform";
import type { RulesService, RuleSource } from "@verqua/rules";
import { normalizeQuery, queryHash } from "@verqua/shared";

interface WorkbenchDeps {
  db: PlatformDatabase;
  sessionSecret: string;
  now?: () => Date;
  adapterResolver: ProjectAdapterResolver;
  rulesService: RulesService;
}

function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function ruleMatchesQuery(rule: RuleSource, normalizedQuery: string): boolean {
  const pattern = normalizeQuery(rule.match_pattern ?? "");
  switch (rule.match_mode) {
    case "any":
      return true;
    case "exact":
      return pattern === normalizedQuery;
    case "contains":
      return normalizedQuery.includes(pattern);
    case "regex":
      try {
        return new RegExp(pattern, "iu").test(normalizedQuery);
      } catch {
        return false;
      }
    default:
      return false;
  }
}

export function registerWorkbenchRoutes(
  app: Hono<PlatformEnv>,
  deps: WorkbenchDeps,
): void {
  const db = deps.db;
  const auth = requireAuth({
    db,
    sessionSecret: deps.sessionSecret,
    ...(deps.now ? { now: deps.now } : {}),
  });

  const handler = async (c: Context<PlatformEnv>) => {
    const tenant = c.get("tenant");
    const query = (c.req.query("query") ?? "").trim();
    if (!query) return c.json({ error: "invalid_request", field: "query" }, 400);
    const envParam = c.req.query("env") ?? "primary";
    if (envParam !== "primary" && envParam !== "staging") {
      return c.json({ error: "invalid_request", field: "env" }, 400);
    }
    const project = await resolveTenantProject(
      db,
      tenant.id,
      c.req.query("project_id"),
    );
    if (!project) return c.json({ error: "project_not_found" }, 404);

    const enabled = new Set(parseEnabledModules(tenant.enabled_modules));
    const hash = queryHash(query);
    const now = deps.now ? deps.now() : new Date();

    /* ---------------- Engine + rules + blocklist ---------------- */
    let engine: Record<string, unknown>;
    try {
      const resolved = await deps.adapterResolver.resolve({
        tenantId: tenant.id,
        projectId: project.id,
        env: envParam,
      });
      const rulesets = await deps.rulesService.listRulesets(tenant.id, {
        project_id: project.id,
      });
      const activeRuleset =
        rulesets.find((ruleset) => Boolean(ruleset.active_ruleset_version)) ?? null;
      const ruleItems = activeRuleset
        ? await deps.rulesService.listRules(tenant.id, activeRuleset.id)
        : [];
      const rules: RuleSource[] = ruleItems
        .filter((item) => item.enabled)
        .map((item) => ({
          id: item.id,
          type: item.type,
          match_mode: item.match.mode as RuleSource["match_mode"],
          match_pattern: item.match.pattern,
          priority: item.priority,
          payload: item.payload,
          starts_at: item.starts_at,
          expires_at: item.expires_at,
          enabled: item.enabled,
        }));
      const before = await resolved.adapter.search({ query, top_k: 10 });
      const preview = await deps.rulesService.preview({
        rules,
        query,
        top_k: 10,
        tenant_id: tenant.id,
        project_id: project.id,
        env: envParam,
        adapter: resolved.adapter,
        now,
        ruleset_id: activeRuleset?.id ?? "rs_none",
        ruleset_slug: activeRuleset?.slug ?? "none",
        ruleset_version:
          activeRuleset?.active_ruleset_version ?? "no-active-ruleset",
        status: "active",
      });
      const result = preview.result;
      const normalizedQuery = normalizeQuery(query);
      const nowMs = now.getTime();
      const matchedRules = rules
        .filter((rule) => {
          if (rule.enabled === false) return false;
          if (rule.starts_at && Date.parse(rule.starts_at) > nowMs) return false;
          if (rule.expires_at && Date.parse(rule.expires_at) <= nowMs) return false;
          return ruleMatchesQuery(rule, normalizedQuery);
        })
        .map((rule) => ({
          id: rule.id,
          type: rule.type,
          match_mode: rule.match_mode,
          match_pattern: rule.match_pattern,
          priority: rule.priority,
        }));
      engine = {
        connector: resolved.connector,
        ruleset_version: activeRuleset?.active_ruleset_version ?? null,
        blocklist_version: result.blocklist_version,
        matched_rules: matchedRules,
        blocklist_blocked:
          Boolean(result.policy_blocked) ||
          (result.blocked_item_ids?.length ?? 0) > 0,
        blocked_item_ids: result.blocked_item_ids ?? [],
        before_items: (before.items ?? []).map((item, index) => ({
          item_id: item.item_id,
          title: item.title ?? "",
          score: item.score ?? 0,
          rank: item.rank ?? index + 1,
          category: item.category ?? "",
          price: item.price ?? null,
        })),
        after_items: result.items.map((item) => ({
          item_id: item.item_id,
          title: item.title,
          score: item.score,
          rank: item.rank,
          category: item.category,
          price: item.price,
        })),
        effective_query: result.effective_query,
        expanded_queries: result.expanded_queries,
        warnings: result.warnings,
      };
    } catch (error) {
      const code =
        error instanceof ProjectAdapterError
          ? error.code
          : typeof (error as { code?: unknown })?.code === "string"
            ? String((error as { code: string }).code)
            : "engine_error";
      const message = error instanceof Error ? error.message : undefined;
      engine = {
        error: code,
        ...(message ? { message } : {}),
        connector: null,
        ruleset_version: null,
        blocklist_version: null,
        matched_rules: [],
        blocklist_blocked: false,
        blocked_item_ids: [],
        before_items: [],
        after_items: [],
        effective_query: query,
        expanded_queries: [],
      };
    }

    /* ---------------- Cases ---------------- */
    let cases: Record<string, unknown> = {
      enabled: enabled.has("cases"),
      items: [],
      clusters: [],
    };
    if (enabled.has("cases")) {
      const caseRows = await db.all<Record<string, unknown>>(
        `SELECT * FROM case_items
         WHERE tenant_id = ? AND project_id = ? AND query_hash = ?
         ORDER BY created_at DESC, id ASC`,
        [tenant.id, project.id, hash],
      );
      const clusterIds = [
        ...new Set(
          caseRows
            .map((row) => row.cluster_id)
            .filter((id): id is string => typeof id === "string" && id.length > 0),
        ),
      ];
      let clusters: Array<Record<string, unknown>> = [];
      if (clusterIds.length > 0) {
        const placeholders = clusterIds.map(() => "?").join(", ");
        const clusterRows = await db.all<Record<string, unknown>>(
          `SELECT * FROM case_clusters
           WHERE tenant_id = ? AND project_id = ? AND id IN (${placeholders})
           ORDER BY affected_pv DESC, created_at DESC`,
          [tenant.id, project.id, ...clusterIds],
        );
        clusters = clusterRows.map((row) => ({
          id: row.id,
          project_id: row.project_id,
          title: row.title,
          status: row.status,
          signal_bucket: row.signal_bucket,
          root_cause_category: row.root_cause_category,
          root_cause_summary: row.root_cause_summary,
          recommendation: row.recommendation,
          affected_pv: Number(row.affected_pv ?? 0),
          case_count: Number(row.case_count ?? 0),
          created_at: row.created_at,
          updated_at: row.updated_at,
        }));
      }
      cases = {
        enabled: true,
        items: caseRows.map((row) => ({
          id: row.id,
          project_id: row.project_id,
          query: row.query,
          query_hash: row.query_hash,
          title: row.title,
          description: row.description,
          source: row.source,
          status: row.status,
          severity: row.severity,
          signal_type: row.signal_type,
          affected_pv: Number(row.affected_pv ?? 0),
          symptom_tags: safeJson<string[]>(String(row.symptom_tags_json ?? "[]"), []),
          reasons: safeJson<string[]>(String(row.reasons_json ?? "[]"), []),
          cluster_id: row.cluster_id,
          created_at: row.created_at,
          updated_at: row.updated_at,
        })),
        clusters,
      };
    }

    /* ---------------- Experiments ---------------- */
    let experiments: Record<string, unknown> = {
      enabled: enabled.has("experiments"),
      items: [],
    };
    if (enabled.has("experiments")) {
      const rows = await db.all<Record<string, unknown>>(
        `SELECT * FROM exp_experiments
         WHERE tenant_id = ? AND project_id = ? AND status = 'running'
         ORDER BY created_at ASC, id ASC`,
        [tenant.id, project.id],
      );
      const items = [];
      for (const row of rows) {
        const variantRows = await db.all<Record<string, unknown>>(
          `SELECT id, variant_key, name, sub_start, sub_end, is_control, ruleset_version, payload
           FROM exp_variants WHERE experiment_id = ? ORDER BY sub_start ASC, id ASC`,
          [row.id],
        );
        items.push({
          id: row.id,
          project_id: row.project_id,
          layer_id: row.layer_id,
          name: row.name,
          description: row.description,
          status: row.status,
          range_start: Number(row.range_start ?? 0),
          range_end: Number(row.range_end ?? 10000),
          assignment_unit: row.assignment_unit,
          targeting: safeJson(row.targeting as string | null, {}),
          trigger: safeJson(row.trigger as string | null, { type: "always" }),
          query_set: safeJson(row.query_set as string | null, null),
          config_version: Number(row.config_version ?? 1),
          variants: variantRows.map((variant) => ({
            id: variant.id,
            variant_key: variant.variant_key,
            name: variant.name,
            sub_start: Number(variant.sub_start ?? 0),
            sub_end: Number(variant.sub_end ?? 10000),
            is_control: Boolean(variant.is_control),
            ruleset_version: variant.ruleset_version,
            payload: safeJson(variant.payload as string | null, {}),
          })),
        });
      }
      experiments = { enabled: true, items };
    }

    /* ---------------- Eval ---------------- */
    let evalSection: Record<string, unknown> = {
      enabled: enabled.has("eval"),
      queries: [],
      judgments: [],
    };
    if (enabled.has("eval")) {
      const queryRows = await db.all<Record<string, unknown>>(
        `SELECT id, tenant_id, project_id, text, query_hash, category, daily_pv, created_at
         FROM eval_queries WHERE tenant_id = ? AND project_id = ? AND query_hash = ?
         ORDER BY created_at DESC, id ASC`,
        [tenant.id, project.id, hash],
      );
      const queryIds = queryRows.map((row) => String(row.id));
      let judgments: Array<Record<string, unknown>> = [];
      if (queryIds.length > 0) {
        const placeholders = queryIds.map(() => "?").join(", ");
        const rows = await db.all<Record<string, unknown>>(
          `SELECT j.*, q.text AS query_text, q.query_hash AS query_hash
           FROM eval_judgments j
           INNER JOIN eval_queries q ON q.id = j.query_id
           WHERE j.tenant_id = ? AND j.query_id IN (${placeholders})
           ORDER BY j.created_at DESC, j.id DESC LIMIT 50`,
          [tenant.id, ...queryIds],
        );
        judgments = rows.map((row) => ({
          id: row.id,
          round_id: row.round_id,
          query_id: row.query_id,
          query_text: row.query_text,
          query_hash: row.query_hash,
          item_row_id: row.item_row_id,
          source: row.source,
          grade: Number(row.grade ?? 0),
          reason: row.reason,
          confidence: row.confidence === null ? null : Number(row.confidence),
          symptom_tags: safeJson<string[]>(String(row.symptom_tags ?? "[]"), []),
          annotator_id: row.annotator_id,
          llm_config_id: row.llm_config_id,
          created_at: row.created_at,
        }));
      }
      evalSection = {
        enabled: true,
        queries: queryRows.map((row) => ({
          id: row.id,
          text: row.text,
          query_hash: row.query_hash,
          category: row.category,
          daily_pv: row.daily_pv === null ? null : Number(row.daily_pv),
          created_at: row.created_at,
        })),
        judgments,
      };
    }

    return c.json({
      project_id: project.id,
      query,
      query_hash: hash,
      env: envParam,
      engine,
      cases,
      experiments,
      eval: evalSection,
    });
  };

  app.get("/v1/platform/workbench/query", auth, handler);
  app.get("/api/platform/workbench/query", auth, handler);
}
