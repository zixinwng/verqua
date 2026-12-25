import { apiRequest } from "../client";

export type InboxCategory = "guardrail" | "release" | "change_request" | "autopilot";
export type InboxPriority = "P0" | "P1" | "P2";
export type InboxState = "pending" | "handled";

export interface InboxItem {
  id: string;
  category: InboxCategory;
  sub_type: string;
  priority: InboxPriority;
  title: string;
  summary: string;
  project_id: string | null;
  project_name: string | null;
  submitted_by: string | null;
  created_at: string;
  status: string;
  can_act: boolean;
  cannot_act_reason?: string;
  target_route: string;
  meta: Record<string, unknown>;
}

export interface InboxCounts {
  guardrail: number;
  release: number;
  change_request: number;
  autopilot: number;
}

export interface InboxSummaryResponse {
  total_pending: number;
  urgent_count: number;
  counts: InboxCounts;
  degraded_categories: string[];
  updated_at: string;
}

export interface InboxItemsResponse {
  items: InboxItem[];
  total: number;
  counts: InboxCounts;
  degraded_categories: string[];
}

export interface InboxQueryOptions {
  project_id?: string;
  scope?: "project" | "all";
}

export interface InboxItemsQuery extends InboxQueryOptions {
  category?: "all" | InboxCategory;
  state?: InboxState;
  limit?: number;
  offset?: number;
}

export const inboxApi = {
  getSummary(query: InboxQueryOptions = {}) {
    return apiRequest<InboxSummaryResponse>("/api/inbox/summary", {
      query: { ...query } as Record<string, string | number | boolean | null | undefined>,
    });
  },
  listItems(query: InboxItemsQuery = {}) {
    return apiRequest<InboxItemsResponse>("/api/inbox/items", {
      query: { ...query } as Record<string, string | number | boolean | null | undefined>,
    });
  },
};
