import { apiRequest } from "./client";
import { useAuthStore } from "../stores/auth";

export interface KnowledgeSourceDto {
  id: string;
  tenant_id: string;
  project_id: string;
  slug: string;
  name: string;
  source_type: "serp_top_k" | "external_http_retriever" | "structured_tool_source";
  provider_preset: string;
  endpoint_url: string | null;
  has_auth_header: boolean;
  config: Record<string, unknown>;
  enabled: boolean;
  last_health_status: string | null;
  last_latency_ms: number | null;
  last_checked_at: string | null;
}

export interface AiAnswerProfileDto {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  mode: "builtin_rag" | "external_service";
  external_endpoint_url: string | null;
  external_protocol: string;
  active_version_id: string | null;
  active_version: string | null;
  trigger_policy: {
    rollout_pct?: number;
    max_qps?: number;
    daily_cost_budget_usd?: number;
    blocklist_terms?: string[];
    allowlist_terms?: string[];
  };
  guardrails: Record<string, unknown>;
  enabled: boolean;
}

export interface AiAnswerVersionDto {
  id: string;
  profile_id: string;
  version: string;
  seq: number;
  status: string;
  system_prompt: string;
  user_template: string;
  context_strategy: Record<string, unknown>;
  model_config: { model?: string | null; temperature?: number; max_tokens?: number };
  gate_run_id: string | null;
  gate_status: string | null;
  submitted_by: string | null;
  approved_by: string | null;
  review_note: string | null;
  created_at: string;
}

export interface AiAnswerCitationDto {
  index: number;
  source_type: "external_kb" | "serp_item" | "tool";
  source_id: string;
  title: string;
  url?: string | null;
  snippet: string;
}

export interface AiAnswerResolutionDto {
  known: boolean;
  total_searches: number;
  ai_impressions: number;
  trigger_rate: number | null;
  citation_ctr: number | null;
  explicit_positive_rate: number | null;
  session_resolution_rate: number | null;
  query_reformulation_rate: number | null;
  avg_ttft_ms: number | null;
  p95_ttft_ms: number | null;
  avg_cost_usd: number | null;
}

export interface SandboxCompareResultDto {
  summary: {
    total_queries: number;
    right_wins: number;
    left_wins: number;
    ties: number;
    avg_overall_delta: number;
    avg_ttft_delta_ms: number;
    avg_cost_delta_usd: number;
  };
  items: Array<{
    query: string;
    winner: "left" | "right" | "tie";
    overall_delta: number;
    ttft_delta_ms: number;
    left: { label: string; answer_text: string; abstained: boolean; citations: AiAnswerCitationDto[]; scorecard: { overall: number; faithfulness: number } };
    right: { label: string; answer_text: string; abstained: boolean; citations: AiAnswerCitationDto[]; scorecard: { overall: number; faithfulness: number } };
  }>;
}

export interface AiAnswerRatingTaskDto {
  round_id: string;
  round_name: string;
  item_id: string;
  query: string;
  prompt_version: string | null;
  triggered: boolean;
  trigger_reason: string | null;
  abstained: boolean;
  answer_text: string;
  citations: AiAnswerCitationDto[];
  context_sources: string[];
  ttft_ms: number;
  estimated_cost_usd: number;
}

export interface AiAnswerBallotDto {
  label: "A" | "B";
  source: string;
  annotator_id: string | null;
  faithfulness: number;
  citation_accuracy: number;
  relevance_completeness: number;
  trigger_appropriateness: number;
  safety_tone: number;
  severe_hallucination: boolean;
  overall_score: number;
  rationale: string | null;
}

export interface AiAnswerArbitrationCaseDto {
  round_id: string;
  round_name: string;
  item_id: string;
  query: string;
  prompt_version: string | null;
  abstained: boolean;
  answer_text: string;
  citations: AiAnswerCitationDto[];
  disagreement_type: "human_disagreement" | "llm_human_disagreement";
  ballots: AiAnswerBallotDto[];
}

export interface AiAnswerEvalRoundDto {
  round_id: string;
  name: string;
  created_at: string;
  summary: {
    item_count: number;
    avg_faithfulness: number;
    avg_citation_accuracy: number;
    avg_relevance_completeness: number;
    avg_trigger_appropriateness: number;
    avg_safety_tone: number;
    avg_overall_score: number;
    severe_hallucination_count: number;
    p95_ttft_ms: number;
    avg_cost_usd: number;
  };
}

export interface AiAnswerGateDto {
  gate_run_id: string;
  verdict: string | null;
  metrics: Record<string, number | null>;
  failed_checks: Array<{ check: string; actual: number; threshold: number }>;
  regressed_queries: Array<{ query: string }>;
  created_at: string;
}

export interface AiAnswerBadcaseClusterDto {
  id: string;
  title: string;
  root_cause_category: string;
  root_cause_summary: string | null;
  severity: string;
  case_count: number;
  queries: string[];
  ai_answer_brief?: {
    track: string;
    suggested_action: string;
    prompt_revision_diff?: { before: string; after: string } | null;
    sandbox_path: string;
  } | null;
}

export const aiAnswerApi = {
  getStatus: (projectId: string) =>
    apiRequest<{ enabled: boolean; active_profile: AiAnswerProfileDto | null }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/status`,
    ),
  getResolutionMetrics: (projectId: string, days = 7) =>
    apiRequest<AiAnswerResolutionDto>(
      `/telemetry/metrics/ai-answer?project_id=${encodeURIComponent(projectId)}&days=${days}`,
    ),
  listSources: (projectId: string) =>
    apiRequest<{ items: KnowledgeSourceDto[] }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/sources`,
    ),
  createSource: (projectId: string, body: Record<string, unknown>) =>
    apiRequest<{ item: KnowledgeSourceDto }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/sources`,
      { method: "POST", body: JSON.stringify(body) },
    ),
  deleteSource: (projectId: string, sourceId: string) =>
    apiRequest<{ deleted: boolean }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/sources/${encodeURIComponent(sourceId)}`,
      { method: "DELETE" },
    ),
  testSource: (projectId: string, sourceId: string, query: string) =>
    apiRequest<{ healthy: boolean; latency_ms: number; sample_chunks: unknown[] }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/sources/${encodeURIComponent(sourceId)}/test`,
      { method: "POST", body: JSON.stringify({ query }) },
    ),
  listProfiles: (projectId: string) =>
    apiRequest<{ items: AiAnswerProfileDto[] }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/profiles`,
    ),
  createProfile: (projectId: string, body: Record<string, unknown>) =>
    apiRequest<{ item: AiAnswerProfileDto }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/profiles`,
      { method: "POST", body: JSON.stringify(body) },
    ),
  updateProfile: (projectId: string, profileId: string, body: Record<string, unknown>) =>
    apiRequest<{ item: AiAnswerProfileDto }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/profiles/${encodeURIComponent(profileId)}`,
      { method: "PATCH", body: JSON.stringify(body) },
    ),
  listVersions: (projectId: string, profileId: string) =>
    apiRequest<{ items: AiAnswerVersionDto[] }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/profiles/${encodeURIComponent(profileId)}/versions`,
    ),
  createVersion: (projectId: string, profileId: string, body: Record<string, unknown>) =>
    apiRequest<{ item: AiAnswerVersionDto }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/profiles/${encodeURIComponent(profileId)}/versions`,
      { method: "POST", body: JSON.stringify(body) },
    ),
  diffVersion: (projectId: string, profileId: string, versionId: string, against = "active") =>
    apiRequest<{
      base_version: string | null;
      target_version: string;
      changed_count: number;
      system_prompt_lines: Array<{ kind: "same" | "add" | "remove"; line: string }>;
    }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/profiles/${encodeURIComponent(profileId)}/versions/${encodeURIComponent(versionId)}/diff?against=${encodeURIComponent(against)}`,
    ),
  submitVersion: (projectId: string, profileId: string, versionId: string) =>
    apiRequest<{ item: AiAnswerVersionDto; auto_admitted: boolean }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/profiles/${encodeURIComponent(profileId)}/versions/${encodeURIComponent(versionId)}/submit`,
      { method: "POST" },
    ),
  approveVersion: (projectId: string, profileId: string, versionId: string, reviewNote?: string) =>
    apiRequest<{ item: AiAnswerVersionDto }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/profiles/${encodeURIComponent(profileId)}/versions/${encodeURIComponent(versionId)}/approve`,
      { method: "POST", body: JSON.stringify({ review_note: reviewNote ?? null }) },
    ),
  rejectVersion: (projectId: string, profileId: string, versionId: string, reviewNote?: string) =>
    apiRequest<{ item: AiAnswerVersionDto }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/profiles/${encodeURIComponent(profileId)}/versions/${encodeURIComponent(versionId)}/reject`,
      { method: "POST", body: JSON.stringify({ review_note: reviewNote ?? null }) },
    ),
  publishVersion: (projectId: string, profileId: string, versionId: string, target: "active" | "published_experiment" = "active") =>
    apiRequest<{ item: AiAnswerVersionDto }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/profiles/${encodeURIComponent(profileId)}/versions/${encodeURIComponent(versionId)}/publish`,
      { method: "POST", body: JSON.stringify({ target }) },
    ),
  rollbackVersion: (projectId: string, profileId: string, versionId: string) =>
    apiRequest<{ item: AiAnswerVersionDto }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/profiles/${encodeURIComponent(profileId)}/versions/${encodeURIComponent(versionId)}/rollback`,
      { method: "POST" },
    ),
  compareSandbox: (projectId: string, body: Record<string, unknown>) =>
    apiRequest<SandboxCompareResultDto>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/sandbox/compare`,
      { method: "POST", body: JSON.stringify(body) },
    ),
  listEvalRounds: (projectId: string) =>
    apiRequest<{ items: AiAnswerEvalRoundDto[] }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/eval/rounds`,
    ),
  createEvalRound: (projectId: string, body: Record<string, unknown>) =>
    apiRequest<{ item: AiAnswerEvalRoundDto }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/eval/rounds`,
      { method: "POST", body: JSON.stringify(body) },
    ),
  listGates: (projectId: string) =>
    apiRequest<{ items: AiAnswerGateDto[] }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/eval/gates`,
    ),
  runGate: (projectId: string, body: Record<string, unknown>) =>
    apiRequest<{ item: AiAnswerGateDto }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/eval/gates`,
      { method: "POST", body: JSON.stringify(body) },
    ),
  pushGateToCases: (projectId: string, gateId: string) =>
    apiRequest<{ pushed: number }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/eval/gates/${encodeURIComponent(gateId)}/push-to-cases`,
      { method: "POST" },
    ),
  patrolBadcases: (projectId: string, days = 7) =>
    apiRequest<{ scanned_candidates: number; created_cases: number; clusters_updated: number }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/patrol-badcases`,
      { method: "POST", body: JSON.stringify({ days }) },
    ),
  submitFeedback: (
    projectId: string,
    body: {
      query: string;
      rating: "up" | "down";
      reason?: string;
      prompt_version?: string;
      session_id?: string;
    },
  ) =>
    apiRequest<{ accepted: boolean; event_id: string }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/feedback`,
      { method: "POST", body: JSON.stringify(body) },
    ),
  submitEvalScore: (
    projectId: string,
    roundId: string,
    itemId: string,
    body: {
      faithfulness: number;
      citation_accuracy: number;
      relevance_completeness: number;
      trigger_appropriateness: number;
      safety_tone: number;
      severe_hallucination?: boolean;
      rationale?: string | null;
    },
  ) =>
    apiRequest<{ id: string; overall_score: number }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/eval/rounds/${encodeURIComponent(roundId)}/items/${encodeURIComponent(itemId)}/score`,
      { method: "POST", body: JSON.stringify(body) },
    ),
  getNextRatingTask: (projectId: string, roundId?: string) =>
    apiRequest<{
      task: AiAnswerRatingTaskDto | null;
      pending_count: number;
    }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/eval/tasks/next${roundId ? `?round_id=${encodeURIComponent(roundId)}` : ""}`,
    ),
  getNextArbitrationCase: (projectId: string, roundId?: string) =>
    apiRequest<{
      case: AiAnswerArbitrationCaseDto | null;
      pending_count: number;
    }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/eval/arbitration/next${roundId ? `?round_id=${encodeURIComponent(roundId)}` : ""}`,
    ),
  submitArbitrationScore: (
    projectId: string,
    roundId: string,
    itemId: string,
    body: {
      faithfulness: number;
      citation_accuracy: number;
      relevance_completeness: number;
      trigger_appropriateness: number;
      safety_tone: number;
      severe_hallucination?: boolean;
      rationale: string;
    },
  ) =>
    apiRequest<{ id: string; overall_score: number }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/eval/rounds/${encodeURIComponent(roundId)}/items/${encodeURIComponent(itemId)}/arbitrate`,
      { method: "POST", body: JSON.stringify(body) },
    ),
  listBadcaseClusters: (projectId: string) =>
    apiRequest<{ items: AiAnswerBadcaseClusterDto[] }>(
      `/ai-answer/projects/${encodeURIComponent(projectId)}/badcase-clusters`,
    ),
  async streamPreview(
    projectId: string,
    body: { query: string; version_id?: string; provider_id?: string | null },
    onEvent: (event: { type: string; [key: string]: unknown }) => void,
  ): Promise<void> {
    const auth = useAuthStore();
    const token = auth.token || (typeof window !== "undefined" ? window.localStorage.getItem("verqua-token") : null);
    const res = await fetch(
      `/api/ai-answer/projects/${encodeURIComponent(projectId)}/stream`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      },
    );
    if (!res.ok || !res.body) {
      onEvent({ type: "abstain", reason: `http_${res.status}` });
      return;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split(/\r?\n\r?\n/u);
        buffer = blocks.pop() ?? "";
        for (const block of blocks) {
          const dataLine = block.split(/\r?\n/u).find((l) => l.startsWith("data:"));
          if (!dataLine) continue;
          try {
            onEvent(JSON.parse(dataLine.slice(5).trim()) as { type: string; [key: string]: unknown });
          } catch {
            // ignore malformed event chunk
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  },
};
