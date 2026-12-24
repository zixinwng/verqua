export const TEL_INGEST_KEY_TOKEN_PREFIX = "vtk";

export const TEL_METRICS_SOURCE_KINDS = ["http_pull"] as const;
export type TelMetricsSourceKind = (typeof TEL_METRICS_SOURCE_KINDS)[number];

export const TEL_METRICS_SOURCE_STATUSES = [
  "draft",
  "active",
  "disabled",
] as const;
export type TelMetricsSourceStatus = (typeof TEL_METRICS_SOURCE_STATUSES)[number];

export const TEL_SYNC_RUN_STATUSES = ["running", "success", "failed"] as const;
export type TelSyncRunStatus = (typeof TEL_SYNC_RUN_STATUSES)[number];

export const TEL_METRIC_SOURCES = {
  embedded: "embedded",
  pullPrefix: "pull:",
} as const;

export const TEL_DEFAULT_ENV = "production";
export const TEL_DEFAULT_RETENTION_DAYS = 30;

export const TEL_CHANGE_KINDS = {
  activate: "telemetry.source.activate",
  update: "telemetry.source.update",
  disable: "telemetry.source.disable",
  sync: "telemetry.source.sync",
} as const;
