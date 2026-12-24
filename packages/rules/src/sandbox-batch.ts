import { RulesError } from "./errors.js";
import { rulesNow } from "./model.js";
import { buildSandboxPreviewInput, resolveSandboxPreviewContext } from "./sandbox-context.js";
import {
  buildSandboxQueryDiff,
  summarizeSandboxQueries,
  type SandboxBatchSummary,
  type SandboxQueryDiff,
} from "./sandbox-diff.js";
import type { AppliedRulesetInfo, SandboxPreviewResult } from "./sandbox.js";
import type { RulesService } from "./service.js";
import type { ConflictSummary } from "./rules/conflicts.js";

export interface SandboxBatchSourceInput {
  tenantId: string;
  limit: number;
}

export interface SandboxBatchSourceResult {
  projectId: string;
  queries: Array<{ query: string }>;
  title?: string;
  name?: string;
  slug?: string;
  version?: number;
}

export interface SandboxBatchResolver {
  resolveCluster(
    input: SandboxBatchSourceInput & { clusterId: string },
  ): Promise<SandboxBatchSourceResult | null>;
  resolveQuerySet(
    input: SandboxBatchSourceInput & { querySetId: string },
  ): Promise<SandboxBatchSourceResult | null>;
}

export interface SandboxBatchPreviewResponse {
  source: {
    type: "cluster" | "query_set";
    id: string;
    project_id: string;
    title?: string;
    name?: string;
    slug?: string;
    version?: number;
    query_count: number;
    requested_limit: number;
  };
  pipeline: { pipeline_id: string; pipeline_version: string };
  applied_rulesets: AppliedRulesetInfo[];
  conflicts: ConflictSummary;
  summary: SandboxBatchSummary;
  queries: SandboxQueryDiff[];
  generated_at: string;
  connector?: { id: string; name: string; type: string };
}

function trimmedString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

export async function runSandboxBatchPreview(
  service: RulesService,
  tenantId: string,
  body: Record<string, unknown>,
  resolver: SandboxBatchResolver | undefined,
): Promise<SandboxBatchPreviewResponse> {
  const clusterId = trimmedString(body.cluster_id);
  const querySetId = trimmedString(body.query_set_id);
  if (Boolean(clusterId) === Boolean(querySetId)) {
    throw new RulesError(
      422,
      "invalid_params",
      "Exactly one of cluster_id or query_set_id is required",
    );
  }
  const rawLimit = body.limit === undefined ? 10 : Number(body.limit);
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 25) {
    throw new RulesError(422, "invalid_params", "limit must be an integer between 1 and 25");
  }
  const limit = rawLimit;
  if (!resolver) {
    throw new RulesError(503, "sandbox_batch_unavailable", "Sandbox batch resolver is not configured");
  }

  const explicitProjectId = trimmedString(body.project_id);
  const resolved = clusterId
    ? await resolver.resolveCluster({ tenantId, clusterId, limit })
    : await resolver.resolveQuerySet({ tenantId, querySetId: querySetId!, limit });
  if (!resolved) {
    throw new RulesError(404, "sandbox_source_not_found", "Sandbox source not found");
  }
  if (explicitProjectId && explicitProjectId !== resolved.projectId) {
    throw new RulesError(
      400,
      "cross_project_operation_forbidden",
      "Sandbox source belongs to a different project",
    );
  }

  const queries = resolved.queries
    .map((entry) => (typeof entry?.query === "string" ? entry.query.trim() : ""))
    .filter((query) => query.length > 0)
    .slice(0, limit);
  if (queries.length === 0) {
    throw new RulesError(422, "queries_empty", "Sandbox source has no queries");
  }

  const context = await resolveSandboxPreviewContext(service, tenantId, {
    ...body,
    project_id: explicitProjectId ?? resolved.projectId,
  });

  const diffs: SandboxQueryDiff[] = [];
  let firstPreview: SandboxPreviewResult | null = null;
  let connector: SandboxPreviewResult["connector"];
  for (let index = 0; index < queries.length; index += 1) {
    const query = queries[index]!;
    const preview = await service.preview(buildSandboxPreviewInput(context, tenantId, query));
    if (!firstPreview) firstPreview = preview;
    if (!connector && preview.connector) connector = preview.connector;
    diffs.push(
      buildSandboxQueryDiff({
        index,
        query,
        beforeItems: preview.before_items,
        result: preview.result,
        appliedRules: preview.applied_rules,
        conflicts: preview.conflicts,
      }),
    );
  }

  const summary = summarizeSandboxQueries(diffs);
  const first = firstPreview!;
  const source: SandboxBatchPreviewResponse["source"] = {
    type: clusterId ? "cluster" : "query_set",
    id: clusterId ?? querySetId!,
    project_id: resolved.projectId,
    query_count: queries.length,
    requested_limit: limit,
    ...(resolved.title !== undefined ? { title: resolved.title } : {}),
    ...(resolved.name !== undefined ? { name: resolved.name } : {}),
    ...(resolved.slug !== undefined ? { slug: resolved.slug } : {}),
    ...(resolved.version !== undefined ? { version: resolved.version } : {}),
  };

  return {
    source,
    pipeline: {
      pipeline_id: first.result.pipeline_id,
      pipeline_version: first.result.pipeline_version,
    },
    applied_rulesets: first.applied_rulesets,
    conflicts: first.conflicts,
    summary,
    queries: diffs,
    generated_at: rulesNow(service.runtime).toISOString(),
    ...(connector ? { connector } : {}),
  };
}
