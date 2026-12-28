import {
  CASE_SIGNAL_TYPES,
  CASE_SOURCES,
  CASE_SEVERITIES,
  INGEST_LIMITS,
  type CaseSeverity,
  type CaseSignalType,
  type CaseSource,
} from "./db/schema.shared.js";
import { CasesError } from "./errors.js";
import { parseCsv } from "./domain/csv.js";

const VALID_SOURCES = new Set<string>(CASE_SOURCES);
const VALID_SIGNAL_TYPES = new Set<string>(CASE_SIGNAL_TYPES);
const VALID_SEVERITIES = new Set<string>(CASE_SEVERITIES);
const RULESET_VERSION_PATTERN = /^rp-[A-Za-z0-9][A-Za-z0-9._-]*-v[0-9]+$/u;

export interface IngestItemInput {
  query: string;
  source?: CaseSource;
  signal_type?: CaseSignalType;
  severity?: CaseSeverity;
  affected_pv?: number;
  title?: string;
  description?: string;
  symptom_tags?: string[];
  reasons?: string[];
  experiment_id?: string;
  variant_key?: string;
  ruleset_version?: string;
  round_id?: string;
  snapshot_items?: Array<Record<string, unknown>>;
  user_context_snapshot?: Record<string, unknown>;
  user_context?: Record<string, unknown>;
  personalization_trace?: Array<Record<string, unknown>>;
  metadata?: Record<string, unknown>;
}

export interface IngestBatchInput {
  project_id?: string;
  source?: CaseSource;
  batch_id?: string;
  trace_id?: string;
  items: IngestItemInput[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function optionalString(
  value: unknown,
  field: string,
  maxLength: number,
  issues: string[],
): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") {
    issues.push(`${field} must be a string`);
    return undefined;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed.length > maxLength) {
    issues.push(`${field} exceeds ${maxLength} characters`);
    return undefined;
  }
  return trimmed;
}

function validateStringList(
  value: unknown,
  field: string,
  issues: string[],
): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    issues.push(`${field} must be an array of strings`);
    return undefined;
  }
  if (value.length > INGEST_LIMITS.maxTagCount) {
    issues.push(`${field} exceeds ${INGEST_LIMITS.maxTagCount} items`);
    return undefined;
  }
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim().length === 0) {
      issues.push(`${field} must contain non-empty strings`);
      return undefined;
    }
    const trimmed = entry.trim();
    if (trimmed.length > INGEST_LIMITS.maxTagChars) {
      issues.push(`${field} entries exceed ${INGEST_LIMITS.maxTagChars} characters`);
      return undefined;
    }
    out.push(trimmed);
  }
  return out;
}

export function validateIngestItem(
  raw: unknown,
  batchSource?: CaseSource,
): { item?: IngestItemInput; issues: string[] } {
  const issues: string[] = [];
  if (!isRecord(raw)) return { issues: ["item must be an object"] };

  if (typeof raw.query !== "string" || raw.query.trim().length === 0) {
    issues.push("query is required");
  } else if (raw.query.trim().length > INGEST_LIMITS.maxQueryChars) {
    issues.push(`query exceeds ${INGEST_LIMITS.maxQueryChars} characters`);
  }

  const sourceRaw = raw.source ?? batchSource ?? "manual";
  if (typeof sourceRaw !== "string" || !VALID_SOURCES.has(sourceRaw)) {
    issues.push("source must be one of manual|queryjudge|online_signal|feedback|gateway_zero_result|csv_import");
  }

  const signalRaw = raw.signal_type ?? "low_relevance";
  if (typeof signalRaw !== "string" || !VALID_SIGNAL_TYPES.has(signalRaw)) {
    issues.push("signal_type is invalid");
  }

  const severityRaw = raw.severity ?? "medium";
  if (typeof severityRaw !== "string" || !VALID_SEVERITIES.has(severityRaw)) {
    issues.push("severity must be low|medium|high|critical");
  }

  let affectedPv: number | undefined;
  if (raw.affected_pv !== undefined && raw.affected_pv !== null) {
    if (
      typeof raw.affected_pv !== "number" ||
      !Number.isInteger(raw.affected_pv) ||
      raw.affected_pv < 0 ||
      raw.affected_pv > 1_000_000_000
    ) {
      issues.push("affected_pv must be a non-negative integer");
    } else {
      affectedPv = raw.affected_pv;
    }
  }

  const title = optionalString(raw.title, "title", 1_000, issues);
  const description = optionalString(
    raw.description,
    "description",
    INGEST_LIMITS.maxDescriptionChars,
    issues,
  );
  const experimentId = optionalString(raw.experiment_id, "experiment_id", 200, issues);
  const variantKey = optionalString(raw.variant_key, "variant_key", 200, issues);
  const roundId = optionalString(raw.round_id, "round_id", 200, issues);
  const traceId = optionalString(raw.trace_id, "trace_id", 200, issues);
  const rulesetVersion = optionalString(
    raw.ruleset_version,
    "ruleset_version",
    INGEST_LIMITS.maxRulesetVersionChars,
    issues,
  );
  if (rulesetVersion && !RULESET_VERSION_PATTERN.test(rulesetVersion)) {
    issues.push("ruleset_version must match rp-<slug>-v<seq>");
  }

  const symptomTags = validateStringList(raw.symptom_tags, "symptom_tags", issues);
  const reasons = validateStringList(raw.reasons, "reasons", issues);

  let snapshotItems: Array<Record<string, unknown>> | undefined;
  if (raw.snapshot_items !== undefined && raw.snapshot_items !== null) {
    if (!Array.isArray(raw.snapshot_items)) {
      issues.push("snapshot_items must be an array");
    } else if (raw.snapshot_items.length > 100) {
      issues.push("snapshot_items exceeds 100 items");
    } else if (!raw.snapshot_items.every((entry) => isRecord(entry))) {
      issues.push("snapshot_items must contain objects");
    } else {
      snapshotItems = raw.snapshot_items as Array<Record<string, unknown>>;
    }
  }

  let metadata: Record<string, unknown> | undefined;
  if (raw.metadata !== undefined && raw.metadata !== null) {
    if (!isRecord(raw.metadata)) {
      issues.push("metadata must be an object");
    } else {
      metadata = raw.metadata;
    }
  }

  if (raw.user_context_snapshot !== undefined && raw.user_context_snapshot !== null && !isRecord(raw.user_context_snapshot)) {
    issues.push("user_context_snapshot must be an object");
  }
  if (raw.user_context !== undefined && raw.user_context !== null && !isRecord(raw.user_context)) {
    issues.push("user_context must be an object");
  }
  if (raw.personalization_trace !== undefined && raw.personalization_trace !== null) {
    if (!Array.isArray(raw.personalization_trace) || !raw.personalization_trace.every((e) => isRecord(e))) {
      issues.push("personalization_trace must be an array of objects");
    }
  }
  if (issues.length > 0) return { issues };

  const item: IngestItemInput = {
    query: (raw.query as string).trim(),
    source: sourceRaw as CaseSource,
    signal_type: signalRaw as CaseSignalType,
    severity: severityRaw as CaseSeverity,
  };
  if (affectedPv !== undefined) item.affected_pv = affectedPv;
  if (title !== undefined) item.title = title;
  if (description !== undefined) item.description = description;
  if (symptomTags !== undefined) item.symptom_tags = symptomTags;
  if (reasons !== undefined) item.reasons = reasons;
  if (experimentId !== undefined) item.experiment_id = experimentId;
  if (variantKey !== undefined) item.variant_key = variantKey;
  if (rulesetVersion !== undefined) item.ruleset_version = rulesetVersion;
  if (roundId !== undefined) item.round_id = roundId;
  if (traceId !== undefined) {
    metadata = { ...(metadata ?? {}), trace_id: traceId };
  }
  if (snapshotItems !== undefined) item.snapshot_items = snapshotItems;
  if (isRecord(raw.user_context_snapshot)) item.user_context_snapshot = raw.user_context_snapshot;
  if (isRecord(raw.user_context)) item.user_context = raw.user_context;
  if (Array.isArray(raw.personalization_trace)) item.personalization_trace = raw.personalization_trace as Array<Record<string, unknown>>;
  if (metadata !== undefined) item.metadata = metadata;
  return { item, issues: [] };
}

export function validateIngestBatch(raw: unknown): IngestBatchInput {
  if (!isRecord(raw)) {
    throw new CasesError(422, "invalid_params", "Request body must be an object", [
      "body must be an object",
    ]);
  }
  const issues: string[] = [];

  let source: CaseSource | undefined;
  if (raw.source !== undefined && raw.source !== null) {
    if (typeof raw.source !== "string" || !VALID_SOURCES.has(raw.source)) {
      issues.push("source must be one of manual|queryjudge|online_signal|feedback|gateway_zero_result|csv_import");
    } else {
      source = raw.source as CaseSource;
    }
  }

  const projectId = optionalString(raw.project_id, "project_id", 200, issues);
  const batchId = optionalString(raw.batch_id, "batch_id", 200, issues);
  const traceId = optionalString(raw.trace_id, "trace_id", 200, issues);

  if (!Array.isArray(raw.items)) {
    issues.push("items must be an array");
  } else if (raw.items.length === 0) {
    issues.push("items must not be empty");
  } else if (raw.items.length > INGEST_LIMITS.maxItems) {
    throw new CasesError(413, "batch_too_large", "Batch exceeds 200 items", [
      `items exceeds ${INGEST_LIMITS.maxItems}`,
    ]);
  }

  const items: IngestItemInput[] = [];
  if (Array.isArray(raw.items)) {
    raw.items.forEach((entry, index) => {
      const validated = validateIngestItem(entry, source);
      if (validated.item) {
        items.push(validated.item);
      } else {
        for (const issue of validated.issues) {
          issues.push(`items[${index}]: ${issue}`);
        }
      }
    });
  }

  if (issues.length > 0) {
    throw new CasesError(422, "invalid_params", "Invalid ingest request", issues);
  }

  return {
    ...(projectId === undefined ? {} : { project_id: projectId }),
    ...(source === undefined ? {} : { source }),
    ...(batchId === undefined ? {} : { batch_id: batchId }),
    ...(traceId === undefined ? {} : { trace_id: traceId }),
    items,
  };
}

export interface ImportIssue {
  line: number;
  field?: string;
  message: string;
}

export interface ImportInput {
  format: "csv" | "jsonl";
  content: string;
  dry_run?: boolean;
  skip_invalid?: boolean;
  import_batch_id?: string;
}

export function parseImportInput(raw: unknown): ImportInput {
  if (!isRecord(raw)) {
    throw new CasesError(422, "invalid_params", "Request body must be an object");
  }
  const issues: string[] = [];
  const format = raw.format;
  if (format !== "csv" && format !== "jsonl") {
    issues.push("format must be csv or jsonl");
  }
  if (typeof raw.content !== "string" || raw.content.length === 0) {
    issues.push("content is required");
  } else if (new TextEncoder().encode(raw.content).length > IMPORT_LIMITS.maxBytes) {
    throw new CasesError(413, "batch_too_large", "Import exceeds 5 MiB");
  }
  if (raw.dry_run !== undefined && typeof raw.dry_run !== "boolean") {
    issues.push("dry_run must be a boolean");
  }
  if (raw.skip_invalid !== undefined && typeof raw.skip_invalid !== "boolean") {
    issues.push("skip_invalid must be a boolean");
  }
  const importBatchId = optionalString(raw.import_batch_id, "import_batch_id", 200, issues);
  if (issues.length > 0) {
    throw new CasesError(422, "invalid_params", "Invalid import request", issues);
  }
  return {
    format: format as "csv" | "jsonl",
    content: raw.content as string,
    dry_run: (raw.dry_run as boolean | undefined) ?? false,
    skip_invalid: (raw.skip_invalid as boolean | undefined) ?? false,
    ...(importBatchId === undefined ? {} : { import_batch_id: importBatchId }),
  };
}

export const IMPORT_LIMITS = { maxBytes: 5 * 1024 * 1024, maxRows: 5_000 } as const;

function parseListCell(
  value: string | undefined,
  line: number,
  field: string,
  issues: ImportIssue[],
): string[] | undefined {
  const trimmed = value?.trim() ?? "";
  if (trimmed === "") return undefined;
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string")) {
        return parsed as string[];
      }
    } catch {
      // fall through to issue
    }
    issues.push({
      line,
      field,
      message: `${field} must be a JSON string array or a |-separated list`,
    });
    return undefined;
  }
  return trimmed
    .split("|")
    .map((item) => item.trim())
    .filter((item) => item !== "");
}

function isBlankCsvRow(row: { values: string[] }): boolean {
  return row.values.length === 1 && (row.values[0] ?? "").trim() === "";
}

export interface ParsedImportRows {
  items: IngestItemInput[];
  issues: ImportIssue[];
  total: number;
  invalid: number;
}

export function parseImportContent(input: ImportInput): ParsedImportRows {
  if (input.format === "csv") return parseCsvImport(input.content);
  return parseJsonlImport(input.content);
}

function parseCsvImport(content: string): ParsedImportRows {
  const rows = parseCsv(content).filter((row) => !isBlankCsvRow(row));
  const [headerRow, ...dataRows] = rows;
  if (!headerRow) {
    throw new CasesError(422, "invalid_params", "CSV header is required", [
      { line: 1, message: "CSV header is required" },
    ]);
  }
  const header = headerRow.values.map((value) => value.trim().toLowerCase());
  if (!header.includes("query")) {
    throw new CasesError(422, "invalid_params", "CSV header must include query", [
      { line: 1, field: "query", message: "CSV header must include query" },
    ]);
  }
  if (dataRows.length > IMPORT_LIMITS.maxRows) {
    throw new CasesError(413, "batch_too_large", "Import exceeds 5000 rows");
  }

  const items: IngestItemInput[] = [];
  const issues: ImportIssue[] = [];
  let invalid = 0;
  const optionalFields = [
    "signal_type",
    "severity",
    "title",
    "description",
    "experiment_id",
    "variant_key",
    "ruleset_version",
    "round_id",
  ] as const;

  for (const row of dataRows) {
    const rowIssues: ImportIssue[] = [];
    const cell = (name: string): string | undefined => {
      const column = header.indexOf(name);
      return column === -1 ? undefined : row.values[column];
    };
    const candidate: Record<string, unknown> = {
      query: cell("query") ?? "",
      source: "csv_import",
    };
    for (const field of optionalFields) {
      const value = cell(field)?.trim();
      if (value !== undefined && value !== "") candidate[field] = value;
    }
    const affectedPv = cell("affected_pv")?.trim();
    if (affectedPv !== undefined && affectedPv !== "") {
      const parsed = Number(affectedPv);
      if (!Number.isInteger(parsed) || parsed < 0) {
        rowIssues.push({
          line: row.line,
          field: "affected_pv",
          message: "affected_pv must be a non-negative integer",
        });
      } else {
        candidate.affected_pv = parsed;
      }
    }
    const symptomTags = parseListCell(cell("symptom_tags"), row.line, "symptom_tags", rowIssues);
    if (symptomTags !== undefined) candidate.symptom_tags = symptomTags;
    const reasons = parseListCell(cell("reasons"), row.line, "reasons", rowIssues);
    if (reasons !== undefined) candidate.reasons = reasons;

    const validated = validateIngestItem(candidate, "csv_import");
    if (validated.issues.length > 0) {
      for (const message of validated.issues) {
        rowIssues.push({ line: row.line, message });
      }
    }
    if (rowIssues.length > 0 || !validated.item) {
      invalid += 1;
      issues.push(...rowIssues);
    } else {
      items.push(validated.item);
    }
  }
  return { items, issues, total: dataRows.length, invalid };
}

function parseJsonlImport(content: string): ParsedImportRows {
  const lines = content.replace(/^\uFEFF/u, "").split("\n");
  if (lines.length > IMPORT_LIMITS.maxRows) {
    throw new CasesError(413, "batch_too_large", "Import exceeds 5000 rows");
  }
  const items: IngestItemInput[] = [];
  const issues: ImportIssue[] = [];
  let invalid = 0;
  let total = 0;

  for (const [index, rawLine] of lines.entries()) {
    const line = index + 1;
    if (rawLine.trim() === "") continue;
    total += 1;
    let value: unknown;
    try {
      value = JSON.parse(rawLine);
    } catch {
      invalid += 1;
      issues.push({ line, message: "line is not valid JSON" });
      continue;
    }
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      invalid += 1;
      issues.push({ line, message: "JSONL line must be an object" });
      continue;
    }
    const record = value as Record<string, unknown>;
    const validated = validateIngestItem(
      { ...record, source: "csv_import" },
      "csv_import",
    );
    if (validated.issues.length > 0 || !validated.item) {
      invalid += 1;
      for (const message of validated.issues) {
        issues.push({ line, message });
      }
      continue;
    }
    if (record.source === undefined) validated.item.source = "csv_import";
    items.push(validated.item);
  }
  return { items, issues, total, invalid };
}
