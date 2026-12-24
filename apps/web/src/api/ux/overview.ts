import { apiRequest } from "../client";
import type {
  OverviewActiveExperiment,
  OverviewFunnelStage,
  OverviewInboxItem,
  OverviewResponse,
} from "../types";

export type OverviewPriorityCode = "P0" | "P1" | "P2" | "P3";

export type OverviewGuardrailMetric = "ctr" | "zero_result_rate" | "p95_latency_ms";

export interface OverviewGuardrailAlert {
  alert_id: string;
  experiment_id: string;
  experiment_name: string;
  alert_type: string;
  metric: OverviewGuardrailMetric | null;
  severity: string;
  variant_key: string | null;
  status: string;
  message: string;
}

export interface OverviewInboxItemWithPriority extends OverviewInboxItem {
  priority_code?: OverviewPriorityCode;
  priority_rank?: number;
}

export interface OverviewResponseWithCorrelation
  extends Omit<OverviewResponse, "health" | "inbox"> {
  health: OverviewResponse["health"] & {
    guardrail_alerts?: OverviewGuardrailAlert[];
  };
  inbox: {
    items: OverviewInboxItemWithPriority[];
    total: number;
  };
}

export type {
  OverviewActiveExperiment,
  OverviewFunnelStage,
  OverviewInboxItem,
};

export const uxOverviewApi = {
  getOverview(
    query: { project_id?: string; scope?: "project" | "all"; days?: number } = {},
  ) {
    return apiRequest<OverviewResponseWithCorrelation>("/api/overview", { query });
  },
};
