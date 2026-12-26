import type { Hono } from "hono";
import { jsonSchema, tool, type ToolSet } from "ai";
import {
  createMcpServer,
  TOOL_DEFINITIONS,
  type McpToolDefinition,
} from "@verqua/mcp";
import type { PlatformEnv } from "@verqua/platform";
import { compactToolOutput, normalizeToolInput } from "./tool-output.js";

export interface VerquaAgentToolsOptions {
  app: Hono<PlatformEnv>;
  token?: string;
  projectId?: string | null;
  /** When false/omitted, Search AI Answer MCP tools stay hidden for zero intrusion. */
  searchAiAnswerEnabled?: boolean;
}

const AI_ANSWER_MCP_TOOLS = new Set([
  "get_ai_answer_resolution_metrics",
  "list_ai_answer_versions",
  "compare_ai_answer_sandbox",
  "run_ai_answer_eval_round",
]);

function acceptsProjectId(def: McpToolDefinition): boolean {
  const props = def.inputSchema.properties;
  return Boolean(props && typeof props === "object" && "project_id" in props);
}

/**
 * Wraps the existing `@verqua/mcp` server in-process over `app.fetch` so the
 * built-in assistant shares a single tool source of truth with external MCP
 * clients and enforces the caller's exact Bearer token, RBAC, and project AI
 * capability switches with zero network hop.
 */
export function createVerquaAgentTools(
  options: VerquaAgentToolsOptions,
): ToolSet {
  const server = createMcpServer({
    baseUrl: "http://verqua.internal",
    apiPrefix: "/v1",
    ...(options.token ? { token: options.token } : {}),
    fetchImpl: async (input, init) => {
      const request =
        input instanceof Request ? new Request(input, init) : new Request(String(input), init);
      return await options.app.fetch(request);
    },
  });

  const tools: ToolSet = {};
  for (const def of TOOL_DEFINITIONS) {
    // Never expose restricted (L2 production approval/activation/conclusion) tools for execution.
    if (def.riskLevel === "restricted") continue;
    // Strict Opt-in: hide AI Answer tools unless the active project enables search_ai_answer.
    if (!options.searchAiAnswerEnabled && AI_ANSWER_MCP_TOOLS.has(def.name)) continue;

    const schema = jsonSchema<Record<string, unknown>>(def.inputSchema as Parameters<typeof jsonSchema>[0]);
    const execute = async (rawInput: Record<string, unknown>) => {
      const args: Record<string, unknown> =
        rawInput && typeof rawInput === "object" && !Array.isArray(rawInput)
          ? { ...rawInput }
          : {};
      if (
        options.projectId &&
        acceptsProjectId(def) &&
        (args.project_id === undefined || args.project_id === null || String(args.project_id).trim() === "")
      ) {
        args.project_id = options.projectId;
      }
      try {
        const normalizedArgs = normalizeToolInput(def.name, args);
        const result = await server.callTool(def.name, normalizedArgs);
        return compactToolOutput(def.name, result);
      } catch (error) {
        const record = error as {
          code?: unknown;
          status?: unknown;
          message?: unknown;
          details?: unknown;
        };
        return compactToolOutput(def.name, {
          ok: false,
          error: typeof record?.code === "string" ? record.code : "tool_call_failed",
          ...(typeof record?.status === "number" ? { status: record.status } : {}),
          message:
            error instanceof Error ? error.message : "Tool execution failed",
          ...(record?.details !== undefined ? { details: record.details } : {}),
        });
      }
    };

    tools[def.name] = tool({
      description: def.description,
      inputSchema: schema,
      ...(def.riskLevel === "write_confirm" ? { needsApproval: true } : {}),
      execute,
    });
  }

  return tools;
}
