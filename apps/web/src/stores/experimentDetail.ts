import { defineStore } from "pinia";
import type {
  Experiment,
  ExperimentAlert,
  ExperimentInterpretation,
  ExperimentLayer,
  ExperimentLifecycleEvent,
  ExperimentReport,
  PipelineProfile,
} from "../api/client";

export const EXPERIMENT_DETAIL_CACHE_TTL_MS = 60_000;

export interface ExperimentDetailSnapshot {
  experiment: Experiment;
  report: ExperimentReport | null;
  interpretation: ExperimentInterpretation | null;
  alerts: ExperimentAlert[];
  lifecycleEvents: ExperimentLifecycleEvent[];
  layers: ExperimentLayer[];
  pipelineProfiles: PipelineProfile[];
  fetchedAt: number;
}

export type ExperimentDetailSnapshotInput = Omit<ExperimentDetailSnapshot, "fetchedAt">;

export const useExperimentDetailCacheStore = defineStore("experimentDetailCache", {
  state: () => ({
    snapshots: {} as Record<string, ExperimentDetailSnapshot>,
  }),
  actions: {
    get(experimentId: string, granularity: "day" | "hour"): ExperimentDetailSnapshot | null {
      const key = `${experimentId}:${granularity}`;
      const entry = this.snapshots[key];
      if (!entry) return null;
      if (Date.now() - entry.fetchedAt >= EXPERIMENT_DETAIL_CACHE_TTL_MS) {
        delete this.snapshots[key];
        return null;
      }
      return entry;
    },
    set(
      experimentId: string,
      granularity: "day" | "hour",
      snapshot: ExperimentDetailSnapshotInput,
    ): void {
      this.snapshots[`${experimentId}:${granularity}`] = {
        ...snapshot,
        fetchedAt: Date.now(),
      };
    },
    invalidate(experimentId: string): void {
      const prefix = `${experimentId}:`;
      for (const key of Object.keys(this.snapshots)) {
        if (key.startsWith(prefix)) delete this.snapshots[key];
      }
    },
    invalidateAll(): void {
      this.snapshots = {};
    },
  },
});
