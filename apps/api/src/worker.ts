import {
  resolveLlmClient,
  type D1DatabaseLike,
  type EncryptionKeyInput,
  type LlmClient,
  type PlatformDatabase,
  type WorkersAiBinding,
} from "@verqua/platform";
import { createApi, type ApiRuntimeWithApp } from "./app.js";
import { DEFAULT_ENCRYPTION_KEY, DEFAULT_SESSION_SECRET } from "./defaults.js";

export interface ApiWorkerEnv {
  DB?: D1DatabaseLike;
  AI?: WorkersAiBinding;
  VERQUA_SESSION_SECRET?: string;
  VERQUA_ENCRYPTION_KEY?: string;
  VERQUA_AI_MODEL?: string;
  /** Set to "false"/"0" when the schema was applied out-of-band (e.g. Cloudflare deploy pipeline). */
  VERQUA_RUN_MIGRATIONS?: string;
  [key: string]: unknown;
}

export interface WorkerExecutionContext {
  waitUntil(task: Promise<unknown>): void;
}

export interface ApiWorker extends ApiRuntimeWithApp {
  fetch(request: Request, executionCtx?: WorkerExecutionContext): Promise<Response>;
  close(): Promise<void>;
}

export interface CreateApiWorkerOptions {
  /** Inject a database handle instead of the D1 binding (tests). */
  database?: PlatformDatabase;
  sessionSecret?: string;
  encryptionKey?: EncryptionKeyInput;
  llmClient?: LlmClient | null;
  now?: () => Date;
  fetchImpl?: typeof fetch;
}

export async function createWorkerApiFromEnv(
  env: ApiWorkerEnv,
  options: CreateApiWorkerOptions = {},
): Promise<ApiWorker> {
  const sessionSecret =
    options.sessionSecret ?? env.VERQUA_SESSION_SECRET ?? DEFAULT_SESSION_SECRET;
  const encryptionKey =
    options.encryptionKey ?? env.VERQUA_ENCRYPTION_KEY ?? DEFAULT_ENCRYPTION_KEY;

  let llmClient = options.llmClient;
  if (llmClient === undefined && env.AI) {
    llmClient = resolveLlmClient({
      provider: "workers_ai",
      binding: env.AI,
      ...(env.VERQUA_AI_MODEL ? { model: env.VERQUA_AI_MODEL } : {}),
    });
  }

  if (!options.database && !env.DB) {
    throw new Error("verqua-api worker requires a D1 DB binding or injected database");
  }

  const runMigrations =
    env.VERQUA_RUN_MIGRATIONS !== "false" && env.VERQUA_RUN_MIGRATIONS !== "0";

  const api = await createApi({
    ...(options.database ? { database: options.database } : { d1: env.DB! }),
    sessionSecret,
    encryptionKey,
    runMigrations,
    // Workers run under a tight CPU budget (and connection/streaming overhead
    // is expensive in isolates). Buffer the model answer into one UI message
    // stream instead of forwarding every token delta through the isolate.
    assistantStreaming: env.VERQUA_ASSISTANT_STREAMING === "true",
    ...(llmClient !== undefined ? { llmClient } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });

  const appFetch = api.app.fetch as unknown as (
    request: Request,
    env?: unknown,
    executionCtx?: WorkerExecutionContext,
  ) => Promise<Response>;

  return {
    ...api,
    fetch(request: Request, executionCtx?: WorkerExecutionContext): Promise<Response> {
      return appFetch(request, undefined, executionCtx);
    },
    close(): Promise<void> {
      return api.close();
    },
  };
}

export const createWorkerApi = createWorkerApiFromEnv;

const instances = new WeakMap<object, Promise<ApiWorker>>();

function workerFor(env: ApiWorkerEnv): Promise<ApiWorker> {
  const existing = instances.get(env);
  if (existing) return existing;
  const created = createWorkerApiFromEnv(env);
  instances.set(env, created);
  return created;
}

export default {
  async fetch(
    request: Request,
    env: ApiWorkerEnv,
    ctx: WorkerExecutionContext,
  ): Promise<Response> {
    try {
      const worker = await workerFor(env);
      return await worker.fetch(request, ctx);
    } catch (error) {
      return Response.json(
        {
          error: "worker_startup_failed",
          detail: error instanceof Error ? error.message : String(error),
        },
        { status: 500 },
      );
    }
  },
};
