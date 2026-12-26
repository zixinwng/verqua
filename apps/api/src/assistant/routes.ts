import type { Context, Hono } from "hono";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  APICallError,
  NoOutputGeneratedError,
  convertToModelMessages,
  pruneMessages,
  stepCountIs,
  streamText,
  type LanguageModel,
  type UIMessage,
} from "ai";
import {
  decryptSecret,
  getProjectAiCapabilities,
  isOpenCodeGatewayUrl,
  randomId,
  requireAuth,
  resolveTenantProject,
  safeJsonParse,
  type AgentConversationRow,
  type AgentMessageRow,
  type EncryptionKeyInput,
  type LlmProviderRow,
  type PlatformDatabase,
  type PlatformEnv,
} from "@verqua/platform";
import { createVerquaAgentTools } from "./mcp-bridge.js";

export interface AssistantRoutesDeps {
  db: PlatformDatabase;
  sessionSecret: string;
  encryptionKey: EncryptionKeyInput;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  /** Optional language model override for deterministic unit tests. */
  assistantModel?: LanguageModel | null;
}

function extractBearerToken(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const match = /^Bearer\s+(.+)$/iu.exec(header.trim());
  return match?.[1]?.trim() || undefined;
}

function extractTextFromParts(parts: unknown): string {
  if (!Array.isArray(parts)) return "";
  const chunks: string[] = [];
  for (const part of parts) {
    if (
      part &&
      typeof part === "object" &&
      (part as { type?: unknown }).type === "text" &&
      typeof (part as { text?: unknown }).text === "string"
    ) {
      chunks.push((part as { text: string }).text);
    }
  }
  return chunks.join("").trim();
}

function deriveTitle(messages: UIMessage[]): string {
  for (const msg of messages) {
    if (msg.role === "user") {
      const text = extractTextFromParts(msg.parts);
      if (text) {
        const clean = text.replace(/\s+/gu, " ").trim();
        return clean.length > 40 ? `${clean.slice(0, 40)}…` : clean;
      }
    }
  }
  return "New conversation";
}

const MAX_ASSISTANT_STEPS = 8;
const MAX_TOOL_CALLS_BEFORE_SYNTHESIS = 8;

const ASSISTANT_ERROR_CODES = new Set([
  "upstream_timeout",
  "upstream_rate_limited",
  "upstream_auth_error",
  "upstream_http_5xx",
  "empty_model_response",
  "stream_error",
]);

function formatAssistantStreamError(error: unknown): string {
  const errObj = error && typeof error === "object" ? (error as Record<string, unknown>) : null;
  const name = typeof errObj?.name === "string" ? errObj.name : "";
  const message =
    error instanceof Error
      ? error.message
      : typeof errObj?.message === "string"
        ? errObj.message
        : "";
  const lower = message.toLowerCase();

  if (
    name === "AbortError" ||
    name === "TimeoutError" ||
    lower.includes("timeout") ||
    lower.includes("timed out")
  ) {
    return "upstream_timeout";
  }

  const statusCode =
    error instanceof APICallError
      ? error.statusCode
      : typeof errObj?.statusCode === "number"
        ? errObj.statusCode
        : typeof errObj?.status === "number"
          ? errObj.status
          : undefined;

  if (statusCode === 429) return "upstream_rate_limited";
  if (statusCode === 401 || statusCode === 403) return "upstream_auth_error";
  if (statusCode !== undefined && statusCode >= 500) return "upstream_http_5xx";

  if (error instanceof NoOutputGeneratedError || name === "AI_NoOutputGeneratedError") {
    return "empty_model_response";
  }
  return "stream_error";
}

function hasToolWithoutTrailingText(parts: unknown): boolean {
  if (!Array.isArray(parts)) return false;
  let lastToolIndex = -1;
  let lastTextIndex = -1;
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (!part || typeof part !== "object") continue;
    const type = (part as { type?: unknown }).type;
    if (typeof type !== "string") continue;
    if (type.startsWith("tool-") || type === "dynamic-tool") {
      lastToolIndex = i;
    } else if (type === "text") {
      const text = (part as { text?: unknown }).text;
      if (typeof text === "string" && text.trim().length > 0) {
        lastTextIndex = i;
      }
    }
  }
  return lastToolIndex >= 0 && lastTextIndex < lastToolIndex;
}

function buildSystemPrompt(input: {
  tenantName: string;
  projectName: string | null;
  projectSlug: string | null;
  projectId: string | null;
  userRole: string | null;
  nowIso: string;
}): string {
  const scopeLine = input.projectId
    ? `Active project: ${input.projectName ?? input.projectSlug ?? input.projectId} (id: ${input.projectId}, slug: ${input.projectSlug ?? "unknown"}).`
    : "Scope: all accessible projects in the organization.";
  return [
    "You are Verqua AI Assistant, an embedded search quality assistant inside the Verqua platform.",
    `Organization: ${input.tenantName}.`,
    scopeLine,
    `Current user role: ${input.userRole ?? "unknown"}.`,
    `Current UTC time: ${input.nowIso}.`,
    "",
    "Guidelines:",
    "- Answer concisely and accurately using real data fetched from your tools. Never fabricate metrics, counts, or IDs.",
    "- Fetch needed data in 1–2 parallel read-tool rounds; avoid repeating overlapping queries for the same tool (e.g. calling list_clusters twice).",
    "- After tool calls finish, ALWAYS write a clear final Markdown answer summarizing findings and next steps. Never stop immediately after a tool call.",
    "- Respond in the same language as the user (Chinese or English).",
    "- When generating data reports, output clean Markdown with structured comparison tables, key anomalies ranked P0/P1/P2, and actionable recommendations.",
    "- Include clickable in-app relative Markdown links where relevant: e.g. [Search Overview](/overview), [Badcase Clusters](/cases/clusters), [Evaluation Rounds](/eval/rounds), [Rulesets](/rules/rulesets), [Ranking Models](/rules/models), [Releases](/rules/releases), [Experiments](/experiments/list), [Approvals & Notifications](/inbox).",
    "- If a tool returns an error such as ai_capability_disabled or insufficient_role/forbidden, clearly explain the reason to the user and suggest next steps without retrying blindly.",
    "- Safety rule: NEVER claim to activate production rules, approve change requests, or conclude/roll out production experiments automatically. Direct the user to [Approvals & Notifications](/inbox) or [Releases](/rules/releases) for human approval.",
    "- Write-confirmation tools pause for user confirmation before running; clearly summarize what you intend to create or modify.",
  ].join("\n");
}

function serializeConversation(row: AgentConversationRow) {
  return {
    id: row.id,
    project_id: row.project_id ?? null,
    title: row.title,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function serializeMessage(row: AgentMessageRow) {
  return {
    id: row.id,
    role: row.role,
    parts: safeJsonParse<unknown[]>(row.parts_json, []),
    usage: row.usage_json ? safeJsonParse<Record<string, unknown> | null>(row.usage_json, null) : null,
    created_at: row.created_at,
  };
}

async function resolveAssistantModel(
  deps: AssistantRoutesDeps,
  tenantId: string,
  sessionId: string,
): Promise<LanguageModel | null> {
  if (deps.assistantModel) return deps.assistantModel;

  const provider = await deps.db.get<LlmProviderRow>(
    `SELECT id, tenant_id, name, kind, base_url, model, encrypted_api_key, is_default, created_at
     FROM llm_providers
     WHERE tenant_id = ? AND kind = 'openai_compatible'
     ORDER BY is_default DESC, created_at ASC
     LIMIT 1`,
    [tenantId],
  );
  if (!provider || !provider.base_url || !provider.model) {
    return null;
  }

  let apiKey = "not-required";
  if (provider.encrypted_api_key) {
    try {
      apiKey = await decryptSecret(deps.encryptionKey, provider.encrypted_api_key);
    } catch {
      return null;
    }
  }

  const client = createOpenAICompatible({
    name: provider.name || "verqua-default",
    baseURL: provider.base_url.replace(/\/+$/u, ""),
    apiKey,
    ...(isOpenCodeGatewayUrl(provider.base_url)
      ? { headers: { "x-opencode-session": sessionId } }
      : {}),
    ...(deps.fetchImpl ? { fetch: deps.fetchImpl } : {}),
  });
  return client(provider.model);
}

export function registerAssistantRoutes(
  app: Hono<PlatformEnv>,
  deps: AssistantRoutesDeps,
): void {
  const auth = requireAuth({
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    ...(deps.now ? { now: deps.now } : {}),
  });
  const now = () => (deps.now ? deps.now() : new Date());

  const chatHandler = async (c: Context<PlatformEnv>) => {
    const tenant = c.get("tenant");
    const actor = c.get("auth");
    const userId = actor.userId ?? actor.id;

    let body: {
      conversation_id?: unknown;
      project_id?: unknown;
      messages?: unknown;
    };
    try {
      const parsed = await c.req.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return c.json({ error: "invalid_request" }, 400);
      }
      body = parsed as typeof body;
    } catch {
      return c.json({ error: "invalid_request" }, 400);
    }

    const rawMessages = Array.isArray(body.messages) ? (body.messages as UIMessage[]) : [];
    if (rawMessages.length === 0) {
      return c.json({ error: "invalid_request", field: "messages" }, 400);
    }

    const requestedProjectId =
      typeof body.project_id === "string" && body.project_id.trim() !== ""
        ? body.project_id.trim()
        : null;
    let resolvedProject: { id: string; slug: string; name: string; searchAiAnswerEnabled: boolean } | null = null;
    if (requestedProjectId) {
      const row = await resolveTenantProject(deps.db, tenant.id, requestedProjectId);
      if (!row) {
        return c.json({ error: "project_not_found" }, 404);
      }
      const caps = await getProjectAiCapabilities(deps.db, tenant.id, row.id);
      if (!caps.enabled) {
        return c.json(
          {
            error: "ai_capability_disabled",
            project_id: row.id,
            capability: "assistant",
            master_disabled: true,
          },
          403,
        );
      }
      resolvedProject = {
        id: row.id,
        slug: row.slug,
        name: row.name,
        searchAiAnswerEnabled: Boolean(caps.enabled && caps.search_ai_answer),
      };
    }

    const requestedConvId =
      typeof body.conversation_id === "string" && body.conversation_id.trim() !== ""
        ? body.conversation_id.trim()
        : null;
    const conversationId = requestedConvId ?? randomId("agc");

    const model = await resolveAssistantModel(deps, tenant.id, `ses_${conversationId}`);
    if (!model) {
      return c.json({ error: "llm_not_configured" }, 503);
    }

    const at = now().toISOString();

    if (requestedConvId) {
      const existing = await deps.db.get<AgentConversationRow>(
        `SELECT id, tenant_id, project_id, user_id, title, created_at, updated_at
         FROM agent_conversations
         WHERE id = ? AND tenant_id = ?`,
        [requestedConvId, tenant.id],
      );
      if (existing) {
        if (existing.user_id !== userId && actor.role !== "owner" && actor.role !== "admin") {
          return c.json({ error: "forbidden" }, 403);
        }
        await deps.db.run(
          "UPDATE agent_conversations SET updated_at = ? WHERE id = ? AND tenant_id = ?",
          [at, existing.id, tenant.id],
        );
      } else {
        await deps.db.run(
          `INSERT INTO agent_conversations
             (id, tenant_id, project_id, user_id, title, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            conversationId,
            tenant.id,
            resolvedProject?.id ?? null,
            userId,
            deriveTitle(rawMessages),
            at,
            at,
          ],
        );
      }
    } else {
      await deps.db.run(
        `INSERT INTO agent_conversations
           (id, tenant_id, project_id, user_id, title, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          conversationId,
          tenant.id,
          resolvedProject?.id ?? null,
          userId,
          deriveTitle(rawMessages),
          at,
          at,
        ],
      );
    }

    // Persist the latest user message if not already stored.
    const lastUserMessage = [...rawMessages].reverse().find((m) => m.role === "user");
    if (lastUserMessage) {
      const msgId =
        typeof lastUserMessage.id === "string" && lastUserMessage.id.trim() !== ""
          ? lastUserMessage.id
          : randomId("agm");
      const existingMsg = await deps.db.get<{ id: string }>(
        "SELECT id FROM agent_messages WHERE id = ? AND conversation_id = ?",
        [msgId, conversationId],
      );
      if (!existingMsg) {
        await deps.db.run(
          `INSERT INTO agent_messages
             (id, tenant_id, conversation_id, role, parts_json, usage_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            msgId,
            tenant.id,
            conversationId,
            "user",
            JSON.stringify(lastUserMessage.parts ?? []),
            null,
            at,
          ],
        );
      }
    }

    const token = extractBearerToken(c.req.header("authorization"));
    const tools = createVerquaAgentTools({
      app,
      ...(token ? { token } : {}),
      projectId: resolvedProject?.id ?? null,
      searchAiAnswerEnabled: resolvedProject?.searchAiAnswerEnabled ?? false,
    });

    const system = buildSystemPrompt({
      tenantName: tenant.name,
      projectName: resolvedProject?.name ?? null,
      projectSlug: resolvedProject?.slug ?? null,
      projectId: resolvedProject?.id ?? null,
      userRole: actor.role ?? null,
      nowIso: at,
    });

    const rawModelMessages = await convertToModelMessages(rawMessages, { tools });
    const modelMessages = pruneMessages({
      messages: rawModelMessages,
      reasoning: "before-last-message",
      toolCalls: "before-last-2-messages",
    });
    const result = streamText({
      model,
      system,
      messages: modelMessages,
      tools,
      stopWhen: stepCountIs(MAX_ASSISTANT_STEPS),
      maxRetries: 2,
      timeout: { stepMs: 90_000, totalMs: 240_000 },
      prepareStep: ({ stepNumber, steps }) => {
        const totalToolCalls = steps.reduce(
          (sum, step) => sum + (step.toolCalls?.length ?? 0),
          0,
        );
        if (
          stepNumber >= MAX_ASSISTANT_STEPS - 1 ||
          totalToolCalls >= MAX_TOOL_CALLS_BEFORE_SYNTHESIS
        ) {
          return { toolChoice: "none" as const };
        }
        return undefined;
      },
      onError: ({ error }) => {
        console.error("[assistant] streamText error", {
          conversationId,
          tenantId: tenant.id,
          error,
        });
      },
    });

    return result.toUIMessageStreamResponse({
      originalMessages: rawMessages,
      sendReasoning: true,
      headers: {
        "x-verqua-conversation-id": conversationId,
      },
      onError: (error) => {
        if (error instanceof Error && ASSISTANT_ERROR_CODES.has(error.message)) {
          return error.message;
        }
        console.error("[assistant] UI stream error", {
          conversationId,
          tenantId: tenant.id,
          error,
        });
        return formatAssistantStreamError(error);
      },
      onFinish: async ({ responseMessage, isAborted, finishReason }) => {
        const parts = responseMessage.parts ?? [];
        if (isAborted || hasToolWithoutTrailingText(parts)) {
          console.warn("[assistant] stream finished without final text", {
            conversationId,
            isAborted,
            finishReason,
            partsCount: parts.length,
          });
        }
        const finishedAt = now().toISOString();
        try {
          const msgId =
            typeof responseMessage.id === "string" && responseMessage.id.trim() !== ""
              ? responseMessage.id
              : randomId("agm");
          const exists = await deps.db.get<{ id: string }>(
            "SELECT id FROM agent_messages WHERE id = ? AND conversation_id = ?",
            [msgId, conversationId],
          );
          if (exists) {
            await deps.db.run(
              `UPDATE agent_messages SET parts_json = ? WHERE id = ? AND conversation_id = ?`,
              [JSON.stringify(parts), msgId, conversationId],
            );
          } else {
            await deps.db.run(
              `INSERT INTO agent_messages
                 (id, tenant_id, conversation_id, role, parts_json, usage_json, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?)`,
              [
                msgId,
                tenant.id,
                conversationId,
                responseMessage.role,
                JSON.stringify(parts),
                null,
                finishedAt,
              ],
            );
          }
          await deps.db.run(
            "UPDATE agent_conversations SET updated_at = ? WHERE id = ? AND tenant_id = ?",
            [finishedAt, conversationId, tenant.id],
          );
        } catch {
          // Persistence failure must not crash the completed stream.
        }
      },
    });
  };

  const listConversationsHandler = async (c: Context<PlatformEnv>) => {
    const tenant = c.get("tenant");
    const actor = c.get("auth");
    const userId = actor.userId ?? actor.id;
    const projectIdParam = c.req.query("project_id")?.trim() || "";
    const limitRaw = Number(c.req.query("limit") ?? 30);
    const offsetRaw = Number(c.req.query("offset") ?? 0);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(100, Math.floor(limitRaw))) : 30;
    const offset = Number.isFinite(offsetRaw) ? Math.max(0, Math.floor(offsetRaw)) : 0;

    const where = ["tenant_id = ?", "user_id = ?"];
    const params: unknown[] = [tenant.id, userId];
    if (projectIdParam) {
      where.push("project_id = ?");
      params.push(projectIdParam);
    }

    const rows = await deps.db.all<AgentConversationRow>(
      `SELECT id, tenant_id, project_id, user_id, title, created_at, updated_at
       FROM agent_conversations
       WHERE ${where.join(" AND ")}
       ORDER BY updated_at DESC, id DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );
    return c.json({ items: rows.map(serializeConversation) });
  };

  const getConversationHandler = async (c: Context<PlatformEnv>) => {
    const tenant = c.get("tenant");
    const actor = c.get("auth");
    const userId = actor.userId ?? actor.id;
    const id = c.req.param("id");

    const row = await deps.db.get<AgentConversationRow>(
      `SELECT id, tenant_id, project_id, user_id, title, created_at, updated_at
       FROM agent_conversations
       WHERE id = ? AND tenant_id = ?`,
      [id, tenant.id],
    );
    if (!row) return c.json({ error: "not_found" }, 404);
    if (row.user_id !== userId && actor.role !== "owner" && actor.role !== "admin") {
      return c.json({ error: "not_found" }, 404);
    }

    const messages = await deps.db.all<AgentMessageRow>(
      `SELECT id, tenant_id, conversation_id, role, parts_json, usage_json, created_at
       FROM agent_messages
       WHERE conversation_id = ? AND tenant_id = ?
       ORDER BY created_at ASC, id ASC`,
      [row.id, tenant.id],
    );
    return c.json({
      conversation: serializeConversation(row),
      messages: messages.map(serializeMessage),
    });
  };

  const deleteConversationHandler = async (c: Context<PlatformEnv>) => {
    const tenant = c.get("tenant");
    const actor = c.get("auth");
    const userId = actor.userId ?? actor.id;
    const id = c.req.param("id");

    const row = await deps.db.get<AgentConversationRow>(
      `SELECT id, tenant_id, project_id, user_id, title, created_at, updated_at
       FROM agent_conversations
       WHERE id = ? AND tenant_id = ?`,
      [id, tenant.id],
    );
    if (!row) return c.json({ error: "not_found" }, 404);
    if (row.user_id !== userId && actor.role !== "owner" && actor.role !== "admin") {
      return c.json({ error: "not_found" }, 404);
    }

    await deps.db.run(
      "DELETE FROM agent_conversations WHERE id = ? AND tenant_id = ?",
      [row.id, tenant.id],
    );
    return c.json({ deleted: true, id: row.id });
  };

  for (const prefix of ["/v1/platform/assistant", "/api/platform/assistant"] as const) {
    app.post(`${prefix}/chat`, auth, chatHandler);
    app.get(`${prefix}/conversations`, auth, listConversationsHandler);
    app.get(`${prefix}/conversations/:id`, auth, getConversationHandler);
    app.delete(`${prefix}/conversations/:id`, auth, deleteConversationHandler);
  }
}
