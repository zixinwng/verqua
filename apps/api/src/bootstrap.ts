import { CASES_MIGRATIONS, CasesService, applyCasesMigrations } from "@verqua/cases";
import { EVAL_MIGRATIONS, applyEvalMigrations, registerEvalEventHandlers } from "@verqua/eval";
import {
  EXPERIMENT_MIGRATIONS,
  applyExperimentMigrations,
} from "@verqua/experiments";
import {
  DomainEventBus,
  PLATFORM_MIGRATIONS,
  applyMigrations,
  createD1Database,
  createPgDatabase,
  createProjectAdapterResolver,
  createSqliteDatabase,
  type D1DatabaseLike,
  type EncryptionKeyInput,
  type LlmClient,
  type PackageMigrationSpec,
  type PgDatabaseOptions,
  type PlatformDatabase,
  type SqliteDatabaseOptions,
} from "@verqua/platform";
import { RULES_MIGRATIONS, RulesService, applyRulesMigrations } from "@verqua/rules";
import { TELEMETRY_MIGRATIONS, TelemetryService, applyTelemetryMigrations } from "@verqua/telemetry";
import { createGateReplayResolver } from "./gate-replay.js";
import { createTenantLlmResolver } from "./tenant-llm.js";

/** Unified Verqua database handle (SQLite / D1 / PostgreSQL). */
export type VerquaDb = PlatformDatabase;

export const MIGRATION_ORDER = [
  "platform",
  "telemetry",
  "eval",
  "cases",
  "rules",
  "experiments",
] as const;

/** Ordered package migration specifications matching `MIGRATION_ORDER`. */
export const ALL_PACKAGE_MIGRATIONS: readonly PackageMigrationSpec[] = [
  { pkg: "platform", steps: PLATFORM_MIGRATIONS },
  { pkg: "telemetry", steps: TELEMETRY_MIGRATIONS },
  { pkg: "eval", steps: EVAL_MIGRATIONS },
  { pkg: "cases", steps: CASES_MIGRATIONS },
  { pkg: "rules", steps: RULES_MIGRATIONS },
  { pkg: "experiments", steps: EXPERIMENT_MIGRATIONS },
];

export interface VerquaDatabaseSelection {
  /** Inject an already-created database handle (tests or custom wiring). */
  database?: PlatformDatabase;
  /** SQLite file path or better-sqlite3 options. */
  sqlite?: string | SqliteDatabaseOptions;
  /** Cloudflare Workers D1 binding. */
  d1?: D1DatabaseLike;
  /** PostgreSQL connection string or pg client/pool options. */
  pg?: string | PgDatabaseOptions;
}

export interface ResolvedVerquaDb {
  db: VerquaDb;
  owned: boolean;
}

/**
 * Creates a unified Verqua database from the SQLite / D1 / PostgreSQL
 * selection. Defaults to an in-memory SQLite database when nothing is given.
 */
export async function resolveVerquaDb(
  selection: VerquaDatabaseSelection = {},
): Promise<ResolvedVerquaDb> {
  if (selection.database) {
    return { db: selection.database, owned: false };
  }
  if (selection.d1) {
    return { db: createD1Database(selection.d1), owned: false };
  }
  if (selection.pg !== undefined) {
    const db =
      typeof selection.pg === "string"
        ? await createPgDatabase({ connectionString: selection.pg })
        : await createPgDatabase(selection.pg);
    return { db, owned: true };
  }
  if (selection.sqlite !== undefined) {
    const options: SqliteDatabaseOptions =
      typeof selection.sqlite === "string"
        ? { filename: selection.sqlite }
        : selection.sqlite;
    return { db: await createSqliteDatabase(options), owned: true };
  }
  return { db: await createSqliteDatabase(), owned: true };
}

export async function createVerquaDatabase(
  selection: VerquaDatabaseSelection = {},
): Promise<VerquaDb> {
  return (await resolveVerquaDb(selection)).db;
}

export const createVerquaDb = createVerquaDatabase;

/** Sequentially applies all six package migrations. */
export async function runAllMigrations(db: VerquaDb): Promise<void> {
  await applyMigrations(db);
  await applyTelemetryMigrations(db);
  await applyEvalMigrations(db);
  await applyCasesMigrations(db);
  await applyRulesMigrations(db);
  await applyExperimentMigrations(db);
}

export interface ApiBootstrapOptions extends VerquaDatabaseSelection {
  sessionSecret: string;
  encryptionKey: EncryptionKeyInput;
  now?: () => Date;
  fetchImpl?: typeof fetch;
  llmClient?: LlmClient | null;
  cascadeSecondaryClient?: LlmClient | null;
  calibrationKappaThreshold?: number;
  confidenceThreshold?: number;
  /** Skip migrations when the caller already applied them. Defaults to true. */
  runMigrations?: boolean;
  /** Inject an existing event bus. */
  eventBus?: DomainEventBus;
  /**
   * Whether the built-in assistant may stream model deltas to the browser.
   * Cloudflare Workers entrypoints disable this to stay inside the Workers CPU
   * budget; Node/self-host deployments keep token streaming enabled.
   */
  assistantStreaming?: boolean;
}

export interface ApiRuntimeServices {
  cases: CasesService;
  rules: RulesService;
  telemetry: TelemetryService;
}

export interface ApiRuntime {
  db: VerquaDb;
  dialect: VerquaDb["dialect"];
  bus: DomainEventBus;
  services: ApiRuntimeServices;
  /** Stops internal event subscribers and releases owned database handles. */
  close(): Promise<void>;
}

/**
 * Unified API wiring: creates the database, applies platform → telemetry →
 * eval → cases → rules → experiments migrations in order, creates the DomainEventBus and
 * subscribes the domain modules that consume internal events:
 * - `eval` consumes `rules.gate.requested`
 * - `cases` consumes `eval.round.completed`, `rules.ruleset.*`, `experiments.concluded`
 * - `rules` consumes `cases.cluster.handoff`, `eval.gate.completed`, `experiments.concluded`
 * - `experiments` publishes `experiments.concluded` (via HTTP conclusions)
 */
export async function bootstrapApi(
  options: ApiBootstrapOptions,
): Promise<ApiRuntime> {
  const { db, owned } = await resolveVerquaDb(options);
  if (options.runMigrations !== false) {
    await runAllMigrations(db);
  }

  const bus =
    options.eventBus ??
    new DomainEventBus({
      db,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      ...(options.now ? { now: options.now } : {}),
      ...(options.encryptionKey ? { encryptionKey: options.encryptionKey } : {}),
    });

  const adapterResolver = createProjectAdapterResolver({
    db,
    encryptionKey: options.encryptionKey,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
  const tenantLlmResolver = createTenantLlmResolver({
    db,
    encryptionKey: options.encryptionKey,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });

  const cases = new CasesService({
    db,
    eventBus: bus,
    llmClientResolver: tenantLlmResolver,
    ...(options.llmClient !== undefined ? { llmClient: options.llmClient } : {}),
    ...(options.now ? { now: options.now } : {}),
  });
  const rules = new RulesService({
    db,
    eventBus: bus,
    adapterResolver,
    llmClientResolver: tenantLlmResolver,
    ...(options.llmClient !== undefined ? { llmClient: options.llmClient } : {}),
    ...(options.now ? { now: options.now } : {}),
  });
  const telemetry = new TelemetryService({
    db,
    encryptionKey: options.encryptionKey,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.now ? { now: options.now } : {}),
  });

  const gateReplayResolver = createGateReplayResolver({
    adapterResolver,
    rulesService: rules,
  });

  const unsubscribeEval = registerEvalEventHandlers(bus, {
    db,
    bus,
    encryptionKey: options.encryptionKey,
    adapterResolver,
    gateReplayResolver,
    ...(options.llmClient !== undefined ? { llmClient: options.llmClient } : {}),
    ...(options.cascadeSecondaryClient !== undefined
      ? { cascadeSecondaryClient: options.cascadeSecondaryClient }
      : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.calibrationKappaThreshold !== undefined
      ? { calibrationKappaThreshold: options.calibrationKappaThreshold }
      : {}),
    ...(options.confidenceThreshold !== undefined
      ? { confidenceThreshold: options.confidenceThreshold }
      : {}),
  });

  let closed = false;
  return {
    db,
    dialect: db.dialect,
    bus,
    services: { cases, rules, telemetry },
    async close() {
      if (closed) return;
      closed = true;
      unsubscribeEval();
      cases.stop();
      rules.stop();
      await bus.flush();
      if (owned) await db.close();
    },
  };
}
