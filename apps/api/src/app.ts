import { Hono } from "hono";
import type { LanguageModel } from "ai";
import { CasesService, createCasesRoutes } from "@verqua/cases";
import { createEvalRoutes, createRound } from "@verqua/eval";
import {
  ExperimentError,
  createExperimentReportCache,
  createExperimentRoutes,
} from "@verqua/experiments";
import {
  ChangeRequestService,
  DomainEventBus,
  buildActiveSearchKeysDelivery,
  buildRankingProvidersFromDelivered,
  createPlatformRoutes,
  createProjectAdapterResolver,
  ensureClusterQuerySet,
  loadQuerySetQueries,
  resolveProjectConnectorSchema,
  type EncryptionKeyInput,
  type LlmClient,
  type PlatformDatabase,
  type PlatformEnv,
  type RankingEndpointRow,
} from "@verqua/platform";
import {
  RulesService,
  buildRuleScopeOptions,
  createRulesRoutes,
  getEligibleOptions,
  type AutopilotClusterContext,
  type AutopilotPorts,
  resolveProjectDefaultPipeline,
} from "@verqua/rules";
import { getDemoCatalog } from "@verqua/demo-search";
import { TelemetryService, createTelemetryRoutes, recordTelemetryUserEvents, sampleTelemetryUserProfiles } from "@verqua/telemetry";
import { registerPersonalizationRoutes } from "./personalization/routes.js";
import {
  buildDeliveredPersonalizationConfig,
  buildDeliveredUserProfile,
} from "./personalization/service.js";
import { createGateReplayResolver } from "./gate-replay.js";
import { createEvalComparisonReplay } from "./eval-comparison-replay.js";
import { createTenantLlmResolver } from "./tenant-llm.js";
import { createCaseAutoDiagnoser } from "./auto-diagnosis.js";
import { buildPipelineOverview } from "./pipeline-overview.js";
import { registerOverviewRoutes } from "./overview-command-center.js";
import { registerApprovalInboxRoutes } from "./approval-inbox.js";
import { registerAssistantRoutes } from "./assistant/routes.js";
import { registerRankingRoutes } from "./ranking/routes.js";
import {
  computeRankingEndpointsEtag,
  listDeliveredRankingEndpoints,
} from "./ranking/service.js";
import { registerSuggestRoutes } from "./suggest/routes.js";
import {
  computeSuggestDeliveryEtag,
  getSuggestConfigRow,
  toDeliveredSuggestConfig,
} from "./suggest/service.js";
import { registerQuRoutes } from "./qu/routes.js";
import {
  computeQuDeliveryEtag,
  toDeliveredQuConfig,
} from "./qu/service.js";
import { registerAiAnswerRoutes } from "./ai-answer/routes.js";
import { registerAiAnswerEvalRoutes } from "./ai-answer/eval-routes.js";
import {
  buildDeliveredAiAnswerConfig,
  computeAiAnswerDeliveryEtag,
} from "./ai-answer/service.js";
import { registerWorkbenchRoutes } from "./workbench.js";
import {
  bootstrapApi,
  type ApiBootstrapOptions,
  type ApiRuntime,
  type ApiRuntimeServices,
} from "./bootstrap.js";

export interface ApiAppDependencies {
  db: PlatformDatabase;
  sessionSecret: string;
  encryptionKey: EncryptionKeyInput;
  bus?: DomainEventBus;
  now?: () => Date;
  fetchImpl?: typeof fetch;
  llmClient?: LlmClient | null;
  assistantModel?: LanguageModel | null;
  cascadeSecondaryClient?: LlmClient | null;
  calibrationKappaThreshold?: number;
  confidenceThreshold?: number;
  trainerUrl?: string;
  assistantStreaming?: boolean;
  services?: Partial<ApiRuntimeServices>;
  /**
   * Register the eval `rules.gate.requested` consumer in `createEvalRoutes`.
   * Bootstrap wires it explicitly, so `createApi` passes false to avoid
   * double-subscribing.
   */
  registerEvents?: boolean;
}

export interface ApiRuntimeWithApp extends ApiRuntime {
  app: Hono<PlatformEnv>;
}

const MOUNTED_MODULES = [
  "platform",
  "telemetry",
  "eval",
  "cases",
  "rules",
  "experiments",
] as const;

export function createApiApp(deps: ApiAppDependencies): Hono<PlatformEnv> {
  const bus =
    deps.bus ??
    new DomainEventBus({
      db: deps.db,
      encryptionKey: deps.encryptionKey,
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      ...(deps.now ? { now: deps.now } : {}),
    });

  const adapterResolver = createProjectAdapterResolver({
    db: deps.db,
    encryptionKey: deps.encryptionKey,
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  });
  const tenantLlmResolver = createTenantLlmResolver({
    db: deps.db,
    encryptionKey: deps.encryptionKey,
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  });

  const casesService =
    deps.services?.cases ??
    new CasesService({
      db: deps.db,
      eventBus: bus,
      llmClientResolver: tenantLlmResolver,
      ...(deps.llmClient !== undefined ? { llmClient: deps.llmClient } : {}),
      ...(deps.now ? { now: deps.now } : {}),
    });
  casesService.runtime.llmClientResolver ??= tenantLlmResolver;

  const toClusterContext = async (
    tenantId: string,
    cluster: {
      cluster_id: string;
      title: string;
      status: string;
      signal_bucket: string;
      root_cause_category: string | null;
      root_cause_summary: string | null;
      confidence: number | null;
      recommendation: string | null;
      affected_pv: number;
      case_count: number;
      representative_queries: Array<{
        case_id: string;
        query: string;
        query_hash: string;
        affected_pv: number;
      }>;
      linked_ruleset_version: string | null;
      linked_experiment_id: string | null;
      project_id: string;
    },
  ): Promise<AutopilotClusterContext> => {
    const querySetId = await ensureClusterQuerySet(deps.db, {
      tenantId,
      projectId: cluster.project_id,
      clusterId: cluster.cluster_id,
      name: `${cluster.title} 代表查询`,
      queries: cluster.representative_queries.map((entry) => ({
        query: entry.query,
        daily_pv: entry.affected_pv,
      })),
    }).catch(() => null);
    return {
      cluster_id: cluster.cluster_id,
      title: cluster.title,
      status: cluster.status,
      signal_bucket: cluster.signal_bucket,
      root_cause_category: cluster.root_cause_category,
      root_cause_summary: cluster.root_cause_summary,
      confidence: cluster.confidence,
      recommendation: cluster.recommendation,
      affected_pv: cluster.affected_pv,
      case_count: cluster.case_count,
      representative_queries: cluster.representative_queries.map((entry) => ({
        query: entry.query,
        case_id: entry.case_id,
        query_hash: entry.query_hash,
        affected_pv: entry.affected_pv,
      })),
      ...(querySetId ? { query_set_id: querySetId } : {}),
      linked_ruleset_version: cluster.linked_ruleset_version,
      linked_experiment_id: cluster.linked_experiment_id,
    };
  };

  const autopilotPorts: AutopilotPorts = {
    getCluster: async (tenantId, projectId, clusterId) => {
      try {
        const cluster = await casesService.getCluster(tenantId, clusterId);
        if (cluster.project_id !== projectId) return null;
        return await toClusterContext(tenantId, cluster);
      } catch {
        return null;
      }
    },
    listActiveClusters: async (tenantId, projectId) => {
      const clusters = await casesService.listClusters(tenantId, {
        project_id: projectId,
        status: "open,attributed,fixing",
        sort: "affected_pv_desc",
        limit: 200,
      });
      const out: AutopilotClusterContext[] = [];
      for (const cluster of clusters) {
        out.push(await toClusterContext(tenantId, cluster));
      }
      return out;
    },
    validateExperiment: async (tenantId, projectId, experimentId) => {
      const row = await deps.db.get<{ id: string }>(
        "SELECT id FROM exp_experiments WHERE id = ? AND tenant_id = ? AND project_id = ?",
        [experimentId, tenantId, projectId],
      );
      return Boolean(row);
    },
  };

  const rulesService =
    deps.services?.rules ??
    new RulesService({
      db: deps.db,
      eventBus: bus,
      adapterResolver,
      autopilotPorts,
      llmClientResolver: tenantLlmResolver,
      ...(deps.llmClient !== undefined ? { llmClient: deps.llmClient } : {}),
      ...(deps.now ? { now: deps.now } : {}),
    });
  rulesService.runtime.llmClientResolver ??= tenantLlmResolver;
  if (deps.services?.rules) {
    rulesService.runtime.autopilotPorts = autopilotPorts;
  }
  rulesService.runtime.quConfigResolver = (tenantId, projectId) =>
    toDeliveredQuConfig(deps.db, deps.encryptionKey, tenantId, projectId);

  const telemetryService =
    deps.services?.telemetry ??
    new TelemetryService({
      db: deps.db,
      encryptionKey: deps.encryptionKey,
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      ...(deps.now ? { now: deps.now } : {}),
    });
  const changeRequests = new ChangeRequestService({
    db: deps.db,
    ...(deps.now ? { now: deps.now } : {}),
  });
  telemetryService.registerChangeHandlers(changeRequests);

  const platformRoutes = createPlatformRoutes({
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    encryptionKey: deps.encryptionKey,
    changeRequests,
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  });

  const telemetryRoutes = createTelemetryRoutes({
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    encryptionKey: deps.encryptionKey,
    changeRequests,
    service: telemetryService,
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  });

  const gateReplayResolver = createGateReplayResolver({
    adapterResolver,
    rulesService,
  });

  const evalRoutes = createEvalRoutes({
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    bus,
    encryptionKey: deps.encryptionKey,
    adapterResolver,
    gateReplayResolver,
    sampleTelemetryProfiles: async (tenantId, projectId, opts) => {
      const snapshots = await sampleTelemetryUserProfiles(deps.db, {
        tenantId,
        projectId,
        ...(opts.cohort
          ? { cohort: opts.cohort as "cold_start" | "warm" | "active" }
          : {}),
        ...(opts.limit !== undefined ? { limit: opts.limit } : {}),
      });
      return snapshots.map((snap) => ({
        profile: snap.profile,
        cohort: snap.cohort,
        user_id_hash: snap.user_id_hash,
      }));
    },
    personaSerpExecutor: async ({ tenantId, projectId, query, userContext, topK, env }) => {
      const resolvedPipeline = await resolveProjectDefaultPipeline(
        rulesService.runtime,
        tenantId,
        projectId,
      );
      const preview = await rulesService.preview({
        query,
        top_k: topK,
        tenant_id: tenantId,
        project_id: projectId,
        rules: [],
        user_context: userContext as Record<string, unknown>,
        pipeline: resolvedPipeline.definition,
        ...(env ? { env } : {}),
      });
      const traces = preview.result.stage_traces ?? [];
      const persByItem = new Map<string, { base_rank: number; personalization_delta: number; personalization_reasons: string[] }>();
      for (const t of traces) {
        for (const pi of t.personalization_items ?? []) {
          persByItem.set(pi.item_id, {
            base_rank: pi.base_rank,
            personalization_delta: pi.personalization_delta,
            personalization_reasons: pi.personalization_reasons,
          });
        }
      }
      return {
        items: preview.result.items.map((item, idx) => {
          const pTrace = persByItem.get(item.item_id);
          return {
            item_id: item.item_id,
            title: item.title || item.item_id,
            category: item.category ?? null,
            image_url: item.image_url || null,
            price: item.price ?? null,
            attrs: item.attributes ?? {},
            score: item.score,
            rank: typeof item.rank === "number" && item.rank >= 1 ? item.rank : idx + 1,
            ...(pTrace
              ? {
                  personalization_meta: {
                    base_rank: pTrace.base_rank,
                    personalization_delta: pTrace.personalization_delta,
                    reasons: pTrace.personalization_reasons,
                  },
                }
              : { personalization_meta: { base_rank: idx + 1 } }),
          };
        }),
      };
    },
    metricsReader: telemetryService.createMetricsReader(),
    resolveClusterQueries: async ({ tenantId, projectId, clusterId }) => {
      try {
        const cluster = await casesService.getCluster(tenantId, clusterId);
        if (cluster.project_id !== projectId) {
          return { ok: false as const, reason: "cross_project" as const };
        }
        const members = await casesService.listCases(tenantId, {
          project_id: projectId,
          cluster_id: clusterId,
          limit: 500,
        });
        const hashes = new Set<string>();
        for (const member of members) {
          if (member.query_hash) hashes.add(member.query_hash);
        }
        for (const rep of cluster.representative_queries ?? []) {
          if (rep.query_hash) hashes.add(rep.query_hash);
        }
        return {
          ok: true as const,
          cluster: {
            cluster_id: cluster.cluster_id,
            title: cluster.title,
            query_hashes: [...hashes],
          },
        };
      } catch {
        return { ok: false as const, reason: "not_found" as const };
      }
    },
    comparisonReplay: createEvalComparisonReplay({
      adapterResolver,
      rulesService,
    }),
    liveTargetResolver: async ({ tenantId, projectId }) => {
      try {
        const eligible = await getEligibleOptions(rulesService.runtime, tenantId, projectId);
        const mainRuleset = eligible.main_active_version
          ? eligible.rulesets.find(
              (entry) => entry.ruleset_version === eligible.main_active_version,
            )
          : null;
        return {
          pipeline: eligible.default_pipeline
            ? {
                profile_id: eligible.default_pipeline.profile_id,
                profile: eligible.default_pipeline.slug,
                name: eligible.default_pipeline.name,
                version: eligible.default_pipeline.version,
                is_system_preset: eligible.default_pipeline.is_system_preset,
              }
            : null,
          ruleset: eligible.main_active_version
            ? {
                ruleset_id: mainRuleset?.ruleset_id ?? null,
                name: mainRuleset?.ruleset_name ?? null,
                version: eligible.main_active_version,
              }
            : null,
        };
      } catch {
        return null;
      }
    },
    pushGateRegressionsToCases: async (input) => {
      const result = await casesService.importFromEval(
        input.tenantId,
        {
          project_id: input.projectId,
          round_id: input.roundId,
          gate_run_id: input.gateRunId,
          queries: input.queries.map((query) => ({
            query: query.query,
            query_hash: query.query_hash,
            avg_score: query.avg_score,
            zero_result: query.zero_result,
            symptom_tags: query.symptom_tags,
            reasons: query.reasons,
            daily_pv: query.daily_pv,
            top_k_items: query.top_k_items,
          })),
        },
        { type: "system", id: "eval" },
      );
      return {
        pushed: input.queries.length,
        cluster_ids: result.ingest.cluster_ids ?? [],
      };
    },
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.llmClient !== undefined ? { llmClient: deps.llmClient } : {}),
    ...(deps.cascadeSecondaryClient !== undefined
      ? { cascadeSecondaryClient: deps.cascadeSecondaryClient }
      : {}),
    ...(deps.calibrationKappaThreshold !== undefined
      ? { calibrationKappaThreshold: deps.calibrationKappaThreshold }
      : {}),
    ...(deps.confidenceThreshold !== undefined
      ? { confidenceThreshold: deps.confidenceThreshold }
      : {}),
    registerEvents: deps.registerEvents !== false,
  });

  const casesRoutes = createCasesRoutes({
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    eventBus: bus,
    service: casesService,
    autoDiagnosis: createCaseAutoDiagnoser({
      db: deps.db,
      adapterResolver,
      rulesService,
      telemetry: telemetryService,
      ...(deps.now ? { now: deps.now } : {}),
    }),
    metricsReader: telemetryService.createMetricsReader(),
    verificationLinks: {
      async resolveLinks(input) {
        const result: {
          ruleset_name?: string;
          ruleset_slug?: string;
          ruleset_status?: string;
          experiment_name?: string;
          experiment_status?: string;
        } = {};
        if (input.rulesetVersion) {
          const release = await deps.db.get<{
            status: string;
            ruleset_name: string | null;
            ruleset_slug: string | null;
          }>(
            `SELECT rr.status, rs.name AS ruleset_name, rs.slug AS ruleset_slug
             FROM rule_releases rr
             LEFT JOIN rule_sets rs ON rs.id = rr.ruleset_id AND rs.tenant_id = rr.tenant_id
             WHERE rr.tenant_id = ? AND rr.project_id = ? AND rr.ruleset_version = ?`,
            [input.tenantId, input.projectId, input.rulesetVersion],
          );
          if (release) {
            result.ruleset_status = release.status;
            if (release.ruleset_name) result.ruleset_name = release.ruleset_name;
            if (release.ruleset_slug) result.ruleset_slug = release.ruleset_slug;
          }
        }
        if (input.experimentId) {
          const experiment = await deps.db.get<{ name: string; status: string }>(
            "SELECT name, status FROM exp_experiments WHERE id = ? AND tenant_id = ? AND project_id = ?",
            [input.experimentId, input.tenantId, input.projectId],
          );
          if (experiment) {
            result.experiment_name = experiment.name;
            result.experiment_status = experiment.status;
          }
        }
        return Object.keys(result).length > 0 ? result : null;
      },
    },
    evalRounds: {
      async createRound(input) {
        const detail = await createRound(
          deps.db,
          input.tenantId,
          input.projectId,
          {
            name: input.name,
            mode: "human",
            source_mode: "manual",
            queries: input.queries.map((query) => ({
              query: query.query,
              ...(query.category !== undefined ? { category: query.category } : {}),
              ...(query.daily_pv !== undefined && query.daily_pv !== null
                ? { daily_pv: query.daily_pv }
                : {}),
              ...(query.items && query.items.length > 0
                ? {
                    items: query.items.map((item) => ({
                      item_id: item.item_id,
                      title: item.title,
                      ...(item.category !== undefined ? { category: item.category } : {}),
                      ...(item.price !== undefined ? { price: item.price } : {}),
                      rank: item.rank,
                    })),
                  }
                : {}),
            })),
          },
          { adapterResolver },
        );
        return { round_id: detail.round.id, query_count: detail.queries.length };
      },
    },
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.llmClient !== undefined ? { llmClient: deps.llmClient } : {}),
  });

  const rulesRoutes = createRulesRoutes({
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    eventBus: bus,
    service: rulesService,
    deliveryPersonalizationConfig: (tenantId, projectId) =>
      buildDeliveredPersonalizationConfig(deps.db, deps.encryptionKey, tenantId, projectId),
    deliveryUserProfile: (tenantId, projectId, userIdHash) =>
      buildDeliveredUserProfile(
        deps.db,
        tenantId,
        projectId,
        userIdHash,
        deps.now ? deps.now() : undefined,
      ),
    loadSandboxUserProfile: async (tenantId, projectId, userIdHash) => {
      const res = await buildDeliveredUserProfile(
        deps.db,
        tenantId,
        projectId,
        userIdHash,
        deps.now ? deps.now() : undefined,
      );
      return res.profile
        ? { profile: res.profile, ...(res.realtime_events ? { realtime_events: res.realtime_events } : {}) }
        : null;
    },
    sandboxBatchResolver: {
      resolveCluster: async ({ tenantId, clusterId, limit }) => {
        try {
          const cluster = await casesService.getCluster(tenantId, clusterId);
          return {
            projectId: cluster.project_id,
            title: cluster.title,
            queries: cluster.representative_queries
              .slice(0, limit)
              .map((entry) => ({ query: entry.query })),
          };
        } catch {
          return null;
        }
      },
      resolveQuerySet: async ({ tenantId, querySetId, limit }) => {
        const loaded = await loadQuerySetQueries(deps.db, tenantId, querySetId, limit);
        if (!loaded) return null;
        return {
          projectId: loaded.querySet.project_id,
          name: loaded.querySet.name,
          slug: loaded.querySet.slug,
          version: loaded.querySet.version,
          queries: loaded.queries.map((query) => ({ query })),
        };
      },
    },
    autopilotPorts,
    adapterResolver,
    pipelineOverview: (tenantId, projectId) =>
      buildPipelineOverview({
        db: deps.db,
        tenantId,
        projectId,
        rulesService,
        ...(deps.now ? { now: deps.now() } : {}),
      }),
    scopeOptions: async (tenantId, projectId) => {
      const base = buildRuleScopeOptions(getDemoCatalog());
      if (tenantId && projectId) {
        try {
          const schemaInfo = await resolveProjectConnectorSchema(deps.db, tenantId, projectId);
          return {
            ...base,
            schema_fields: schemaInfo.filterable_fields,
          };
        } catch {
          return base;
        }
      }
      return base;
    },
    listRankingEndpoints: async (tenantId, projectId) => {
      const rows = projectId
        ? await deps.db.all<RankingEndpointRow>(
            `SELECT * FROM ranking_endpoints WHERE tenant_id = ? AND project_id = ? ORDER BY updated_at DESC, id ASC`,
            [tenantId, projectId],
          )
        : await deps.db.all<RankingEndpointRow>(
            `SELECT * FROM ranking_endpoints WHERE tenant_id = ? ORDER BY updated_at DESC, id ASC`,
            [tenantId],
          );
      return rows.map((row) => ({
        slug: row.slug,
        name: row.name,
        stage_kind: (row.stage_kind === "rerank" ? "rerank" : "rank") as "rank" | "rerank",
        provider_mode: row.provider_mode,
        status: row.status,
        last_health_status: row.last_health_status ?? null,
        last_latency_ms: row.last_latency_ms ?? null,
      }));
    },
    resolveRankingProviders: async (tenantId, projectId) => {
      const delivered = await listDeliveredRankingEndpoints(
        deps.db,
        deps.encryptionKey,
        tenantId,
        projectId,
      );
      return buildRankingProvidersFromDelivered(delivered, {
        ...(deps.fetchImpl ? { fetch: deps.fetchImpl } : {}),
      });
    },
    deliveryRankingEndpoints: async (tenantId, projectId) => {
      const endpoints = await listDeliveredRankingEndpoints(
        deps.db,
        deps.encryptionKey,
        tenantId,
        projectId,
      );
      const etag = await computeRankingEndpointsEtag(endpoints);
      return { endpoints, etag };
    },
    deliverySuggestConfig: async (tenantId, projectId) => {
      let targetProjectId = projectId;
      if (!targetProjectId) {
        const defaultProj = await deps.db.get<{ id: string }>(
          `SELECT id FROM projects WHERE tenant_id = ? ORDER BY is_default DESC, created_at ASC LIMIT 1`,
          [tenantId],
        );
        targetProjectId = defaultProj?.id;
      }
      if (!targetProjectId) {
        const etag = await computeSuggestDeliveryEtag(null);
        return { config: null, etag };
      }
      const row = await getSuggestConfigRow(deps.db, tenantId, targetProjectId);
      const config = await toDeliveredSuggestConfig(row, targetProjectId, deps.encryptionKey);
      const etag = await computeSuggestDeliveryEtag(config);
      return { config, etag };
    },
    deliveryQuConfig: async (tenantId, projectId) => {
      let targetProjectId = projectId;
      if (!targetProjectId) {
        const defaultProj = await deps.db.get<{ id: string }>(
          `SELECT id FROM projects WHERE tenant_id = ? ORDER BY is_default DESC, created_at ASC LIMIT 1`,
          [tenantId],
        );
        targetProjectId = defaultProj?.id;
      }
      if (!targetProjectId) {
        const etag = await computeQuDeliveryEtag(null);
        return { config: null, etag };
      }
      const config = await toDeliveredQuConfig(deps.db, deps.encryptionKey, tenantId, targetProjectId);
      const etag = await computeQuDeliveryEtag(config);
      return { config, etag };
    },
    deliveryAiAnswerConfig: async (tenantId, projectId) => {
      let targetProjectId = projectId;
      if (!targetProjectId) {
        const defaultProj = await deps.db.get<{ id: string }>(
          `SELECT id FROM projects WHERE tenant_id = ? ORDER BY is_default DESC, created_at ASC LIMIT 1`,
          [tenantId],
        );
        targetProjectId = defaultProj?.id;
      }
      if (!targetProjectId) {
        const config = { enabled: false };
        const etag = await computeAiAnswerDeliveryEtag(config);
        return { config, etag };
      }
      const config = await buildDeliveredAiAnswerConfig(
        deps.db,
        deps.encryptionKey,
        tenantId,
        targetProjectId,
        { now: deps.now ? deps.now() : new Date() },
      );
      const etag = await computeAiAnswerDeliveryEtag(config);
      return { config, etag };
    },
    deliverySearchKeys: async (tenantId, projectId) =>
      buildActiveSearchKeysDelivery(
        deps.db,
        tenantId,
        projectId,
        deps.now ? deps.now() : new Date(),
      ),
    listEligibleAiAnswerVersions: async (tenantId, projectId) => {
      if (!projectId) return [];
      const row = await deps.db.get<{ ai_capabilities_json: string | null }>(
        `SELECT ai_capabilities_json FROM projects WHERE tenant_id = ? AND (id = ? OR slug = ?) LIMIT 1`,
        [tenantId, projectId, projectId],
      );
      if (!row?.ai_capabilities_json) return [];
      let caps: Record<string, unknown> = {};
      try {
        caps = JSON.parse(row.ai_capabilities_json) as Record<string, unknown>;
      } catch {
        return [];
      }
      if ((caps.enabled === false) || caps.search_ai_answer !== true) return [];
      const proj = await deps.db.get<{ id: string }>(
        `SELECT id FROM projects WHERE tenant_id = ? AND (id = ? OR slug = ?) LIMIT 1`,
        [tenantId, projectId, projectId],
      );
      if (!proj) return [];
      return deps.db.all<{
        id: string;
        profile_id: string;
        profile_slug: string;
        version: string;
        status: string;
      }>(
        `SELECT v.id, v.profile_id, p.slug AS profile_slug, v.version, v.status
         FROM ai_answer_versions v
         INNER JOIN ai_answer_profiles p ON p.id = v.profile_id
         WHERE v.tenant_id = ? AND v.project_id = ?
           AND v.status IN ('approved', 'published_experiment', 'active')
         ORDER BY v.seq DESC`,
        [tenantId, proj.id],
      );
    },
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.llmClient !== undefined ? { llmClient: deps.llmClient } : {}),
  });

  const experimentReportCache = createExperimentReportCache();
  const experimentRoutes = createExperimentRoutes({
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    bus,
    reportCache: experimentReportCache,
    onTelemetryMirrored: async (payload) => {
      await recordTelemetryUserEvents(deps.db, {
        tenantId: payload.tenantId,
        projectId: payload.projectId,
        events: [payload.event],
        nowIso: payload.event.occurred_at,
      });
    },
    ...(deps.now ? { now: deps.now } : {}),
    llmClientResolver: tenantLlmResolver,
    ...(deps.llmClient !== undefined ? { llmClient: deps.llmClient } : {}),
    validateLinkedEntities: async ({ tenantId, projectId, clusterIds, querySetId }) => {
      if (querySetId) {
        try {
          const querySet = await deps.db.get<{ project_id: string }>(
            "SELECT project_id FROM query_sets WHERE id = ? AND tenant_id = ?",
            [querySetId, tenantId],
          );
          if (!querySet) {
            throw new ExperimentError(
              422,
              "linked_entity_not_found",
              `query set ${querySetId} was not found`,
            );
          }
          if (querySet.project_id !== projectId) {
            throw new ExperimentError(
              400,
              "cross_project_operation_forbidden",
              `query set ${querySetId} belongs to a different project`,
            );
          }
        } catch (error) {
          if (error instanceof ExperimentError) throw error;
        }
      }
      for (const clusterId of clusterIds ?? []) {
        try {
          const cluster = await deps.db.get<{ project_id: string }>(
            "SELECT project_id FROM case_clusters WHERE id = ? AND tenant_id = ?",
            [clusterId, tenantId],
          );
          if (!cluster) {
            throw new ExperimentError(
              422,
              "linked_entity_not_found",
              `case cluster ${clusterId} was not found`,
            );
          }
          if (cluster.project_id !== projectId) {
            throw new ExperimentError(
              400,
              "cross_project_operation_forbidden",
              `case cluster ${clusterId} belongs to a different project`,
            );
          }
        } catch (error) {
          if (error instanceof ExperimentError) throw error;
        }
      }
    },
    validateVariantBindings: async ({ tenantId, projectId, variants }) => {
      const checkRulesetVersion = async (rv: string) => {
        const release = await deps.db.get<{
          project_id: string;
          status: string;
          ruleset_id: string;
          lifecycle_status: string | null;
        }>(
          `SELECT r.project_id, r.status, r.ruleset_id, s.lifecycle_status
           FROM rule_releases r
           LEFT JOIN rule_sets s ON s.id = r.ruleset_id AND s.tenant_id = r.tenant_id
           WHERE r.tenant_id = ? AND r.ruleset_version = ?`,
          [tenantId, rv],
        );
        if (!release) {
          throw new ExperimentError(
            422,
            "ruleset_not_published",
            `ruleset version ${rv} is not published`,
          );
        }
        if (release.project_id !== projectId) {
          throw new ExperimentError(
            400,
            "cross_project_operation_forbidden",
            `ruleset version ${rv} belongs to a different project`,
          );
        }
        if (release.status !== "published_experiment" && release.status !== "active") {
          throw new ExperimentError(
            422,
            "ruleset_not_published",
            `ruleset version ${rv} must be published_experiment or active (current: ${release.status})`,
          );
        }
        if (release.lifecycle_status && release.lifecycle_status !== "active") {
          throw new ExperimentError(
            422,
            "ruleset_not_eligible",
            `ruleset version ${rv} belongs to an ${release.lifecycle_status} ruleset and cannot be used in new experiments`,
          );
        }
      };

      for (const variant of variants) {
        const rv =
          typeof variant.ruleset_version === "string"
            ? variant.ruleset_version.trim()
            : typeof variant.rulesetVersion === "string"
              ? variant.rulesetVersion.trim()
              : "";
        if (rv) {
          await checkRulesetVersion(rv);
        }
        const rawAlg = variant.algorithm_params ?? variant.algorithmParams;
        if (rawAlg && typeof rawAlg === "object" && !Array.isArray(rawAlg)) {
          const alg = rawAlg as Record<string, unknown>;
          if (
            typeof alg.overlay_ruleset_version === "string" &&
            alg.overlay_ruleset_version.trim() !== ""
          ) {
            await checkRulesetVersion(alg.overlay_ruleset_version.trim());
          }
          if (Array.isArray(alg.overlay_ruleset_versions)) {
            for (const entry of alg.overlay_ruleset_versions) {
              if (typeof entry === "string" && entry.trim() !== "") {
                await checkRulesetVersion(entry.trim());
              }
            }
          }
        }
        if (
          rawAlg &&
          typeof rawAlg === "object" &&
          !Array.isArray(rawAlg) &&
          (rawAlg as Record<string, unknown>).pipeline &&
          typeof (rawAlg as Record<string, unknown>).pipeline === "object"
        ) {
          const pipeline = (rawAlg as Record<string, unknown>).pipeline as Record<string, unknown>;
          const profile =
            typeof pipeline.profile === "string" ? pipeline.profile.trim() : "";
          const version =
            typeof pipeline.version === "string" ? pipeline.version.trim() : "";
          if (version) {
            if (version === "pl-default-v1" && (!profile || profile === "default")) {
              continue;
            }
            const pv = await deps.db.get<{ project_id: string; status: string; slug: string }>(
              "SELECT project_id, status, slug FROM rule_pipeline_versions WHERE tenant_id = ? AND pipeline_version = ?",
              [tenantId, version],
            );
            if (!pv) {
              throw new ExperimentError(
                422,
                "pipeline_not_published",
                `pipeline version ${version} is not published`,
              );
            }
            if (pv.project_id !== projectId) {
              throw new ExperimentError(
                400,
                "cross_project_operation_forbidden",
                `pipeline version ${version} belongs to a different project`,
              );
            }
            if (pv.status !== "published_experiment" && pv.status !== "active") {
              throw new ExperimentError(
                422,
                "pipeline_not_published",
                `pipeline version ${version} must be published_experiment or active (current: ${pv.status})`,
              );
            }
            if (profile && pv.slug !== profile) {
              throw new ExperimentError(
                422,
                "pipeline_not_published",
                `pipeline version ${version} does not match profile ${profile}`,
              );
            }
          } else if (profile && profile !== "default") {
            const pv = await deps.db.get<{ id: string }>(
              `SELECT id FROM rule_pipeline_versions
               WHERE tenant_id = ? AND project_id = ? AND slug = ?
                 AND status IN ('published_experiment', 'active')
               LIMIT 1`,
              [tenantId, projectId, profile],
            );
            if (!pv) {
              throw new ExperimentError(
                422,
                "pipeline_not_published",
                `pipeline profile ${profile} has no published version`,
              );
            }
          }
        }
      }
    },
  });

  const app = new Hono<PlatformEnv>();

  app.get("/healthz", (c) =>
    c.json({ status: "ok", service: "verqua-api", dialect: deps.db.dialect }, 200),
  );

  app.get("/readyz", async (c) => {
    try {
      await deps.db.get("SELECT 1 AS ok");
      return c.json({ status: "ready", dialect: deps.db.dialect }, 200);
    } catch (error) {
      return c.json(
        {
          status: "not_ready",
          dialect: deps.db.dialect,
          detail: error instanceof Error ? error.message : "database unavailable",
        },
        503,
      );
    }
  });

  const routesByModule: Record<
    (typeof MOUNTED_MODULES)[number],
    Hono<PlatformEnv>
  > = {
    platform: platformRoutes,
    telemetry: telemetryRoutes,
    eval: evalRoutes,
    cases: casesRoutes,
    rules: rulesRoutes,
    experiments: experimentRoutes,
  };

  registerWorkbenchRoutes(app, {
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    ...(deps.now ? { now: deps.now } : {}),
    adapterResolver,
    rulesService,
    llmClientResolver: tenantLlmResolver,
    ...(deps.llmClient !== undefined ? { llmClient: deps.llmClient } : {}),
  });

  registerOverviewRoutes(app, {
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    telemetryService,
    casesService,
    rulesService,
    changeRequests,
    reportCache: experimentReportCache,
    ...(deps.now ? { now: deps.now } : {}),
  });

  registerApprovalInboxRoutes(app, {
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    rulesService,
    changeRequests,
    ...(deps.now ? { now: deps.now } : {}),
  });

  registerAssistantRoutes(app, {
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    encryptionKey: deps.encryptionKey,
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.assistantModel !== undefined ? { assistantModel: deps.assistantModel } : {}),
    ...(deps.assistantStreaming !== undefined
      ? { assistantStreaming: deps.assistantStreaming }
      : {}),
  });

  registerRankingRoutes(app, {
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    encryptionKey: deps.encryptionKey,
    eventBus: bus,
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.trainerUrl ? { trainerUrl: deps.trainerUrl } : {}),
  });

  registerPersonalizationRoutes(app, {
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    encryptionKey: deps.encryptionKey,
    rulesService,
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  });

  registerSuggestRoutes(app, {
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    encryptionKey: deps.encryptionKey,
    resolveBlocklist: async (tenantId, projectId) => {
      const envelope = await rulesService.getActiveBlocklist(tenantId, projectId);
      return envelope
        ? {
            schema_version: "2.0",
            blocklist_version: envelope.blocklist_version,
            compiled_at: envelope.compiled_at,
            blocked_queries: envelope.blocked_queries,
            blocked_items: envelope.blocked_items,
            blocked_categories: envelope.blocked_categories,
            blocked_shops: envelope.blocked_shops,
          }
        : null;
    },
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  });

  registerQuRoutes(app, {
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    encryptionKey: deps.encryptionKey,
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  });

  registerAiAnswerRoutes(app, {
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    encryptionKey: deps.encryptionKey,
    adapterResolver,
    ...(deps.llmClient !== undefined ? { llmClient: deps.llmClient } : {}),
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  });

  registerAiAnswerEvalRoutes(app, {
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    encryptionKey: deps.encryptionKey,
    adapterResolver,
    ...(deps.llmClient !== undefined ? { llmClient: deps.llmClient } : {}),
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  });

  for (const prefix of ["/v1", "/api"] as const) {
    for (const moduleName of MOUNTED_MODULES) {
      app.route(`${prefix}/${moduleName}`, routesByModule[moduleName]);
    }
  }

  app.notFound((c) =>
    c.json(
      {
        error: "not_found",
        path: new URL(c.req.url).pathname,
      },
      404,
    ),
  );

  app.onError((error, c) => {
    const maybeStatus = (error as { status?: unknown } | undefined)?.status;
    if (typeof maybeStatus === "number" && maybeStatus >= 400 && maybeStatus < 500) {
      return c.json({ error: "request_error" }, maybeStatus as 400);
    }
    return c.json({ error: "internal_error" }, 500);
  });

  return app;
}

/** Bootstrap runtime + unified Hono app in one call. */
export async function createApi(
  options: ApiBootstrapOptions,
): Promise<ApiRuntimeWithApp> {
  const runtime = await bootstrapApi(options);
  const app = createApiApp({
    db: runtime.db,
    bus: runtime.bus,
    sessionSecret: options.sessionSecret,
    encryptionKey: options.encryptionKey,
    services: runtime.services,
    registerEvents: false,
    ...(options.now ? { now: options.now } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.llmClient !== undefined ? { llmClient: options.llmClient } : {}),
    ...(options.cascadeSecondaryClient !== undefined
      ? { cascadeSecondaryClient: options.cascadeSecondaryClient }
      : {}),
    ...(options.calibrationKappaThreshold !== undefined
      ? { calibrationKappaThreshold: options.calibrationKappaThreshold }
      : {}),
    ...(options.confidenceThreshold !== undefined
      ? { confidenceThreshold: options.confidenceThreshold }
      : {}),
    ...(options.assistantStreaming !== undefined
      ? { assistantStreaming: options.assistantStreaming }
      : {}),
  });
  return { ...runtime, app };
}

export { createApiApp as createApp };
