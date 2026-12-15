import type {
  CompiledGlobalBlocklistEnvelope,
  CompiledRulesetEnvelope,
} from "@verqua/shared";
import { RulesError } from "./errors.js";
import {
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
  selector: { ruleset_id?: string; ruleset_slug?: string } = {},
): Promise<DeliveryRulesetResponse> {
  let ruleset: RuleSetRow | undefined;
  if (selector.ruleset_id) {
    ruleset = await runtime.db.get<RuleSetRow>(
      "SELECT * FROM rule_sets WHERE tenant_id = ? AND id = ?",
      [tenantId, selector.ruleset_id],
    );
  } else if (selector.ruleset_slug) {
    ruleset = await runtime.db.get<RuleSetRow>(
      "SELECT * FROM rule_sets WHERE tenant_id = ? AND slug = ?",
      [tenantId, selector.ruleset_slug],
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
  const row = await runtime.db.get<RuleReleaseRow>(
    `SELECT * FROM rule_releases
     WHERE tenant_id = ? AND status = 'active'
     ORDER BY seq DESC, created_at DESC LIMIT 1`,
    [tenantId],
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
) {
  const effective =
    statuses && statuses.length > 0
      ? statuses
      : ["published_experiment", "active"];
  const rows = await runtime.db.all<RuleReleaseRow>(
    `SELECT * FROM rule_releases
     WHERE tenant_id = ? AND status IN (${effective.map(() => "?").join(", ")})
     ORDER BY created_at DESC, seq DESC`,
    [tenantId, ...effective],
  );
  return rows.map((row) => ({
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
): Promise<{ envelope: CompiledGlobalBlocklistEnvelope; etag: string }> {
  const envelope = await getActiveBlocklistEnvelope(runtime, tenantId);
  const etag = `"${envelope.blocklist_version}"`;
  return { envelope, etag };
}

export function parseReleasePayload(row: RuleReleaseRow): unknown {
  return safeJson<unknown>(row.compiled_payload_json, null);
}
