import {
  createGateway,
  type Gateway,
  type GatewayBootstrapOptions,
} from "./bootstrap.js";
import {
  ConfigError,
  loadWorkerConfig,
  type EnvMap,
  type GatewayConfig,
} from "./config.js";

export interface WorkerExecutionContext {
  waitUntil(task: Promise<unknown>): void;
}

export interface GatewayWorker extends Gateway {
  fetch(request: Request, executionCtx?: WorkerExecutionContext): Promise<Response>;
  close(): void;
}

export function createWorker(
  config: GatewayConfig,
  options: GatewayBootstrapOptions = {},
): GatewayWorker {
  const gateway = createGateway(config, { ...options, startPolling: false });
  const appFetch = gateway.app.fetch as unknown as (
    request: Request,
    env?: unknown,
    executionCtx?: WorkerExecutionContext,
  ) => Promise<Response>;

  return {
    ...gateway,
    fetch(request: Request, executionCtx?: WorkerExecutionContext): Promise<Response> {
      return appFetch(request, undefined, executionCtx);
    },
    close(): void {
      gateway.stopHeartbeat();
      gateway.runtime.close();
    },
  };
}

export function createWorkerFromEnv(
  env: EnvMap,
  options: GatewayBootstrapOptions = {},
): GatewayWorker {
  return createWorker(loadWorkerConfig(env).config, options);
}

export type WorkerEnv = Record<string, unknown>;

const instances = new WeakMap<object, GatewayWorker>();

function workerFor(env: WorkerEnv): GatewayWorker {
  const existing = instances.get(env);
  if (existing) return existing;
  const worker = createWorkerFromEnv(env as EnvMap);
  instances.set(env, worker);
  return worker;
}

/**
 * Cloudflare Workers module entry. Configuration comes from `env` bindings
 * (`GATEWAY_CONFIG_JSON` / `GATEWAY_CONFIG_YAML` plus individual variables).
 * Async telemetry is pushed through the per-request `ctx.waitUntil`.
 */
export default {
  async fetch(
    request: Request,
    env: WorkerEnv,
    ctx: WorkerExecutionContext,
  ): Promise<Response> {
    try {
      return await workerFor(env).fetch(request, ctx);
    } catch (error) {
      if (error instanceof ConfigError) {
        return Response.json(
          {
            error: {
              code: "CONFIG_ERROR",
              message: error.message,
              issues: error.issues,
            },
          },
          { status: 500 },
        );
      }
      return Response.json(
        {
          error: {
            code: "INTERNAL_ERROR",
            message: error instanceof Error ? error.message : String(error),
          },
        },
        { status: 500 },
      );
    }
  },
};
