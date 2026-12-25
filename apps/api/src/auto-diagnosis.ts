import type {
  CaseAutoDiagnoser,
  AutoDiagnosisEvidence,
  AutoDiagnosisMetrics,
} from "@verqua/cases";
import {
  ProjectAdapterError,
  type PlatformDatabase,
  type ProjectAdapterResolver,
} from "@verqua/platform";
import type { RuleSource, RulesService } from "@verqua/rules";
import { normalizeQuery, queryHash } from "@verqua/shared";
import type { TelemetryService } from "@verqua/telemetry";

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

function utcDayStart(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

async function fetchMetrics(
  telemetry: TelemetryService,
  input: { tenantId: string; projectId: string; query: string; now: Date },
): Promise<AutoDiagnosisMetrics> {
  const today = utcDayStart(input.now);
  const from = new Date(today - 6 * 24 * 60 * 60 * 1000).toISOString();
  const to = new Date(today + 24 * 60 * 60 * 1000).toISOString();
  try {
    const result = await telemetry.getQueryMetrics({
      tenantId: input.tenantId,
      projectId: input.projectId,
      query: input.query,
      from,
      to,
      granularity: "day",
    });
    const item = result.items[0];
    const window = { from, to, granularity: "day" as const };
    if (!item || !item.known || item.buckets.length === 0) {
      return {
        known: false,
        pv: null,
        clicks: null,
        conversions: null,
        ctr: null,
        cvr: null,
        zero_result_rate: null,
        sources: item?.provenance.sources ?? [],
        window,
        updated_at: item?.provenance.updated_at ?? null,
        reason: "no_data",
      };
    }
    const bySource = new Map<string, typeof item.buckets>();
    for (const bucket of item.buckets) {
      const list = bySource.get(bucket.source) ?? [];
      list.push(bucket);
      bySource.set(bucket.source, list);
    }
    let bestSource = "";
    let bestPv = -1;
    for (const [source, buckets] of bySource) {
      const pv = buckets.reduce((sum, bucket) => sum + bucket.pv, 0);
      if (pv > bestPv || (pv === bestPv && source < bestSource)) {
        bestPv = pv;
        bestSource = source;
      }
    }
    const buckets = bySource.get(bestSource) ?? [];
    const pv = buckets.reduce((sum, bucket) => sum + bucket.pv, 0);
    const clicks = buckets.reduce((sum, bucket) => sum + bucket.clicks, 0);
    const conversions = buckets.reduce((sum, bucket) => sum + bucket.conversions, 0);
    const zeroResults = buckets.reduce((sum, bucket) => sum + bucket.zero_result_count, 0);
    const updatedAt = buckets.reduce<string | null>(
      (latest, bucket) =>
        latest === null || bucket.updated_at > latest ? bucket.updated_at : latest,
      null,
    );
    return {
      known: true,
      pv,
      clicks,
      conversions,
      ctr: pv > 0 ? clicks / pv : 0,
      cvr: pv > 0 ? conversions / pv : 0,
      zero_result_rate: pv > 0 ? zeroResults / pv : 0,
      sources: item.provenance.sources,
      window,
      updated_at: updatedAt,
    };
  } catch {
    return {
      known: false,
      pv: null,
      clicks: null,
      conversions: null,
      ctr: null,
      cvr: null,
      zero_result_rate: null,
      sources: [],
      window: { from, to, granularity: "day" },
      updated_at: null,
      reason: "metrics_unavailable",
    };
  }
}

export function createCaseAutoDiagnoser(deps: {
  db: PlatformDatabase;
  adapterResolver: ProjectAdapterResolver;
  rulesService: RulesService;
  telemetry: TelemetryService;
  now?: () => Date;
}): CaseAutoDiagnoser {
  const nowFn = deps.now ?? (() => new Date());
  return {
    async diagnose(input): Promise<AutoDiagnosisEvidence> {
      const env = input.env ?? "primary";
      const now = nowFn();
      const hash = queryHash(input.query);
      let connector: { name?: string; type?: string } | null = null;
      let snapshotItems: Array<Record<string, unknown>> = [];
      let effectiveQuery = input.query;
      let expandedQueries: string[] = [];
      let matchedRules: Array<Record<string, unknown>> = [];
      let rulesetVersion: string | null = null;
      let rulesetInfo: {
        id: string | null;
        slug: string | null;
        name: string | null;
      } | null = null;
      let pipelineInfo: {
        profile_id: string | null;
        slug: string | null;
        name: string | null;
        version: string | null;
      } | null = null;
      let warnings: unknown[] | undefined;
      try {
        const pipelineRow = await deps.db.get<{
          id: string;
          slug: string;
          name: string;
          active_version: string | null;
        }>(
          `SELECT id, slug, name, active_version FROM rule_pipeline_profiles
           WHERE tenant_id = ? AND project_id = ? AND active_version IS NOT NULL
           ORDER BY updated_at DESC LIMIT 1`,
          [input.tenantId, input.projectId],
        );
        if (pipelineRow) {
          pipelineInfo = {
            profile_id: pipelineRow.id,
            slug: pipelineRow.slug,
            name: pipelineRow.name,
            version: pipelineRow.active_version,
          };
        }
      } catch {
        pipelineInfo = null;
      }
      try {
        const resolved = await deps.adapterResolver.resolve({
          tenantId: input.tenantId,
          projectId: input.projectId,
          env,
        });
        connector = { name: resolved.connector.name, type: resolved.connector.type };
        let usedPreview = false;
        try {
          const rulesets = await deps.rulesService.listRulesets(input.tenantId, {
            project_id: input.projectId,
          });
          const activeRuleset =
            rulesets.find((ruleset) => Boolean(ruleset.active_ruleset_version)) ?? null;
          const ruleItems = activeRuleset
            ? await deps.rulesService.listRules(input.tenantId, activeRuleset.id)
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
          const preview = await deps.rulesService.preview({
            rules,
            query: input.query,
            top_k: 10,
            tenant_id: input.tenantId,
            project_id: input.projectId,
            env,
            adapter: resolved.adapter,
            now,
            ruleset_id: activeRuleset?.id ?? "rs_none",
            ruleset_slug: activeRuleset?.slug ?? "none",
            ruleset_version:
              activeRuleset?.active_ruleset_version ?? "no-active-ruleset",
            status: "active",
          });
          const result = preview.result;
          snapshotItems = result.items.map((item, index) => ({
            rank: item.rank ?? index + 1,
            item_id: item.item_id,
            title: item.title ?? "",
            score: item.score ?? 0,
            category: item.category ?? null,
            price: item.price ?? null,
          }));
          effectiveQuery = result.effective_query ?? input.query;
          expandedQueries = result.expanded_queries ?? [];
          warnings = result.warnings;
          rulesetVersion = activeRuleset?.active_ruleset_version ?? null;
          if (activeRuleset) {
            rulesetInfo = {
              id: activeRuleset.id,
              slug: activeRuleset.slug ?? null,
              name: activeRuleset.name ?? null,
            };
          }
          const normalizedQuery = normalizeQuery(input.query);
          const nowMs = now.getTime();
          matchedRules = rules
            .filter((rule) => {
              if (rule.enabled === false) return false;
              if (rule.starts_at && Date.parse(rule.starts_at) > nowMs) return false;
              if (rule.expires_at && Date.parse(rule.expires_at) <= nowMs) return false;
              return ruleMatchesQuery(rule, normalizedQuery);
            })
            .map((rule) => ({
              id: rule.id,
              type: rule.type,
              match_pattern: rule.match_pattern,
              priority: rule.priority,
            }));
          usedPreview = true;
        } catch {
          // Rules preview failure falls back to a raw adapter search.
        }
        if (!usedPreview) {
          const search = await resolved.adapter.search({ query: input.query, top_k: 10 });
          snapshotItems = (search.items ?? []).map((item, index) => ({
            rank: item.rank ?? index + 1,
            item_id: item.item_id,
            title: item.title ?? "",
            score: item.score ?? 0,
            category: item.category ?? null,
            price: item.price ?? null,
          }));
        }
      } catch (error) {
        if (error instanceof ProjectAdapterError) {
          throw new Error(`${error.code}: ${error.message}`);
        }
        throw error;
      }
      const metrics = await fetchMetrics(deps.telemetry, {
        tenantId: input.tenantId,
        projectId: input.projectId,
        query: input.query,
        now,
      });
      return {
        query: input.query,
        query_hash: hash,
        env,
        snapshot_items: snapshotItems,
        result_count: snapshotItems.length,
        effective_query: effectiveQuery,
        expanded_queries: expandedQueries,
        matched_rules: matchedRules,
        connector,
        ruleset_version: rulesetVersion,
        ...(rulesetInfo ? { ruleset: rulesetInfo } : {}),
        ...(pipelineInfo ? { pipeline: pipelineInfo } : {}),
        ...(warnings !== undefined ? { warnings } : {}),
        metrics,
      };
    },
  };
}
