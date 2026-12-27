import type { Context, Hono } from "hono";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  APICallError,
  NoOutputGeneratedError,
  convertToModelMessages,
  createUIMessageStreamResponse,
  generateText,
  pruneMessages,
  stepCountIs,
  streamText,
  type FinishReason,
  type LanguageModel,
  type UIMessage,
  type UIMessageChunk,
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
  /**
   * Stream token deltas as they arrive. Disable on CPU-constrained runtimes
   * (Cloudflare Workers) to generate buffered answers and stay under the CPU limit.
   */
  assistantStreaming?: boolean;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

interface BufferedGenerationStep {
  content?: unknown[];
}

interface BufferedGenerationResult {
  steps?: BufferedGenerationStep[];
  finishReason?: unknown;
  text?: unknown;
}

/**
 * Projects a non-streaming generateText result into both persisted UIMessage
 * parts and the equivalent UI message stream chunks so the browser receives the
 * same message shape as the streaming path without forwarding thousands of
 * token deltas through the Worker runtime.
 */
export function buildBufferedAssistantOutput(
  result: unknown,
  messageId: string,
): { parts: unknown[]; chunks: UIMessageChunk[] } {
  const record = isRecord(result) ? (result as BufferedGenerationResult) : {};
  const steps = Array.isArray(record.steps) ? record.steps : [];
  const parts: unknown[] = [];
  const chunks: UIMessageChunk[] = [{ type: "start", messageId }];
  let reasoningSeq = 0;
  let textSeq = 0;

  const emitText = (text: string) => {
    const id = `${messageId}-t${textSeq++}`;
    chunks.push({ type: "text-start", id });
    chunks.push({ type: "text-delta", id, delta: text });
    chunks.push({ type: "text-end", id });
    parts.push({ type: "text", text });
  };

  for (const step of steps) {
    parts.push({ type: "step-start" });
    chunks.push({ type: "start-step" });
    const content = Array.isArray(step.content) ? step.content : [];
    const resultsById = new Map<string, Record<string, unknown>>();
    const approvalsById = new Map<string, string>();
    const errorsById = new Map<string, string>();

    for (const item of content) {
      if (!isRecord(item)) continue;
      if (item.type === "tool-result" && typeof item.toolCallId === "string") {
        resultsById.set(item.toolCallId, item);
      } else if (item.type === "tool-error" && typeof item.toolCallId === "string") {
        const errorText =
          typeof item.error === "string"
            ? item.error
            : item.error instanceof Error
              ? item.error.message
              : "Tool execution failed";
        errorsById.set(item.toolCallId, errorText);
      } else if (item.type === "tool-approval-request") {
        const nestedToolCall = isRecord(item.toolCall) ? item.toolCall : null;
        const toolCallId =
          typeof nestedToolCall?.toolCallId === "string"
            ? nestedToolCall.toolCallId
            : typeof item.toolCallId === "string"
              ? item.toolCallId
              : null;
        const approvalId = typeof item.approvalId === "string" ? item.approvalId : null;
        if (toolCallId && approvalId) approvalsById.set(toolCallId, approvalId);
      }
    }

    for (const item of content) {
      if (!isRecord(item)) continue;
      if (item.type === "reasoning" && typeof item.text === "string" && item.text.trim()) {
        const id = `${messageId}-r${reasoningSeq++}`;
        chunks.push({ type: "reasoning-start", id });
        chunks.push({ type: "reasoning-delta", id, delta: item.text });
        chunks.push({ type: "reasoning-end", id });
        parts.push({ type: "reasoning", id, text: item.text, state: "done" });
      } else if (item.type === "text" && typeof item.text === "string" && item.text.trim()) {
        emitText(item.text);
      } else if (
        item.type === "tool-call" &&
        typeof item.toolCallId === "string" &&
        typeof item.toolName === "string"
      ) {
        const toolCallId = item.toolCallId;
        const toolName = item.toolName;
        const input = item.input;
        const partType = `tool-${toolName}`;
        chunks.push({ type: "tool-input-start", toolCallId, toolName });
        chunks.push({ type: "tool-input-available", toolCallId, toolName, input });

        const approvalId = approvalsById.get(toolCallId);
        if (approvalId) {
          chunks.push({ type: "tool-approval-request", approvalId, toolCallId });
          parts.push({
            type: partType,
            toolCallId,
            state: "approval-requested",
            input,
            approval: { id: approvalId },
          });
          continue;
        }
        const resultItem = resultsById.get(toolCallId);
        if (resultItem) {
          const output = "output" in resultItem ? resultItem.output : undefined;
          chunks.push({ type: "tool-output-available", toolCallId, output });
          parts.push({
            type: partType,
            toolCallId,
            state: "output-available",
            input,
            output,
          });
          continue;
        }
        const errorText = errorsById.get(toolCallId);
        if (errorText !== undefined) {
          chunks.push({ type: "tool-output-error", toolCallId, errorText });
          parts.push({
            type: partType,
            toolCallId,
            state: "output-error",
            input,
            errorText,
          });
          continue;
        }
        parts.push({ type: partType, toolCallId, state: "input-available", input });
      }
    }
    chunks.push({ type: "finish-step" });
  }

  if (parts.length === 0 && typeof record.text === "string" && record.text.trim()) {
    const id = `${messageId}-t${textSeq++}`;
    chunks.push({ type: "text-start", id });
    chunks.push({ type: "text-delta", id, delta: record.text });
    chunks.push({ type: "text-end", id });
    parts.push({ type: "text", text: record.text });
  }

  chunks.push({
    type: "finish",
    ...(typeof record.finishReason === "string"
      ? { finishReason: record.finishReason as FinishReason }
      : {}),
  });
  return { parts, chunks };
}

function uiChunksToStream(chunks: UIMessageChunk[]): ReadableStream<UIMessageChunk> {
  return new ReadableStream<UIMessageChunk>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

async function upsertAssistantMessage(
  db: PlatformDatabase,
  input: {
    tenantId: string;
    conversationId: string;
    messageId: string;
    parts: unknown[];
    finishedAt: string;
  },
): Promise<void> {
  const exists = await db.get<{ id: string }>(
    "SELECT id FROM agent_messages WHERE id = ? AND conversation_id = ?",
    [input.messageId, input.conversationId],
  );
  if (exists) {
    await db.run(
      `UPDATE agent_messages SET parts_json = ? WHERE id = ? AND conversation_id = ?`,
      [JSON.stringify(input.parts), input.messageId, input.conversationId],
    );
  } else {
    await db.run(
      `INSERT INTO agent_messages
         (id, tenant_id, conversation_id, role, parts_json, usage_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        input.messageId,
        input.tenantId,
        input.conversationId,
        "assistant",
        JSON.stringify(input.parts),
        null,
        input.finishedAt,
      ],
    );
  }
  await db.run(
    "UPDATE agent_conversations SET updated_at = ? WHERE id = ? AND tenant_id = ?",
    [input.finishedAt, input.conversationId, input.tenantId],
  );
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

    const assistantStreaming = deps.assistantStreaming !== false;
    if (!assistantStreaming) {
      try {
        const result = await generateText({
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
        });
        const messageId = randomId("agm");
        const { parts, chunks } = buildBufferedAssistantOutput(result, messageId);
        if (hasToolWithoutTrailingText(parts)) {
          console.warn("[assistant] buffered output finished without final text", {
            conversationId,
            partsCount: parts.length,
          });
        }
        const finishedAt = now().toISOString();
        try {
          await upsertAssistantMessage(deps.db, {
            tenantId: tenant.id,
            conversationId,
            messageId,
            parts,
            finishedAt,
          });
        } catch (error) {
          console.error("[assistant] buffered persistence failed", {
            conversationId,
            tenantId: tenant.id,
            error,
          });
        }
        return createUIMessageStreamResponse({
          stream: uiChunksToStream(chunks),
          headers: {
            "x-verqua-conversation-id": conversationId,
          },
        });
      } catch (error) {
        const errorText =
          error instanceof Error && ASSISTANT_ERROR_CODES.has(error.message)
            ? error.message
            : formatAssistantStreamError(error);
        console.error("[assistant] buffered generation error", {
          conversationId,
          tenantId: tenant.id,
          error,
        });
        return createUIMessageStreamResponse({
          stream: uiChunksToStream([{ type: "error", errorText }]),
          headers: {
            "x-verqua-conversation-id": conversationId,
          },
        });
      }
    }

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
          await upsertAssistantMessage(deps.db, {
            tenantId: tenant.id,
            conversationId,
            messageId: msgId,
            parts,
            finishedAt,
          });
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
