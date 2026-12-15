export type EnabledModule = "eval" | "cases" | "rules" | "experiments";

export const ALL_MODULES: readonly EnabledModule[] = ["eval", "cases", "rules", "experiments"];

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
  constructor(
    public readonly status: number,
    public readonly code: string,
    message?: string,
  ) {
    super(message ?? `API error ${status}: ${code}`);
    this.name = "ApiError";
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
    try {
      const payload = (await res.json()) as { error?: string; message?: string; detail?: string };
      if (typeof payload.error === "string") code = payload.error;
      if (typeof payload.message === "string") message = payload.message;
      else if (typeof payload.detail === "string") message = payload.detail;
    } catch {
      // Non-JSON error body; keep fallback code.
    }
    if (res.status === 401) setStoredToken(null);
    throw new ApiError(res.status, code, message);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/* ------------------------------------------------------------------ */
/* Shared API types                                                    */
/* ------------------------------------------------------------------ */

export interface Tenant {
  id: string;
  slug: string;
  name: string;
  enabled_modules: EnabledModule[];
  settings?: Record<string, unknown>;
  created_at?: string;
  updated_at?: string;
}

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  created_at?: string;
}

export interface LoginResponse {
  token: string;
  token_type: string;
  expires_in: number;
  user: SessionUser;
  tenant: Tenant;
  role: string;
}

export interface MeResponse {
  auth: { type: string; userId?: string; id: string; role?: string; scopes?: string[] };
  user: SessionUser | null;
  tenant: Tenant;
}

export interface ListResponse<T> {
  items: T[];
}

export interface EvalProject {
  id: string;
  name: string;
  grading_levels?: number;
  gradingLevels?: number;
  qc_ratio?: number;
  qcRatio?: number;
  created_at?: string;
}

export interface EvalRound {
  id: string;
  project_id?: string;
  projectId?: string;
  status?: string;
  created_at?: string;
}

export interface EvalGateRun {
  id: string;
  project_id?: string;
  projectId?: string;
  status?: string;
  passed?: boolean;
  created_at?: string;
}

export interface CaseCluster {
  id: string;
  title?: string;
  name?: string;
  size?: number;
  case_count?: number;
  status?: string;
  updated_at?: string;
}

export interface CaseItem {
  id: string;
  query?: string;
  query_text?: string;
  status?: string;
  cluster_id?: string | null;
  created_at?: string;
}

export interface RuleSet {
  id: string;
  name?: string;
  slug?: string;
  created_at?: string;
}

export interface RuleRelease {
  version?: string;
  id?: string;
  ruleset_id?: string;
  status?: string;
  created_at?: string;
}

export interface Experiment {
  id: string;
  name?: string;
  status?: string;
  layer_id?: string;
  layerId?: string;
  created_at?: string;
}

export interface ExperimentAlert {
  id?: string;
  experiment_id?: string;
  kind?: string;
  type?: string;
  severity?: string;
  status?: string;
}

export interface ApiToken {
  id: string;
  name: string;
  token_prefix: string;
  scopes: string[];
  expires_at?: string | null;
  revoked_at?: string | null;
  created_at?: string;
}

export interface Connector {
  id: string;
  name: string;
  type: string;
  config?: Record<string, unknown>;
  is_default?: boolean;
  has_secret?: boolean;
  created_at?: string;
}

export interface LlmProvider {
  id: string;
  name: string;
  kind: string;
  base_url?: string | null;
  model: string;
  is_default?: boolean;
  has_api_key?: boolean;
  created_at?: string;
}

export interface OutboundWebhook {
  id: string;
  name: string;
  url: string;
  events: string[];
  enabled: boolean;
  created_at?: string;
}

export interface AuditLog {
  id: string;
  actor_id?: string;
  actor_type?: string;
  action: string;
  resource_type?: string;
  resource_id?: string | null;
  detail?: unknown;
  created_at?: string;
}

function unwrapItems<T>(payload: ListResponse<T> | T[] | Record<string, unknown>): T[] {
  if (Array.isArray(payload)) return payload as T[];
  const items = (payload as ListResponse<T>).items;
  return Array.isArray(items) ? items : [];
}

/* ------------------------------------------------------------------ */
/* Platform API                                                        */
/* ------------------------------------------------------------------ */

export const platformApi = {
  login(body: { email: string; password: string; tenant_slug?: string }) {
    return apiRequest<LoginResponse>("/api/platform/auth/login", { method: "POST", body });
  },
  me() {
    return apiRequest<MeResponse>("/api/platform/auth/me");
  },
  getTenant() {
    return apiRequest<Tenant>("/api/platform/tenant");
  },
  updateModules(enabled_modules: EnabledModule[]) {
    return apiRequest<Tenant>("/api/platform/modules", {
      method: "PATCH",
      body: { enabled_modules },
    });
  },
  async listApiTokens() {
    return unwrapItems<ApiToken>(await apiRequest<ListResponse<ApiToken>>("/api/platform/api-tokens"));
  },
  async listConnectors() {
    return unwrapItems<Connector>(await apiRequest<ListResponse<Connector>>("/api/platform/connectors"));
  },
  testConnector(id: string) {
    return apiRequest<{ ok: boolean; message?: string; error?: string; status?: number }>(
      `/api/platform/connectors/${encodeURIComponent(id)}/test`,
      { method: "POST" },
    );
  },
  async listLlmProviders() {
    return unwrapItems<LlmProvider>(
      await apiRequest<ListResponse<LlmProvider>>("/api/platform/llm-providers"),
    );
  },
  async listOutboundWebhooks() {
    return unwrapItems<OutboundWebhook>(
      await apiRequest<ListResponse<OutboundWebhook>>("/api/platform/outbound-webhooks"),
    );
  },
  async listAuditLogs(query: { action?: string; resource_type?: string; limit?: number } = {}) {
    return unwrapItems<AuditLog>(
      await apiRequest<ListResponse<AuditLog>>("/api/platform/audit-logs", { query }),
    );
  },
};

/* ------------------------------------------------------------------ */
/* Eval API                                                            */
/* ------------------------------------------------------------------ */

export const evalApi = {
  async listProjects() {
    return unwrapItems<EvalProject>(await apiRequest("/api/eval/projects"));
  },
  async createProject(body: { name: string }) {
    return apiRequest<EvalProject>("/api/eval/projects", { method: "POST", body });
  },
  async listRounds() {
    const projects = await evalApi.listProjects();
    const results = await Promise.all(
      projects.map(async (project) => {
        try {
          const payload = await apiRequest<unknown>(
            `/api/eval/projects/${encodeURIComponent(project.id)}/rounds`,
          );
          return unwrapItems<EvalRound>(payload as ListResponse<EvalRound>).map((round) => ({
            ...round,
            project_id: round.project_id ?? round.projectId ?? project.id,
          }));
        } catch {
          return [] as EvalRound[];
        }
      }),
    );
    return results.flat();
  },
  async listGates() {
    const projects = await evalApi.listProjects();
    const results = await Promise.all(
      projects.map(async (project) => {
        try {
          const payload = await apiRequest<unknown>(
            `/api/eval/projects/${encodeURIComponent(project.id)}/gates`,
          );
          return unwrapItems<EvalGateRun>(payload as ListResponse<EvalGateRun>).map((run) => ({
            ...run,
            project_id: run.project_id ?? run.projectId ?? project.id,
          }));
        } catch {
          return [] as EvalGateRun[];
        }
      }),
    );
    return results.flat();
  },
};

/* ------------------------------------------------------------------ */
/* Cases API                                                           */
/* ------------------------------------------------------------------ */

export const casesApi = {
  async listClusters() {
    return unwrapItems<CaseCluster>(await apiRequest("/api/cases/clusters"));
  },
  async listCases(query: { status?: string; cluster_id?: string; limit?: number } = {}) {
    return unwrapItems<CaseItem>(await apiRequest("/api/cases/cases", { query }));
  },
  importCases(body: unknown) {
    return apiRequest<{ created?: number; skipped?: number; imported?: number }>(
      "/api/cases/ingest/import",
      { method: "POST", body },
    );
  },
};

/* ------------------------------------------------------------------ */
/* Rules API                                                           */
/* ------------------------------------------------------------------ */

export const rulesApi = {
  async listRulesets() {
    return unwrapItems<RuleSet>(await apiRequest("/api/rules/rulesets"));
  },
  createRuleset(body: { name: string; slug?: string }) {
    return apiRequest<RuleSet>("/api/rules/rulesets", { method: "POST", body });
  },
  previewSandbox(body: { query: string; ruleset_id?: string; rulesetId?: string }) {
    return apiRequest<Record<string, unknown>>("/api/rules/sandbox/preview", {
      method: "POST",
      body,
    });
  },
  getActiveBlocklist() {
    return apiRequest<Record<string, unknown>>("/api/rules/blocklist/active");
  },
  addBlocklistEntries(entries: unknown[]) {
    return apiRequest<Record<string, unknown>>("/api/rules/blocklist/entries", {
      method: "POST",
      body: { entries },
    });
  },
  async listReleases() {
    return unwrapItems<RuleRelease>(await apiRequest("/api/rules/releases"));
  },
  approveRelease(version: string, comment?: string) {
    return apiRequest<Record<string, unknown>>(
      `/api/rules/releases/${encodeURIComponent(version)}/approve`,
      { method: "POST", body: { comment } },
    );
  },
  activateRelease(version: string) {
    return apiRequest<Record<string, unknown>>(
      `/api/rules/releases/${encodeURIComponent(version)}/activate`,
      { method: "POST" },
    );
  },
  rollbackRelease(version: string, reason?: string) {
    return apiRequest<Record<string, unknown>>(
      `/api/rules/releases/${encodeURIComponent(version)}/rollback`,
      { method: "POST", body: { reason } },
    );
  },
  async listAutopilotRuns() {
    return unwrapItems<Record<string, unknown>>(await apiRequest("/api/rules/autopilot/runs"));
  },
  async listAiSuggestions() {
    return unwrapItems<Record<string, unknown>>(await apiRequest("/api/rules/ai/suggestions"));
  },
};

/* ------------------------------------------------------------------ */
/* Experiments API                                                     */
/* ------------------------------------------------------------------ */

export const experimentsApi = {
  async listExperiments() {
    return unwrapItems<Experiment>(await apiRequest("/api/experiments/experiments"));
  },
  async listLayers() {
    return unwrapItems<Record<string, unknown>>(await apiRequest("/api/experiments/layers"));
  },
  createExperiment(body: Record<string, unknown>) {
    return apiRequest<Experiment>("/api/experiments/experiments", { method: "POST", body });
  },
  planExperiment(body: { goal: string }) {
    return apiRequest<Record<string, unknown>>("/api/experiments/ai/plan", {
      method: "POST",
      body,
    });
  },
  async listAlerts() {
    const experiments = await experimentsApi.listExperiments();
    const results = await Promise.all(
      experiments.map(async (experiment) => {
        try {
          const payload = await apiRequest<unknown>(
            `/api/experiments/experiments/${encodeURIComponent(experiment.id)}/alerts`,
          );
          return unwrapItems<ExperimentAlert>(payload as ListResponse<ExperimentAlert>).map(
            (alert) => ({ ...alert, experiment_id: alert.experiment_id ?? experiment.id }),
          );
        } catch {
          return [] as ExperimentAlert[];
        }
      }),
    );
    return results.flat();
  },
  confirmConclusion(experimentId: string, body: Record<string, unknown>) {
    return apiRequest<Record<string, unknown>>(
      `/api/experiments/experiments/${encodeURIComponent(experimentId)}/conclusions`,
      { method: "POST", body },
    );
  },
};
