import { Hono } from "hono";
import { CasesService, createCasesRoutes } from "@verqua/cases";
import { createEvalRoutes } from "@verqua/eval";
import { createExperimentRoutes } from "@verqua/experiments";
import {
  ChangeRequestService,
  DomainEventBus,
  createPlatformRoutes,
  createProjectAdapterResolver,
  type EncryptionKeyInput,
  type LlmClient,
  type PlatformDatabase,
  type PlatformEnv,
} from "@verqua/platform";
import { RulesService, createRulesRoutes } from "@verqua/rules";
import { TelemetryService, createTelemetryRoutes } from "@verqua/telemetry";
import { createGateReplayResolver } from "./gate-replay.js";
import { createCaseAutoDiagnoser } from "./auto-diagnosis.js";
import { buildPipelineOverview } from "./pipeline-overview.js";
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

  const rulesService =
    deps.services?.rules ??
    new RulesService({
      db: deps.db,
      eventBus: bus,
      adapterResolver,
      ...(deps.llmClient !== undefined ? { llmClient: deps.llmClient } : {}),
      ...(deps.now ? { now: deps.now } : {}),
    });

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
