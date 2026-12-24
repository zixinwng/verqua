import type { StatusTone } from "../ui-kit/types";
import {
  inclusiveUtcWindowDates,
  resolveUtcTimeWindow,
  windowRangeText,
} from "./timeWindow";

export type TranslateFn = (key: string, params?: Record<string, unknown>) => string;

export function formatPv(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("en-US").format(Math.round(value));
}

export function formatPercent(value: unknown, digits = 1): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `${(value * 100).toFixed(digits)}%`;
}

export function formatScore(value: unknown, digits = 2): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return value.toFixed(digits);
}

export function normalizeSeverity(value: unknown): "low" | "medium" | "high" | "critical" {
  if (value === "critical" || value === "high" || value === "medium" || value === "low") {
    return value;
  }
  return "medium";
}

export function severityLabel(t: TranslateFn, value: unknown): string {
  const severity = normalizeSeverity(value);
  const key = `cases.governance.severity.${severity}`;
  const translated = t(key);
  return translated === key ? severity : translated;
}

export function severityTone(value: unknown): StatusTone {
  const severity = normalizeSeverity(value);
  if (severity === "critical" || severity === "high") return "danger";
  if (severity === "medium") return "warning";
  return "info";
}

export function clusterStatusLabel(t: TranslateFn, status: unknown): string {
  if (typeof status !== "string" || !status) return "—";
  const key = `cases.clusters.status.${status}`;
  const translated = t(key);
  return translated === key ? status : translated;
}

export function clusterStatusTone(status: unknown): StatusTone {
  if (status === "open" || status === "new" || status === "reopened") return "warning";
  if (status === "attributed") return "accent";
  if (status === "fixing") return "info";
  if (status === "verified") return "success";
  return "neutral";
}

export function signalLabel(t: TranslateFn, bucket: unknown): string {
  if (typeof bucket !== "string" || !bucket) return "—";
  const key = `cases.clusters.signalBuckets.${bucket}`;
  const translated = t(key);
  return translated === key ? bucket : translated;
}

export function rootCauseLabel(t: TranslateFn, category: unknown): string {
  if (typeof category !== "string" || !category) return "—";
  const key = `cases.clusters.rootCause.${category}`;
  const translated = t(key);
  return translated === key ? category : translated;
}

export function pvSourceLabel(t: TranslateFn, source: unknown): string {
  return source === "live"
    ? t("ux.cases.common.pvSourceLive")
    : t("ux.cases.common.pvSourceStored");
}

export function resolvedWindowLabel(
  t: TranslateFn,
  window: { from?: string | null; to?: string | null; days?: number | null } | null | undefined,
  fallbackDays = 7,
): string {
  const dates = inclusiveUtcWindowDates(window ?? {});
  const days =
    typeof window?.days === "number" && Number.isFinite(window.days)
      ? window.days
      : fallbackDays;
  if (dates) {
    return t("common.timeRange.windowWithDays", {
      from: dates.from,
      to: dates.to,
      days,
    });
  }
  const fallback = resolveUtcTimeWindow(days);
  return t("common.timeRange.windowWithDays", {
    from: fallback.from,
    to: fallback.to,
    days,
  });
}

export function rawWindowRange(
  window: { from?: string | null; to?: string | null } | null | undefined,
  fallbackDays = 7,
): string {
  const dates = inclusiveUtcWindowDates(window ?? {});
  if (dates) return windowRangeText(dates.from, dates.to);
  const fallback = resolveUtcTimeWindow(fallbackDays);
  return windowRangeText(fallback.from, fallback.to);
}

export interface StageLike {
  key?: string | null;
  track?: string | null;
  reason?: string | null;
  target_cluster_id?: string | null;
  target_cluster_title?: string | null;
}

export function stageLabel(t: TranslateFn, stage: StageLike | null | undefined): string {
  if (!stage || !stage.key) return "—";
  const key = `ux.cases.stage.${stage.key}`;
  if (stage.key === "merged") {
    const target = stage.target_cluster_title || stage.target_cluster_id || "—";
    return t(key, { target });
  }
  if (stage.key === "ignored") {
    const reason = stage.reason?.trim();
    return reason
      ? t("ux.cases.stage.ignoredWithReason", { reason })
      : t(key);
  }
  const translated = t(key);
  return translated === key ? stage.key : translated;
}

export function stageTone(stage: StageLike | null | undefined): StatusTone {
  const key = stage?.key ?? "";
  if (key === "online_verified" || key === "offline_verified" || key === "closed") {
    return "success";
  }
  if (key === "rule_gate_blocked") return "danger";
  if (key === "pending_ai_attribution" || key === "pending_human_confirmation") {
    return "warning";
  }
  if (key === "rule_pending_approval" || key === "rule_gate_running") return "accent";
  if (key === "online_experiment_running" || key.startsWith("model_") || key.startsWith("data_")) {
    return "info";
  }
  if (key === "merged" || key === "ignored") return "neutral";
  if (key.startsWith("rule_")) return "info";
  if (key === "offline_eval_pending") return "warning";
  return "neutral";
}

export function trackLabel(t: TranslateFn, track: unknown): string {
  const key = `ux.cases.tracks.${String(track ?? "pending")}`;
  const translated = t(key);
  return translated === key ? String(track ?? "—") : translated;
}

export function linkKindLabel(t: TranslateFn, kind: unknown): string {
  const key = `ux.cases.links.${String(kind ?? "")}`;
  const translated = t(key);
  return translated === key ? String(kind ?? "") : translated;
}

export function originLabel(t: TranslateFn, origin: unknown): string {
  if (origin === "llm") return t("ux.cases.similar.originLlm");
  if (origin === "heuristic") return t("ux.cases.similar.originHeuristic");
  if (origin === "library") return t("ux.cases.similar.originLibrary");
  if (origin === "online_log") return t("ux.cases.similar.originOnlineLog");
  return String(origin ?? "—");
}

export function riskFlagLabel(t: TranslateFn, flag: unknown): string {
  if (flag === "zero_result") return t("ux.cases.similar.riskZero");
  if (flag === "low_relevance") return t("ux.cases.similar.riskLowRelevance");
  if (flag === "same_false_positive_rule") return t("ux.cases.similar.riskSameRule");
  return String(flag ?? "");
}

export function armLabel(t: TranslateFn, arm: unknown): string {
  if (arm === "treatment") return t("ux.cases.detail.armTreatment");
  if (arm === "control") return t("ux.cases.detail.armControl");
  return t("ux.cases.detail.armUnknown");
}

export function caseSourceLabel(t: TranslateFn, source: unknown): string {
  const key = `ux.cases.caseDetail.sourceLabel.${String(source ?? "")}`;
  const translated = t(key);
  return translated === key ? String(source ?? "—") : translated;
}

export function attributionModelText(
  t: TranslateFn,
  meta:
    | {
        source?: string | null;
        model?: string | null;
        provider?: string | null;
        attributed_at?: string | null;
      }
    | null
    | undefined,
  formatTime: (value?: string | null) => string,
): string {
  if (!meta || meta.source === "none") return t("ux.cases.detail.attributionUnknown");
  const model =
    meta.model || (meta.source === "heuristic" ? "heuristic-rules" : meta.source === "human" ? "human" : "—");
  const provider =
    meta.provider || (meta.source === "heuristic" ? "heuristic" : meta.source === "human" ? "human" : "llm");
  if (meta.attributed_at) {
    return t("ux.cases.detail.attributionMeta", {
      model,
      provider,
      time: formatTime(meta.attributed_at),
    });
  }
  return t("ux.cases.detail.attributionMetaNoTime", { model, provider });
}
