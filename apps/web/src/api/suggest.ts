import { apiRequest } from "./client";

export type SuggestMode = "builtin" | "external" | "hybrid";
export type SuggestPreset =
  | "verqua_v1"
  | "es_completion"
  | "custom_json_mapping";

export interface SuggestWeights {
  pv: number;
  ctr: number;
  manual: number;
}

export interface SuggestConfigDto {
  id: string | null;
  tenant_id: string;
  project_id: string;
  enabled: boolean;
  mode: SuggestMode;
  external_endpoint_url: string | null;
  provider_preset: SuggestPreset;
  has_auth_secret: boolean;
  transform_config: Record<string, unknown>;
  timeout_ms: number;
  failure_policy: "fail_open";
  weights: SuggestWeights;
  zero_result_guard_threshold: number;
  lookback_days: number;
  snapshot_count: number;
  snapshot_version: string | null;
  snapshot_updated_at: string | null;
  last_health_status: string | null;
  last_latency_ms: number | null;
  last_checked_at: string | null;
  updated_at: string | null;
}

export interface SuggestConfigUpdateInput {
  enabled?: boolean;
  mode?: SuggestMode;
  external_endpoint_url?: string | null;
  provider_preset?: SuggestPreset;
  auth_header?: string;
  clear_auth_header?: boolean;
  transform_config?: Record<string, unknown>;
  timeout_ms?: number;
  weights?: SuggestWeights;
  zero_result_guard_threshold?: number;
  lookback_days?: number;
}

export interface SuggestDictionaryEntry {
  id: string;
  tenant_id: string;
  project_id: string;
  term: string;
  pinyin_override: string | null;
  manual_boost: number;
  category: string | null;
  enabled: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface SuggestDictionaryInput {
  term: string;
  pinyin_override?: string | null;
  manual_boost?: number;
  category?: string | null;
  enabled?: boolean;
}

export interface SuggestPreviewItem {
  text: string;
  score: number;
  source: string;
  tag?: string;
  metadata?: Record<string, unknown>;
}

export interface SuggestPreviewResponse {
  items: SuggestPreviewItem[];
  meta: {
    provider_mode: "disabled" | SuggestMode;
    took_ms: number;
    fail_open: boolean;
  };
}

export const suggestApi = {
  getConfig(projectId: string) {
    return apiRequest<{ item: SuggestConfigDto }>(
      `/api/suggest/projects/${encodeURIComponent(projectId)}/config`,
    );
  },

  updateConfig(projectId: string, input: SuggestConfigUpdateInput) {
    return apiRequest<{ item: SuggestConfigDto }>(
      `/api/suggest/projects/${encodeURIComponent(projectId)}/config`,
      {
        method: "PUT",
        body: input,
      },
    );
  },

  rebuildSnapshot(projectId: string) {
    return apiRequest<{
      config: SuggestConfigDto;
      snapshot_count: number;
      suppressed_count: number;
      snapshot_version: string;
      snapshot_updated_at: string;
    }>(`/api/suggest/projects/${encodeURIComponent(projectId)}/snapshot/rebuild`, {
      method: "POST",
    });
  },

  testConnection(
    projectId: string,
    input: { external_endpoint_url?: string; auth_header?: string; timeout_ms?: number } = {},
  ) {
    return apiRequest<{
      ok: boolean;
      status?: number;
      latency_ms: number;
      error?: string;
    }>(`/api/suggest/projects/${encodeURIComponent(projectId)}/test-connection`, {
      method: "POST",
      body: input,
    });
  },

  listDictionary(projectId: string, search = "") {
    const query = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : "";
    return apiRequest<{ items: SuggestDictionaryEntry[]; total: number }>(
      `/api/suggest/projects/${encodeURIComponent(projectId)}/dictionary${query}`,
    );
  },

  createDictionaryEntry(projectId: string, input: SuggestDictionaryInput) {
    return apiRequest<{ item: SuggestDictionaryEntry }>(
      `/api/suggest/projects/${encodeURIComponent(projectId)}/dictionary`,
      {
        method: "POST",
        body: input,
      },
    );
  },

  updateDictionaryEntry(
    projectId: string,
    entryId: string,
    input: Partial<SuggestDictionaryInput>,
  ) {
    return apiRequest<{ item: SuggestDictionaryEntry }>(
      `/api/suggest/projects/${encodeURIComponent(projectId)}/dictionary/${encodeURIComponent(entryId)}`,
      {
        method: "PATCH",
        body: input,
      },
    );
  },

  deleteDictionaryEntry(projectId: string, entryId: string) {
    return apiRequest<{ deleted: boolean; id: string }>(
      `/api/suggest/projects/${encodeURIComponent(projectId)}/dictionary/${encodeURIComponent(entryId)}`,
      {
        method: "DELETE",
      },
    );
  },

  preview(projectId: string, prefix: string, limit = 8) {
    return apiRequest<SuggestPreviewResponse>(
      `/api/suggest/projects/${encodeURIComponent(projectId)}/preview`,
      {
        method: "POST",
        body: { prefix, limit },
      },
    );
  },
};
