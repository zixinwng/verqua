import type {
  CompiledGlobalBlocklistEnvelope,
  CompiledRulesetEnvelope,
} from "@verqua/shared";
import { RulesError } from "./errors.js";
import {
  resolveRulesProject,
  safeJson,
  type RuleReleaseRow,
  type RuleSetRow,
  type RulesRuntime,
} from "./model.js";
import { parseCompiledEnvelope } from "./releases.js";
import { getActiveBlocklistEnvelope } from "./rulesets.js";

const DELIVERY_VISIBLE_STATUSES = new Set([
  "published_experiment",
  "active",
  "rolled_back",
]);

export interface DeliveryRulesetResponse {
  release: RuleReleaseRow;
  envelope: CompiledRulesetEnvelope;
  etag: string;
}

export function etagForVersion(version: string): string {
  return `"${version.replace(/"/gu, "")}"`;
}

export async function getDeliveryRulesetByVersion(
  runtime: RulesRuntime,
  tenantId: string,
  version: string,
): Promise<DeliveryRulesetResponse> {
  const row = await runtime.db.get<RuleReleaseRow>(
    "SELECT * FROM rule_releases WHERE tenant_id = ? AND ruleset_version = ?",
    [tenantId, version],
  );
  if (!row) throw new RulesError(404, "release_not_found", "Ruleset release not found");
  if (!DELIVERY_VISIBLE_STATUSES.has(row.status)) {
    throw new RulesError(404, "release_not_published", "Ruleset release is not published");
  }
  const envelope = parseCompiledEnvelope(row);
  if (!envelope) throw new RulesError(500, "corrupt_release", "Compiled ruleset payload is invalid");
  return { release: row, envelope, etag: etagForVersion(row.ruleset_version) };
}

export async function getActiveDeliveryRuleset(
  runtime: RulesRuntime,
  tenantId: string,
  selector: { project_id?: string; ruleset_id?: string; ruleset_slug?: string } = {},
): Promise<DeliveryRulesetResponse> {
  let ruleset: RuleSetRow | undefined;
  if (selector.ruleset_id) {
    ruleset = await runtime.db.get<RuleSetRow>(
      "SELECT * FROM rule_sets WHERE tenant_id = ? AND id = ?",
      [tenantId, selector.ruleset_id],
    );
  } else if (selector.ruleset_slug) {
    const project = await resolveRulesProject(runtime.db, tenantId, selector.project_id);
    ruleset = await runtime.db.get<RuleSetRow>(
      "SELECT * FROM rule_sets WHERE tenant_id = ? AND project_id = ? AND slug = ?",
      [tenantId, project.id, selector.ruleset_slug],
    );
  }
  if (ruleset) {
    if (!ruleset.active_ruleset_version) {
      throw new RulesError(404, "active_ruleset_not_found", "No active ruleset version");
    }
    return getDeliveryRulesetByVersion(runtime, tenantId, ruleset.active_ruleset_version);
  }
  if (selector.ruleset_id || selector.ruleset_slug) {
    throw new RulesError(404, "ruleset_not_found", "Ruleset not found");
  }
  const projectFilter = selector.project_id
    ? (await resolveRulesProject(runtime.db, tenantId, selector.project_id)).id
    : null;
  const mainRuleset = await runtime.db.get<RuleSetRow>(
    projectFilter
      ? `SELECT * FROM rule_sets
         WHERE tenant_id = ? AND project_id = ? AND kind = 'main' AND active_ruleset_version IS NOT NULL
         ORDER BY created_at ASC LIMIT 1`
      : `SELECT * FROM rule_sets
         WHERE tenant_id = ? AND kind = 'main' AND active_ruleset_version IS NOT NULL
         ORDER BY created_at ASC LIMIT 1`,
    projectFilter ? [tenantId, projectFilter] : [tenantId],
  );
  if (mainRuleset?.active_ruleset_version) {
    return getDeliveryRulesetByVersion(runtime, tenantId, mainRuleset.active_ruleset_version);
  }
  const row = await runtime.db.get<RuleReleaseRow>(
    projectFilter
      ? `SELECT * FROM rule_releases
         WHERE tenant_id = ? AND project_id = ? AND status = 'active'
         ORDER BY seq DESC, created_at DESC LIMIT 1`
      : `SELECT * FROM rule_releases
         WHERE tenant_id = ? AND status = 'active'
         ORDER BY seq DESC, created_at DESC LIMIT 1`,
    projectFilter ? [tenantId, projectFilter] : [tenantId],
  );
  if (!row) throw new RulesError(404, "active_ruleset_not_found", "No active ruleset version");
  const envelope = parseCompiledEnvelope(row);
  if (!envelope) throw new RulesError(500, "corrupt_release", "Compiled ruleset payload is invalid");
  return { release: row, envelope, etag: etagForVersion(row.ruleset_version) };
}

export async function listDeliveryRulesets(
  runtime: RulesRuntime,
  tenantId: string,
  statuses?: string[],
  projectId?: string,
) {
  const effective =
    statuses && statuses.length > 0
      ? statuses
      : ["published_experiment", "active"];
  const clauses = [
    "tenant_id = ?",
    `status IN (${effective.map(() => "?").join(", ")})`,
  ];
  const params: unknown[] = [tenantId, ...effective];
  if (projectId) {
    clauses.push("project_id = ?");
    params.push(projectId);
  }
  const rows = await runtime.db.all<RuleReleaseRow>(
    `SELECT * FROM rule_releases
     WHERE ${clauses.join(" AND ")}
     ORDER BY created_at DESC, seq DESC`,
    params,
  );
  return rows.map((row) => ({
    project_id: row.project_id,
    ruleset_id: row.ruleset_id,
    ruleset_slug: row.ruleset_slug,
    ruleset_version: row.ruleset_version,
    status: row.status,
    created_at: row.created_at,
  }));
}

export async function getActiveBlocklistDelivery(
  runtime: RulesRuntime,
  tenantId: string,
  projectId?: string | null,
): Promise<{ envelope: CompiledGlobalBlocklistEnvelope; etag: string }> {
  const envelope = await getActiveBlocklistEnvelope(runtime, tenantId, projectId);
  const etag = `"${envelope.blocklist_version}"`;
  return { envelope, etag };
}

export function parseReleasePayload(row: RuleReleaseRow): unknown {
  return safeJson<unknown>(row.compiled_payload_json, null);
}
