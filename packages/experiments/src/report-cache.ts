import type { PlatformDatabase } from "@verqua/platform";
import { computeExperimentReport, type ExperimentReport } from "./report.js";

export const DEFAULT_EXPERIMENT_REPORT_CACHE_TTL_MS = 30_000;
export const DEFAULT_EXPERIMENT_REPORT_CACHE_MAX_ENTRIES = 256;

export interface ExperimentReportCacheOptions {
  ttlMs?: number;
  maxEntries?: number;
}

export interface ExperimentReportComputeOptions {
  granularity?: "day" | "hour";
  alpha?: number;
}

interface ExperimentReportCacheEntry {
  expiresAt: number;
  report: ExperimentReport | null;
}

/**
 * Short-lived in-memory cache for experiment reports. Shared by the overview
 * command center and the experiment report endpoint so repeated navigation
 * between experiment pages does not rescan experiment events.
 */
export class ExperimentReportCache {
  private readonly entries = new Map<string, ExperimentReportCacheEntry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(options: ExperimentReportCacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_EXPERIMENT_REPORT_CACHE_TTL_MS;
    this.maxEntries = options.maxEntries ?? DEFAULT_EXPERIMENT_REPORT_CACHE_MAX_ENTRIES;
  }

  get size(): number {
    return this.entries.size;
  }

  async getOrCompute(
    db: PlatformDatabase,
    tenantId: string,
    experimentId: string,
    now: Date = new Date(),
    options: ExperimentReportComputeOptions = {},
  ): Promise<ExperimentReport | null> {
    const key = this.key(tenantId, experimentId, options);
    const nowMs = now.getTime();
    const cached = this.entries.get(key);
    if (cached && cached.expiresAt > nowMs) return cached.report;

    const report = await computeExperimentReport(db, tenantId, experimentId, now, options);
    if (this.entries.size >= this.maxEntries) {
      for (const [entryKey, entry] of this.entries) {
        if (entry.expiresAt <= nowMs) this.entries.delete(entryKey);
      }
      if (this.entries.size >= this.maxEntries) {
        const oldestKey = this.entries.keys().next().value;
        if (oldestKey !== undefined) this.entries.delete(oldestKey);
      }
    }
    this.entries.set(key, { expiresAt: nowMs + this.ttlMs, report });
    return report;
  }

  invalidate(tenantId: string, experimentId: string): void {
    const prefix = `${tenantId}\u0000${experimentId}\u0000`;
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) this.entries.delete(key);
    }
  }

  invalidateTenant(tenantId: string): void {
    const prefix = `${tenantId}\u0000`;
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) this.entries.delete(key);
    }
  }

  clear(): void {
    this.entries.clear();
  }

  private key(
    tenantId: string,
    experimentId: string,
    options: ExperimentReportComputeOptions,
  ): string {
    return [
      tenantId,
      experimentId,
      options.granularity ?? "day",
      options.alpha ?? "",
    ].join("\u0000");
  }
}

export function createExperimentReportCache(
  options: ExperimentReportCacheOptions = {},
): ExperimentReportCache {
  return new ExperimentReportCache(options);
}
