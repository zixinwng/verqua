import {
  DemoRankerInputError,
  demoRankerHealth,
  rerankDemoRanking,
  scoreDemoRanking,
} from "@verqua/demo-search";
import {
  createWorkerApiFromEnv,
  type ApiWorker,
  type ApiWorkerEnv,
  type WorkerExecutionContext,
} from "./worker.js";

/** Minimal Workers Static Assets binding shape used by the Cloudflare entry. */
export interface AssetsFetcher {
  fetch(request: Request): Promise<Response>;
}

export interface CloudflareWorkerEnv extends ApiWorkerEnv {
  ASSETS?: AssetsFetcher;
}

const instances = new WeakMap<object, Promise<ApiWorker>>();

function apiFor(env: CloudflareWorkerEnv): Promise<ApiWorker> {
  const existing = instances.get(env);
  if (existing) return existing;
  const created = createWorkerApiFromEnv(env);
  instances.set(env, created);
  return created;
}

async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  const raw = await request.text();
  if (raw.trim() === "") return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * In-process demo ranking protocol (`POST /ranking/v1/score`,
 * `POST /ranking/v1/rerank`, `GET /ranking/healthz`). Seeded ranking
 * endpoints point at these routes so the Cloudflare demo needs no external
 * demo-search HTTP server.
 */
export async function handleRankingRequest(
  request: Request,
  url: URL,
): Promise<Response | null> {
  const path = url.pathname.replace(/\/+$/u, "") || "/";
  if (request.method === "GET" && path === "/ranking/healthz") {
    return Response.json(demoRankerHealth());
  }
  if (
    request.method === "POST" &&
    (path === "/ranking/v1/score" || path === "/ranking/v1/rerank")
  ) {
    const body = await readJsonObject(request);
    try {
      const result =
        path === "/ranking/v1/rerank" ? rerankDemoRanking(body) : scoreDemoRanking(body);
      return Response.json(result);
    } catch (error) {
      if (error instanceof DemoRankerInputError) {
        return Response.json(
          { error: "invalid_request", message: error.message },
          { status: 400 },
        );
      }
      throw error;
    }
  }
  return null;
}

function isApiPath(pathname: string): boolean {
  return (
    pathname.startsWith("/api/") ||
    pathname.startsWith("/v1/") ||
    pathname === "/healthz" ||
    pathname === "/readyz"
  );
}

/**
 * Cloudflare Workers entry: the Verqua API (`/api/*`, `/v1/*`, health) plus
 * the demo ranker routes and the SPA static assets binding. Static asset
 * routing (`assets.run_worker_first` in wrangler.jsonc) decides which requests
 * reach this handler first; everything else falls through to ASSETS.
 */
export default {
  async fetch(
    request: Request,
    env: CloudflareWorkerEnv,
    ctx?: WorkerExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path.startsWith("/ranking/")) {
      const ranking = await handleRankingRequest(request, url);
      if (ranking) return ranking;
    }

    if (isApiPath(path)) {
      try {
        const api = await apiFor(env);
        return await api.fetch(request, ctx);
      } catch (error) {
        return Response.json(
          {
            error: "worker_startup_failed",
            detail: error instanceof Error ? error.message : String(error),
          },
          { status: 500 },
        );
      }
    }

    if (env.ASSETS) return env.ASSETS.fetch(request);
    return Response.json({ error: "not_found", path }, { status: 404 });
  },
};
