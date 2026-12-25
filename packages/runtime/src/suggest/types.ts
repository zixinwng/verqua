import type { UserContext } from "../types.js";

export type SuggestProviderMode = "disabled" | "builtin" | "external" | "hybrid";

export type SuggestPreset =
  | "verqua_v1"
  | "es_completion"
  | "custom_json_mapping";

export interface SuggestWeights {
  pv: number;
  ctr: number;
  manual: number;
}

export const DEFAULT_SUGGEST_WEIGHTS: SuggestWeights = {
  pv: 0.55,
  ctr: 0.25,
  manual: 0.2,
};

export interface SuggestTransformConfig {
  /** Dot path to the items array in external JSON response (default: "items"). */
  items_path?: string;
  /** Field name or dot path for suggestion text (default: "text"). */
  text_field?: string;
  /** Field name or dot path for suggestion score (default: "score"). */
  score_field?: string;
  /** Field name or dot path for optional display tag (default: "tag"). */
  tag_field?: string;
  /** Field name used when sending prefix in request body (default: "prefix"). */
  request_prefix_field?: string;
  /** Field name used when sending limit in request body (default: "limit"). */
  request_limit_field?: string;
  /** ES/OpenSearch completion field name (default: "suggest"). */
  es_field?: string;
}

export interface SuggestRequest {
  prefix: string;
  limit?: number;
  locale?: string;
  user_context?: UserContext;
}

export interface SuggestItem {
  text: string;
  score: number;
  source: string;
  tag?: string;
  metadata?: Record<string, unknown>;
}

export interface SuggestMeta {
  provider_mode: SuggestProviderMode;
  took_ms: number;
  fail_open: boolean;
}

export interface SuggestResponse {
  items: SuggestItem[];
  meta: SuggestMeta;
}

export interface SuggestSnapshotEntry {
  text: string;
  source: "telemetry" | "dictionary";
  pv: number;
  ctr: number;
  manual_boost: number;
  pinyin_override?: string | null;
  category?: string | null;
}

export interface DeliveredSuggestConfig {
  project_id: string;
  enabled: boolean;
  mode: "builtin" | "external" | "hybrid";
  external_endpoint_url: string | null;
  provider_preset: SuggestPreset;
  auth_header: string | null;
  transform_config: SuggestTransformConfig;
  timeout_ms: number;
  failure_policy: "fail_open";
  weights: SuggestWeights;
  zero_result_guard_threshold: number;
  lookback_days: number;
  snapshot_version: string | null;
  snapshot: SuggestSnapshotEntry[];
}
