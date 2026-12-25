import { apiRequest } from "./client";
import type { ParsedQuery, QueryEntityType } from "./types";

export type QuMode = "builtin" | "external" | "hybrid";

export interface QuConfigDto {
  id: string | null;
  tenant_id: string;
  project_id: string;
  enabled: boolean;
  mode: QuMode;
  external_endpoint_url: string | null;
  has_auth_secret: boolean;
  timeout_ms: number;
  min_recall_fallback: number;
  last_health_status: string | null;
  last_latency_ms: number | null;
  last_checked_at: string | null;
  updated_at: string | null;
}

export interface QuConfigUpdateInput {
  enabled?: boolean;
  mode?: QuMode;
  external_endpoint_url?: string | null;
  auth_header?: string | null;
  timeout_ms?: number;
  min_recall_fallback?: number;
}

export interface QuDictionaryEntry {
  id: string;
  tenant_id: string;
  project_id: string;
  term: string;
  entity_type: QueryEntityType;
  required: boolean;
  weight: number;
  target_fields?: string[];
  sort_field: string | null;
  sort_order: "asc" | "desc" | null;
  enabled: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface QuDictionaryInput {
  term: string;
  entity_type: QueryEntityType;
  required?: boolean;
  weight?: number;
  target_fields?: string[];
  sort_field?: string | null;
  sort_order?: "asc" | "desc" | null;
  enabled?: boolean;
}

export interface QuPreviewResponse {
  parsed_query: ParsedQuery | null;
  mode: "builtin" | "external" | "hybrid_fallback";
  warning: string | null;
}

export const quApi = {
  getConfig(projectId: string) {
    return apiRequest<{ item: QuConfigDto }>(
      `/api/qu/projects/${encodeURIComponent(projectId)}/config`,
    );
  },
  updateConfig(projectId: string, body: QuConfigUpdateInput) {
    return apiRequest<{ item: QuConfigDto }>(
      `/api/qu/projects/${encodeURIComponent(projectId)}/config`,
      { method: "PUT", body },
    );
  },
  testConnection(
    projectId: string,
    body: { external_endpoint_url?: string; auth_header?: string; timeout_ms?: number } = {},
  ) {
    return apiRequest<{ ok: boolean; latency_ms: number; status?: number; error?: string }>(
      `/api/qu/projects/${encodeURIComponent(projectId)}/test-connection`,
      { method: "POST", body },
    );
  },
  listDictionary(projectId: string, params: { entity_type?: string; search?: string } = {}) {
    const query: Record<string, string> = {};
    if (params.entity_type) query.entity_type = params.entity_type;
    if (params.search?.trim()) query.search = params.search.trim();
    return apiRequest<{ items: QuDictionaryEntry[] }>(
      `/api/qu/projects/${encodeURIComponent(projectId)}/dictionary`,
      { query },
    );
  },
  createEntry(projectId: string, body: QuDictionaryInput) {
    return apiRequest<{ item: QuDictionaryEntry }>(
      `/api/qu/projects/${encodeURIComponent(projectId)}/dictionary`,
      { method: "POST", body },
    );
  },
  updateEntry(projectId: string, entryId: string, body: Partial<QuDictionaryInput>) {
    return apiRequest<{ item: QuDictionaryEntry }>(
      `/api/qu/projects/${encodeURIComponent(projectId)}/dictionary/${encodeURIComponent(entryId)}`,
      { method: "PATCH", body },
    );
  },
  deleteEntry(projectId: string, entryId: string) {
    return apiRequest<{ id: string; deleted: boolean }>(
      `/api/qu/projects/${encodeURIComponent(projectId)}/dictionary/${encodeURIComponent(entryId)}`,
      { method: "DELETE" },
    );
  },
  importDictionary(
    projectId: string,
    body: { csv?: string; entries?: QuDictionaryInput[] },
  ) {
    return apiRequest<{ imported: number; updated: number; total: number }>(
      `/api/qu/projects/${encodeURIComponent(projectId)}/dictionary/import`,
      { method: "POST", body },
    );
  },
  preview(projectId: string, query: string) {
    return apiRequest<QuPreviewResponse>(
      `/api/qu/projects/${encodeURIComponent(projectId)}/preview`,
      { method: "POST", body: { query } },
    );
  },
};
