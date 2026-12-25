import { randomId, type PlatformDatabase } from "@verqua/platform";
import type { CompiledGlobalBlocklistEnvelope } from "@verqua/shared";
import { RulesError } from "./errors.js";
import {
  isRecord,
  resolveRulesProject,
  rulesNowIso,
  safeJson,
  serializeRuleItem,
  serializeRuleSet,
  type RuleBlocklistEntryRow,
  type RuleItemRow,
  type RuleReleaseRow,
  type RuleSetRow,
  type RulesRuntime,
} from "./model.js";
import {
  compileBlocklistEnvelope,
  emptyBlocklistEnvelope,
  type BlocklistEntrySnapshot,
} from "./rules/blocklist.js";
import { parseRuleInput } from "./rules/schemas.js";
import {
  BLOCKLIST_DIMENSIONS,
  RULESET_KINDS,
  type BlocklistDimension,
  type RulesetKind,
} from "./db/schema.shared.js";

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;

export async function getMainRulesetRow(
  runtime: RulesRuntime,
  tenantId: string,
  projectId: string,
): Promise<RuleSetRow | null> {
  const row = await runtime.db.get<RuleSetRow>(
    `SELECT * FROM rule_sets
     WHERE tenant_id = ? AND project_id = ? AND kind = 'main'
     ORDER BY created_at ASC LIMIT 1`,
    [tenantId, projectId],
  );
  return row ?? null;
}

export function assertRulesetWritable(ruleset: RuleSetRow): void {
  const lifecycle = ruleset.lifecycle_status ?? "active";
  if (lifecycle === "absorbed" || lifecycle === "archived") {
    throw new RulesError(
      409,
      "ruleset_readonly",
      `Ruleset is ${lifecycle} and read-only`,
      { lifecycle_status: lifecycle },
    );
  }
}

export async function createRuleset(
  runtime: RulesRuntime,
  tenantId: string,
  input: {
    project_id?: string;
    slug?: string;
    name?: string;
    kind?: RulesetKind;
    base_main_version?: string | null;
    is_ephemeral?: boolean;
    expires_at?: string | null;
  } = {},
): Promise<ReturnType<typeof serializeRuleSet>> {
  const project = await resolveRulesProject(runtime.db, tenantId, input.project_id);
  const slug = (input.slug ?? "main").trim().toLowerCase();
  if (!SLUG_PATTERN.test(slug)) {
    throw new RulesError(422, "invalid_params", "slug must match [a-z0-9][a-z0-9-]*");
  }
  const name = (input.name ?? slug).trim() || slug;
  const existing = await runtime.db.get<RuleSetRow>(
    "SELECT * FROM rule_sets WHERE tenant_id = ? AND project_id = ? AND slug = ?",
    [tenantId, project.id, slug],
  );
  if (existing) throw new RulesError(409, "ruleset_exists", "Ruleset slug already exists");

  const existingMain = await getMainRulesetRow(runtime, tenantId, project.id);
  let kind: RulesetKind;
  if (input.kind !== undefined) {
    if (!RULESET_KINDS.includes(input.kind)) {
      throw new RulesError(422, "invalid_params", "kind must be main or overlay");
    }
    kind = input.kind;
  } else {
    kind = slug === "main" && !existingMain ? "main" : "overlay";
  }

  if (kind === "main" && existingMain) {
    throw new RulesError(
      409,
      "main_ruleset_exists",
      "Each project can only have one main ruleset",
      { existing_main_ruleset_id: existingMain.id },
    );
  }

  const isEphemeral = kind === "overlay" ? Boolean(input.is_ephemeral) : false;
  const expiresAt =
    kind === "overlay" && typeof input.expires_at === "string" && input.expires_at.trim() !== ""
      ? input.expires_at.trim()
      : null;
  if (expiresAt && Number.isNaN(Date.parse(expiresAt))) {
    throw new RulesError(422, "invalid_params", "expires_at must be ISO-8601");
  }
  const baseMainVersion =
    kind === "overlay"
      ? typeof input.base_main_version === "string" && input.base_main_version.trim() !== ""
        ? input.base_main_version.trim()
        : existingMain?.active_ruleset_version ?? null
      : null;

  const now = rulesNowIso(runtime);
  const id = randomId("rs");
  await runtime.db.run(
    `INSERT INTO rule_sets (
       id, tenant_id, project_id, slug, name, kind, lifecycle_status,
       base_main_version, absorbed_into_version, absorbed_batch_id, absorbed_at,
       is_ephemeral, expires_at, active_ruleset_version, next_seq, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, NULL, NULL, NULL, ?, ?, NULL, 1, ?, ?)`,
    [
      id,
      tenantId,
      project.id,
      slug,
      name,
      kind,
      baseMainVersion,
      isEphemeral,
      expiresAt,
      now,
      now,
    ],
  );
  const row = await getRulesetRow(runtime, tenantId, id);
  return serializeRuleSet(row);
}

export async function archiveRuleset(
  runtime: RulesRuntime,
  tenantId: string,
  rulesetId: string,
): Promise<ReturnType<typeof serializeRuleSet>> {
  const row = await getRulesetRow(runtime, tenantId, rulesetId);
  if ((row.kind ?? "overlay") === "main") {
    throw new RulesError(
      409,
      "main_ruleset_immutable_lifecycle",
      "The main ruleset cannot be archived or absorbed",
    );
  }
  if ((row.lifecycle_status ?? "active") === "absorbed") {
    throw new RulesError(
      409,
      "ruleset_already_absorbed",
      "Ruleset has already been absorbed into main",
    );
  }
  if ((row.lifecycle_status ?? "active") === "archived") {
    return serializeRuleSet(row);
  }
  const now = rulesNowIso(runtime);
  await runtime.db.run(
    "UPDATE rule_sets SET lifecycle_status = 'archived', updated_at = ? WHERE id = ? AND tenant_id = ?",
    [now, rulesetId, tenantId],
  );
  const updated = await getRulesetRow(runtime, tenantId, rulesetId);
  return serializeRuleSet(updated);
}

export async function getRulesetRow(
  runtime: RulesRuntime,
  tenantId: string,
  rulesetId: string,
): Promise<RuleSetRow> {
  const row = await runtime.db.get<RuleSetRow>(
    "SELECT * FROM rule_sets WHERE id = ? AND tenant_id = ?",
    [rulesetId, tenantId],
  );
  if (!row) throw new RulesError(404, "ruleset_not_found", "Ruleset not found");
  return row;
}

export async function listRulesets(
  runtime: RulesRuntime,
  tenantId: string,
  filters: {
    project_id?: string;
    kind?: RulesetKind;
    lifecycle_status?: string;
  } = {},
) {
  const clauses = ["tenant_id = ?"];
  const params: unknown[] = [tenantId];
  if (filters.project_id) {
    clauses.push("project_id = ?");
    params.push(filters.project_id);
  }
  if (filters.kind) {
    clauses.push("kind = ?");
    params.push(filters.kind);
  }
  if (filters.lifecycle_status) {
    clauses.push("lifecycle_status = ?");
    params.push(filters.lifecycle_status);
  }
  const rows = await runtime.db.all<RuleSetRow>(
    `SELECT * FROM rule_sets WHERE ${clauses.join(" AND ")}
     ORDER BY CASE WHEN kind = 'main' THEN 0 ELSE 1 END ASC, created_at ASC, id ASC`,
    params,
  );
  const out = [];
  for (const row of rows) {
    const count = await runtime.db.get<{ total: number | string }>(
      "SELECT COUNT(*) AS total FROM rule_items WHERE tenant_id = ? AND ruleset_id = ?",
      [tenantId, row.id],
    );
    out.push(serializeRuleSet(row, { rule_count: Number(count?.total ?? 0) }));
  }
  return out;
}

export async function getRulesetDetail(
  runtime: RulesRuntime,
  tenantId: string,
  rulesetId: string,
) {
  const row = await getRulesetRow(runtime, tenantId, rulesetId);
  const count = await runtime.db.get<{ total: number | string }>(
    "SELECT COUNT(*) AS total FROM rule_items WHERE tenant_id = ? AND ruleset_id = ?",
    [tenantId, row.id],
  );
  return serializeRuleSet(row, { rule_count: Number(count?.total ?? 0) });
}

async function resolveTargetMainRuleForOverlay(
  runtime: RulesRuntime,
  tenantId: string,
  projectId: string,
  targetMainRuleId: string,
): Promise<{
  id: string;
  type: RuleItemRow["type"];
  match_mode: RuleItemRow["match_mode"];
  match_pattern: string;
  priority: number;
  payload: unknown;
}> {
  const main = await getMainRulesetRow(runtime, tenantId, projectId);
  if (!main) {
    throw new RulesError(404, "main_ruleset_not_found", "Project has no main ruleset");
  }
  const liveItem = await runtime.db.get<RuleItemRow>(
    "SELECT * FROM rule_items WHERE tenant_id = ? AND ruleset_id = ? AND id = ?",
    [tenantId, main.id, targetMainRuleId],
  );
  if (liveItem) {
    return {
      id: liveItem.id,
      type: liveItem.type,
      match_mode: liveItem.match_mode,
      match_pattern: liveItem.match_pattern,
      priority: Number(liveItem.priority ?? 0),
      payload: safeJson(liveItem.payload_json, {}),
    };
  }
  if (main.active_ruleset_version) {
    const release = await runtime.db.get<RuleReleaseRow>(
      "SELECT * FROM rule_releases WHERE tenant_id = ? AND ruleset_version = ?",
      [tenantId, main.active_ruleset_version],
    );
    const compiled = safeJson<{ rules?: Array<Record<string, unknown>> }>(
      release?.compiled_payload_json,
      {},
    );
    const matched = (compiled.rules ?? []).find(
      (entry) => String(entry.rule_id ?? entry.id ?? "") === targetMainRuleId,
    );
    if (matched) {
      const m = isRecord(matched.match) ? matched.match : {};
      return {
        id: targetMainRuleId,
        type: matched.type as RuleItemRow["type"],
        match_mode: String(m.mode ?? "any") as RuleItemRow["match_mode"],
        match_pattern: String(m.pattern ?? ""),
        priority: Number(matched.priority ?? 0),
        payload: matched.payload ?? {},
      };
    }
  }
  throw new RulesError(
    404,
    "target_main_rule_not_found",
    `Target main rule not found: ${targetMainRuleId}`,
  );
}

export async function addRule(
  runtime: RulesRuntime,
  tenantId: string,
  rulesetId: string,
  rawRule: unknown,
) {
  const ruleset = await getRulesetRow(runtime, tenantId, rulesetId);
  assertRulesetWritable(ruleset);

  let normalizedRaw: unknown = rawRule;
  const rawRecord = isRecord(rawRule) ? rawRule : null;
  if (
    rawRecord &&
    rawRecord.op === "disable" &&
    typeof rawRecord.target_main_rule_id === "string" &&
    rawRecord.target_main_rule_id.trim() !== ""
  ) {
    if ((ruleset.kind ?? "overlay") === "main") {
      throw new RulesError(
        422,
        "invalid_params",
        "Patch operations (override/disable) are only allowed on overlay rulesets",
      );
    }
    const target = await resolveTargetMainRuleForOverlay(
      runtime,
      tenantId,
      ruleset.project_id,
      rawRecord.target_main_rule_id.trim(),
    );
    normalizedRaw = {
      type: rawRecord.type ?? target.type,
      match: rawRecord.match ?? { mode: target.match_mode, pattern: target.match_pattern },
      priority: rawRecord.priority ?? target.priority,
      payload: rawRecord.payload ?? {},
      ...rawRecord,
    };
  }

  const input = parseRuleInput(normalizedRaw);
  if ((ruleset.kind ?? "overlay") === "main" && input.op !== "add") {
    throw new RulesError(
      422,
      "invalid_params",
      "Patch operations (override/disable) are only allowed on overlay rulesets",
    );
  }
  if (input.op === "override" && input.target_main_rule_id) {
    await resolveTargetMainRuleForOverlay(
      runtime,
      tenantId,
      ruleset.project_id,
      input.target_main_rule_id,
    );
  }

  const now = rulesNowIso(runtime);
  const id = randomId("rul");
  await runtime.db.run(
    `INSERT INTO rule_items (
       id, tenant_id, ruleset_id, type, match_mode, match_pattern, priority,
       payload_json, group_name, conditions_json, starts_at, expires_at, enabled,
       op, target_main_rule_id, source_batch_id, source_overlay_ruleset_id,
       source_cluster_id, source_case_id, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)`,
    [
      id,
      tenantId,
      rulesetId,
      input.type,
      input.match.mode,
      input.match.pattern,
      input.priority,
      JSON.stringify(input.payload),
      input.group_name,
      JSON.stringify(input.conditions ?? {}),
      input.starts_at,
      input.expires_at,
      input.enabled,
      input.op,
      input.target_main_rule_id,
      input.source_cluster_id,
      input.source_case_id,
      now,
      now,
    ],
  );
  const row = await runtime.db.get<RuleItemRow>(
    "SELECT * FROM rule_items WHERE id = ? AND tenant_id = ?",
    [id, tenantId],
  );
  return serializeRuleItem(row!);
}

export async function listRules(
  runtime: RulesRuntime,
  tenantId: string,
  rulesetId: string,
) {
  await getRulesetRow(runtime, tenantId, rulesetId);
  const rows = await runtime.db.all<RuleItemRow>(
    `SELECT * FROM rule_items
     WHERE tenant_id = ? AND ruleset_id = ?
     ORDER BY priority DESC, id ASC`,
    [tenantId, rulesetId],
  );
  return rows.map(serializeRuleItem);
}

export async function loadRulesetItemRows(
  runtime: RulesRuntime,
  tenantId: string,
  rulesetId: string,
): Promise<RuleItemRow[]> {
  return runtime.db.all<RuleItemRow>(
    `SELECT * FROM rule_items
     WHERE tenant_id = ? AND ruleset_id = ?
     ORDER BY priority DESC, id ASC`,
    [tenantId, rulesetId],
  );
}

export async function deleteRule(
  runtime: RulesRuntime,
  tenantId: string,
  rulesetId: string,
  ruleId: string,
): Promise<boolean> {
  const ruleset = await getRulesetRow(runtime, tenantId, rulesetId);
  assertRulesetWritable(ruleset);
  const result = await runtime.db.run(
    "DELETE FROM rule_items WHERE tenant_id = ? AND ruleset_id = ? AND id = ?",
    [tenantId, rulesetId, ruleId],
  );
  return result.changes > 0;
}

export async function updateRule(
  runtime: RulesRuntime,
  tenantId: string,
  rulesetId: string,
  ruleId: string,
  rawPatch: unknown,
) {
  const ruleset = await getRulesetRow(runtime, tenantId, rulesetId);
  assertRulesetWritable(ruleset);
  const existingRow = await runtime.db.get<RuleItemRow>(
    "SELECT * FROM rule_items WHERE tenant_id = ? AND ruleset_id = ? AND id = ?",
    [tenantId, rulesetId, ruleId],
  );
  if (!existingRow) {
    throw new RulesError(404, "rule_not_found", "Rule not found");
  }
  const patch = isRecord(rawPatch) ? rawPatch : {};
  const current = serializeRuleItem(existingRow);
  const merged = {
    type: patch.type !== undefined ? patch.type : current.type,
    match: patch.match !== undefined ? patch.match : current.match,
    priority: patch.priority !== undefined ? patch.priority : current.priority,
    payload: patch.payload !== undefined ? patch.payload : current.payload,
    group_name: patch.group_name !== undefined ? patch.group_name : current.group_name,
    conditions: patch.conditions !== undefined ? patch.conditions : current.conditions,
    starts_at: patch.starts_at !== undefined ? patch.starts_at : current.starts_at,
    expires_at: patch.expires_at !== undefined ? patch.expires_at : current.expires_at,
    enabled: patch.enabled !== undefined ? patch.enabled : current.enabled,
    op: patch.op !== undefined ? patch.op : current.op,
    target_main_rule_id:
      patch.target_main_rule_id !== undefined
        ? patch.target_main_rule_id
        : current.target_main_rule_id,
    source_cluster_id:
      patch.source_cluster_id !== undefined ? patch.source_cluster_id : current.source_cluster_id,
    source_case_id:
      patch.source_case_id !== undefined ? patch.source_case_id : current.source_case_id,
  };
  const input = parseRuleInput(merged);
  if ((ruleset.kind ?? "overlay") === "main" && input.op !== "add") {
    throw new RulesError(
      422,
      "invalid_params",
      "Patch operations (override/disable) are only allowed on overlay rulesets",
    );
  }
  if ((input.op === "override" || input.op === "disable") && input.target_main_rule_id) {
    await resolveTargetMainRuleForOverlay(
      runtime,
      tenantId,
      ruleset.project_id,
      input.target_main_rule_id,
    );
  }
  const now = rulesNowIso(runtime);
  await runtime.db.run(
    `UPDATE rule_items
     SET type = ?, match_mode = ?, match_pattern = ?, priority = ?,
         payload_json = ?, group_name = ?, conditions_json = ?,
         starts_at = ?, expires_at = ?, enabled = ?,
         op = ?, target_main_rule_id = ?,
         source_cluster_id = ?, source_case_id = ?, updated_at = ?
     WHERE tenant_id = ? AND ruleset_id = ? AND id = ?`,
    [
      input.type,
      input.match.mode,
      input.match.pattern,
      input.priority,
      JSON.stringify(input.payload),
      input.group_name,
      JSON.stringify(input.conditions ?? {}),
      input.starts_at,
      input.expires_at,
      input.enabled,
      input.op,
      input.target_main_rule_id,
      input.source_cluster_id,
      input.source_case_id,
      now,
      tenantId,
      rulesetId,
      ruleId,
    ],
  );
  const updated = await runtime.db.get<RuleItemRow>(
    "SELECT * FROM rule_items WHERE tenant_id = ? AND ruleset_id = ? AND id = ?",
    [tenantId, rulesetId, ruleId],
  );
  return serializeRuleItem(updated!);
}

async function loadTierBlocklistRows(
  runtime: RulesRuntime,
  tenantId: string,
  projectId: string | null,
): Promise<{ seq: number; rows: RuleBlocklistEntryRow[] }> {
  const latest = await runtime.db.get<{ max_seq: number | string | null }>(
    projectId === null
      ? "SELECT MAX(seq) AS max_seq FROM rule_blocklist_entries WHERE tenant_id = ? AND project_id IS NULL"
      : "SELECT MAX(seq) AS max_seq FROM rule_blocklist_entries WHERE tenant_id = ? AND project_id = ?",
    projectId === null ? [tenantId] : [tenantId, projectId],
  );
  if (latest?.max_seq === null || latest?.max_seq === undefined) {
    return { seq: 0, rows: [] };
  }
  const seq = Number(latest.max_seq);
  const rows = await runtime.db.all<RuleBlocklistEntryRow>(
    projectId === null
      ? `SELECT * FROM rule_blocklist_entries
         WHERE tenant_id = ? AND project_id IS NULL AND seq = ?
         ORDER BY dimension ASC, value ASC`
      : `SELECT * FROM rule_blocklist_entries
         WHERE tenant_id = ? AND project_id = ? AND seq = ?
         ORDER BY dimension ASC, value ASC`,
    projectId === null ? [tenantId, seq] : [tenantId, projectId, seq],
  );
  return { seq, rows };
}

export async function getActiveBlocklistEnvelope(
  runtime: RulesRuntime,
  tenantId: string,
  projectId?: string | null,
): Promise<CompiledGlobalBlocklistEnvelope> {
  let resolvedProjectId: string | null = null;
  if (projectId !== null) {
    if (projectId !== undefined && projectId.trim() !== "") {
      const proj = await resolveRulesProject(runtime.db, tenantId, projectId);
      resolvedProjectId = proj.id;
    } else {
      const maybeDefault = await runtime.db.get<{ id: string }>(
        `SELECT id FROM projects WHERE tenant_id = ?
         ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END ASC, is_default DESC, created_at ASC LIMIT 1`,
        [tenantId],
      );
      resolvedProjectId = maybeDefault?.id ?? null;
    }
  }

  const orgTier = await loadTierBlocklistRows(runtime, tenantId, null);
  const projectTier =
    resolvedProjectId !== null
      ? await loadTierBlocklistRows(runtime, tenantId, resolvedProjectId)
      : { seq: 0, rows: [] as RuleBlocklistEntryRow[] };

  const allRows = [...orgTier.rows, ...projectTier.rows];
  if (allRows.length === 0) {
    return emptyBlocklistEnvelope(rulesNowIso(runtime));
  }

  const deduped = new Map<string, BlocklistEntrySnapshot>();
  let latestCreatedAt = allRows[0]!.created_at;
  for (const row of allRows) {
    if (row.created_at > latestCreatedAt) latestCreatedAt = row.created_at;
    const key = `${row.dimension}\u0000${row.value}\u0000${row.match_mode}`;
    if (!deduped.has(key)) {
      deduped.set(key, {
        id: row.id,
        dimension: row.dimension as BlocklistDimension,
        value: row.value,
        match_mode: row.match_mode === "contains" ? "contains" : "exact",
        reason: row.reason,
        created_by: row.created_by,
        created_at: row.created_at,
      });
    }
  }
  const version =
    orgTier.seq > 0 && projectTier.seq > 0
      ? `gb-org${orgTier.seq}-p${projectTier.seq}`
      : orgTier.seq > 0
        ? `gb-org-v${orgTier.seq}`
        : `gb-v${projectTier.seq}`;
  return compileBlocklistEnvelope({
    blocklist_version: version,
    compiled_at: latestCreatedAt,
    entries: [...deduped.values()],
  });
}

export async function addBlocklistVersion(
  runtime: RulesRuntime,
  tenantId: string,
  input: {
    scope?: "org" | "project";
    project_id?: string | null;
    entries: Array<{
      dimension: BlocklistDimension;
      value: string;
      match_mode?: "exact" | "contains";
      reason?: string;
    }>;
    created_by?: string;
  },
): Promise<{
  blocklist_version: string;
  scope: "org" | "project";
  project_id: string | null;
  envelope: CompiledGlobalBlocklistEnvelope;
  entry_ids: string[];
}> {
  if (!Array.isArray(input.entries) || input.entries.length === 0) {
    throw new RulesError(422, "invalid_params", "entries must be a non-empty array");
  }
  const isOrg = input.scope === "org" || input.project_id === null;
  let targetProjectId: string | null = null;
  if (!isOrg) {
    const project = await resolveRulesProject(runtime.db, tenantId, input.project_id);
    targetProjectId = project.id;
  }
  const previous = await loadTierBlocklistRows(runtime, tenantId, targetProjectId);
  const seq = previous.seq + 1;
  const version = isOrg ? `gb-org-v${seq}` : `gb-v${seq}`;
  const merged = new Map<string, {
    dimension: BlocklistDimension;
    value: string;
    match_mode: "exact" | "contains";
    reason: string;
  }>();
  for (const row of previous.rows) {
    merged.set(`${row.dimension}\u0000${row.value}`, {
      dimension: row.dimension as BlocklistDimension,
      value: row.value,
      match_mode: row.match_mode === "contains" ? "contains" : "exact",
      reason: row.reason,
    });
  }
  const createdBy = input.created_by ?? "system";
  const now = rulesNowIso(runtime);
  for (const entry of input.entries) {
    if (!BLOCKLIST_DIMENSIONS.includes(entry.dimension)) {
      throw new RulesError(422, "invalid_params", `Invalid blocklist dimension: ${entry.dimension}`);
    }
    const value = typeof entry.value === "string" ? entry.value.trim() : "";
    if (!value) throw new RulesError(422, "invalid_params", "Blocklist value is required");
    merged.set(`${entry.dimension}\u0000${value}`, {
      dimension: entry.dimension,
      value,
      match_mode: entry.match_mode === "contains" ? "contains" : "exact",
      reason: (entry.reason ?? "manual blocklist entry").trim() || "manual",
    });
  }
  const entryIds: string[] = [];
  for (const entry of merged.values()) {
    const id = randomId("gbe");
    entryIds.push(id);
    await runtime.db.run(
      `INSERT INTO rule_blocklist_entries (
         id, tenant_id, project_id, blocklist_version, seq, dimension, value, match_mode, reason, created_by, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, tenantId, targetProjectId, version, seq, entry.dimension, entry.value, entry.match_mode, entry.reason, createdBy, now],
    );
  }
  const envelope = await getActiveBlocklistEnvelope(runtime, tenantId, targetProjectId);
  return {
    blocklist_version: envelope.blocklist_version,
    scope: isOrg ? "org" : "project",
    project_id: targetProjectId,
    envelope,
    entry_ids: entryIds,
  };
}

export async function listActiveBlocklistEntries(
  runtime: RulesRuntime,
  tenantId: string,
  options: { scope?: "org" | "project"; project_id?: string | null } = {},
): Promise<{
  blocklist_version: string;
  compiled_at: string;
  entries: Array<{
    id: string;
    scope: "org" | "project";
    project_id: string | null;
    dimension: BlocklistDimension;
    value: string;
    match_mode: "exact" | "contains";
    reason: string;
    created_by: string;
    created_at: string;
  }>;
}> {
  const isOrgOnly = options.scope === "org" || options.project_id === null;
  const orgTier = await loadTierBlocklistRows(runtime, tenantId, null);
  let resolvedProjectId: string | null = null;
  if (!isOrgOnly) {
    if (options.project_id && options.project_id.trim() !== "") {
      const proj = await resolveRulesProject(runtime.db, tenantId, options.project_id);
      resolvedProjectId = proj.id;
    } else {
      const maybeDefault = await runtime.db.get<{ id: string }>(
        `SELECT id FROM projects WHERE tenant_id = ?
         ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END ASC, is_default DESC, created_at ASC LIMIT 1`,
        [tenantId],
      );
      resolvedProjectId = maybeDefault?.id ?? null;
    }
  }
  const projectTier =
    resolvedProjectId !== null
      ? await loadTierBlocklistRows(runtime, tenantId, resolvedProjectId)
      : { seq: 0, rows: [] as RuleBlocklistEntryRow[] };

  const deduped = new Map<
    string,
    {
      id: string;
      scope: "org" | "project";
      project_id: string | null;
      dimension: BlocklistDimension;
      value: string;
      match_mode: "exact" | "contains";
      reason: string;
      created_by: string;
      created_at: string;
    }
  >();
  let latestCreatedAt = "";
  const pushRow = (row: RuleBlocklistEntryRow, scope: "org" | "project") => {
    if (!latestCreatedAt || row.created_at > latestCreatedAt) latestCreatedAt = row.created_at;
    const key = `${row.dimension}\u0000${row.value}\u0000${row.match_mode}`;
    if (deduped.has(key)) return;
    deduped.set(key, {
      id: row.id,
      scope,
      project_id: row.project_id,
      dimension: row.dimension as BlocklistDimension,
      value: row.value,
      match_mode: row.match_mode === "contains" ? "contains" : "exact",
      reason: row.reason,
      created_by: row.created_by,
      created_at: row.created_at,
    });
  };
  for (const row of orgTier.rows) pushRow(row, "org");
  for (const row of projectTier.rows) pushRow(row, "project");

  const version =
    orgTier.seq > 0 && projectTier.seq > 0
      ? `gb-org${orgTier.seq}-p${projectTier.seq}`
      : orgTier.seq > 0
        ? `gb-org-v${orgTier.seq}`
        : projectTier.seq > 0
          ? `gb-v${projectTier.seq}`
          : "gb-v0";

  const entries = [...deduped.values()].sort(
    (left, right) =>
      left.dimension.localeCompare(right.dimension) ||
      left.value.localeCompare(right.value),
  );
  return {
    blocklist_version: version,
    compiled_at: latestCreatedAt || rulesNowIso(runtime),
    entries,
  };
}

export async function removeBlocklistEntry(
  runtime: RulesRuntime,
  tenantId: string,
  input: {
    entry_id: string;
    scope?: "org" | "project";
    project_id?: string | null;
    removed_by?: string;
  },
): Promise<{
  deleted: boolean;
  blocklist_version: string;
  envelope: CompiledGlobalBlocklistEnvelope;
}> {
  const isOrg = input.scope === "org" || input.project_id === null;
  let targetProjectId: string | null = null;
  if (!isOrg) {
    const project = await resolveRulesProject(runtime.db, tenantId, input.project_id);
    targetProjectId = project.id;
  }
  const previous = await loadTierBlocklistRows(runtime, tenantId, targetProjectId);
  const exists = previous.rows.some((row) => row.id === input.entry_id);
  if (!exists) {
    throw new RulesError(404, "blocklist_entry_not_found", "Blocklist entry not found");
  }
  const remaining = previous.rows.filter((row) => row.id !== input.entry_id);
  if (remaining.length === 0) {
    if (targetProjectId === null) {
      await runtime.db.run(
        "DELETE FROM rule_blocklist_entries WHERE tenant_id = ? AND project_id IS NULL",
        [tenantId],
      );
    } else {
      await runtime.db.run(
        "DELETE FROM rule_blocklist_entries WHERE tenant_id = ? AND project_id = ?",
        [tenantId, targetProjectId],
      );
    }
  } else {
    const seq = previous.seq + 1;
    const version = isOrg ? `gb-org-v${seq}` : `gb-v${seq}`;
    const now = rulesNowIso(runtime);
    const createdBy = input.removed_by ?? "system";
    for (const row of remaining) {
      const id = randomId("gbe");
      await runtime.db.run(
        `INSERT INTO rule_blocklist_entries (
           id, tenant_id, project_id, blocklist_version, seq, dimension, value, match_mode, reason, created_by, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          tenantId,
          targetProjectId,
          version,
          seq,
          row.dimension,
          row.value,
          row.match_mode,
          row.reason,
          row.created_by || createdBy,
          row.created_at || now,
        ],
      );
    }
  }
  const envelope = await getActiveBlocklistEnvelope(runtime, tenantId, targetProjectId);
  return {
    deleted: true,
    blocklist_version: envelope.blocklist_version,
    envelope,
  };
}

export function parseStoredPayload<T>(raw: string | null): T | null {
  return raw ? safeJson<T | null>(raw, null) : null;
}
