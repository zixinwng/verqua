import { readFileSync } from "node:fs";
import { serve } from "@hono/node-server";
import type { RuntimeLogger } from "@verqua/runtime";
import {
  createGateway,
  type Gateway,
  type GatewayBootstrapOptions,
} from "./bootstrap.js";
import {
  loadConfig,
  redactConfig,
  type ConfigSources,
  type EnvMap,
  type GatewayConfig,
  type LoadedConfig,
} from "./config.js";

export interface NodeGateway extends Gateway {
  server: ReturnType<typeof serve>;
  url: string;
  port: number;
  host: string;
  sources: ConfigSources;
  close(): Promise<void>;
}

export interface LoadNodeConfigOptions {
  readFile?: (path: string) => string;
}

/** Node-only loader: reads `GATEWAY_CONFIG` / `GATEWAY_CONFIG_FILE` from disk. */
export function loadNodeConfig(
  env: EnvMap = process.env,
  options: LoadNodeConfigOptions = {},
): LoadedConfig {
  const path = env.GATEWAY_CONFIG ?? env.GATEWAY_CONFIG_FILE;
  let yaml: string | undefined;
  if (path) {
    const readFile = options.readFile ?? ((file: string) => readFileSync(file, "utf8"));
    yaml = readFile(path);
  }
  return loadConfig({ yaml, env });
}

export interface WaitUntilShim {
  waitUntil(task: Promise<unknown>): void;
  drain(): Promise<void>;
  pending(): number;
}

/** Node equivalent of Workers `ctx.waitUntil`: track background promises for drain. */
export function createWaitUntilShim(logger?: RuntimeLogger): WaitUntilShim {
  const tasks = new Set<Promise<unknown>>();
  function waitUntil(task: Promise<unknown>): void {
    const tracked = Promise.resolve(task)
      .catch((error: unknown) => {
        logger?.warn?.("gateway.background_task_failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => tasks.delete(tracked));
    tasks.add(tracked);
  }
  return {
    waitUntil,
    async drain(): Promise<void> {
      while (tasks.size > 0) {
        await Promise.allSettled([...tasks]);
      }
    },
    pending: () => tasks.size,
  };
}

export function formatStartupConfig(loaded: LoadedConfig): string {
  return JSON.stringify({ sources: loaded.sources, config: redactConfig(loaded.config) });
}

export interface StartNodeGatewayOptions extends GatewayBootstrapOptions {
  config?: GatewayConfig;
  env?: EnvMap;
  port?: number;
  host?: string;
  readFile?: (path: string) => string;
}

export async function startNodeGateway(
  options: StartNodeGatewayOptions = {},
): Promise<NodeGateway> {
  const loaded: LoadedConfig = options.config
    ? { config: options.config, sources: {} }
    : loadNodeConfig(options.env ?? process.env, { ...(options.readFile ? { readFile: options.readFile } : {}) });

  const waitUntil = createWaitUntilShim(options.logger);
  const gateway = createGateway(loaded.config, {
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.logger ? { logger: options.logger } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.adapter ? { adapter: options.adapter } : {}),
    waitUntil: waitUntil.waitUntil,
    startPolling: options.startPolling ?? true,
  });

  const port = options.port ?? loaded.config.server.port;
  const host = options.host ?? loaded.config.server.host;
  const server = serve({ fetch: gateway.app.fetch, port, hostname: host });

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
    ...gateway,
    server,
    url: `http://${host}:${boundPort}`,
    port: boundPort,
    host,
    sources: loaded.sources,
    close(): Promise<void> {
      if (closing) return closing;
      closing = (async () => {
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
          (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
        });
        gateway.stopHeartbeat();
        gateway.runtime.close();
        await waitUntil.drain();
      })();
      return closing;
    },
  };
}
