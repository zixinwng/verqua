import { defineStore } from "pinia";
import { inboxApi, type InboxCounts, type InboxSummaryResponse } from "../api/ux/inbox";

function emptyCounts(): InboxCounts {
  return {
    guardrail: 0,
    release: 0,
    change_request: 0,
    autopilot: 0,
  };
}

function emptySummary(): InboxSummaryResponse {
  return {
    total_pending: 0,
    urgent_count: 0,
    counts: emptyCounts(),
    degraded_categories: [],
    updated_at: "",
  };
}

export interface InboxRefreshOptions {
  projectId?: string | null;
  scope?: "project" | "all";
}

export const useInboxStore = defineStore("inbox", {
  state: () => ({
    summary: emptySummary() as InboxSummaryResponse,
    loading: false,
    loaded: false,
  }),
  getters: {
    totalPending: (state): number => Number(state.summary.total_pending ?? 0),
    urgentCount: (state): number => Number(state.summary.urgent_count ?? 0),
    counts: (state): InboxCounts => state.summary.counts ?? emptyCounts(),
    badgeTone(): "none" | "danger" | "accent" {
      if (this.totalPending <= 0) return "none";
      if (this.urgentCount > 0) return "danger";
      return "accent";
    },
  },
  actions: {
    async refresh(options: InboxRefreshOptions = {}): Promise<void> {
      this.loading = true;
      try {
        const query =
          options.scope === "all"
            ? { scope: "all" as const }
            : options.projectId
              ? { project_id: options.projectId, scope: "project" as const }
              : { scope: "project" as const };
        const data = await inboxApi.getSummary(query);
        const counts: InboxCounts = {
          guardrail: Number(data?.counts?.guardrail ?? 0),
          release: Number(data?.counts?.release ?? 0),
          change_request: Number(data?.counts?.change_request ?? 0),
          autopilot: Number(data?.counts?.autopilot ?? 0),
        };
        const total = Number(data?.total_pending ?? 0);
        const urgent = Number(data?.urgent_count ?? 0);
        this.summary = {
          total_pending: Number.isFinite(total) ? total : 0,
          urgent_count: Number.isFinite(urgent) ? urgent : 0,
          counts,
          degraded_categories: Array.isArray(data?.degraded_categories)
            ? data.degraded_categories
            : [],
          updated_at: typeof data?.updated_at === "string" ? data.updated_at : "",
        };
      } catch {
        this.summary = emptySummary();
      } finally {
        this.loading = false;
        this.loaded = true;
      }
    },
    reset(): void {
      this.summary = emptySummary();
      this.loading = false;
      this.loaded = false;
    },
  },
});
