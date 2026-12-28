import { apiRequest } from "./client";

export type RankingStageKind = "rank" | "rerank";
export type RankingProviderMode =
  | "verqua_ranker"
  | "external_http"
  | "triton_v2"
  | "cohere_compatible";
export type RankingObjectivePreset =
  | "ctr"
  | "cvr"
  | "gmv"
  | "aov"
  | "custom_multi_objective";

export interface RankingEndpoint {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  slug: string;
  stage_kind: RankingStageKind;
  provider_mode: RankingProviderMode;
  endpoint_url: string;
  has_auth_secret: boolean;
  timeout_ms: number;
  failure_policy: "fail_open" | "required";
  feature_fields: string[];
  supports_personalization?: boolean;
  profile_fields?: string[];
  transform_config: Record<string, unknown>;
  bound_model_id: string | null;
  bound_version_id: string | null;
  status: "active" | "inactive";
  last_health_status: string | null;
  last_latency_ms: number | null;
  last_checked_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface RankingModelVersion {
  id: string;
  tenant_id: string;
  model_id: string;
  version: string;
  artifact_format: string;
  artifact_uri: string | null;
  artifact_sha256: string | null;
  has_artifact_blob: boolean;
  feature_schema: Array<{ name: string; label?: string } | string>;
  metrics: {
    ndcg_5?: number;
    ndcg_10?: number;
    baseline_ndcg_10?: number;
    mrr?: number;
    auc_ctr?: number;
    auc_cvr?: number;
    expected_gmv_lift?: number;
    feature_importances?: Array<{ name: string; label?: string; importance: number }>;
    [key: string]: unknown;
  };
  training_job_id: string | null;
  status: string;
  created_by: string | null;
  created_at: string;
}

export interface RankingModel {
  id: string;
  tenant_id: string;
  project_id: string;
  name: string;
  slug: string;
  description: string | null;
  source_type: "auto_ltr" | "byo_artifact" | "external_service";
  framework: string;
  objective_preset: string;
  active_version_id: string | null;
  latest_version?: RankingModelVersion | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface RankingDatasetStats {
  days: number;
  window_from: string;
  window_to: string;
  total_rows: number;
  valid_queries: number;
  impression_count: number;
  click_count: number;
  conversion_count: number;
  gold_label_count: number;
  pos_neg_ratio: number;
  rank_completeness: number;
  feature_missing_rate: number;
  position_debiasing: boolean;
  objective_preset: RankingObjectivePreset;
  warnings: Array<{ code: string; severity: "warning" | "info"; message: string }>;
  feature_preview: string[];
}

export interface RankingTrainingJob {
  id: string;
  tenant_id: string;
  project_id: string;
  model_id: string;
  config: Record<string, unknown>;
  dataset_stats: Partial<RankingDatasetStats>;
  status: "queued" | "exporting" | "training" | "evaluating" | "succeeded" | "failed" | "cancelled";
  progress_pct: number;
  logs_tail: string | null;
  result_version_id: string | null;
  error_message: string | null;
  created_by: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface RankingDeploySnippets {
  docker_run: string;
  docker_compose: string;
  k8s_yaml: string;
  curl_test: string;
}

export interface RankingEndpointTestResponse {
  health: {
    ok: boolean;
    status: number | null;
    latency_ms: number;
    runtime: string | null;
    loaded_models: string[];
    error?: string;
  };
  score_test: {
    ok: boolean;
    latency_ms: number;
    order: Array<{ item_id: string; score: number; sub_scores?: Record<string, number> }>;
    model_version: string | null;
    sub_scores_present: boolean;
    error?: string;
  };
  status: "healthy" | "degraded" | "unhealthy";
  checked_at: string;
}

export interface RankingBoundPipeline {
  profile_id: string;
  profile_slug: string;
  profile_name: string;
  pipeline_version: string;
  status: string;
  endpoint_slugs: string[];
}

export interface RankingModelDetailResponse {
  item: RankingModel;
  versions: RankingModelVersion[];
  training_jobs: RankingTrainingJob[];
  bound_endpoints: RankingEndpoint[];
  bound_pipelines?: RankingBoundPipeline[];
  trainer_configured?: boolean;
}

function seg(value: string): string {
  return encodeURIComponent(value);
}

export const rankingApi = {
  async listEndpoints(projectId: string) {
    const res = await apiRequest<{ items: RankingEndpoint[] }>(
      `/api/platform/projects/${seg(projectId)}/ranking/endpoints`,
    );
    return res.items ?? [];
  },
  async createEndpoint(
    projectId: string,
    body: {
      name: string;
      slug?: string;
      stage_kind: RankingStageKind;
      provider_mode: RankingProviderMode;
      endpoint_url: string;
      auth_header?: string;
      timeout_ms?: number;
      failure_policy?: "fail_open" | "required";
      feature_fields?: string[];
      supports_personalization?: boolean;
      profile_fields?: string[];
      transform_config?: Record<string, unknown>;
      bound_model_id?: string | null;
      bound_version_id?: string | null;
    },
  ) {
    const res = await apiRequest<{ item: RankingEndpoint }>(
      `/api/platform/projects/${seg(projectId)}/ranking/endpoints`,
      { method: "POST", body },
    );
    return res.item;
  },
  async updateEndpoint(
    endpointId: string,
    body: Partial<{
      name: string;
      stage_kind: RankingStageKind;
      provider_mode: RankingProviderMode;
      endpoint_url: string;
      auth_header: string | null;
      timeout_ms: number;
      failure_policy: "fail_open" | "required";
      feature_fields: string[];
      supports_personalization?: boolean;
      profile_fields?: string[];
      transform_config: Record<string, unknown>;
      bound_model_id: string | null;
      bound_version_id: string | null;
      status: "active" | "inactive";
    }>,
  ) {
    const res = await apiRequest<{ item: RankingEndpoint }>(
      `/api/platform/ranking/endpoints/${seg(endpointId)}`,
      { method: "PATCH", body },
    );
    return res.item;
  },
  deleteEndpoint(endpointId: string) {
    return apiRequest<{ deleted: boolean; id: string }>(
      `/api/platform/ranking/endpoints/${seg(endpointId)}`,
      { method: "DELETE" },
    );
  },
  testEndpoint(endpointId: string, query?: string) {
    return apiRequest<RankingEndpointTestResponse>(
      `/api/platform/ranking/endpoints/${seg(endpointId)}/test`,
      { method: "POST", body: query ? { query } : {} },
    );
  },
  getDeploySnippets(endpointId: string) {
    return apiRequest<{
      endpoint: RankingEndpoint;
      model_version: string | null;
      snippets: RankingDeploySnippets;
    }>(`/api/platform/ranking/endpoints/${seg(endpointId)}/deploy-snippets`);
  },
  async listModels(projectId: string) {
    const res = await apiRequest<{ items: RankingModel[] }>(
      `/api/platform/projects/${seg(projectId)}/ranking/models`,
    );
    return res.items ?? [];
  },
  getModelDetail(modelId: string) {
    return apiRequest<RankingModelDetailResponse>(
      `/api/platform/ranking/models/${seg(modelId)}`,
    );
  },
  async createModel(
    projectId: string,
    body: {
      name: string;
      slug?: string;
      description?: string | null;
      source_type: "auto_ltr" | "byo_artifact" | "external_service";
      framework: string;
      objective_preset?: RankingObjectivePreset;
    },
  ) {
    const res = await apiRequest<{ item: RankingModel }>(
      `/api/platform/projects/${seg(projectId)}/ranking/models`,
      { method: "POST", body },
    );
    return res.item;
  },
  deleteModel(modelId: string) {
    return apiRequest<{ deleted: boolean; id: string }>(
      `/api/platform/ranking/models/${seg(modelId)}`,
      { method: "DELETE" },
    );
  },
  async updateModel(
    modelId: string,
    body: Partial<{
      name: string;
      description: string | null;
      objective_preset: RankingObjectivePreset;
      active_version_id: string | null;
    }>,
  ) {
    const res = await apiRequest<{ item: RankingModel }>(
      `/api/platform/ranking/models/${seg(modelId)}`,
      { method: "PATCH", body },
    );
    return res.item;
  },
  async downloadArtifact(versionId: string): Promise<Blob> {
    const token =
      typeof window !== "undefined" ? window.localStorage.getItem("verqua.token") : null;
    const response = await fetch(`/api/platform/ranking/versions/${seg(versionId)}/artifact`, {
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    });
    if (!response.ok) throw new Error(`Artifact download failed: HTTP ${response.status}`);
    return await response.blob();
  },
  async uploadVersion(
    modelId: string,
    body: {
      version?: string;
      artifact_format: string;
      artifact_base64?: string;
      artifact_uri?: string;
      feature_schema?: Array<Record<string, unknown> | string>;
      metrics?: Record<string, unknown>;
      set_active?: boolean;
    },
  ) {
    const res = await apiRequest<{ item: RankingModelVersion }>(
      `/api/platform/ranking/models/${seg(modelId)}/versions`,
      { method: "POST", body },
    );
    return res.item;
  },
  checkDatasetHealth(
    projectId: string,
    body: {
      days?: number;
      objective_preset?: RankingObjectivePreset;
      custom_weights?: { ctr?: number; cvr?: number; gmv?: number; aov?: number };
      min_relevance_guardrail?: number;
      position_debiasing?: boolean;
      include_gold_labels?: boolean;
      cluster_id?: string | null;
    },
  ) {
    return apiRequest<{ stats: RankingDatasetStats; sample_rows: Array<Record<string, unknown>> }>(
      `/api/platform/projects/${seg(projectId)}/ranking/datasets/health`,
      { method: "POST", body },
    );
  },
  exportDatasetSummary(
    projectId: string,
    body: {
      format: "parquet" | "jsonl";
      days?: number;
      objective_preset?: RankingObjectivePreset;
      position_debiasing?: boolean;
      include_gold_labels?: boolean;
      cluster_id?: string | null;
    },
  ) {
    return apiRequest<{
      format: "parquet" | "jsonl";
      filename: string;
      download_path: string;
      stats: RankingDatasetStats;
    }>(`/api/platform/projects/${seg(projectId)}/ranking/datasets/export`, {
      method: "POST",
      body: { ...body, mode: "summary" },
    });
  },
  async downloadDataset(
    projectId: string,
    body: {
      format: "parquet" | "jsonl";
      days?: number;
      objective_preset?: RankingObjectivePreset;
      position_debiasing?: boolean;
      include_gold_labels?: boolean;
      cluster_id?: string | null;
    },
  ): Promise<Blob> {
    const token =
      typeof window !== "undefined" ? window.localStorage.getItem("verqua.token") : null;
    const response = await fetch(
      `/api/platform/projects/${seg(projectId)}/ranking/datasets/export`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ ...body, mode: "download" }),
      },
    );
    if (!response.ok) throw new Error(`Export failed: HTTP ${response.status}`);
    return await response.blob();
  },
  async listTrainingJobs(projectId: string) {
    const res = await apiRequest<{ items: RankingTrainingJob[] }>(
      `/api/platform/projects/${seg(projectId)}/ranking/training-jobs`,
    );
    return res.items ?? [];
  },
  async getTrainerStatus(projectId: string): Promise<boolean | null> {
    try {
      const res = await apiRequest<{
        items: RankingTrainingJob[];
        trainer_configured?: boolean;
      }>(`/api/platform/projects/${seg(projectId)}/ranking/training-jobs`);
      return typeof res.trainer_configured === "boolean"
        ? res.trainer_configured
        : null;
    } catch {
      return null;
    }
  },
  async startTrainingJob(
    projectId: string,
    body: {
      model_id?: string;
      model_name?: string;
      framework: "lightgbm" | "catboost" | "xgboost";
      days: number;
      objective_preset: RankingObjectivePreset;
      custom_weights?: { ctr?: number; cvr?: number; gmv?: number; aov?: number };
      min_relevance_guardrail?: number;
      position_debiasing?: boolean;
      include_gold_labels?: boolean;
      cluster_id?: string | null;
      cv_folds?: number;
    },
  ) {
    const res = await apiRequest<{ item: RankingTrainingJob }>(
      `/api/platform/projects/${seg(projectId)}/ranking/training-jobs`,
      { method: "POST", body },
    );
    return res.item;
  },
  cancelTrainingJob(jobId: string) {
    return apiRequest<{ item: RankingTrainingJob }>(
      `/api/platform/ranking/training-jobs/${seg(jobId)}/cancel`,
      { method: "POST", body: {} },
    );
  },
};
