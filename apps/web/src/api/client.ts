import type {
  ApiToken,
  AssignmentConfigEnvelope,
  ChangePasswordBody,
  ChangePasswordResponse,
  AssignmentResolveResponse,
  AuditLog,
  AutopilotPatrolResult,
  AutopilotRun,
  AutopilotSettingsDto,
  CaseAttribution,
  CaseCluster,
  CaseHistoryEvent,
  CaseImportResult,
  CaseIngestResult,
  CaseItem,
  CaseEvalImportBody,
  CaseEvalImportResult,
  CaseAutoDiagnoseResult,
  CaseOrganizeResult,
  CaseBatchAssignResult,
  CaseBatchCloseResult,
  CaseBatchEvalResult,
  CaseListPage,
  ClusterListPage,
  ClusterRoutingResult,
  ClusterExportResult,
  ClusterQuerySetResult,
  ClusterSerpSample,
  ClusterVerificationSummary,
  ConfirmAttributionBody,
  ConfirmAttributionResult,
  ConfirmClosureResult,
  ActionTicket,
  ActionTicketCreateResult,
  MergeSuggestionCard,
  MergeSuggestionDecisionResult,
  MergeSuggestionPage,
  TelemetryScanRequest,
  TelemetryScanResult,
  CasesOverviewResult,
  ChangeRequest,
  CreateChangeRequestBody,
  Connector,
  ConnectorTestResult,
  CreateApiTokenResponse,
  CreateSearchApiKeyBody,
  CreateSearchApiKeyResponse,
  CreateSearchProjectBody,
  GatewayTestSearchBody,
  GatewayTestSearchResponse,
  SearchApiKey,
  SearchProject,
  UpdateSearchProjectBody,
  DeliveryRulesetSummary,
  EvalAiInsights,
  EvalArbitrationCaseResponse,
  EvalComparisonTarget,
  TelemetryQuerySetCreateBody,
  TelemetryQuerySetCreateResult,
  TelemetryQuerySetPreview,
  TelemetryQuerySetRequest,
  WorkbenchSummary,
  EvalExamNextResponse,
  EvalExamStatus,
  EvalGateRun,
  EvalGoldLabelScope,
  EvalJudgment,
  EvalLowScoreResult,
  EvalPreannotateResult,
  EvalProject,
  EvalPushToCasesResult,
  EvalQcConfig,
  EvalQueryLibraryItem,
  EvalRaterQualification,
  EvalRatingTaskResponse,
  EvalRound,
  EvalRoundDetail,
  SamplingPreviewResult,
  SamplingSpec,
  Experiment,
  ExperimentAlert,
  ExperimentConclusionResponse,
  ExperimentInterpretation,
  ExperimentLayer,
  ExperimentLayerOccupancy,
  ExperimentLifecycleEvent,
  ExperimentMetric,
  ExperimentMetricTemplate,
  ExperimentPlanResult,
  ExperimentReport,
  ExperimentSummary,
  ExperimentTelemetryIngestResult,
  ListResponse,
  LlmProvider,
  LlmProviderTestResult,
  LoginResponse,
  MeResponse,
  OutboundWebhook,
  OverviewResponse,
  ProjectMetricsSummaryResult,
  EligibleOptionsResponse,
  PipelineCatalogResponse,
  PipelineDefinition,
  PipelineOverviewResponse,
  PipelineProfile,
  AbsorbPreviewResponse,
  RevertBatchPreviewResponse,
  RuleMergeBatch,
  RulesetKind,
  RulesetLifecycleStatus,
  RulePatchOp,
  PipelineRulesetBinding,
  PipelineStageDefinition,
  PipelineVersion,
  RuleBlocklistEntriesResponse,
  RuleBlocklistEnvelope,
  RuleDiagnostics,
  BlocklistImpactResult,
  RuleItem,
  RuleRelease,
  RuleSet,
  RuleSuggestion,
  SandboxBatchPreviewResult,
  ConnectorDryRunResult,
  ConnectorFieldMapping,
  ConnectorIntrospectResult,
  ProjectConnectorSchemaResult,
  SandboxPreviewResult,
  SandboxReleaseBody,
  SandboxReleaseResult,
  Tenant,
  UserRole,
  EvalGoldLabel,
  EvalCalibrationRun,
  BlindPairsResponse,
  QcSummary,
  TenantMember,
  ProjectMember,
  ProjectRole,
  GatewayNode,
  QuerySet,
  QuerySetDetailResponse,
  QuerySetExportResponse,
  QuerySetItem,
  QuerySetKind,
  WorkbenchDiagnosis,
  CreatedIngestKeyResult,
  IngestKeyDto,
  MetricGranularity,
  QueryMetricsResult,
  TelemetryChangeRequestResult,
  TelemetrySourceDto,
  TelemetrySyncRunDto,
  PersonalizationMode,
  ProfileMergeMode,
  PersonalizationConfigV1,
  PersonalizationSettingsDto,
  PersonalizationPresetMap,
  PersonalizationPresetName,
  ProfileProviderDto,
  ProfileProviderBody,
  UserProfileStatsDto,
  PersonalizationCompareResult,
  EvalPersonaDto,
  PersonalizationMetricsDto,
  PersonalizationSlicesWeb,
  PersonalizationSliceWebRow,
  UserProfileV1,
} from "./types";

export * from "./types";

const TOKEN_KEY = "verqua.session.token";

export function getStoredToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) {
      window.localStorage.setItem(TOKEN_KEY, token);
    } else {
      window.localStorage.removeItem(TOKEN_KEY);
    }
  } catch {
    // storage unavailable (private mode / SSR); session stays in memory
  }
}

export class ApiError extends Error {
  public readonly capability?: string;
  public readonly master_disabled?: boolean;
  public readonly project_id?: string;

  constructor(
    public readonly status: number,
    public readonly code: string,
    message?: string,
    extra?: { capability?: string; master_disabled?: boolean; project_id?: string },
  ) {
    super(message ?? `API error ${status}: ${code}`);
    this.name = "ApiError";
    if (extra?.capability !== undefined) this.capability = extra.capability;
    if (extra?.master_disabled !== undefined) this.master_disabled = extra.master_disabled;
    if (extra?.project_id !== undefined) this.project_id = extra.project_id;
  }
}

type QueryValue = string | number | boolean | null | undefined;

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  query?: Record<string, QueryValue>;
  signal?: AbortSignal;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const url = new URL(path, typeof window !== "undefined" ? window.location.origin : "http://localhost");
  if (options.query) {
    for (const [key, value] of Object.entries(options.query)) {
      if (value !== undefined && value !== null && value !== "") {
        url.searchParams.set(key, String(value));
      }
    }
  }
  const headers: Record<string, string> = { Accept: "application/json" };
  const token = getStoredToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  let body: string | undefined;
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  let res: Response;
  try {
    res = await fetch(`${url.pathname}${url.search}`, {
      method: options.method ?? "GET",
      headers,
      body,
      signal: options.signal,
    });
  } catch (error) {
    if ((error as { name?: string })?.name === "AbortError") throw error;
    throw new ApiError(0, "network_error");
  }
  if (!res.ok) {
    let code = "unknown_error";
    let message: string | undefined;
    let extra: { capability?: string; master_disabled?: boolean; project_id?: string } | undefined;
    try {
      const payload = (await res.json()) as {
        error?: string;
        message?: string;
        detail?: string;
        capability?: string;
        master_disabled?: boolean;
        project_id?: string;
      };
      if (typeof payload.error === "string") code = payload.error;
      if (typeof payload.message === "string") message = payload.message;
      else if (typeof payload.detail === "string") message = payload.detail;
      if (payload.capability !== undefined || payload.master_disabled !== undefined || payload.project_id !== undefined) {
        extra = {
          ...(typeof payload.capability === "string" ? { capability: payload.capability } : {}),
          ...(typeof payload.master_disabled === "boolean" ? { master_disabled: payload.master_disabled } : {}),
          ...(typeof payload.project_id === "string" ? { project_id: payload.project_id } : {}),
        };
      }
    } catch {
      // Non-JSON error body; keep fallback code.
    }
    if (res.status === 401) setStoredToken(null);
    throw new ApiError(res.status, code, message, extra);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function unwrapItems<T>(payload: ListResponse<T> | T[] | Record<string, unknown>): T[] {
  if (Array.isArray(payload)) return payload as T[];
  const items = (payload as ListResponse<T>).items;
  return Array.isArray(items) ? items : [];
}

function unwrapItem<T>(payload: { item?: T } | T): T {
  if (payload && typeof payload === "object" && "item" in payload && (payload as { item?: T }).item !== undefined) {
    return (payload as { item: T }).item;
  }
  return payload as T;
}

const seg = encodeURIComponent;

/* ------------------------------------------------------------------ */
/* Platform API                                                        */
/* ------------------------------------------------------------------ */

export const platformApi = {
  login(body: { email: string; password: string; tenant_slug?: string; tenant_id?: string }) {
    return apiRequest<LoginResponse>("/api/platform/auth/login", { method: "POST", body });
  },
  me() {
    return apiRequest<MeResponse>("/api/platform/auth/me");
  },
  changePassword(body: ChangePasswordBody) {
    return apiRequest<ChangePasswordResponse>("/api/platform/auth/change-password", {
      method: "POST",
      body,
    });
  },
  getTenant() {
    return apiRequest<Tenant>("/api/platform/tenant");
  },
  updateTenant(body: { name?: string; slug?: string; settings?: Record<string, unknown> }) {
    return apiRequest<Tenant>("/api/platform/tenant", { method: "PATCH", body });
  },
  updateModules(enabled_modules: Tenant["enabled_modules"]) {
    return apiRequest<Tenant>("/api/platform/modules", {
      method: "PATCH",
      body: { enabled_modules },
    });
  },

  async listApiTokens() {
    return unwrapItems<ApiToken>(await apiRequest<ListResponse<ApiToken>>("/api/platform/api-tokens"));
  },
  async getApiToken(id: string) {
    return unwrapItem<ApiToken>(await apiRequest<{ item: ApiToken }>(`/api/platform/api-tokens/${seg(id)}`));
  },
  createApiToken(body: {
    name: string;
    scopes?: string[];
    expires_at?: string | null;
  }) {
    return apiRequest<CreateApiTokenResponse>("/api/platform/api-tokens", {
      method: "POST",
      body,
    });
  },
  async updateApiToken(
    id: string,
    body: { name?: string; scopes?: string[] },
  ) {
    return unwrapItem<ApiToken>(
      await apiRequest<{ item: ApiToken }>(`/api/platform/api-tokens/${seg(id)}`, {
        method: "PATCH",
        body,
      }),
    );
  },
  deleteApiToken(id: string) {
    return apiRequest<{ id: string; revoked: boolean }>(`/api/platform/api-tokens/${seg(id)}`, {
      method: "DELETE",
    });
  },
  revokeApiToken(id: string) {
    return apiRequest<{ id: string; revoked: boolean }>(`/api/platform/api-tokens/${seg(id)}`, {
      method: "DELETE",
    });
  },

  async listProjects(query: { status?: "active" | "archived" } = {}) {
    return unwrapItems<SearchProject>(
      await apiRequest<ListResponse<SearchProject>>("/api/platform/projects", { query }),
    );
  },
  async getProject(id: string) {
    return unwrapItem<SearchProject>(
      await apiRequest<{ item: SearchProject }>(`/api/platform/projects/${seg(id)}`),
    );
  },
  async createProject(body: CreateSearchProjectBody) {
    return unwrapItem<SearchProject>(
      await apiRequest<{ item: SearchProject }>("/api/platform/projects", {
        method: "POST",
        body,
      }),
    );
  },
  async updateProject(id: string, body: UpdateSearchProjectBody) {
    return unwrapItem<SearchProject>(
      await apiRequest<{ item: SearchProject }>(`/api/platform/projects/${seg(id)}`, {
        method: "PATCH",
        body,
      }),
    );
  },
  deleteProject(id: string) {
    return apiRequest<{ id: string; deleted: boolean }>(`/api/platform/projects/${seg(id)}`, {
      method: "DELETE",
    });
  },

  async listConnectors() {
    return unwrapItems<Connector>(await apiRequest<ListResponse<Connector>>("/api/platform/connectors"));
  },
  async getConnector(id: string) {
    return unwrapItem<Connector>(
      await apiRequest<{ item: Connector }>(`/api/platform/connectors/${seg(id)}`),
    );
  },
  async createConnector(body: {
    name: string;
    type: Connector["type"];
    config?: Record<string, unknown>;
    secrets?: string | Record<string, unknown> | null;
    is_default?: boolean;
  }) {
    return unwrapItem<Connector>(
      await apiRequest<{ item: Connector }>("/api/platform/connectors", {
        method: "POST",
        body,
      }),
    );
  },
  async updateConnector(
    id: string,
    body: {
      name?: string;
      type?: Connector["type"];
      config?: Record<string, unknown>;
      secrets?: string | Record<string, unknown> | null;
      is_default?: boolean;
    },
  ) {
    return unwrapItem<Connector>(
      await apiRequest<{ item: Connector }>(`/api/platform/connectors/${seg(id)}`, {
        method: "PATCH",
        body,
      }),
    );
  },
  deleteConnector(id: string) {
    return apiRequest<{ id: string; deleted: boolean }>(`/api/platform/connectors/${seg(id)}`, {
      method: "DELETE",
    });
  },
  testConnector(id: string) {
    return apiRequest<ConnectorTestResult>(`/api/platform/connectors/${seg(id)}/test`, {
      method: "POST",
    });
  },
  getProjectConnectorSchema(projectId: string) {
    return apiRequest<ProjectConnectorSchemaResult>(
      `/api/platform/connectors/project-schema?project_id=${encodeURIComponent(projectId)}`,
    );
  },
  introspectConnector(body: {
    connector_id?: string;
    type?: "elasticsearch" | "opensearch";
    baseUrl?: string;
    index?: string;
    config?: Record<string, unknown>;
    secrets?: Record<string, unknown> | null;
    timeoutMs?: number;
  }) {
    return apiRequest<ConnectorIntrospectResult>("/api/platform/connectors/introspect", {
      method: "POST",
      body,
    });
  },
  dryRunConnector(body: {
    connector_id?: string;
    type?: "elasticsearch" | "opensearch";
    baseUrl?: string;
    index?: string;
    schema?: ConnectorFieldMapping[];
    config?: Record<string, unknown>;
    secrets?: Record<string, unknown> | null;
    query: string;
    top_k?: number;
    filters?: Record<string, unknown>;
  }) {
    return apiRequest<ConnectorDryRunResult>("/api/platform/connectors/dry-run", {
      method: "POST",
      body,
    });
  },

  async listLlmProviders() {
    return unwrapItems<LlmProvider>(
      await apiRequest<ListResponse<LlmProvider>>("/api/platform/llm-providers"),
    );
  },
  async getLlmProvider(id: string) {
    return unwrapItem<LlmProvider>(
      await apiRequest<{ item: LlmProvider }>(`/api/platform/llm-providers/${seg(id)}`),
    );
  },
  async createLlmProvider(body: {
    name: string;
    kind: LlmProvider["kind"];
    model: string;
    base_url?: string | null;
    api_key?: string | null;
    is_default?: boolean;
  }) {
    return unwrapItem<LlmProvider>(
      await apiRequest<{ item: LlmProvider }>("/api/platform/llm-providers", {
        method: "POST",
        body,
      }),
    );
  },
  async updateLlmProvider(
    id: string,
    body: {
      name?: string;
      kind?: LlmProvider["kind"];
      model?: string;
      base_url?: string | null;
      api_key?: string | null;
      is_default?: boolean;
    },
  ) {
    return unwrapItem<LlmProvider>(
      await apiRequest<{ item: LlmProvider }>(`/api/platform/llm-providers/${seg(id)}`, {
        method: "PATCH",
        body,
      }),
    );
  },
  deleteLlmProvider(id: string) {
    return apiRequest<{ id: string; deleted: boolean }>(`/api/platform/llm-providers/${seg(id)}`, {
      method: "DELETE",
    });
  },
  testLlmProvider(id: string) {
    return apiRequest<LlmProviderTestResult>(
      `/api/platform/llm-providers/${seg(id)}/test`,
      { method: "POST" },
    );
  },

  async listOutboundWebhooks() {
    return unwrapItems<OutboundWebhook>(
      await apiRequest<ListResponse<OutboundWebhook>>("/api/platform/outbound-webhooks"),
    );
  },
  async getOutboundWebhook(id: string) {
    return unwrapItem<OutboundWebhook>(
      await apiRequest<{ item: OutboundWebhook }>(`/api/platform/outbound-webhooks/${seg(id)}`),
    );
  },
  async createOutboundWebhook(body: {
    name: string;
    url: string;
    secret: string;
    events?: string[];
    enabled?: boolean;
  }) {
    return unwrapItem<OutboundWebhook>(
      await apiRequest<{ item: OutboundWebhook }>("/api/platform/outbound-webhooks", {
        method: "POST",
        body,
      }),
    );
  },
  async updateOutboundWebhook(
    id: string,
    body: {
      name?: string;
      url?: string;
      secret?: string;
      events?: string[];
      enabled?: boolean;
    },
  ) {
    return unwrapItem<OutboundWebhook>(
      await apiRequest<{ item: OutboundWebhook }>(`/api/platform/outbound-webhooks/${seg(id)}`, {
        method: "PATCH",
        body,
      }),
    );
  },
  deleteOutboundWebhook(id: string) {
    return apiRequest<{ id: string; deleted: boolean }>(
      `/api/platform/outbound-webhooks/${seg(id)}`,
      { method: "DELETE" },
    );
  },

  async listMembers() {
    return unwrapItems<TenantMember>(
      await apiRequest<ListResponse<TenantMember>>("/api/platform/members"),
    );
  },
  createMember(body: {
    email: string;
    name?: string;
    role: UserRole;
    password?: string;
  }) {
    return apiRequest<{ item: TenantMember }>("/api/platform/members", {
      method: "POST",
      body,
    });
  },
  updateMemberRole(userId: string, role: UserRole) {
    return apiRequest<{ item: TenantMember }>(
      `/api/platform/members/${seg(userId)}`,
      { method: "PATCH", body: { role } },
    );
  },
  deleteMember(userId: string) {
    return apiRequest<{ id: string; deleted: boolean }>(
      `/api/platform/members/${seg(userId)}`,
      { method: "DELETE" },
    );
  },
  async listProjectMembers(projectId: string) {
    return unwrapItems<ProjectMember>(
      await apiRequest<ListResponse<ProjectMember>>(
        `/api/platform/projects/${seg(projectId)}/members`,
      ),
    );
  },
  upsertProjectMember(
    projectId: string,
    body: { user_id: string; role: ProjectRole },
  ) {
    return apiRequest<{ item: ProjectMember }>(
      `/api/platform/projects/${seg(projectId)}/members`,
      { method: "POST", body },
    );
  },
  removeProjectMember(projectId: string, userId: string) {
    return apiRequest<{ id: string; deleted: boolean }>(
      `/api/platform/projects/${seg(projectId)}/members/${seg(userId)}`,
      { method: "DELETE" },
    );
  },
  async listGateways() {
    return unwrapItems<GatewayNode>(
      await apiRequest<ListResponse<GatewayNode>>("/api/platform/gateways"),
    );
  },
  invalidateGateway(id: string, body: { internal_token?: string } = {}) {
    return apiRequest<{ invalidated: boolean; gateway_id: string; node_id: string }>(
      `/api/platform/gateways/${seg(id)}/invalidate`,
      { method: "POST", body },
    );
  },
  testGatewaySearch(body: GatewayTestSearchBody) {
    return apiRequest<GatewayTestSearchResponse>("/api/platform/gateways/test-search", {
      method: "POST",
      body,
    });
  },
  async listSearchApiKeys(projectId: string) {
    return unwrapItems<SearchApiKey>(
      await apiRequest<ListResponse<SearchApiKey>>(
        `/api/platform/projects/${seg(projectId)}/search-keys`,
      ),
    );
  },
  createSearchApiKey(projectId: string, body: CreateSearchApiKeyBody) {
    return apiRequest<CreateSearchApiKeyResponse>(
      `/api/platform/projects/${seg(projectId)}/search-keys`,
      { method: "POST", body },
    );
  },
  revokeSearchApiKey(projectId: string, keyId: string) {
    return apiRequest<{
      id: string;
      revoked: boolean;
      revoked_at: string;
      invalidated_gateways: number;
    }>(`/api/platform/projects/${seg(projectId)}/search-keys/${seg(keyId)}`, {
      method: "DELETE",
    });
  },
  async listQuerySets(
    query: { project_id?: string; kind?: QuerySetKind } = {},
  ) {
    return unwrapItems<QuerySet>(
      await apiRequest<ListResponse<QuerySet>>("/api/platform/query-sets", { query }),
    );
  },
  async getQuerySet(id: string) {
    return apiRequest<QuerySetDetailResponse>(
      `/api/platform/query-sets/${seg(id)}`,
    );
  },
  createQuerySet(body: {
    project_id?: string;
    name: string;
    slug?: string;
    kind: QuerySetKind;
    description?: string | null;
    queries?: Array<string | Record<string, unknown>>;
  }) {
    return apiRequest<QuerySetDetailResponse>("/api/platform/query-sets", {
      method: "POST",
      body,
    });
  },
  updateQuerySet(
    id: string,
    body: { name?: string; slug?: string; kind?: QuerySetKind; description?: string | null },
  ) {
    return apiRequest<QuerySetDetailResponse>(
      `/api/platform/query-sets/${seg(id)}`,
      { method: "PATCH", body },
    );
  },
  deleteQuerySet(id: string) {
    return apiRequest<{ id: string; deleted: boolean }>(
      `/api/platform/query-sets/${seg(id)}`,
      { method: "DELETE" },
    );
  },
  addQuerySetItems(
    id: string,
    body: { queries?: Array<string | Record<string, unknown>>; items?: Array<string | Record<string, unknown>> },
  ) {
    return apiRequest<
      QuerySetDetailResponse & { added: number; updated: number; version: number }
    >(`/api/platform/query-sets/${seg(id)}/items`, { method: "POST", body });
  },
  importQuerySetItems(
    id: string,
    queries: Array<string | Record<string, unknown>>,
  ) {
    return platformApi.addQuerySetItems(id, { queries });
  },
  deleteQuerySetItem(id: string, itemId: string) {
    return apiRequest<{ id: string; deleted: boolean; version: number }>(
      `/api/platform/query-sets/${seg(id)}/items/${seg(itemId)}`,
      { method: "DELETE" },
    );
  },
  exportQuerySet(id: string) {
    return apiRequest<QuerySetExportResponse>(
      `/api/platform/query-sets/${seg(id)}/export`,
    );
  },
  workbenchQuery(
    query: string,
    options: { project_id?: string; env?: "primary" | "staging" } = {},
  ) {
    return apiRequest<WorkbenchDiagnosis>("/api/platform/workbench/query", {
      query: {
        query,
        project_id: options.project_id,
        env: options.env,
      },
    });
  },
  diagnoseQuery(
    query: string,
    options: { project_id?: string; env?: "primary" | "staging" } = {},
  ) {
    return platformApi.workbenchQuery(query, options);
  },

  async listAuditLogs(
    query: { action?: string; resource_type?: string; resource_id?: string; limit?: number; offset?: number } = {},
  ) {
    return unwrapItems<AuditLog>(
      await apiRequest<ListResponse<AuditLog>>("/api/platform/audit-logs", { query }),
    );
  },

  async listChangeRequests(
    query: {
      project_id?: string;
      status?: string;
      kind?: string;
      limit?: number;
      offset?: number;
    } = {},
  ) {
    return unwrapItems<ChangeRequest>(
      await apiRequest<ListResponse<ChangeRequest>>("/api/platform/change-requests", {
        query,
      }),
    );
  },
  getChangeRequest(id: string) {
    return apiRequest<ChangeRequest>(`/api/platform/change-requests/${seg(id)}`);
  },
  createChangeRequest(body: CreateChangeRequestBody) {
    return apiRequest<ChangeRequest>("/api/platform/change-requests", {
      method: "POST",
      body,
    });
  },
  approveChangeRequest(id: string, body: { note?: string } = {}) {
    return apiRequest<ChangeRequest>(
      `/api/platform/change-requests/${seg(id)}/approve`,
      { method: "POST", body },
    );
  },
  rejectChangeRequest(id: string, body: { note?: string } = {}) {
    return apiRequest<ChangeRequest>(
      `/api/platform/change-requests/${seg(id)}/reject`,
      { method: "POST", body },
    );
  },
  applyChangeRequest(id: string) {
    return apiRequest<ChangeRequest>(
      `/api/platform/change-requests/${seg(id)}/apply`,
      { method: "POST", body: {} },
    );
  },
};

/* ------------------------------------------------------------------ */
/* Eval API                                                            */
/* ------------------------------------------------------------------ */

export interface UpdateEvalProjectConfigBody {
  grading_levels?: number;
  fingerprint_fields?: string[];
  qc_ratio?: number;
  qc_config?: Partial<EvalQcConfig>;
  symptom_tags_config?: unknown;
  scoring_guidelines?: string;
  llm_prompt?: string;
}

export interface CreateEvalRoundBody {
  name: string;
  eval_mode?: "query" | "persona";
  persona_ids?: string[];
  mode?: string;
  source_mode?: "connector" | "manual";
  env?: "primary" | "staging";
  connector_id?: string | null;
  top_k?: number;
  query_set_id?: string | null;
  reuse_gold_labels?: boolean;
  execution_target?: EvalComparisonTarget | null;
  comparison_target?: EvalComparisonTarget | null;
  config?: Record<string, unknown>;
  status?: EvalRound["status"];
  queries?: Array<
    | string
    | {
        query: string;
        category?: string | null;
        daily_pv?: number | null;
        items?: Array<{
          item_id: string;
          title: string;
          category?: string | null;
          image_url?: string | null;
          price?: string | number | null;
          attrs?: unknown;
          rank: number;
        }>;
      }
  >;
}

export const evalApi = {
  getProjectConfig(projectId: string) {
    return apiRequest<EvalProject>(`/api/eval/projects/${seg(projectId)}/config`);
  },
  updateProjectConfig(projectId: string, body: UpdateEvalProjectConfigBody) {
    return apiRequest<EvalProject>(`/api/eval/projects/${seg(projectId)}/config`, {
      method: "PATCH",
      body,
    });
  },
  async listProjectRounds(projectId: string) {
    const payload = await apiRequest<unknown>(
      `/api/eval/projects/${seg(projectId)}/rounds`,
    );
    return unwrapItems<EvalRound>(payload as ListResponse<EvalRound>);
  },
  createRound(projectId: string, body: CreateEvalRoundBody) {
    return apiRequest<EvalRoundDetail>(`/api/eval/projects/${seg(projectId)}/rounds`, {
      method: "POST",
      body,
    });
  },
  previewTelemetryQuerySet(projectId: string, body: TelemetryQuerySetRequest) {
    return apiRequest<TelemetryQuerySetPreview>(
      `/api/eval/projects/${seg(projectId)}/query-sets/telemetry/preview`,
      { method: "POST", body },
    );
  },
  createTelemetryQuerySet(projectId: string, body: TelemetryQuerySetCreateBody) {
    return apiRequest<TelemetryQuerySetCreateResult>(
      `/api/eval/projects/${seg(projectId)}/query-sets/telemetry`,
      { method: "POST", body },
    );
  },
  saveRoundQuerySet(
    id: string,
    body: {
      name?: string;
      description?: string;
      kind?: QuerySetKind;
      slug?: string;
      queries?: string[];
      query_ids?: string[];
      max_score?: number;
      symptom_tag?: string;
    } = {},
  ) {
    return apiRequest<QuerySetDetailResponse>(`/api/eval/rounds/${seg(id)}/query-sets`, {
      method: "POST",
      body,
    });
  },
  async listRounds(query: { project_id?: string } = {}) {
    return unwrapItems<EvalRound>(await apiRequest("/api/eval/rounds", { query }));
  },
  getRound(id: string) {
    return apiRequest<EvalRoundDetail>(`/api/eval/rounds/${seg(id)}`);
  },
  startRound(id: string) {
    return apiRequest<{ round: EvalRound }>(`/api/eval/rounds/${seg(id)}/start`, {
      method: "POST",
    });
  },
  resampleRound(id: string, body: { ratio?: number; sample_size?: number } = {}) {
    return apiRequest<{ created: number; round_id: string; ratio: number }>(
      `/api/eval/rounds/${seg(id)}/resample`,
      { method: "POST", body },
    );
  },
  async getRoundJudgments(id: string) {
    return unwrapItems<EvalJudgment>(
      await apiRequest<ListResponse<EvalJudgment>>(`/api/eval/rounds/${seg(id)}/judgments`),
    );
  },
  completeRound(id: string, body: { low_score_max_score?: number } = {}) {
    return apiRequest<{
      round: EvalRound;
      event: { id: string; type: string; published: boolean; skipped: boolean } | null;
    }>(`/api/eval/rounds/${seg(id)}/complete`, { method: "POST", body });
  },
  getLowScoreQueries(
    id: string,
    query: {
      max_score?: number;
      limit?: number;
      top_k?: number;
      relevance_threshold?: number;
      symptom_tag?: string;
      cursor?: string;
    } = {},
  ) {
    return apiRequest<EvalLowScoreResult>(`/api/eval/rounds/${seg(id)}/low-score-queries`, {
      query,
    });
  },
  lowScoreQueries(
    id: string,
    query: {
      max_score?: number;
      limit?: number;
      top_k?: number;
      relevance_threshold?: number;
      symptom_tag?: string;
      cursor?: string;
    } = {},
  ) {
    return apiRequest<EvalLowScoreResult>(`/api/eval/rounds/${seg(id)}/low-score-queries`, {
      query,
    });
  },
  preannotateRound(
    id: string,
    body: { llm_config_id?: string | null } = {},
  ) {
    return apiRequest<EvalPreannotateResult>(`/api/eval/rounds/${seg(id)}/preannotate`, {
      method: "POST",
      body,
    });
  },
  preannotate(id: string, body: { llm_config_id?: string | null } = {}) {
    return apiRequest<EvalPreannotateResult>(`/api/eval/rounds/${seg(id)}/preannotate`, {
      method: "POST",
      body,
    });
  },
  aiInsights(
    id: string,
    body: {
      llm_config_id?: string | null;
      max_score?: number;
      symptom_tag?: string;
    } = {},
  ) {
    return apiRequest<EvalAiInsights>(`/api/eval/rounds/${seg(id)}/ai-insights`, {
      method: "POST",
      body,
    });
  },
  getAiInsights(
    id: string,
    body: {
      llm_config_id?: string | null;
      max_score?: number;
      symptom_tag?: string;
    } = {},
  ) {
    return apiRequest<EvalAiInsights>(`/api/eval/rounds/${seg(id)}/ai-insights`, {
      method: "POST",
      body,
    });
  },
  pushToCases(
    id: string,
    body: {
      queries?: string[];
      query_ids?: string[];
      max_score?: number;
      symptom_tag?: string;
    } = {},
  ) {
    return apiRequest<EvalPushToCasesResult>(`/api/eval/rounds/${seg(id)}/push-to-cases`, {
      method: "POST",
      body,
    });
  },
  pushGateRegressedToCases(
    gateRunId: string,
    body: { queries?: string[] } = {},
  ) {
    return apiRequest<EvalPushToCasesResult>(
      `/api/eval/gates/${seg(gateRunId)}/push-to-cases`,
      { method: "POST", body },
    );
  },
  submitJudgment(body: {
    round_id: string;
    item_row_id: string;
    grade: number;
    reason?: string | null;
    source?: EvalJudgment["source"];
    symptom_tags?: unknown;
    annotator_id?: string | null;
    confidence?: number | null;
    llm_config_id?: string | null;
    personalization_fit?: number | null;
  }) {
    return apiRequest<EvalJudgment>("/api/eval/judgments", { method: "POST", body });
  },
  createGate(projectId: string, body: Record<string, unknown>) {
    return apiRequest<EvalGateRun>(`/api/eval/projects/${seg(projectId)}/gates`, {
      method: "POST",
      body,
    });
  },
  async listProjectGates(projectId: string) {
    const payload = await apiRequest<unknown>(
      `/api/eval/projects/${seg(projectId)}/gates`,
    );
    return unwrapItems<EvalGateRun>(payload as ListResponse<EvalGateRun>);
  },
  async listGates(query: { project_id?: string } = {}) {
    return unwrapItems<EvalGateRun>(await apiRequest("/api/eval/gates", { query }));
  },
  getGate(gateRunId: string) {
    return apiRequest<EvalGateRun>(`/api/eval/gates/${seg(gateRunId)}`);
  },
  async listGoldLabels(projectId: string, query: { scope?: EvalGoldLabelScope } = {}) {
    return unwrapItems<EvalGoldLabel>(
      await apiRequest<ListResponse<EvalGoldLabel>>(
        `/api/eval/projects/${seg(projectId)}/gold-labels`,
        { query },
      ),
    );
  },
  upsertGoldLabels(
    projectId: string,
    body: { items?: Array<Record<string, unknown>>; labels?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>,
  ) {
    return apiRequest<{ items: EvalGoldLabel[]; upserted: number }>(
      `/api/eval/projects/${seg(projectId)}/gold-labels`,
      { method: "POST", body },
    );
  },
  addStandardFromRoundItem(projectId: string, payload: { from_item_row_id: string; grade: number; rationale?: string | null; symptom_tags?: string[] }) {
    return apiRequest<{ items: EvalGoldLabel[]; upserted: number }>(
      `/api/eval/projects/${seg(projectId)}/gold-labels`,
      { method: "POST", body: { items: [{ ...payload, is_standard: true, source: "standard_bank" }] } },
    );
  },
  updateGoldLabel(projectId: string, labelId: string, body: Record<string, unknown>) {
    return apiRequest<EvalGoldLabel>(
      `/api/eval/projects/${seg(projectId)}/gold-labels/${seg(labelId)}`,
      { method: "PATCH", body },
    );
  },
  deleteGoldLabel(projectId: string, labelId: string) {
    return apiRequest<{ id: string; deleted: boolean }>(
      `/api/eval/projects/${seg(projectId)}/gold-labels/${seg(labelId)}`,
      { method: "DELETE" },
    );
  },
  listEvalQueries(
    projectId: string,
    query: {
      q?: string;
      category?: string;
      query_type?: string;
      min_pv?: number;
      max_pv?: number;
      limit?: number;
      offset?: number;
    } = {},
  ) {
    return apiRequest<{ items: EvalQueryLibraryItem[]; total: number; categories?: string[]; query_types?: string[] }>(
      `/api/eval/projects/${seg(projectId)}/queries`,
      { query },
    );
  },
  importEvalQueries(
    projectId: string,
    body: { queries?: Array<Record<string, unknown> | string>; format?: "csv" | "jsonl" | "json"; content?: string },
  ) {
    return apiRequest<{ imported: number; duplicates: number; skipped: number; total: number }>(
      `/api/eval/projects/${seg(projectId)}/queries/import`,
      { method: "POST", body },
    );
  },
  deleteEvalQuery(projectId: string, queryId: string) {
    return apiRequest<{ id: string; deleted: boolean }>(
      `/api/eval/projects/${seg(projectId)}/queries/${seg(queryId)}`,
      { method: "DELETE" },
    );
  },
  previewQuerySetSampling(projectId: string, spec: SamplingSpec) {
    return apiRequest<SamplingPreviewResult>(
      `/api/eval/projects/${seg(projectId)}/query-sets/preview`,
      { method: "POST", body: { spec } },
    );
  },
  createSampledQuerySet(
    projectId: string,
    body: { name: string; slug?: string; kind?: QuerySetKind; description?: string | null; spec: SamplingSpec },
  ) {
    return apiRequest<QuerySetDetailResponse & { stats: SamplingPreviewResult["stats"] }>(
      `/api/eval/projects/${seg(projectId)}/query-sets/sample`,
      { method: "POST", body },
    );
  },
  getExamStatus(projectId: string) {
    return apiRequest<EvalExamStatus>(`/api/eval/projects/${seg(projectId)}/exam/status`);
  },
  startExam(projectId: string) {
    return apiRequest<{ exam: { batch_id: string; total: number; answered: number } }>(
      `/api/eval/projects/${seg(projectId)}/exam/start`,
      { method: "POST", body: {} },
    );
  },
  getNextExamQuestion(projectId: string) {
    return apiRequest<EvalExamNextResponse>(`/api/eval/projects/${seg(projectId)}/exam/next`);
  },
  submitExamAnswer(assignmentId: string, body: { grade: number; reason?: string | null }) {
    return apiRequest<{
      is_correct: boolean;
      expected_grade: number;
      rationale: string | null;
      completed: boolean;
      result: EvalExamNextResponse["result"];
    }>(`/api/eval/exam/${seg(assignmentId)}/submit`, { method: "POST", body });
  },
  getNextRatingTask(projectId: string, roundId?: string) {
    return apiRequest<EvalRatingTaskResponse>(`/api/eval/projects/${seg(projectId)}/tasks/next`, {
      query: roundId ? { round_id: roundId } : undefined,
    });
  },
  submitRatingTask(
    assignmentId: string,
    body: { grade: number; reason?: string | null; symptom_tags?: string[]; personalization_fit?: number | null },
  ) {
    return apiRequest<{ recorded: boolean; kind?: string; circuit_breaker?: unknown }>(
      `/api/eval/tasks/${seg(assignmentId)}/submit`,
      { method: "POST", body },
    );
  },
  getNextArbitrationCase(projectId: string, roundId?: string) {
    return apiRequest<EvalArbitrationCaseResponse>(
      `/api/eval/projects/${seg(projectId)}/arbitration/next`,
      { query: roundId ? { round_id: roundId } : undefined },
    );
  },
  unsuspendRater(projectId: string, userId: string) {
    return apiRequest<EvalRaterQualification>(
      `/api/eval/projects/${seg(projectId)}/qc/qualifications/${seg(userId)}/unsuspend`,
      { method: "POST", body: {} },
    );
  },
  async listCalibrations(projectId: string) {
    return unwrapItems<EvalCalibrationRun>(
      await apiRequest<ListResponse<EvalCalibrationRun>>(
        `/api/eval/projects/${seg(projectId)}/calibrations`,
      ),
    );
  },
  runCalibration(projectId: string, body: Record<string, unknown> = {}) {
    return apiRequest<EvalCalibrationRun>(
      `/api/eval/projects/${seg(projectId)}/calibrations`,
      { method: "POST", body },
    );
  },
  lockCalibrationPrompt(projectId: string, runId: string) {
    return apiRequest<EvalProject>(
      `/api/eval/projects/${seg(projectId)}/calibrations/${seg(runId)}/lock`,
      { method: "POST", body: {} },
    );
  },
  unlockCalibrationPrompt(projectId: string) {
    return apiRequest<EvalProject>(
      `/api/eval/projects/${seg(projectId)}/calibrations/lock`,
      { method: "DELETE" },
    );
  },
  getWorkbenchSummary(projectId: string) {
    return apiRequest<WorkbenchSummary>(
      `/api/eval/projects/${seg(projectId)}/workbench/summary`,
    );
  },
  getBlindPairs(roundId: string, baselineRoundId?: string) {
    return apiRequest<BlindPairsResponse>(
      `/api/eval/rounds/${seg(roundId)}/blind-pairs`,
      { query: baselineRoundId ? { baseline_round_id: baselineRoundId } : undefined },
    );
  },
  submitBlindVote(
    roundId: string,
    body: { pair_id?: string; query_id?: string; vote: "A" | "B" | "tie" },
  ) {
    return apiRequest<{ recorded: boolean; vote: Record<string, unknown> }>(
      `/api/eval/rounds/${seg(roundId)}/blind-votes`,
      { method: "POST", body },
    );
  },
  getQcSummary(roundId: string) {
    return apiRequest<QcSummary>(`/api/eval/rounds/${seg(roundId)}/qc-summary`);
  },
  arbitrate(
    roundId: string,
    body: {
      item_row_id: string;
      grade: number;
      reason?: string | null;
      symptom_tags?: string[];
      annotator_id?: string | null;
    },
  ) {
    return apiRequest<EvalJudgment>(`/api/eval/rounds/${seg(roundId)}/arbitrate`, {
      method: "POST",
      body,
    });
  },
};

/* ------------------------------------------------------------------ */
/* Cases API                                                           */
/* ------------------------------------------------------------------ */

export const casesApi = {
  ingestBadcases(body: Record<string, unknown>) {
    return apiRequest<CaseIngestResult>("/api/cases/ingest/badcases", {
      method: "POST",
      body,
    });
  },
  importCases(body: unknown) {
    return apiRequest<CaseImportResult>("/api/cases/ingest/import", { method: "POST", body });
  },
  importCasesFromEval(body: CaseEvalImportBody) {
    return apiRequest<CaseEvalImportResult>("/api/cases/import/eval", {
      method: "POST",
      body,
    });
  },
  organizeClusters(body: {
    project_id?: string;
    batch_id?: string;
    case_ids?: string[];
    use_ai?: boolean;
  }) {
    return apiRequest<CaseOrganizeResult>("/api/cases/organize", {
      method: "POST",
      body,
    });
  },
  autoDiagnoseBadcase(body: {
    project_id?: string;
    query: string;
    env?: "primary" | "staging";
  }) {
    return apiRequest<CaseAutoDiagnoseResult>("/api/cases/auto-diagnose", {
      method: "POST",
      body,
    });
  },
  getCasesOverview(query: { project_id?: string; days?: number } = {}) {
    return apiRequest<CasesOverviewResult>("/api/cases/overview", { query });
  },
  scanTelemetry(body: TelemetryScanRequest) {
    return apiRequest<TelemetryScanResult>("/api/cases/scan/telemetry", {
      method: "POST",
      body,
    });
  },
  listCasesPage(
    query: {
      project_id?: string;
      status?: string;
      cluster_id?: string;
      query_hash?: string;
      search?: string;
      signal_type?: string;
      severity?: string;
      limit?: number;
      offset?: number;
    } = {},
  ) {
    return apiRequest<CaseListPage>("/api/cases/cases", { query });
  },
  listClustersPage(
    query: {
      project_id?: string;
      status?: string;
      attention?: string | number | boolean;
      queue?: string;
      sort?: string;
      search?: string;
      signal?: string;
      signal_bucket?: string;
      signal_type?: string;
      root_cause?: string;
      root_cause_category?: string;
      severity?: string;
      limit?: number;
      offset?: number;
    } = {},
  ) {
    return apiRequest<ClusterListPage>("/api/cases/clusters", { query });
  },
  async listClusters(
    query: {
      project_id?: string;
      status?: string;
      attention?: string | number | boolean;
      queue?: string;
      sort?: string;
      search?: string;
      signal?: string;
      signal_bucket?: string;
      signal_type?: string;
      root_cause?: string;
      root_cause_category?: string;
      severity?: string;
      limit?: number;
      offset?: number;
    } = {},
  ) {
    return unwrapItems<CaseCluster>(await apiRequest("/api/cases/clusters", { query }));
  },
  getCluster(clusterId: string) {
    return apiRequest<CaseCluster>(`/api/cases/clusters/${seg(clusterId)}`);
  },
  mergeClusters(body: { cluster_ids: string[]; target_cluster_id?: string }) {
    return apiRequest<{
      cluster_id?: string;
      target?: { cluster_id: string };
      moved_cases?: number;
      source_cluster_ids?: string[];
    }>("/api/cases/clusters/merge", { method: "POST", body });
  },
  listMergeSuggestions(
    query: { project_id?: string; limit?: number; offset?: number } = {},
  ) {
    return apiRequest<MergeSuggestionPage>("/api/cases/clusters/merge-suggestions", { query });
  },
  refreshMergeSuggestions(body: { project_id?: string; threshold?: number } = {}) {
    return apiRequest<{
      generated: number;
      items: MergeSuggestionCard[];
      total: number;
      project_id: string;
    }>("/api/cases/clusters/merge-suggestions/refresh", { method: "POST", body });
  },
  confirmMergeSuggestion(id: string, body: { project_id?: string } = {}) {
    return apiRequest<MergeSuggestionDecisionResult>(
      `/api/cases/clusters/merge-suggestions/${seg(id)}/confirm`,
      { method: "POST", body },
    );
  },
  ignoreMergeSuggestion(id: string, body: { project_id?: string } = {}) {
    return apiRequest<MergeSuggestionDecisionResult>(
      `/api/cases/clusters/merge-suggestions/${seg(id)}/ignore`,
      { method: "POST", body },
    );
  },
  confirmClusterAttribution(clusterId: string, body: ConfirmAttributionBody) {
    return apiRequest<ConfirmAttributionResult>(
      `/api/cases/clusters/${seg(clusterId)}/attribution/confirm`,
      { method: "POST", body },
    );
  },
  attributeCluster(clusterId: string, body: { force_rule?: boolean } = {}) {
    return apiRequest<
      CaseCluster & {
        attribution: CaseAttribution;
        fallback?: boolean;
        llm_error?: string;
      }
    >(`/api/cases/clusters/${seg(clusterId)}/attribute`, { method: "POST", body });
  },
  handoffCluster(clusterId: string) {
    return apiRequest<{
      cluster_id: string;
      payload: Record<string, unknown>;
      published: boolean;
      event_id?: string;
    }>(`/api/cases/clusters/${seg(clusterId)}/handoff`, { method: "POST" });
  },
  getClusterRouting(clusterId: string) {
    return apiRequest<ClusterRoutingResult>(
      `/api/cases/clusters/${seg(clusterId)}/routing`,
    );
  },
  createClusterTicket(
    clusterId: string,
    body: {
      project_id?: string;
      kind?: "model_optimization" | "data_engineering";
      title?: string;
      assignee_id?: string | null;
      note?: string;
      persist_query_set?: boolean;
      query_set_name?: string;
    },
  ) {
    return apiRequest<ActionTicketCreateResult>(
      `/api/cases/clusters/${seg(clusterId)}/tickets`,
      { method: "POST", body },
    );
  },
  async listClusterTickets(clusterId: string) {
    return unwrapItems<ActionTicket>(
      await apiRequest(`/api/cases/clusters/${seg(clusterId)}/tickets`),
    );
  },
  updateActionTicket(
    ticketId: string,
    body: {
      status?: ActionTicket["status"];
      assignee_id?: string | null;
      external_ref?: string | null;
    },
  ) {
    return apiRequest<{ ticket: ActionTicket }>(`/api/cases/tickets/${seg(ticketId)}`, {
      method: "PATCH",
      body,
    });
  },
  createClusterQuerySet(clusterId: string, body: { project_id?: string; name?: string } = {}) {
    return apiRequest<ClusterQuerySetResult>(
      `/api/cases/clusters/${seg(clusterId)}/query-set`,
      { method: "POST", body },
    );
  },
  exportClusterSamples(
    clusterId: string,
    query: { format?: "jsonl" | "csv"; project_id?: string } = {},
  ) {
    return apiRequest<ClusterExportResult>(
      `/api/cases/clusters/${seg(clusterId)}/exports/samples`,
      { query },
    );
  },
  exportClusterBrief(
    clusterId: string,
    query: { format?: "markdown" | "json"; project_id?: string; ticket_id?: string } = {},
  ) {
    return apiRequest<ClusterExportResult>(
      `/api/cases/clusters/${seg(clusterId)}/exports/brief`,
      { query },
    );
  },
  getClusterVerification(
    clusterId: string,
    query: { days?: number; env?: "primary" | "staging" } = {},
  ) {
    return apiRequest<ClusterVerificationSummary>(
      `/api/cases/clusters/${seg(clusterId)}/verification`,
      { query },
    );
  },
  sampleClusterSerp(
    clusterId: string,
    body: { query?: string; env?: "primary" | "staging" } = {},
  ) {
    return apiRequest<ClusterSerpSample>(
      `/api/cases/clusters/${seg(clusterId)}/verification/serp`,
      { method: "POST", body },
    );
  },
  confirmClusterClosure(clusterId: string, body: { note?: string } = {}) {
    return apiRequest<ConfirmClosureResult>(
      `/api/cases/clusters/${seg(clusterId)}/confirm-closure`,
      { method: "POST", body },
    );
  },
  splitCluster(
    clusterId: string,
    body: { case_ids: string[]; target_cluster_id?: string; title?: string },
  ) {
    return apiRequest<{
      cluster_id: string;
      created_cluster_id?: string;
      split_case_ids?: string[];
      moved_cases?: number;
    }>(`/api/cases/clusters/${seg(clusterId)}/split`, { method: "POST", body });
  },
  reclusterCluster(clusterId: string) {
    return apiRequest<Record<string, unknown>>(`/api/cases/clusters/${seg(clusterId)}/recluster`, {
      method: "POST",
    });
  },
  updateClusterStatus(clusterId: string, status: string) {
    return apiRequest<CaseCluster>(`/api/cases/clusters/${seg(clusterId)}/status`, {
      method: "POST",
      body: { status },
    });
  },
  async listClusterEvents(clusterId: string) {
    const payload = await apiRequest<unknown>(
      `/api/cases/clusters/${seg(clusterId)}/events`,
    );
    return unwrapItems<CaseHistoryEvent>(payload as ListResponse<CaseHistoryEvent>);
  },
  async getClusterEvents(clusterId: string) {
    const payload = await apiRequest<unknown>(
      `/api/cases/clusters/${seg(clusterId)}/events`,
    );
    return unwrapItems<CaseHistoryEvent>(payload as ListResponse<CaseHistoryEvent>);
  },
  batchAssignCluster(body: { project_id?: string; case_ids: string[]; cluster_id: string }) {
    return apiRequest<CaseBatchAssignResult>("/api/cases/cases/batch/assign-cluster", {
      method: "POST",
      body,
    });
  },
  batchCloseCases(body: {
    project_id?: string;
    case_ids: string[];
    mode?: "close" | "ignore";
    reason?: string;
  }) {
    return apiRequest<CaseBatchCloseResult>("/api/cases/cases/batch/close", {
      method: "POST",
      body,
    });
  },
  batchCreateEval(body: {
    project_id?: string;
    case_ids: string[];
    name?: string;
    mode?: string;
  }) {
    return apiRequest<CaseBatchEvalResult>("/api/cases/cases/batch/eval", {
      method: "POST",
      body,
    });
  },
  async listCases(
    query: {
      project_id?: string;
      status?: string;
      cluster_id?: string;
      query_hash?: string;
      search?: string;
      signal_type?: string;
      severity?: string;
      limit?: number;
      offset?: number;
    } = {},
  ) {
    return unwrapItems<CaseItem>(await apiRequest("/api/cases/cases", { query }));
  },
  getCase(caseId: string) {
    return apiRequest<CaseItem>(`/api/cases/cases/${seg(caseId)}`);
  },
};

/* ------------------------------------------------------------------ */
/* Rules API                                                           */
/* ------------------------------------------------------------------ */

export interface RuleInputBody {
  type: string;
  match: { mode: string; pattern: string };
  priority?: number;
  payload: Record<string, unknown>;
  group_name?: string | null;
  conditions?: Record<string, string[]>;
  starts_at?: string | null;
  expires_at?: string | null;
  enabled?: boolean;
  op?: RulePatchOp;
  target_main_rule_id?: string | null;
  source_cluster_id?: string | null;
  source_case_id?: string | null;
}

export const rulesApi = {
  getPipelineCatalog(query: { project_id?: string } = {}) {
    return apiRequest<PipelineCatalogResponse>("/api/rules/pipeline/catalog", { query });
  },
  getPipelineOverview(query: { project_id?: string } = {}) {
    return apiRequest<PipelineOverviewResponse>("/api/rules/pipeline/overview", { query });
  },
  async listPipelineProfiles(query: { project_id?: string } = {}) {
    return unwrapItems<PipelineProfile>(
      await apiRequest("/api/rules/pipeline/profiles", { query }),
    );
  },
  getPipelineProfile(profileId: string) {
    return apiRequest<PipelineProfile>(`/api/rules/pipeline/profiles/${seg(profileId)}`);
  },
  createPipelineProfile(body: {
    project_id?: string;
    slug: string;
    name?: string;
    description?: string | null;
    template_id?: string;
    is_default?: boolean;
    stages?: PipelineStageDefinition[];
    budget?: PipelineDefinition["budget"];
    ruleset_ids?: string[];
  }) {
    return apiRequest<PipelineProfile>("/api/rules/pipeline/profiles", {
      method: "POST",
      body,
    });
  },
  setDefaultPipelineProfile(profileId: string) {
    return apiRequest<PipelineProfile>(
      `/api/rules/pipeline/profiles/${seg(profileId)}/set-default`,
      { method: "POST" },
    );
  },
  updatePipelineProfile(
    profileId: string,
    body: {
      name?: string;
      description?: string | null;
      stages?: PipelineStageDefinition[];
      budget?: PipelineDefinition["budget"] | null;
      ruleset_ids?: string[];
    },
  ) {
    return apiRequest<PipelineProfile>(
      `/api/rules/pipeline/profiles/${seg(profileId)}`,
      { method: "PATCH", body },
    );
  },
  deletePipelineProfile(profileId: string) {
    return apiRequest<{ deleted: boolean }>(
      `/api/rules/pipeline/profiles/${seg(profileId)}`,
      { method: "DELETE" },
    );
  },
  createPipelineRelease(profileId: string) {
    return apiRequest<{ profile: PipelineProfile; version: PipelineVersion }>(
      `/api/rules/pipeline/profiles/${seg(profileId)}/releases`,
      { method: "POST" },
    );
  },
  async listPipelineReleases(
    query: { project_id?: string; profile_id?: string; status?: string } = {},
  ) {
    return unwrapItems<PipelineVersion>(
      await apiRequest("/api/rules/pipeline/releases", { query }),
    );
  },
  submitPipelineApproval(version: string) {
    return apiRequest<{ version: PipelineVersion }>(
      `/api/rules/pipeline/versions/${seg(version)}/submit-approval`,
      { method: "POST" },
    );
  },
  approvePipelineVersion(version: string, comment?: string) {
    return apiRequest<{ version: PipelineVersion; event_id?: string }>(
      `/api/rules/pipeline/versions/${seg(version)}/approve`,
      { method: "POST", body: { comment } },
    );
  },
  rejectPipelineVersion(version: string, comment?: string) {
    return apiRequest<{ version: PipelineVersion }>(
      `/api/rules/pipeline/versions/${seg(version)}/reject`,
      { method: "POST", body: { comment } },
    );
  },
  activatePipelineVersionByVersion(version: string) {
    return apiRequest<{ profile: PipelineProfile; version: PipelineVersion }>(
      `/api/rules/pipeline/versions/${seg(version)}/activate`,
      { method: "POST" },
    );
  },
  rollbackPipelineVersion(version: string, reason?: string) {
    return apiRequest<{
      profile: PipelineProfile;
      version: PipelineVersion;
      reverted_to: string | null;
      event_id?: string;
    }>(`/api/rules/pipeline/versions/${seg(version)}/rollback`, {
      method: "POST",
      body: { reason },
    });
  },
  getEligibleOptions(query: { project_id?: string } = {}) {
    return apiRequest<EligibleOptionsResponse>("/api/rules/eligible-options", { query });
  },
  async listPipelineVersions(profileId: string) {
    return unwrapItems<PipelineVersion>(
      await apiRequest(`/api/rules/pipeline/profiles/${seg(profileId)}/versions`),
    );
  },
  activatePipelineVersion(profileId: string, version: string) {
    return apiRequest<{ profile: PipelineProfile; version: PipelineVersion }>(
      `/api/rules/pipeline/profiles/${seg(profileId)}/versions/${seg(version)}/activate`,
      { method: "POST" },
    );
  },
  async listRulesets(
    query: {
      project_id?: string;
      kind?: RulesetKind;
      lifecycle_status?: RulesetLifecycleStatus;
    } = {},
  ) {
    return unwrapItems<RuleSet>(await apiRequest("/api/rules/rulesets", { query }));
  },
  getRuleset(rulesetId: string) {
    return apiRequest<RuleSet>(`/api/rules/rulesets/${seg(rulesetId)}`);
  },
  createRuleset(body: {
    project_id?: string;
    name: string;
    slug?: string;
    kind?: RulesetKind;
    base_main_version?: string | null;
    is_ephemeral?: boolean;
    expires_at?: string | null;
  }) {
    return apiRequest<RuleSet>("/api/rules/rulesets", { method: "POST", body });
  },
  archiveRuleset(rulesetId: string) {
    return apiRequest<RuleSet>(`/api/rules/rulesets/${seg(rulesetId)}/archive`, {
      method: "POST",
    });
  },
  previewAbsorbOverlay(rulesetId: string) {
    return apiRequest<AbsorbPreviewResponse>(
      `/api/rules/rulesets/${seg(rulesetId)}/absorb/preview`,
      { method: "POST" },
    );
  },
  absorbOverlay(
    rulesetId: string,
    body: { linked_experiment_id?: string; submit_approval?: boolean; target?: string } = {},
  ) {
    return apiRequest<{ release: RuleRelease; preview: AbsorbPreviewResponse }>(
      `/api/rules/rulesets/${seg(rulesetId)}/absorb`,
      { method: "POST", body },
    );
  },
  async listMergeBatches(rulesetId: string) {
    return unwrapItems<RuleMergeBatch>(
      await apiRequest(`/api/rules/rulesets/${seg(rulesetId)}/merge-batches`),
    );
  },
  previewRevertMergeBatch(rulesetId: string, batchId: string) {
    return apiRequest<RevertBatchPreviewResponse>(
      `/api/rules/rulesets/${seg(rulesetId)}/merge-batches/${seg(batchId)}/revert/preview`,
      { method: "POST" },
    );
  },
  revertMergeBatch(
    rulesetId: string,
    batchId: string,
    body: {
      conflict_resolutions?: Record<string, "keep_current" | "restore_before">;
      submit_approval?: boolean;
      target?: string;
    } = {},
  ) {
    return apiRequest<{ release: RuleRelease; diff_summary: unknown; conflicts: unknown }>(
      `/api/rules/rulesets/${seg(rulesetId)}/merge-batches/${seg(batchId)}/revert`,
      { method: "POST", body },
    );
  },
  splitMergeBatch(
    rulesetId: string,
    batchId: string,
    body: {
      drop_rule_ids?: string[];
      edit_rules?: Array<{ rule_id: string; patch: Record<string, unknown> }>;
      submit_approval?: boolean;
      target?: string;
    },
  ) {
    return apiRequest<{ release: RuleRelease; diff_summary: unknown; conflicts: unknown }>(
      `/api/rules/rulesets/${seg(rulesetId)}/merge-batches/${seg(batchId)}/split`,
      { method: "POST", body },
    );
  },
  submitReleaseForApproval(version: string) {
    return apiRequest<{ release: RuleRelease }>(
      `/api/rules/releases/${seg(version)}/submit-approval`,
      { method: "POST" },
    );
  },
  async listRules(rulesetId: string) {
    return unwrapItems<RuleItem>(await apiRequest(`/api/rules/rulesets/${seg(rulesetId)}/rules`));
  },
  addRule(rulesetId: string, body: RuleInputBody) {
    return apiRequest<RuleItem>(`/api/rules/rulesets/${seg(rulesetId)}/rules`, {
      method: "POST",
      body,
    });
  },
  getRulesetDiagnostics(rulesetId: string) {
    return apiRequest<RuleDiagnostics>(
      `/api/rules/rulesets/${seg(rulesetId)}/diagnostics`,
    );
  },
  diagnoseRuleset(rulesetId: string) {
    return rulesApi.getRulesetDiagnostics(rulesetId);
  },
  estimateBlocklistImpact(body: {
    project_id?: string | null;
    dimension: string;
    value: string;
    match_mode?: "exact" | "contains";
  }) {
    return apiRequest<BlocklistImpactResult>("/api/rules/blocklist/impact", {
      method: "POST",
      body,
    });
  },
  updateRule(rulesetId: string, ruleId: string, body: Partial<RuleInputBody>) {
    return apiRequest<RuleItem>(`/api/rules/rulesets/${seg(rulesetId)}/rules/${seg(ruleId)}`, {
      method: "PATCH",
      body,
    });
  },
  deleteRule(rulesetId: string, ruleId: string) {
    return apiRequest<{ deleted: boolean }>(
      `/api/rules/rulesets/${seg(rulesetId)}/rules/${seg(ruleId)}`,
      { method: "DELETE" },
    );
  },
  createReleaseDraft(rulesetId: string, body: { target?: string } = {}) {
    return apiRequest<RuleRelease>(`/api/rules/rulesets/${seg(rulesetId)}/releases`, {
      method: "POST",
      body,
    });
  },
  async listReleases(
    query: { project_id?: string; ruleset_id?: string; status?: string } = {},
  ) {
    return unwrapItems<RuleRelease>(await apiRequest("/api/rules/releases", { query }));
  },
  getRelease(version: string) {
    return apiRequest<RuleRelease>(`/api/rules/releases/${seg(version)}`);
  },
  requestGate(version: string, body: Record<string, unknown> = {}) {
    return apiRequest<{ release: RuleRelease; event_id?: string }>(
      `/api/rules/releases/${seg(version)}/gate/request`,
      { method: "POST", body },
    );
  },
  gateRequest(version: string, body: Record<string, unknown> = {}) {
    return apiRequest<{ release: RuleRelease; event_id?: string }>(
      `/api/rules/releases/${seg(version)}/gate-request`,
      { method: "POST", body },
    );
  },
  approveRelease(version: string, comment?: string) {
    return apiRequest<{ release: RuleRelease; event_id?: string }>(
      `/api/rules/releases/${seg(version)}/approve`,
      { method: "POST", body: { comment } },
    );
  },
  rejectRelease(version: string, comment?: string) {
    return apiRequest<{ release: RuleRelease }>(
      `/api/rules/releases/${seg(version)}/reject`,
      { method: "POST", body: { comment } },
    );
  },
  activateRelease(version: string) {
    return apiRequest<{ release: RuleRelease }>(
      `/api/rules/releases/${seg(version)}/activate`,
      { method: "POST" },
    );
  },
  rollbackRelease(version: string, reason?: string) {
    return apiRequest<{ release: RuleRelease; reverted_to: string | null; event_id?: string }>(
      `/api/rules/releases/${seg(version)}/rollback`,
      { method: "POST", body: { reason } },
    );
  },
  getActiveBlocklist(query: { project_id?: string | null } = {}) {
    return apiRequest<RuleBlocklistEnvelope>("/api/rules/blocklist/active", {
      query: query.project_id ? { project_id: query.project_id } : undefined,
    });
  },
  listBlocklistEntries(query: { scope?: "org" | "project"; project_id?: string | null } = {}) {
    return apiRequest<RuleBlocklistEntriesResponse>("/api/rules/blocklist/entries", {
      query: {
        ...(query.scope ? { scope: query.scope } : {}),
        ...(query.project_id === null
          ? { project_id: "null" }
          : query.project_id
            ? { project_id: query.project_id }
            : {}),
      },
    });
  },
  removeBlocklistEntry(
    entryId: string,
    options: { scope?: "org" | "project"; project_id?: string | null } = {},
  ) {
    return apiRequest<{
      deleted: boolean;
      blocklist_version: string;
      envelope: RuleBlocklistEnvelope;
    }>(`/api/rules/blocklist/entries/${seg(entryId)}`, {
      method: "DELETE",
      query: {
        ...(options.scope ? { scope: options.scope } : {}),
        ...(options.project_id === null
          ? { project_id: "null" }
          : options.project_id
            ? { project_id: options.project_id }
            : {}),
      },
    });
  },
  addBlocklistEntries(
    entries: unknown[],
    options: { project_id?: string | null } = {},
  ) {
    return apiRequest<{
      blocklist_version: string;
      envelope: RuleBlocklistEnvelope;
      entry_ids: string[];
    }>("/api/rules/blocklist/entries", {
      method: "POST",
      body: {
        ...(options.project_id !== undefined ? { project_id: options.project_id } : {}),
        entries,
      },
    });
  },
  previewSandbox(body: {
    project_id?: string;
    env?: "primary" | "staging";
    connector_id?: string;
    query: string;
    rules?: RuleInputBody[];
    ruleset_id?: string;
    rulesetId?: string;
    ruleset_version?: string;
    ruleset_mode?: "draft" | "active";
    main_ruleset_version?: string;
    overlay_ruleset_id?: string;
    overlay_ruleset_version?: string;
    compose_with_main?: boolean;
    ruleset_ids?: string[];
    pipeline_profile_id?: string;
    pipeline_mode?: "draft" | "active";
    pipeline_version?: string;
    ranking_endpoint_slug?: string;
    ranking_stage_kind?: "rank" | "rerank";
    top_k?: number;
    user_context?: Record<string, unknown>;
    personalization?: Record<string, unknown>;
  }) {
    return apiRequest<SandboxPreviewResult>("/api/rules/sandbox/preview", {
      method: "POST",
      body,
    });
  },
  batchPreviewSandbox(body: {
    project_id?: string;
    env?: "primary" | "staging";
    connector_id?: string;
    top_k?: number;
    limit?: number;
    pipeline_profile_id?: string;
    pipeline_mode?: "draft" | "active";
    pipeline_version?: string;
    ruleset_id?: string;
    ruleset_version?: string;
    ruleset_mode?: "draft" | "active";
    main_ruleset_version?: string;
    overlay_ruleset_id?: string;
    overlay_ruleset_version?: string;
    compose_with_main?: boolean;
    ruleset_ids?: string[];
    rules?: RuleInputBody[];
    cluster_id?: string;
    query_set_id?: string;
  }) {
    return apiRequest<SandboxBatchPreviewResult>("/api/rules/sandbox/batch-preview", {
      method: "POST",
      body,
    });
  },
  sandboxRelease(body: SandboxReleaseBody) {
    return apiRequest<SandboxReleaseResult>("/api/rules/sandbox/release", {
      method: "POST",
      body,
    });
  },
  generateSuggestion(body: Record<string, unknown>) {
    return apiRequest<RuleSuggestion>("/api/rules/ai/suggestions", {
      method: "POST",
      body,
    });
  },
  async listAiSuggestions(
    query: {
      project_id?: string;
      source_cluster_id?: string;
      status?: string;
      origin?: string;
      enqueue_autopilot?: boolean;
    } = {},
  ) {
    return unwrapItems<RuleSuggestion>(await apiRequest("/api/rules/ai/suggestions", { query }));
  },
  getAiSuggestion(id: string) {
    return apiRequest<RuleSuggestion>(`/api/rules/ai/suggestions/${seg(id)}`);
  },
  acceptAiSuggestion(
    id: string,
    body: { ruleset_id?: string; accepted_indexes?: number[] } = {},
  ) {
    return apiRequest<{
      suggestion_id: string;
      ruleset_id: string;
      accepted_rule_ids: string[];
      rules: RuleItem[];
      duplicate: boolean;
    }>(`/api/rules/ai/suggestions/${seg(id)}/accept`, { method: "POST", body });
  },
  dismissAiSuggestion(id: string) {
    return apiRequest<RuleSuggestion>(`/api/rules/ai/suggestions/${seg(id)}/dismiss`, {
      method: "POST",
    });
  },
  acceptSuggestion(
    id: string,
    body: { ruleset_id?: string; accepted_indexes?: number[] } = {},
  ) {
    return apiRequest<{
      suggestion_id: string;
      ruleset_id: string;
      accepted_rule_ids: string[];
      rules: RuleItem[];
      duplicate: boolean;
    }>(`/api/rules/ai/suggestions/${seg(id)}/accept`, { method: "POST", body });
  },
  dismissSuggestion(id: string) {
    return apiRequest<RuleSuggestion>(`/api/rules/ai/suggestions/${seg(id)}/dismiss`, {
      method: "POST",
    });
  },
  startAutopilotRun(body: Record<string, unknown>) {
    return apiRequest<AutopilotRun>("/api/rules/autopilot/runs", {
      method: "POST",
      body,
    });
  },
  createAutopilotRun(body: Record<string, unknown>) {
    return apiRequest<AutopilotRun>("/api/rules/autopilot/runs", {
      method: "POST",
      body,
    });
  },
  async listAutopilotRuns(query: { project_id?: string; ruleset_id?: string; status?: string } = {}) {
    return unwrapItems<AutopilotRun>(await apiRequest("/api/rules/autopilot/runs", { query }));
  },
  getAutopilotRun(id: string) {
    return apiRequest<AutopilotRun>(`/api/rules/autopilot/runs/${seg(id)}`);
  },
  resumeAutopilotRun(id: string, body: { force_gate?: boolean } = {}) {
    return apiRequest<AutopilotRun>(`/api/rules/autopilot/runs/${seg(id)}/resume`, {
      method: "POST",
      body,
    });
  },
  cancelAutopilotRun(id: string) {
    return apiRequest<AutopilotRun>(`/api/rules/autopilot/runs/${seg(id)}/cancel`, {
      method: "POST",
    });
  },
  completeAutopilotRun(
    id: string,
    body: { note?: string; external_ref?: string } = {},
  ) {
    return apiRequest<AutopilotRun>(`/api/rules/autopilot/runs/${seg(id)}/complete`, {
      method: "POST",
      body,
    });
  },
  getAutopilotSettings(query: { project_id?: string } = {}) {
    return apiRequest<AutopilotSettingsDto>("/api/rules/autopilot/settings", { query });
  },
  updateAutopilotSettings(body: {
    project_id?: string;
    mode: AutopilotSettingsDto["mode"];
  }) {
    return apiRequest<AutopilotSettingsDto>("/api/rules/autopilot/settings", {
      method: "PATCH",
      body,
    });
  },
  patrolAutopilot(body: { project_id?: string; cluster_ids?: string[] } = {}) {
    return apiRequest<AutopilotPatrolResult>("/api/rules/autopilot/patrol", {
      method: "POST",
      body,
    });
  },
  adoptAutopilotRun(
    id: string,
    body: {
      ruleset_id?: string;
      accepted_indexes?: number[];
      request_gate?: boolean;
    } = {},
  ) {
    return apiRequest<AutopilotRun>(`/api/rules/autopilot/runs/${seg(id)}/adopt`, {
      method: "POST",
      body,
    });
  },
  tuneAutopilotRun(
    id: string,
    body: {
      rules: Array<{
        index: number;
        enabled?: boolean;
        priority?: number;
        match?: { mode?: string; pattern?: string };
        payload?: Record<string, unknown>;
      }>;
    },
  ) {
    return apiRequest<AutopilotRun>(`/api/rules/autopilot/runs/${seg(id)}/tune`, {
      method: "POST",
      body,
    });
  },
  dismissAutopilotRun(id: string, body: { reason: string }) {
    return apiRequest<AutopilotRun>(`/api/rules/autopilot/runs/${seg(id)}/dismiss`, {
      method: "POST",
      body,
    });
  },
  submitAutopilotApproval(id: string) {
    return apiRequest<{
      run: AutopilotRun;
      release: {
        ruleset_version: string;
        status: string;
        gate_verdict: string | null;
        gate_run_id: string | null;
      } | null;
      approval: Record<string, unknown> | null;
      links: { releases: string };
    }>(`/api/rules/autopilot/runs/${seg(id)}/submit-approval`, {
      method: "POST",
      body: {},
    });
  },
  triageAutopilotRun(
    id: string,
    body: { action: "generate_brief" | "temporary_rule"; note?: string },
  ) {
    return apiRequest<AutopilotRun>(`/api/rules/autopilot/runs/${seg(id)}/triage`, {
      method: "POST",
      body,
    });
  },
  linkAutopilotExperiment(
    id: string,
    body: { experiment_id: string; project_id?: string },
  ) {
    return apiRequest<AutopilotRun>(`/api/rules/autopilot/runs/${seg(id)}/experiment-link`, {
      method: "POST",
      body,
    });
  },
  async listDeliveryRulesets(query: { status?: string } = {}) {
    return unwrapItems<DeliveryRulesetSummary>(
      await apiRequest("/api/rules/delivery/rulesets", { query }),
    );
  },
  getActiveDeliveryRuleset(query: { ruleset_id?: string; ruleset_slug?: string } = {}) {
    return apiRequest<Record<string, unknown>>("/api/rules/delivery/rulesets/active", { query });
  },
  getDeliveryRuleset(version: string) {
    return apiRequest<Record<string, unknown>>(
      `/api/rules/delivery/rulesets/${seg(version)}`,
    );
  },
  getActiveDeliveryBlocklist() {
    return apiRequest<RuleBlocklistEnvelope>("/api/rules/delivery/blocklist/active");
  },
};

/* ------------------------------------------------------------------ */
/* Telemetry API                                                       */
/* ------------------------------------------------------------------ */

export const telemetryApi = {
  async listIngestKeys(query: { project_id?: string } = {}) {
    return unwrapItems<IngestKeyDto>(
      await apiRequest("/api/telemetry/ingest-keys", { query }),
    );
  },
  createIngestKey(body: { project_id: string; name: string }) {
    return apiRequest<CreatedIngestKeyResult>("/api/telemetry/ingest-keys", {
      method: "POST",
      body,
    });
  },
  revokeIngestKey(id: string) {
    return apiRequest<IngestKeyDto>(`/api/telemetry/ingest-keys/${seg(id)}`, {
      method: "DELETE",
    });
  },
  async listSources(query: { project_id?: string } = {}) {
    return unwrapItems<TelemetrySourceDto>(
      await apiRequest("/api/telemetry/sources", { query }),
    );
  },
  getSource(id: string) {
    return apiRequest<TelemetrySourceDto>(`/api/telemetry/sources/${seg(id)}`);
  },
  createSource(body: {
    project_id: string;
    name: string;
    kind: string;
    config: Record<string, unknown>;
    secrets?: Record<string, unknown> | null;
  }) {
    return apiRequest<TelemetrySourceDto>("/api/telemetry/sources", {
      method: "POST",
      body,
    });
  },
  updateSource(
    id: string,
    body: {
      name?: string;
      config?: Record<string, unknown>;
      secrets?: Record<string, unknown> | null;
    },
  ) {
    return apiRequest<TelemetrySourceDto>(`/api/telemetry/sources/${seg(id)}`, {
      method: "PATCH",
      body,
    });
  },
  deleteSource(id: string) {
    return apiRequest<{ id: string; deleted: boolean }>(
      `/api/telemetry/sources/${seg(id)}`,
      { method: "DELETE" },
    );
  },
  async listSyncRuns(id: string) {
    return unwrapItems<TelemetrySyncRunDto>(
      await apiRequest(`/api/telemetry/sources/${seg(id)}/sync-runs`),
    );
  },
  activateSource(id: string) {
    return apiRequest<TelemetryChangeRequestResult>(
      `/api/telemetry/sources/${seg(id)}/activate`,
      { method: "POST", body: {} },
    );
  },
  proposeSourceUpdate(
    id: string,
    body: {
      name?: string;
      config?: Record<string, unknown>;
      secrets?: Record<string, unknown> | null;
    },
  ) {
    return apiRequest<TelemetryChangeRequestResult>(
      `/api/telemetry/sources/${seg(id)}/update`,
      { method: "POST", body },
    );
  },
  disableSource(id: string) {
    return apiRequest<TelemetryChangeRequestResult>(
      `/api/telemetry/sources/${seg(id)}/disable`,
      { method: "POST", body: {} },
    );
  },
  syncSource(
    id: string,
    body: { from: string; to: string; granularity: MetricGranularity },
  ) {
    return apiRequest<TelemetryChangeRequestResult>(
      `/api/telemetry/sources/${seg(id)}/sync`,
      { method: "POST", body },
    );
  },
  getQueryMetrics(query: {
    project_id: string;
    query?: string;
    query_hash?: string;
    from: string;
    to: string;
    granularity: MetricGranularity;
  }) {
    return apiRequest<QueryMetricsResult>("/api/telemetry/metrics/queries", { query });
  },
  getMetricsOverview(query: { project_id: string; days?: number; env?: string }) {
    return apiRequest<ProjectMetricsSummaryResult>("/api/telemetry/metrics/overview", {
      query,
    });
  },
};

export const overviewApi = {
  getOverview(query: { project_id?: string; scope?: "project" | "all"; days?: number } = {}) {
    return apiRequest<OverviewResponse>("/api/overview", { query });
  },
};

/* ------------------------------------------------------------------ */
/* Experiments API                                                     */
/* ------------------------------------------------------------------ */

export const experimentsApi = {
  async listLayers(query: { project_id?: string } = {}) {
    return unwrapItems<ExperimentLayer>(await apiRequest("/api/experiments/layers", { query }));
  },
  createLayer(body: { project_id?: string; name: string; description?: string; salt?: string }) {
    return apiRequest<ExperimentLayer>("/api/experiments/layers", { method: "POST", body });
  },
  async listMetrics(
    query: { project_id?: string; include_archived?: boolean } = {},
  ): Promise<ExperimentMetric[]> {
    const response = await apiRequest<{ items?: ExperimentMetric[] }>(
      "/api/experiments/metrics",
      {
        query: {
          ...(query.project_id ? { project_id: query.project_id } : {}),
          ...(query.include_archived !== undefined
            ? { include_archived: query.include_archived ? "true" : "false" }
            : {}),
        },
      },
    );
    return Array.isArray(response?.items) ? response.items : [];
  },
  async getMetricTemplates(
    query: { project_id?: string } = {},
  ): Promise<ExperimentMetricTemplate[]> {
    const response = await apiRequest<{
      items?: ExperimentMetricTemplate[];
      templates?: ExperimentMetricTemplate[];
    }>("/api/experiments/metrics/templates", { query });
    const items = Array.isArray(response?.items)
      ? response.items
      : Array.isArray(response?.templates)
        ? response.templates
        : [];
    return items;
  },
  createMetric(body: Record<string, unknown>) {
    return apiRequest<ExperimentMetric>("/api/experiments/metrics", {
      method: "POST",
      body,
    });
  },
  updateMetric(id: string, body: Record<string, unknown>) {
    return apiRequest<ExperimentMetric>(`/api/experiments/metrics/${seg(id)}`, {
      method: "PATCH",
      body,
    });
  },
  deleteMetric(id: string) {
    return apiRequest<ExperimentMetric>(`/api/experiments/metrics/${seg(id)}`, {
      method: "DELETE",
    });
  },
  async listExperiments(query: { project_id?: string; layer_id?: string } = {}) {
    return unwrapItems<Experiment>(await apiRequest("/api/experiments/experiments", { query }));
  },
  createExperiment(body: Record<string, unknown>) {
    return apiRequest<Experiment>("/api/experiments/experiments", { method: "POST", body });
  },
  getExperiment(id: string) {
    return apiRequest<Experiment>(`/api/experiments/experiments/${seg(id)}`);
  },
  startExperiment(id: string) {
    return apiRequest<Experiment>(`/api/experiments/experiments/${seg(id)}/start`, {
      method: "POST",
    });
  },
  pauseExperiment(id: string, body: { reason: string } = { reason: "" }) {
    return apiRequest<Experiment>(`/api/experiments/experiments/${seg(id)}/pause`, {
      method: "POST",
      body,
    });
  },
  resumeExperiment(id: string, body: { reason: string } = { reason: "" }) {
    return apiRequest<Experiment>(`/api/experiments/experiments/${seg(id)}/resume`, {
      method: "POST",
      body,
    });
  },
  rampExperiment(
    id: string,
    body: {
      reason: string;
      traffic_pct?: number;
      range_start?: number;
      range_end?: number;
    },
  ) {
    return apiRequest<{
      experiment: Experiment;
      lifecycle_event: ExperimentLifecycleEvent;
      event_published: boolean;
    }>(`/api/experiments/experiments/${seg(id)}/ramp`, {
      method: "POST",
      body,
    });
  },
  getLayerOccupancy(
    layerId: string,
    query: { project_id?: string; width?: number } = {},
  ) {
    return apiRequest<ExperimentLayerOccupancy>(
      `/api/experiments/layers/${seg(layerId)}/occupancy`,
      { query },
    );
  },
  async getLifecycleEvents(id: string) {
    return unwrapItems<ExperimentLifecycleEvent>(
      await apiRequest(`/api/experiments/experiments/${seg(id)}/lifecycle-events`),
    );
  },
  async getExperimentSummaries(
    query: { project_id?: string; layer_id?: string } = {},
  ) {
    return unwrapItems<ExperimentSummary>(
      await apiRequest("/api/experiments/summaries", { query }),
    );
  },
  getAssignmentConfig(query: { layer_id: string; capabilities?: string }) {
    return apiRequest<AssignmentConfigEnvelope>("/api/experiments/assignment/config", {
      query,
    });
  },
  resolveAssignment(body: {
    layer_id: string;
    experiment_id?: string;
    query?: string;
    query_hash?: string;
    trace_id?: string;
    unit_id?: string;
    user_id?: string;
    session_id?: string;
    request_id?: string;
    bucket?: number;
    user_context?: Record<string, string>;
    category_l1?: string;
    device?: string;
    market?: string;
    locale?: string;
  }) {
    return apiRequest<AssignmentResolveResponse>("/api/experiments/assignment/resolve", {
      method: "POST",
      body,
    });
  },
  ingestEvents(body: { events: Array<Record<string, unknown>> }) {
    return apiRequest<ExperimentTelemetryIngestResult>("/api/experiments/events", {
      method: "POST",
      body,
    });
  },
  getReport(id: string, query: { granularity?: "day" | "hour" } = {}) {
    return apiRequest<ExperimentReport>(
      `/api/experiments/experiments/${seg(id)}/report`,
      query.granularity ? { query: { granularity: query.granularity } } : {},
    );
  },
  async listExperimentAlerts(id: string) {
    return unwrapItems<ExperimentAlert>(
      await apiRequest(`/api/experiments/experiments/${seg(id)}/alerts`),
    );
  },
  async listAlerts(query: {
    project_id?: string;
    experiment_id?: string;
    status?: string;
    severity?: string;
    alert_type?: string;
  } = {}) {
    return unwrapItems<ExperimentAlert>(await apiRequest("/api/experiments/alerts", { query }));
  },
  updateAlert(
    alertId: string,
    body: { status: "open" | "acknowledged" | "resolved"; note?: string | null },
  ) {
    return apiRequest<{ alert: ExperimentAlert; event_published: boolean }>(
      `/api/experiments/alerts/${seg(alertId)}`,
      { method: "PATCH", body },
    );
  },
  pauseExperimentFromAlert(alertId: string, body: { reason?: string } = {}) {
    return apiRequest<{
      alert: ExperimentAlert;
      experiment: Experiment;
      paused: boolean;
      event_published: boolean;
    }>(`/api/experiments/alerts/${seg(alertId)}/pause-experiment`, {
      method: "POST",
      body,
    });
  },
  confirmConclusion(experimentId: string, body: Record<string, unknown>) {
    return apiRequest<ExperimentConclusionResponse>(
      `/api/experiments/experiments/${seg(experimentId)}/conclusions`,
      { method: "POST", body },
    );
  },
  planExperiment(body: {
    goal: string;
    project_id?: string;
    ruleset_version?: string;
    primary_metric_id?: string;
  }) {
    return apiRequest<ExperimentPlanResult>("/api/experiments/ai/plan", {
      method: "POST",
      body,
    });
  },
  interpretConclusion(body: {
    project_id?: string;
    experiment_id?: string;
    deterministic: {
      type: string;
      variant_key?: string;
      reason?: string;
      text?: string;
    };
    guardrail_breached?: boolean;
    srm_breached?: boolean;
    underpowered?: boolean;
  }) {
    return apiRequest<ExperimentInterpretation>("/api/experiments/ai/interpret", {
      method: "POST",
      body,
    });
  },
};

export const personalizationApi = {
  getPresets() {
    return apiRequest<{ items: PersonalizationPresetMap }>("/api/personalization/presets");
  },
  getSettings(projectId: string) {
    return apiRequest<{ item: PersonalizationSettingsDto }>(
      `/api/personalization/projects/${seg(projectId)}/settings`,
    );
  },
  updateSettings(
    projectId: string,
    body: {
      mode?: PersonalizationMode;
      profile_merge_mode?: ProfileMergeMode;
      active_provider_id?: string | null;
      builtin_enabled?: boolean;
      ttl_days?: number;
      preset?: PersonalizationPresetName | "custom";
      config?: Partial<PersonalizationConfigV1>;
    },
  ) {
    return apiRequest<{ item: PersonalizationSettingsDto }>(
      `/api/personalization/projects/${seg(projectId)}/settings`,
      { method: "PUT", body },
    );
  },
  async listProviders(projectId: string) {
    return unwrapItems<ProfileProviderDto>(
      await apiRequest(`/api/personalization/projects/${seg(projectId)}/providers`),
    );
  },
  createProvider(projectId: string, body: ProfileProviderBody) {
    return apiRequest<{ item: ProfileProviderDto }>(
      `/api/personalization/projects/${seg(projectId)}/providers`,
      { method: "POST", body },
    );
  },
  updateProvider(projectId: string, providerId: string, body: ProfileProviderBody) {
    return apiRequest<{ item: ProfileProviderDto }>(
      `/api/personalization/projects/${seg(projectId)}/providers/${seg(providerId)}`,
      { method: "PATCH", body },
    );
  },
  deleteProvider(projectId: string, providerId: string) {
    return apiRequest<{ deleted: boolean }>(
      `/api/personalization/projects/${seg(projectId)}/providers/${seg(providerId)}`,
      { method: "DELETE" },
    );
  },
  testProvider(projectId: string, providerId: string) {
    return apiRequest<{ ok: boolean; health_status: string; latency_ms: number; error?: string }>(
      `/api/personalization/projects/${seg(projectId)}/providers/${seg(providerId)}/test`,
      { method: "POST" },
    );
  },
  getProfileStats(projectId: string) {
    return apiRequest<UserProfileStatsDto>(
      `/api/personalization/projects/${seg(projectId)}/profiles/stats`,
    );
  },
  cleanupProfiles(projectId: string, ttlDays?: number) {
    return apiRequest<{ deleted: number; cutoff: string }>(
      `/api/personalization/projects/${seg(projectId)}/profiles/cleanup`,
      { method: "POST", body: ttlDays !== undefined ? { ttl_days: ttlDays } : {} },
    );
  },
  applyToPipeline(
    projectId: string,
    body: {
      profile_id: string;
      mode?: PersonalizationMode;
      config?: Partial<PersonalizationConfigV1>;
      external_endpoint_slug?: string;
    },
  ) {
    return apiRequest<{
      item: PipelineProfile;
      applied_to_draft_only: boolean;
      active_version: string | null;
    }>(`/api/personalization/projects/${seg(projectId)}/apply-to-pipeline`, {
      method: "POST",
      body,
    });
  },
  personalizationCompare(body: {
    project_id?: string;
    query: string;
    mode: "strategy" | "personas" | "models";
    external_endpoint_slug?: string;
    top_k?: number;
    ruleset_id?: string;
    rules?: RuleInputBody[];
    pipeline_profile_id?: string;
    pipeline_mode?: "draft" | "active";
    pipeline_version?: string;
    user_context?: Record<string, unknown>;
    personalization?: Record<string, unknown>;
    personas?: Array<Record<string, unknown>>;
  }) {
    return apiRequest<PersonalizationCompareResult>(
      "/api/rules/sandbox/personalization-compare",
      { method: "POST", body },
    );
  },
};

export const personaEvalApi = {
  listPersonas(projectId: string, query: { source?: string; cohort?: string } = {}) {
    return apiRequest<{ items: EvalPersonaDto[] }>(
      `/api/eval/projects/${seg(projectId)}/personas`,
      { query },
    ).then((res) => (Array.isArray(res?.items) ? res.items : []));
  },
  createPersona(
    projectId: string,
    body: {
      name: string;
      description?: string | null;
      cohort?: string;
      profile?: Partial<UserProfileV1>;
      source?: "manual" | "ai_generated" | "telemetry_sampled";
    },
  ) {
    return apiRequest<{ item: EvalPersonaDto }>(`/api/eval/projects/${seg(projectId)}/personas`, {
      method: "POST",
      body,
    });
  },
  updatePersona(
    personaId: string,
    body: Partial<Pick<EvalPersonaDto, "name" | "description" | "cohort" | "profile">>,
  ) {
    return apiRequest<{ item: EvalPersonaDto }>(`/api/eval/personas/${seg(personaId)}`, {
      method: "PATCH",
      body,
    });
  },
  deletePersona(personaId: string) {
    return apiRequest<{ deleted: boolean }>(`/api/eval/personas/${seg(personaId)}`, {
      method: "DELETE",
    });
  },
  generatePersonas(projectId: string, count = 8) {
    return apiRequest<{ items: EvalPersonaDto[] }>(
      `/api/eval/projects/${seg(projectId)}/personas/generate`,
      { method: "POST", body: { count } },
    );
  },
  samplePersonas(projectId: string, opts: { cohort?: string; limit?: number } = {}) {
    return apiRequest<{ items: EvalPersonaDto[]; count: number; known?: boolean }>(
      `/api/eval/projects/${seg(projectId)}/personas/sample`,
      { method: "POST", body: opts },
    );
  },
  getPersonalizationMetrics(roundId: string) {
    return apiRequest<PersonalizationMetricsDto>(
      `/api/eval/rounds/${seg(roundId)}/personalization-metrics`,
    );
  },
  getPersonalizationGuardrailTemplate() {
    return apiRequest<{ items: Array<Record<string, unknown>> }>(
      "/api/experiments/metrics/guardrail-templates/personalization",
    );
  },
};
