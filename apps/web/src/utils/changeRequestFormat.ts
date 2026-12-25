import type { ChangeRequest } from "../api/client";
import type { StatusTone } from "../ui-kit/types";

export const CHANGE_REQUEST_KIND_KEYS: Record<string, string> = {
  "telemetry.source.activate": "admin.approvals.kinds.activate",
  "telemetry.source.update": "admin.approvals.kinds.update",
  "telemetry.source.disable": "admin.approvals.kinds.disable",
  "telemetry.source.sync": "admin.approvals.kinds.sync",
};

export interface FieldDiffRow {
  field: string;
  before: string;
  after: string;
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function displayValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value.trim() === "" ? "—" : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function fieldDiffRows(row: Pick<ChangeRequest, "diff" | "payload">): FieldDiffRow[] {
  const rows: FieldDiffRow[] = [];
  const diff = asRecord(row.diff);
  for (const [field, value] of Object.entries(diff)) {
    const entry = asRecord(value);
    if ("before" in entry || "after" in entry) {
      rows.push({
        field,
        before: displayValue(entry.before),
        after: displayValue(entry.after),
      });
      continue;
    }
    rows.push({ field, before: "—", after: displayValue(value) });
  }
  if (rows.length === 0) {
    for (const [field, value] of Object.entries(asRecord(row.payload))) {
      rows.push({ field, before: "—", after: displayValue(value) });
    }
  }
  return rows;
}

export function targetResource(
  row: Pick<ChangeRequest, "payload" | "diff" | "project_id">,
): string {
  const payload = asRecord(row.payload);
  const diff = asRecord(row.diff);
  const parts: string[] = [];
  const add = (value: unknown) => {
    if (typeof value === "string" && value.trim() !== "") {
      const trimmed = value.trim();
      if (!parts.includes(trimmed)) parts.push(trimmed);
    } else if (typeof value === "number" && Number.isFinite(value)) {
      const text = String(value);
      if (!parts.includes(text)) parts.push(text);
    }
  };
  add(payload.source_name);
  add(payload.resource_name);
  add(payload.name);
  add(payload.title);
  add(payload.source_id);
  add(payload.resource_id);
  add(payload.id);
  if (parts.length === 0) {
    add(diff.source_id);
    add(diff.resource_id);
    add(diff.name);
  }
  add(row.project_id);
  return parts.length > 0 ? parts.join(" · ") : "—";
}

export function changeRequestStatusTone(value: unknown): StatusTone {
  if (value === "pending") return "warning";
  if (value === "approved") return "info";
  if (value === "applied") return "success";
  if (value === "rejected" || value === "failed") return "danger";
  return "neutral";
}
