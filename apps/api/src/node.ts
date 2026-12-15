import { pathToFileURL } from "node:url";
import { serve } from "@hono/node-server";
import type { EncryptionKeyInput, LlmClient, PlatformDatabase } from "@verqua/platform";
import { createApi, type ApiRuntimeWithApp } from "./app.js";
import type { VerquaDatabaseSelection } from "./bootstrap.js";
import {
  DEFAULT_API_HOST,
  DEFAULT_API_PORT,
  DEFAULT_ENCRYPTION_KEY,
  DEFAULT_SESSION_SECRET,
} from "./defaults.js";
import {
  DEMO_ADMIN_EMAIL,
  DEMO_ADMIN_PASSWORD,
  DEMO_TENANT_SLUG,
  seedDemoData,
} from "./seed.js";

export {
  DEFAULT_API_HOST,
  DEFAULT_API_PORT,
  DEFAULT_ENCRYPTION_KEY,
  DEFAULT_SESSION_SECRET,
};

export interface NodeApiConfig {
  host: string;
  port: number;
  sessionSecret: string;
  encryptionKey: EncryptionKeyInput;
  database: VerquaDatabaseSelection;
}

export interface LoadNodeApiConfigOptions {
  /** Override environment lookup defaults. */
  env?: Record<string, string | undefined>;
  sqlite?: string;
  pg?: string;
  database?: PlatformDatabase;
  sessionSecret?: string;
  encryptionKey?: EncryptionKeyInput;
}

function parseDatabaseFromEnv(env: Record<string, string | undefined>): VerquaDatabaseSelection {
  const pgUrl = env.VERQUA_PG_URL;
  if (pgUrl) return { pg: pgUrl };

  const sqlitePath = env.VERQUA_SQLITE_PATH;
  if (sqlitePath) return { sqlite: sqlitePath };

  const databaseUrl = env.VERQUA_DATABASE_URL ?? env.DATABASE_URL;
  if (databaseUrl) {
    if (databaseUrl.startsWith("postgres://") || databaseUrl.startsWith("postgresql://")) {
      return { pg: databaseUrl };
    }
    if (databaseUrl.startsWith("file:")) {
      return { sqlite: databaseUrl.slice("file:".length) };
    }
    return { sqlite: databaseUrl };
  }
  return { sqlite: ":memory:" };
}

export function loadNodeApiConfig(
  options: LoadNodeApiConfigOptions = {},
): NodeApiConfig {
  const env = options.env ?? process.env;
  const portRaw = Number.parseInt(env.VERQUA_PORT ?? env.PORT ?? String(DEFAULT_API_PORT), 10);
  const port = Number.isFinite(portRaw) ? portRaw : DEFAULT_API_PORT;
  const host = env.VERQUA_HOST ?? DEFAULT_API_HOST;
  const sessionSecret =
    options.sessionSecret ??
    env.VERQUA_SESSION_SECRET ??
    DEFAULT_SESSION_SECRET;
  const encryptionKey =
    options.encryptionKey ??
    env.VERQUA_ENCRYPTION_KEY ??
    DEFAULT_ENCRYPTION_KEY;

  let database = options.database
    ? { database: options.database }
    : parseDatabaseFromEnv(env);
  if (options.pg !== undefined) database = { pg: options.pg };
  else if (options.sqlite !== undefined) database = { sqlite: options.sqlite };

  return { host, port, sessionSecret, encryptionKey, database };
}

export interface StartNodeApiOptions {
  config?: NodeApiConfig;
  env?: Record<string, string | undefined>;
  host?: string;
  port?: number;
  sessionSecret?: string;
  encryptionKey?: EncryptionKeyInput;
  database?: PlatformDatabase;
  sqlite?: string;
  pg?: string;
  now?: () => Date;
  fetchImpl?: typeof fetch;
  llmClient?: LlmClient | null;
  cascadeSecondaryClient?: LlmClient | null;
  calibrationKappaThreshold?: number;
  confidenceThreshold?: number;
}

export interface NodeApi extends ApiRuntimeWithApp {
  server: ReturnType<typeof serve>;
  url: string;
  port: number;
  host: string;
  close(): Promise<void>;
}

export async function startNodeApi(
  options: StartNodeApiOptions = {},
): Promise<NodeApi> {
  const config =
    options.config ??
    loadNodeApiConfig({
      ...(options.env ? { env: options.env } : {}),
      ...(options.database ? { database: options.database } : {}),
      ...(options.sqlite !== undefined ? { sqlite: options.sqlite } : {}),
      ...(options.pg !== undefined ? { pg: options.pg } : {}),
      ...(options.sessionSecret !== undefined ? { sessionSecret: options.sessionSecret } : {}),
      ...(options.encryptionKey !== undefined ? { encryptionKey: options.encryptionKey } : {}),
    });

  const host = options.host ?? config.host;
  const port = options.port ?? config.port;

  const api = await createApi({
    ...config.database,
    sessionSecret: config.sessionSecret,
    encryptionKey: config.encryptionKey,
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

  const env = options.env ?? process.env;
  if (env.VERQUA_AUTO_SEED !== "false") {
    await seedDemoData(api.db, options.now ? { now: options.now } : {});
  }

  const server = serve({ fetch: api.app.fetch, port, hostname: host });

  await new Promise<void>((resolve, reject) => {
    if (server.listening) {
      resolve();
      return;
    }
    server.once("listening", () => resolve());
    server.once("error", (error) => reject(error));
  });

  const address = server.address();
  const boundPort =
    address !== null && typeof address === "object" ? address.port : port;
  let closing: Promise<void> | null = null;

  return {
    ...api,
    server,
    url: `http://${host}:${boundPort}`,
    port: boundPort,
    host,
    close(): Promise<void> {
      if (closing) return closing;
      closing = (async () => {
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
          (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
        });
        await api.close();
      })();
      return closing;
    },
  };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  startNodeApi()
    .then((api) => {
      const demoHint =
        process.env.VERQUA_AUTO_SEED === "false"
          ? ""
          : `  demo   : ${DEMO_ADMIN_EMAIL} / ${DEMO_ADMIN_PASSWORD} (tenant: ${DEMO_TENANT_SLUG})`;
      process.stdout.write(
        [
          `verqua-api listening on ${api.url} (dialect: ${api.dialect})`,
          `  health : curl -s ${api.url}/healthz`,
          `  ready  : curl -s ${api.url}/readyz`,
          ...(demoHint ? [demoHint] : []),
          "",
        ].join("\n"),
      );
      let closing = false;
      const shutdown = (): void => {
        if (closing) return;
        closing = true;
        void api.close().finally(() => {
          process.exitCode = 0;
        });
      };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
    })
    .catch((error: unknown) => {
      process.stderr.write(
        `verqua-api failed to start: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    });
}
