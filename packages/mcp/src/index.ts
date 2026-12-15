#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { createVerquaClient } from "@verqua/sdk";

export const MCP_SERVER_NAME = "verqua-mcp";
export const MCP_SERVER_VERSION = "0.1.0";
export const MCP_PROTOCOL_VERSION = "2024-11-05";

export const MCP_TOOLS = [
  "create_regression_gate",
  "get_regression_gate",
  "ingest_badcases",
  "list_clusters",
  "handoff_cluster",
  "suggest_rules",
  "preview_sandbox",
  "create_experiment",
  "conclude_experiment",
] as const;

export type McpToolName = (typeof MCP_TOOLS)[number];

export interface McpToolDefinition {
  name: McpToolName;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export interface VerquaMcpOptions {
  baseUrl: string;
  token?: string;
  apiPrefix?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class McpToolError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "McpToolError";
    this.code = code;
  }
}

export const TOOL_DEFINITIONS: McpToolDefinition[] = [
  {
    name: "create_regression_gate",
    description:
      "Create an offline regression gate under an eval project (POST /v1/eval/projects/:id/gates).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string" },
        idempotency_key: { type: "string" },
        mode: { type: "string", enum: ["fast_llm", "hybrid_async"] },
        source_ref: { type: "object" },
        queries: { type: "array" },
        thresholds: { type: "object" },
        baseline_round_id: { type: "string" },
        callback_url: { type: "string" },
        request: { type: "object" },
      },
      required: ["project_id"],
    },
  },
  {
    name: "get_regression_gate",
    description: "Fetch a regression gate run by id (GET /v1/eval/gates/:id).",
    inputSchema: {
      type: "object",
      properties: { gate_run_id: { type: "string" } },
      required: ["gate_run_id"],
    },
  },
  {
    name: "ingest_badcases",
    description:
      "Ingest badcase observations into the cases pool (POST /v1/cases/ingest/badcases).",
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string" },
        batch_id: { type: "string" },
        items: { type: "array" },
      },
      required: ["items"],
    },
  },
  {
    name: "list_clusters",
    description:
      "List badcase clusters with optional status/attention filters (GET /v1/cases/clusters).",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string" },
        attention: { type: "boolean" },
        sort: { type: "string" },
        limit: { type: "number" },
        offset: { type: "number" },
      },
    },
  },
  {
    name: "handoff_cluster",
    description:
      "Hand a cluster off to RulePilot (POST /v1/cases/clusters/:id/handoff).",
    inputSchema: {
      type: "object",
      properties: { cluster_id: { type: "string" } },
      required: ["cluster_id"],
    },
  },
  {
    name: "suggest_rules",
    description:
      "Generate rule suggestions from a query/cluster (POST /v1/rules/ai/suggestions).",
    inputSchema: {
      type: "object",
      properties: {
        source_cluster_id: { type: "string" },
        source_case_id: { type: "string" },
        query: { type: "string" },
        ruleset_id: { type: "string" },
        cluster_context: { type: "object" },
        anomalies: { type: "array" },
      },
    },
  },
  {
    name: "preview_sandbox",
    description:
      "Run a deterministic sandbox preview (POST /v1/rules/sandbox/preview).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        rules: { type: "array" },
        ruleset_id: { type: "string" },
        top_k: { type: "number" },
      },
      required: ["query"],
    },
  },
  {
    name: "create_experiment",
    description:
      "Create an online experiment (POST /v1/experiments/experiments).",
    inputSchema: {
      type: "object",
      properties: {
        layer_id: { type: "string" },
        name: { type: "string" },
        status: { type: "string" },
        variants: { type: "array" },
      },
      required: ["layer_id", "name", "variants"],
    },
  },
  {
    name: "conclude_experiment",
    description:
      "Confirm an experiment conclusion (POST /v1/experiments/experiments/:id/conclusions).",
    inputSchema: {
      type: "object",
      properties: {
        experiment_id: { type: "string" },
        decision: { type: "string" },
        reason: { type: "string" },
        variant_key: { type: "string" },
        human_confirmed: { type: "boolean" },
        decided_by: { type: "string" },
      },
      required: ["experiment_id", "decision", "reason"],
    },
  },
];

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function requiredString(args: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  throw new McpToolError("invalid_request", `${keys[0]} is required`);
}

function omit(args: Record<string, unknown>, ...keys: string[]): Record<string, unknown> {
  const out = { ...args };
  for (const key of keys) delete out[key];
  return out;
}

export interface McpServer {
  tools: readonly string[];
  toolDefinitions: McpToolDefinition[];
  callTool(name: string, args?: unknown): Promise<unknown>;
  handleRpc(request: unknown): Promise<unknown>;
}

export function createMcpServer(options: VerquaMcpOptions): McpServer {
  const client = createVerquaClient({
    baseUrl: options.baseUrl,
    ...(options.token !== undefined ? { token: options.token } : {}),
    ...(options.apiPrefix !== undefined ? { apiPrefix: options.apiPrefix } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });

  async function callTool(name: string, rawArgs?: unknown): Promise<unknown> {
    if (!(MCP_TOOLS as readonly string[]).includes(name)) {
      throw new McpToolError("unknown_tool", `Unknown tool: ${name}`);
    }
    const args = asRecord(rawArgs);
    switch (name as McpToolName) {
      case "create_regression_gate": {
        const projectId = requiredString(args, "project_id", "projectId");
        const body =
          args.request !== undefined
            ? asRecord(args.request)
            : omit(args, "project_id", "projectId");
        return client.request(
          "POST",
          `/eval/projects/${encodeURIComponent(projectId)}/gates`,
          { body },
        );
      }
      case "get_regression_gate": {
        const gateId = requiredString(args, "gate_run_id", "gateRunId", "id");
        return client.request("GET", `/eval/gates/${encodeURIComponent(gateId)}`);
      }
      case "ingest_badcases": {
        return client.request("POST", "/cases/ingest/badcases", { body: args });
      }
      case "list_clusters": {
        return client.request("GET", "/cases/clusters", {
          query: {
            status: typeof args.status === "string" ? args.status : undefined,
            attention:
              typeof args.attention === "boolean"
                ? args.attention
                  ? "true"
                  : "false"
                : typeof args.attention === "string"
                  ? args.attention
                  : undefined,
            sort: typeof args.sort === "string" ? args.sort : undefined,
            limit: typeof args.limit === "number" ? args.limit : undefined,
            offset: typeof args.offset === "number" ? args.offset : undefined,
          },
        });
      }
      case "handoff_cluster": {
        const clusterId = requiredString(args, "cluster_id", "clusterId", "id");
        return client.request(
          "POST",
          `/cases/clusters/${encodeURIComponent(clusterId)}/handoff`,
          { body: {} },
        );
      }
      case "suggest_rules": {
        return client.request("POST", "/rules/ai/suggestions", { body: args });
      }
      case "preview_sandbox": {
        return client.request("POST", "/rules/sandbox/preview", { body: args });
      }
      case "create_experiment": {
        return client.request("POST", "/experiments/experiments", { body: args });
      }
      case "conclude_experiment": {
        const experimentId = requiredString(
          args,
          "experiment_id",
          "experimentId",
          "id",
        );
        const body = omit(args, "experiment_id", "experimentId", "id");
        return client.request(
          "POST",
          `/experiments/experiments/${encodeURIComponent(experimentId)}/conclusions`,
          { body },
        );
      }
    }
    throw new McpToolError("unknown_tool", `Unknown tool: ${name}`);
  }

  async function handleRpc(request: unknown): Promise<unknown> {
    if (!request || typeof request !== "object" || Array.isArray(request)) {
      return {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid Request" },
      };
    }
    const message = request as { id?: unknown; method?: unknown; params?: unknown };
    const hasId = message.id !== undefined;
    const id = hasId ? message.id : null;
    const method = message.method;
    if (typeof method !== "string") {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32600, message: "Invalid Request" },
      };
    }
    if (!hasId && method.startsWith("notifications/")) {
      return undefined;
    }
    if (method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
          capabilities: { tools: {} },
        },
      };
    }
    if (method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id,
        result: { tools: TOOL_DEFINITIONS },
      };
    }
    if (method === "tools/call") {
      const params = asRecord(message.params);
      const name = typeof params.name === "string" ? params.name : "";
      try {
        const result = await callTool(name, params.arguments);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(result) }],
            isError: false,
          },
        };
      } catch (error) {
        const record = error as { code?: unknown; message?: unknown } | undefined;
        const code =
          typeof record?.code === "string"
            ? record.code
            : error instanceof McpToolError
              ? error.code
              : "internal_error";
        const text = error instanceof Error ? error.message : "Tool call failed";
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify({ code, message: text }) }],
            isError: true,
          },
        };
      }
    }
    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  }

  return {
    tools: MCP_TOOLS,
    toolDefinitions: TOOL_DEFINITIONS,
    callTool,
    handleRpc,
  };
}

/** Minimal stdio transport: newline-delimited JSON-RPC 2.0. */
export function serveStdio(
  server: McpServer,
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
): void {
  let buffer = "";
  let chain: Promise<void> = Promise.resolve();
  input.setEncoding?.("utf8");
  input.on("data", (chunk: string | Buffer) => {
    buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) {
        chain = chain.then(async () => {
          let response: unknown;
          try {
            response = await server.handleRpc(JSON.parse(line));
          } catch {
            response = {
              jsonrpc: "2.0",
              id: null,
              error: { code: -32700, message: "Parse error" },
            };
          }
          if (response !== undefined) {
            output.write(`${JSON.stringify(response)}\n`);
          }
        });
      }
      newline = buffer.indexOf("\n");
    }
  });
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const server = createMcpServer({
    baseUrl:
      process.env.VERQUA_BASE_URL ??
      process.env.VERQUA_API_URL ??
      "http://127.0.0.1:8790",
    ...(process.env.VERQUA_TOKEN !== undefined
      ? { token: process.env.VERQUA_TOKEN }
      : process.env.VERQUA_API_TOKEN !== undefined
        ? { token: process.env.VERQUA_API_TOKEN }
        : {}),
  });
  serveStdio(server, process.stdin, process.stdout);
}
