import {
  resolveCasesProjectId,
  type CasesActor,
  type CasesRuntime,
  type IngestBatchResult,
} from "./model.js";
import { CasesError } from "./errors.js";
import { ingestBadcases } from "./ingest.js";
import { organizeCases, type OrganizeClustersResult } from "./organize.js";
import type { CaseSeverity, CaseSignalType } from "./db/schema.shared.js";

const VALID_SIGNAL_TYPES = new Set<CaseSignalType>([
  "zero_result",
  "low_relevance",
  "low_ctr",
  "feedback",
  "other",
]);
const VALID_SEVERITIES = new Set<CaseSeverity>(["low", "medium", "high", "critical"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    : [];
}

export interface EvalImportResult {
  ingest: IngestBatchResult;
  organization: OrganizeClustersResult;
}

function mapEvalCandidate(
  raw: unknown,
  roundId: string,
  index: number,
  gateRunId?: string,
): Record<string, unknown> {
  if (!isRecord(raw)) {
    throw new CasesError(422, "invalid_params", `queries[${index}] must be an object`);
  }
  if (typeof raw.query !== "string" || !raw.query.trim()) {
    throw new CasesError(422, "invalid_params", `queries[${index}].query is required`);
  }
  const query = raw.query.trim();
  const zeroResult = raw.zero_result === true;
  const signalCandidate =
    typeof raw.signal_type === "string" && VALID_SIGNAL_TYPES.has(raw.signal_type as CaseSignalType)
      ? (raw.signal_type as CaseSignalType)
      : zeroResult
        ? "zero_result"
        : "low_relevance";
  const severityCandidate =
    typeof raw.severity === "string" && VALID_SEVERITIES.has(raw.severity as CaseSeverity)
      ? (raw.severity as CaseSeverity)
      : zeroResult
        ? "high"
        : "medium";
  const dailyPv =
    typeof raw.daily_pv === "number" && Number.isFinite(raw.daily_pv) && raw.daily_pv >= 0
      ? Math.floor(raw.daily_pv)
      : typeof raw.affected_pv === "number" &&
          Number.isFinite(raw.affected_pv) &&
          raw.affected_pv >= 0
        ? Math.floor(raw.affected_pv)
        : 0;
  const tags = stringList(raw.symptom_tags);
  const reasons = stringList(raw.reasons);
  if (tags.length === 0 && zeroResult) tags.push("zero_result");
  if (reasons.length === 0 && typeof raw.avg_score === "number" && Number.isFinite(raw.avg_score)) {
    reasons.push(`评测均分 ${raw.avg_score.toFixed(2)}`);
  }
  const snapshot = Array.isArray(raw.top_k_items)
    ? raw.top_k_items.filter((entry): entry is Record<string, unknown> => isRecord(entry))
    : Array.isArray(raw.snapshot_items)
      ? raw.snapshot_items.filter((entry): entry is Record<string, unknown> => isRecord(entry))
      : undefined;
  const metadata: Record<string, unknown> = {
    eval_import: true,
    round_id: roundId,
    ...(gateRunId ? { gate_run_id: gateRunId } : {}),
    ...(typeof raw.avg_score === "number" && Number.isFinite(raw.avg_score)
      ? { avg_score: raw.avg_score }
      : {}),
    ...(zeroResult ? { zero_result: true } : {}),
    ...(typeof raw.query_hash === "string" ? { eval_query_hash: raw.query_hash } : {}),
  };
  const item: Record<string, unknown> = {
    query,
    source: "queryjudge",
    signal_type: signalCandidate,
    severity: severityCandidate,
    affected_pv: dailyPv,
    round_id: roundId,
    metadata,
    ...(typeof raw.title === "string" && raw.title.trim() ? { title: raw.title.trim() } : {}),
    ...(typeof raw.description === "string" && raw.description.trim()
      ? { description: raw.description.trim() }
      : {}),
    ...(tags.length > 0 ? { symptom_tags: tags } : {}),
    ...(reasons.length > 0 ? { reasons } : {}),
    ...(snapshot !== undefined ? { snapshot_items: snapshot } : {}),
  };
  return item;
}

export async function importCasesFromEval(
  runtime: CasesRuntime,
  tenantId: string,
  rawInput: unknown,
  actor: CasesActor = { type: "system", id: "eval_import" },
): Promise<EvalImportResult> {
  if (!isRecord(rawInput)) {
    throw new CasesError(422, "invalid_params", "Import body must be an object");
  }
  const roundId = typeof rawInput.round_id === "string" ? rawInput.round_id.trim() : "";
  if (!roundId) {
    throw new CasesError(422, "invalid_params", "round_id is required");
  }
  const rawQueries = Array.isArray(rawInput.queries)
    ? rawInput.queries
    : Array.isArray(rawInput.items)
      ? rawInput.items
      : null;
  if (!rawQueries || rawQueries.length === 0) {
    throw new CasesError(422, "invalid_params", "queries must contain at least one query");
  }
  if (rawQueries.length > 500) {
    throw new CasesError(422, "invalid_params", "queries exceeds 500 items");
  }
  const projectKey =
    typeof rawInput.project_id === "string" && rawInput.project_id.trim()
      ? rawInput.project_id.trim()
      : undefined;
  const projectId = await resolveCasesProjectId(runtime.db, tenantId, projectKey);
  const gateRunId =
    typeof rawInput.gate_run_id === "string" && rawInput.gate_run_id.trim() !== ""
      ? rawInput.gate_run_id.trim()
      : undefined;
  const items = rawQueries.map((entry, index) =>
    mapEvalCandidate(entry, roundId, index, gateRunId),
  );
  const batchId = `eval_round_${roundId}`;
  const ingest = await ingestBadcases(
    runtime,
    tenantId,
    {
      project_id: projectId,
      source: "queryjudge",
      batch_id: batchId,
      items,
    },
    actor,
  );
  const organization = await organizeCases(runtime, tenantId, {
    projectId,
    batchId,
    ...(rawInput.organize === false ? { useAi: false } : {}),
  });
  return { ingest, organization };
}
