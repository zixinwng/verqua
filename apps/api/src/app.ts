import { Hono } from "hono";
import { CasesService, createCasesRoutes } from "@verqua/cases";
import { createEvalRoutes } from "@verqua/eval";
import { ExperimentError, createExperimentRoutes } from "@verqua/experiments";
import {
  ChangeRequestService,
  DomainEventBus,
  createPlatformRoutes,
  createProjectAdapterResolver,
  ensureClusterQuerySet,
  type EncryptionKeyInput,
  type LlmClient,
  type PlatformDatabase,
  type PlatformEnv,
} from "@verqua/platform";
import {
  RulesService,
  createRulesRoutes,
  type AutopilotClusterContext,
  type AutopilotPorts,
} from "@verqua/rules";
import { TelemetryService, createTelemetryRoutes } from "@verqua/telemetry";
import { createGateReplayResolver } from "./gate-replay.js";
import { createCaseAutoDiagnoser } from "./auto-diagnosis.js";
import { buildPipelineOverview } from "./pipeline-overview.js";
import { registerOverviewRoutes } from "./overview-command-center.js";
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
  cascadeSecondaryClient?: LlmClient | null;
  calibrationKappaThreshold?: number;
  confidenceThreshold?: number;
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

  const casesService =
    deps.services?.cases ??
    new CasesService({
      db: deps.db,
      eventBus: bus,
      ...(deps.llmClient !== undefined ? { llmClient: deps.llmClient } : {}),
      ...(deps.now ? { now: deps.now } : {}),
    });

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
      ...(deps.llmClient !== undefined ? { llmClient: deps.llmClient } : {}),
      ...(deps.now ? { now: deps.now } : {}),
    });
  if (deps.services?.rules) {
    rulesService.runtime.autopilotPorts = autopilotPorts;
  }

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
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.llmClient !== undefined ? { llmClient: deps.llmClient } : {}),
  });

  const rulesRoutes = createRulesRoutes({
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    eventBus: bus,
    service: rulesService,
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
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.llmClient !== undefined ? { llmClient: deps.llmClient } : {}),
  });

  const experimentRoutes = createExperimentRoutes({
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    bus,
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.llmClient !== undefined ? { llmClient: deps.llmClient } : {}),
    validateVariantBindings: async ({ tenantId, projectId, variants }) => {
      for (const variant of variants) {
        const rv =
          typeof variant.ruleset_version === "string"
            ? variant.ruleset_version.trim()
            : typeof variant.rulesetVersion === "string"
              ? variant.rulesetVersion.trim()
              : "";
        if (rv) {
          const release = await deps.db.get<{ project_id: string; status: string }>(
            "SELECT project_id, status FROM rule_releases WHERE tenant_id = ? AND ruleset_version = ?",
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
        }
        const rawAlg = variant.algorithm_params ?? variant.algorithmParams;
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
  });

  registerOverviewRoutes(app, {
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    telemetryService,
    casesService,
    rulesService,
    changeRequests,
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
  });
  return { ...runtime, app };
}

export { createApiApp as createApp };
