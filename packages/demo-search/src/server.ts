import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { SearchRequest } from "@verqua/runtime";
import { DEMO_CATALOG_VERSION } from "./catalog.js";
import { createDemoSearchEngine, type DemoSearchEngine } from "./engine.js";
import {
  DemoRankerInputError,
  demoRankerHealth,
  rerankDemoRanking,
  scoreDemoRanking,
} from "./ranker.js";

export interface DemoSearchServerOptions {
  port?: number;
  host?: string;
  engine?: DemoSearchEngine;
}

export interface DemoSearchServer {
  url: string;
  port: number;
  host: string;
  close(): Promise<void>;
}

const MAX_BODY_BYTES = 1_000_000;
const DEFAULT_PORT = 7801;

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("request body too large"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

async function readJsonObject(request: IncomingMessage): Promise<Record<string, unknown> | null> {
  const raw = await readBody(request);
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

function idsFrom(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((id): id is string => typeof id === "string" && id.length > 0)
    : [];
}

export async function startDemoSearchServer(
  options: DemoSearchServerOptions = {},
): Promise<DemoSearchServer> {
  const engine = options.engine ?? createDemoSearchEngine();
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? DEFAULT_PORT;

  const server: Server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
      const path = url.pathname.replace(/\/+$/u, "") || "/";

      try {
        if (request.method === "GET" && path === "/healthz") {
          sendJson(response, 200, {
            status: "ok",
            catalog_version: DEMO_CATALOG_VERSION,
            items: engine.stats().total,
          });
          return;
        }
        if (request.method === "GET" && path === "/v1/stats") {
          sendJson(response, 200, engine.stats());
          return;
        }
        if (request.method === "GET" && path === "/ranking/healthz") {
          sendJson(response, 200, demoRankerHealth());
          return;
        }
        if (
          request.method === "POST" &&
          (path === "/ranking/v1/score" || path === "/ranking/v1/rerank")
        ) {
          const body = await readJsonObject(request);
          try {
            const result =
              path === "/ranking/v1/rerank"
                ? rerankDemoRanking(body)
                : scoreDemoRanking(body);
            sendJson(response, 200, result);
          } catch (error) {
            if (error instanceof DemoRankerInputError) {
              sendJson(response, 400, { error: "invalid_request", message: error.message });
              return;
            }
            throw error;
          }
          return;
        }
        if (request.method === "POST" && path === "/v1/search") {
          const body = await readJsonObject(request);
          if (!body || typeof body.query !== "string") {
            sendJson(response, 400, { error: "invalid_request", message: "query must be a string" });
            return;
          }
          sendJson(response, 200, await engine.search(body as unknown as SearchRequest));
          return;
        }
        if (request.method === "POST" && path === "/v1/items") {
          const body = await readJsonObject(request);
          const ids = idsFrom(body?.ids);
          if (!body || ids.length === 0) {
            sendJson(response, 400, { error: "invalid_request", message: "ids must be a string array" });
            return;
          }
          sendJson(response, 200, { items: await engine.fetchByIds(ids) });
          return;
        }
        if (request.method === "GET" && path === "/v1/items") {
          const ids = idsFrom(url.searchParams.get("ids")?.split(",") ?? []);
          sendJson(response, 200, { items: await engine.fetchByIds(ids) });
          return;
        }
        sendJson(response, 404, { error: "not_found", message: `no route for ${path}` });
      } catch (error) {
        sendJson(response, 500, {
          error: "internal_error",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  const boundPort = address !== null && typeof address === "object" ? address.port : port;

  return {
    url: `http://${host}:${boundPort}`,
    port: boundPort,
    host,
    close(): Promise<void> {
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}
