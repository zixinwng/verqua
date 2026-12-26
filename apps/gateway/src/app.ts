import { Hono, type Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import {
  formatSseEvent,
  generateTraceId,
  SearchError,
  type AiAnswerRequest,
  type RuntimeLogger,
  type RuntimeSearchRequest,
  type SearchAdapter,
  type SearchItem,
  type SearchLabRuntime,
  type SearchMeta,
  type SearchResponse,
  type SuggestRequest,
  type TelemetryEvent,
} from "@verqua/runtime";
import type { GatewayConfig } from "./config.js";
import {
  createSearchKeyStore,
  type SearchKeyScope,
  type SearchKeyStore,
} from "./search-keys.js";

export interface GatewayMetricsSnapshot {
  total_requests: number;
  fail_open_count: number;
}

export interface GatewayAppDependencies {
  config: GatewayConfig;
  runtime: SearchLabRuntime;
  adapter: SearchAdapter;
  projects?: Record<string, { adapter: SearchAdapter; runtime: SearchLabRuntime }>;
  defaultProject?: string;
  searchKeyStore?: SearchKeyStore;
  waitUntil?: (task: Promise<unknown>) => void;
  logger?: RuntimeLogger;
  now?: () => number;
  metrics?: GatewayMetricsSnapshot;
}

export type GatewaySearchMeta = SearchMeta & { took_ms: number };

export interface GatewaySearchResponse extends Omit<SearchResponse, "meta"> {
  meta: GatewaySearchMeta;
}

const READY_TIMEOUT_MS = 1_000;
const MAX_TOP_K = 100;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function errorBody(code: string, message: string, extra: Record<string, unknown> = {}) {
  return { error: { code, message, ...extra } };
}

function constantTimeEquals(left: string, right: string): boolean {
  const length = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let index = 0; index < length; index += 1) {
    diff |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
  }
  return diff === 0;
}

function bearerToken(header: string | undefined): string {
  if (!header) return "";
  const match = /^Bearer\s+(.+)$/iu.exec(header.trim());
  return match?.[1] ?? "";
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function requestTraceId(context: Context): string {
  const supplied = context.req.header("x-searchlab-trace-id")?.trim();
  return supplied && supplied.length > 0 ? supplied : generateTraceId();
}

function errorStatus(error: unknown): number {
  if (!(error instanceof SearchError)) return 500;
  const code = error.code.toLowerCase();
  if (code.includes("timeout")) return 504;
  if (code === "invalid_request") return 400;
  if (
    code === "upstream_failed" ||
    code === "request_failed" ||
    code === "http_error" ||
    code === "invalid_response" ||
    code === "config_error"
  ) {
    return 502;
  }
  return 500;
}

function searchErrorPayload(error: unknown, traceId: string) {
  const code = error instanceof SearchError ? error.code : "INTERNAL_ERROR";
  const message =
    error instanceof Error ? error.message : "unexpected gateway failure";
  return errorBody(code, message, {
    trace_id: traceId,
    retryable: error instanceof SearchError ? error.retryable : false,
  });
}

interface ParsedSearch {
  request: RuntimeSearchRequest;
  override?: string;
}

function parseSearchBody(body: unknown, allowOverride: boolean): ParsedSearch | string {
  if (!isRecord(body)) return "request body must be a JSON object";
  if (typeof body.query !== "string" || body.query.trim() === "") {
    return "query must be a non-empty string";
  }
  if (body.top_k !== undefined) {
    if (
      typeof body.top_k !== "number" ||
      !Number.isInteger(body.top_k) ||
      body.top_k < 1 ||
      body.top_k > MAX_TOP_K
    ) {
      return `top_k must be an integer between 1 and ${MAX_TOP_K}`;
    }
  }
  if (
    body.offset !== undefined &&
    (typeof body.offset !== "number" || !Number.isInteger(body.offset) || body.offset < 0)
  ) {
    return "offset must be a non-negative integer";
  }
  if (body.cursor !== undefined && typeof body.cursor !== "string") {
    return "cursor must be a string";
  }
  if (body.session_id !== undefined && typeof body.session_id !== "string") {
    return "session_id must be a string";
  }
  if (body.filters !== undefined && !isRecord(body.filters)) return "filters must be an object";
  if (body.boost_clauses !== undefined && !Array.isArray(body.boost_clauses)) {
    return "boost_clauses must be an array";
  }
  if (body.exclude_item_ids !== undefined && !isStringArray(body.exclude_item_ids)) {
    return "exclude_item_ids must be a string array";
  }
  if (body.user_context !== undefined && !isRecord(body.user_context)) {
    return "user_context must be an object";
  }
  if (body.extra !== undefined && !isRecord(body.extra)) return "extra must be an object";
  if (
    body.override_ruleset_version !== undefined &&
    typeof body.override_ruleset_version !== "string"
  ) {
    return "override_ruleset_version must be a string";
  }

  const request: RuntimeSearchRequest = {
    query: body.query,
    ...(body.top_k !== undefined ? { top_k: body.top_k as number } : {}),
    ...(body.offset !== undefined ? { offset: body.offset as number } : {}),
    ...(body.cursor !== undefined ? { cursor: body.cursor as string } : {}),
    ...(body.session_id !== undefined ? { session_id: body.session_id as string } : {}),
    ...(body.filters !== undefined ? { filters: body.filters } : {}),
    ...(body.boost_clauses !== undefined
      ? { boost_clauses: body.boost_clauses as unknown[] }
      : {}),
    ...(body.exclude_item_ids !== undefined
      ? { exclude_item_ids: body.exclude_item_ids as string[] }
      : {}),
    ...(body.user_context !== undefined
      ? { user_context: body.user_context as RuntimeSearchRequest["user_context"] }
      : {}),
    ...(body.extra !== undefined ? { extra: body.extra } : {}),
  };

  const override =
    allowOverride && typeof body.override_ruleset_version === "string"
      ? body.override_ruleset_version
      : undefined;
  if (override) request.override_ruleset_version = override;
  return { request, ...(override ? { override } : {}) };
}

function parseSuggestBody(body: unknown): SuggestRequest | string {
  if (!isRecord(body)) return "request body must be a JSON object";
  if (typeof body.prefix !== "string") {
    return "prefix must be a string";
  }
  if (body.limit !== undefined) {
    if (
      typeof body.limit !== "number" ||
      !Number.isInteger(body.limit) ||
      body.limit < 1 ||
      body.limit > 20
    ) {
      return "limit must be an integer between 1 and 20";
    }
  }
  if (body.locale !== undefined && typeof body.locale !== "string") {
    return "locale must be a string";
  }
  if (body.user_context !== undefined && !isRecord(body.user_context)) {
    return "user_context must be an object";
  }
  return {
    prefix: body.prefix,
    ...(body.limit !== undefined ? { limit: body.limit as number } : {}),
    ...(body.locale !== undefined ? { locale: body.locale as string } : {}),
    ...(body.user_context !== undefined
      ? { user_context: body.user_context as SuggestRequest["user_context"] }
      : {}),
  };
}

function validateUserEvent(body: unknown): TelemetryEvent | string {
  if (!isRecord(body)) return "event body must be a JSON object";
  const traceId = typeof body.trace_id === "string" && body.trace_id !== "" ? body.trace_id : null;
  const hasExperimentIdentity =
    typeof body.experiment_id === "string" &&
    body.experiment_id !== "" &&
    typeof body.variant_key === "string" &&
    body.variant_key !== "" &&
    typeof body.rank === "number" &&
    Number.isInteger(body.rank) &&
    body.rank >= 1 &&
    typeof body.item_id === "string" &&
    body.item_id !== "";
  if (!traceId && !hasExperimentIdentity) {
    return "click/conversion requires trace_id or experiment_id + variant_key + rank + item_id";
  }
  if (
    body.rank !== undefined &&
    (typeof body.rank !== "number" || !Number.isInteger(body.rank) || body.rank < 1)
  ) {
    return "rank must be a positive integer";
  }
  if (body.item_id !== undefined && (typeof body.item_id !== "string" || body.item_id === "")) {
    return "item_id must be a non-empty string";
  }
  const event = { ...body } as TelemetryEvent;
  delete (event as { event?: unknown }).event;
  return event;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("readiness probe timed out")), timeoutMs);
    (timer as unknown as { unref?: () => void }).unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function createApp(deps: GatewayAppDependencies): Hono {
  const app = new Hono();
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const { config, runtime, adapter } = deps;
  const defaultProjectSlug = deps.defaultProject ?? config.defaultProject ?? "default";
  const authMode = config.server.authMode ?? "none";
  const searchKeyStore =
    deps.searchKeyStore ??
    createSearchKeyStore({
      config,
      defaultProject: defaultProjectSlug,
      ...(deps.logger ? { logger: deps.logger } : {}),
      ...(deps.now ? { now: deps.now } : {}),
      startPolling: false,
    });

  function extractSearchApiKey(context: Context): string | undefined {
    const bearer = bearerToken(context.req.header("authorization"));
    if (bearer) return bearer.trim();
    const headerKey = context.req.header("x-verqua-api-key")?.trim();
    return headerKey && headerKey.length > 0 ? headerKey : undefined;
  }

  async function enforceSearchAuth(
    context: Context,
    projectSlug: string | undefined,
    scope: SearchKeyScope,
  ): Promise<Response | null> {
    if (authMode === "none") return null;
    await searchKeyStore.ensureLoaded();
    const resolvedSlug = projectSlug ?? defaultProjectSlug;
    const rawKey = extractSearchApiKey(context);
    const result = searchKeyStore.verify(rawKey, resolvedSlug, scope);
    if (result.ok) return null;
    if (authMode === "optional") {
      if (rawKey) {
        deps.logger?.warn?.("gateway.search_key_invalid", {
          project_slug: resolvedSlug,
          scope,
          reason: result.reason,
        });
      }
      return null;
    }
    if (result.reason === "project_forbidden") {
      return context.json(
        errorBody("PROJECT_FORBIDDEN", `API key is not authorized for project: ${resolvedSlug}`),
        403,
      );
    }
    if (result.reason === "scope_forbidden") {
      return context.json(
        errorBody("PROJECT_FORBIDDEN", `API key lacks required scope: ${scope}`),
        403,
      );
    }
    const message =
      result.reason === "missing"
        ? "missing Search API Key"
        : result.reason === "expired"
          ? "Search API Key has expired"
          : "invalid Search API Key";
    return context.json(errorBody("UNAUTHORIZED", message), 401);
  }

  function schedule(context: Context, task: Promise<unknown>): void {
    const guarded = task.catch((error: unknown) => {
      deps.logger?.warn?.("gateway.background_task_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
    let scheduled = false;
    try {
      context.executionCtx.waitUntil(guarded);
      scheduled = true;
    } catch {
      scheduled = false;
    }
    if (!scheduled) deps.waitUntil?.(guarded);
  }

  app.notFound((context) =>
    context.json(errorBody("NOT_FOUND", `no route for ${new URL(context.req.url).pathname}`), 404),
  );

  app.onError((error, context) => {
    deps.logger?.error?.("gateway.unhandled_error", {
      error: error instanceof Error ? error.message : String(error),
    });
    return context.json(errorBody("INTERNAL_ERROR", "unexpected gateway failure"), 500);
  });

  function resolveProjectTarget(
    projectSlug?: string,
  ): { adapter: SearchAdapter; runtime: SearchLabRuntime } | null {
    if (!projectSlug) return { adapter, runtime };
    if (deps.projects) {
      return deps.projects[projectSlug] ?? null;
    }
    if (projectSlug === defaultProjectSlug) {
      return { adapter, runtime };
    }
    return null;
  }

  async function handleSearch(context: Context, projectSlug?: string) {
    if (deps.metrics) deps.metrics.total_requests += 1;
    const authError = await enforceSearchAuth(context, projectSlug, "search");
    if (authError) return authError;
    const target = resolveProjectTarget(projectSlug);
    if (!target) {
      return context.json(errorBody("PROJECT_NOT_FOUND", `unknown project: ${projectSlug}`), 404);
    }
    const targetRuntime = target.runtime;
    const traceId = requestTraceId(context);
    context.header("x-searchlab-trace-id", traceId);

    let body: unknown;
    try {
      body = await context.req.json();
    } catch {
      return context.json(errorBody("INVALID_REQUEST", "request body must be valid JSON"), 400);
    }

    const internalHeader = context.req.header("x-searchlab-internal-token");
    const trustedInternal =
      internalHeader !== undefined &&
      constantTimeEquals(internalHeader, config.server.internalToken);
    const parsed = parseSearchBody(
      body,
      config.server.allowOverrideRulesetVersion || trustedInternal,
    );
    if (typeof parsed === "string") {
      return context.json(errorBody("INVALID_REQUEST", parsed), 400);
    }

    try {
      if (targetRuntime.trafficlab && targetRuntime.trafficlab.getSnapshot() === null) {
        await targetRuntime.trafficlab.refreshConfig();
      }
      const response = await targetRuntime.search({ ...parsed.request, trace_id: traceId });
      if (targetRuntime.trafficlab && targetRuntime.trafficlab.getBufferSize() > 0) {
        schedule(context, targetRuntime.trafficlab.flushEvents());
      }
      if (targetRuntime.caseloop && targetRuntime.caseloop.getPendingCount() > 0) {
        schedule(context, targetRuntime.caseloop.flush());
      }
      if (deps.metrics) {
        const warnings = response.meta.warnings ?? [];
        const rulesetFailOpen = warnings.some(
          (warning) =>
            warning.code === "RULESET_UNAVAILABLE" || warning.code === "RULESET_INVALID",
        );
        const rulepilotConfigured = Boolean(
          (projectSlug && config.projects?.[projectSlug]?.rulepilot) || config.rulepilot,
        );
        const missingRuleset = rulepilotConfigured && response.meta.ruleset_version === null;
        if (rulesetFailOpen || missingRuleset) deps.metrics.fail_open_count += 1;
      }
      const payload: GatewaySearchResponse = {
        ...response,
        meta: { ...response.meta, took_ms: response.took_ms },
      };
      return context.json(payload, 200);
    } catch (error) {
      deps.logger?.warn?.("gateway.search_failed", {
        trace_id: traceId,
        error: error instanceof Error ? error.message : String(error),
      });
      return context.json(
        searchErrorPayload(error, traceId),
        errorStatus(error) as ContentfulStatusCode,
      );
    }
  }

  app.post("/v1/search", (context) => handleSearch(context));
  app.post("/v1/projects/:projectSlug/search", (context) =>
    handleSearch(context, context.req.param("projectSlug")),
  );

  async function handleSuggest(context: Context, projectSlug?: string) {
    const authError = await enforceSearchAuth(context, projectSlug, "suggest");
    if (authError) return authError;
    const target = resolveProjectTarget(projectSlug);
    if (!target) {
      return context.json(errorBody("PROJECT_NOT_FOUND", `unknown project: ${projectSlug}`), 404);
    }
    let body: unknown;
    try {
      body = await context.req.json();
    } catch {
      return context.json(errorBody("INVALID_REQUEST", "request body must be valid JSON"), 400);
    }
    const parsed = parseSuggestBody(body);
    if (typeof parsed === "string") {
      return context.json(errorBody("INVALID_REQUEST", parsed), 400);
    }
    const response = await target.runtime.suggest(parsed);
    return context.json(response, 200);
  }

  app.post("/v1/suggest", (context) => handleSuggest(context));
  app.post("/v1/projects/:projectSlug/suggest", (context) =>
    handleSuggest(context, context.req.param("projectSlug")),
  );

  function parseAiAnswerBody(body: unknown): AiAnswerRequest | string {
    if (!isRecord(body)) return "request body must be a JSON object";
    if (body.answer_token !== undefined && typeof body.answer_token !== "string") {
      return "answer_token must be a string";
    }
    if (body.query !== undefined && typeof body.query !== "string") {
      return "query must be a string";
    }
    if (!body.answer_token && (!body.query || !(body.query as string).trim())) {
      return "either answer_token or non-empty query is required";
    }
    return {
      ...(typeof body.answer_token === "string" ? { answer_token: body.answer_token } : {}),
      ...(typeof body.query === "string" ? { query: body.query } : {}),
      ...(typeof body.trace_id === "string" ? { trace_id: body.trace_id } : {}),
      ...(typeof body.profile_slug === "string" ? { profile_slug: body.profile_slug } : {}),
      ...(typeof body.prompt_version === "string" ? { prompt_version: body.prompt_version } : {}),
      ...(Array.isArray(body.serp_items) ? { serp_items: body.serp_items as SearchItem[] } : {}),
      ...(isRecord(body.user_context)
        ? { user_context: body.user_context as AiAnswerRequest["user_context"] }
        : {}),
    };
  }

  async function handleAiAnswerJson(context: Context, projectSlug?: string) {
    const authError = await enforceSearchAuth(context, projectSlug, "ai_answer");
    if (authError) return authError;
    const target = resolveProjectTarget(projectSlug);
    if (!target) {
      return context.json(errorBody("PROJECT_NOT_FOUND", `unknown project: ${projectSlug}`), 404);
    }
    let body: unknown;
    try {
      body = await context.req.json();
    } catch {
      return context.json(errorBody("INVALID_REQUEST", "request body must be valid JSON"), 400);
    }
    const parsed = parseAiAnswerBody(body);
    if (typeof parsed === "string") {
      return context.json(errorBody("INVALID_REQUEST", parsed), 400);
    }
    try {
      const result = await target.runtime.generateAiAnswer(parsed);
      return context.json(result, 200);
    } catch (error) {
      return context.json(
        {
          eligible: false,
          trigger_reason: "fail_open_error",
          abstained: true,
          abstain_reason: error instanceof Error ? error.message : String(error),
          answer_text: "",
          citations: [],
          invalid_citations: [],
          sources_used: [],
          mode: "builtin_rag",
          profile_slug: null,
          prompt_version: null,
          ttft_ms: 0,
          total_ms: 0,
          token_count: 0,
          estimated_cost_usd: 0,
          warnings: ["fail_open"],
        },
        200,
      );
    }
  }

  async function handleAiAnswerStream(context: Context, projectSlug?: string) {
    const authError = await enforceSearchAuth(context, projectSlug, "ai_answer");
    if (authError) return authError;
    const target = resolveProjectTarget(projectSlug);
    if (!target) {
      return context.json(errorBody("PROJECT_NOT_FOUND", `unknown project: ${projectSlug}`), 404);
    }
    let body: unknown;
    try {
      body = await context.req.json();
    } catch {
      return context.json(errorBody("INVALID_REQUEST", "request body must be valid JSON"), 400);
    }
    const parsed = parseAiAnswerBody(body);
    if (typeof parsed === "string") {
      return context.json(errorBody("INVALID_REQUEST", parsed), 400);
    }
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          for await (const event of target.runtime.streamAiAnswer(parsed)) {
            controller.enqueue(encoder.encode(formatSseEvent(event)));
          }
        } catch (error) {
          controller.enqueue(
            encoder.encode(
              formatSseEvent({
                type: "abstain",
                reason: error instanceof Error ? error.message : "fail_open_error",
              }),
            ),
          );
          controller.enqueue(
            encoder.encode(
              formatSseEvent({
                type: "done",
                abstained: true,
                abstain_reason: "fail_open_error",
                ttft_ms: 0,
                total_ms: 0,
                token_count: 0,
                estimated_cost_usd: 0,
                citations_count: 0,
                sources_used: [],
              }),
            ),
          );
        } finally {
          controller.close();
        }
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      },
    });
  }

  app.post("/v1/ai-answer", (context) => handleAiAnswerJson(context));
  app.post("/v1/projects/:projectSlug/ai-answer", (context) =>
    handleAiAnswerJson(context, context.req.param("projectSlug")),
  );
  app.post("/v1/ai-answer/stream", (context) => handleAiAnswerStream(context));
  app.post("/v1/projects/:projectSlug/ai-answer/stream", (context) =>
    handleAiAnswerStream(context, context.req.param("projectSlug")),
  );

  async function userEvent(
    context: Context,
    name: "click" | "conversion",
    projectSlug?: string,
  ) {
    const authError = await enforceSearchAuth(context, projectSlug, "events");
    if (authError) return authError;
    const target = resolveProjectTarget(projectSlug);
    if (!target) {
      return context.json(errorBody("PROJECT_NOT_FOUND", `unknown project: ${projectSlug}`), 404);
    }
    const targetRuntime = target.runtime;
    let body: unknown;
    try {
      body = await context.req.json();
    } catch {
      return context.json(errorBody("INVALID_EVENT", "event body must be valid JSON"), 400);
    }
    const validated = validateUserEvent(body);
    if (typeof validated === "string") {
      return context.json(errorBody("INVALID_EVENT", validated), 400);
    }
    const event: TelemetryEvent = { ...validated, event: name };
    const trafficlab = targetRuntime.trafficlab;
    if (!trafficlab) {
      deps.logger?.debug?.("gateway.event_not_forwarded", { event: name, reason: "no_trafficlab" });
      return context.json(
        { accepted: true, forwarded: false, event: name, reason: "trafficlab_not_configured" },
        200,
      );
    }
    try {
      trafficlab.submitUserEvent(event);
    } catch (error) {
      return context.json(
        errorBody(
          "INVALID_EVENT",
          error instanceof Error ? error.message : "invalid user event",
        ),
        400,
      );
    }
    schedule(context, trafficlab.flushEvents());
    return context.json({ accepted: true, forwarded: true, event: name }, 202);
  }

  app.post("/v1/events/click", (context) => userEvent(context, "click"));
  app.post("/v1/events/conversion", (context) => userEvent(context, "conversion"));
  app.post("/v1/projects/:projectSlug/events/click", (context) =>
    userEvent(context, "click", context.req.param("projectSlug")),
  );
  app.post("/v1/projects/:projectSlug/events/conversion", (context) =>
    userEvent(context, "conversion", context.req.param("projectSlug")),
  );

  async function handleBlocklistInvalidate(context: Context, projectSlug?: string) {
    const supplied = bearerToken(context.req.header("authorization"));
    if (!constantTimeEquals(supplied, config.server.internalToken)) {
      return context.json(errorBody("UNAUTHORIZED", "invalid or missing internal token"), 401);
    }
    const target = resolveProjectTarget(projectSlug);
    if (!target) {
      return context.json(errorBody("PROJECT_NOT_FOUND", `unknown project: ${projectSlug}`), 404);
    }
    const searchKeysChanged = await searchKeyStore.refresh(true);
    const targetRuntime = target.runtime;
    if (!targetRuntime.rulepilot) {
      return context.json(
        {
          invalidated: searchKeysChanged,
          changed: searchKeysChanged,
          blocklist_version: null,
          search_keys_version: searchKeyStore.getVersion(),
        },
        200,
      );
    }
    const before = targetRuntime.rulepilot.getCachedBlocklist()?.blocklist_version ?? null;
    const updated = await targetRuntime.rulepilot.invalidateBlocklist();
    const version = updated?.blocklist_version ?? before;
    return context.json(
      {
        invalidated: true,
        changed: version !== before || searchKeysChanged,
        blocklist_version: version,
        search_keys_version: searchKeyStore.getVersion(),
      },
      200,
    );
  }

  app.post("/internal/cache/invalidate", (context) => handleBlocklistInvalidate(context));
  app.post("/internal/projects/:projectSlug/blocklist/invalidate", (context) =>
    handleBlocklistInvalidate(context, context.req.param("projectSlug")),
  );
  app.post("/internal/projects/:projectSlug/cache/invalidate", (context) =>
    handleBlocklistInvalidate(context, context.req.param("projectSlug")),
  );

  app.get("/healthz", (context) =>
    context.json({ status: "ok", uptime_ms: Math.max(0, now() - startedAt) }, 200),
  );

  app.get("/readyz", async (context) => {
    let healthy = true;
    let details: Record<string, unknown> = { probe: "not_configured" };
    if (typeof adapter.healthCheck === "function") {
      try {
        const result = await withTimeout(adapter.healthCheck(), READY_TIMEOUT_MS);
        healthy = result.healthy;
        details = result.details ?? {};
      } catch (error) {
        healthy = false;
        details = { error: error instanceof Error ? error.message : String(error) };
      }
    }
    const body = {
      status: healthy ? "ready" : "not_ready",
      config_version: runtime.trafficlab?.getConfigVersion() ?? null,
      ruleset_version: runtime.rulepilot?.getCachedActiveRulesetVersion() ?? null,
      blocklist_version: runtime.rulepilot?.getCachedBlocklist()?.blocklist_version ?? null,
      adapter: { healthy, details },
    };
    return context.json(body, healthy ? 200 : 503);
  });

  return app;
}
