import {
  appendAudit,
  getProjectApprovalPolicy,
  randomId,
  type VerquaEventEnvelope,
} from "@verqua/platform";
import { sha256Hex } from "@verqua/shared";
import {
  DEFAULT_PIPELINE,
  DEFAULT_PIPELINE_ID,
  DEFAULT_PIPELINE_VERSION,
  PIPELINE_ID_PATTERN,
  PipelineDefinitionError,
  clonePipelineDefinition,
  validatePipelineDefinition,
  type PipelineDefinition,
  type PipelineStageDefinition,
} from "@verqua/runtime";
import {
  ALLOWED_PIPELINE_VERSION_TRANSITIONS,
  type PipelineVersionStatus,
} from "./db/schema.shared.js";
import { assertHumanApprovalActor, type ApprovalActorOptions } from "./approval.js";
import { RulesError } from "./errors.js";
import {
  isRecord,
  resolveRulesProject,
  rulesNow,
  rulesNowIso,
  safeJson,
  type RuleReleaseRow,
  type RuleSetRow,
  type RulesRuntime,
} from "./model.js";

export interface PipelineProfileRow {
  id: string;
  tenant_id: string;
  project_id: string;
  slug: string;
  name: string;
  description: string | null;
  draft_definition_json: string;
  active_version: string | null;
  next_seq: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface PipelineVersionRow {
  id: string;
  tenant_id: string;
  project_id: string;
  profile_id: string;
  slug: string;
  pipeline_version: string;
  seq: number;
  definition_json: string;
  status: string;
  approval_requested_by: string | null;
  approved_by: string | null;
  approval_comment: string | null;
  requested_at: string | null;
  decided_at: string | null;
  published_at: string | null;
  rolled_back_at: string | null;
  linked_experiment_id: string | null;
  created_by: string | null;
  created_at: string;
  activated_at: string | null;
}

export interface PipelineRulesetBindingView {
  id: string;
  ruleset_id: string;
  ruleset_slug: string;
  ruleset_name: string;
  active_ruleset_version: string | null;
  rule_count: number;
  priority_order: number;
}

export interface ReferencingPipelineView {
  profile_id: string;
  slug: string;
  name: string;
  active_version: string | null;
  priority_order: number;
}

export interface PipelineProfileView {
  id: string;
  project_id: string;
  slug: string;
  name: string;
  description: string | null;
  active_version: string | null;
  draft_version: string;
  next_seq: number;
  draft: PipelineDefinition;
  ruleset_bindings: PipelineRulesetBindingView[];
  created_at: string;
  updated_at: string;
}

export interface PipelineVersionView {
  id: string;
  profile_id: string;
  project_id: string;
  slug: string;
  profile_name?: string;
  pipeline_version: string;
  seq: number;
  status: string;
  definition: PipelineDefinition;
  ruleset_bindings: string[];
  approval_requested_by: string | null;
  approved_by: string | null;
  approval_comment: string | null;
  requested_at: string | null;
  decided_at: string | null;
  published_at: string | null;
  rolled_back_at: string | null;
  linked_experiment_id: string | null;
  created_by: string | null;
  created_at: string;
  activated_at: string | null;
}

export interface EligiblePipelineOption {
  profile_id: string | null;
  slug: string;
  name: string;
  version: string;
  status: string;
  is_system_preset: boolean;
  tunables_by_stage: Record<string, Record<string, unknown>>;
}

export interface EligibleRulesetOption {
  ruleset_id: string;
  ruleset_slug: string;
  ruleset_name: string;
  ruleset_version: string;
  status: string;
}

export interface EligibleOptionsResponse {
  pipelines: EligiblePipelineOption[];
  rulesets: EligibleRulesetOption[];
}

function candidateVersion(slug: string, seq: number): string {
  return `pl-${slug}-v${seq}`;
}

function assertPipelineVersionTransition(from: string, to: PipelineVersionStatus): void {
  const allowed = ALLOWED_PIPELINE_VERSION_TRANSITIONS[from as PipelineVersionStatus] ?? [];
  if (!allowed.includes(to)) {
    throw new RulesError(
      409,
      "invalid_transition",
      `Pipeline version cannot transition from ${from} to ${to}`,
      { from, to },
    );
  }
}

function assertValidPipeline(
  slug: string,
  version: string,
  stages: unknown,
  budget: unknown,
  rulesetBindings?: unknown,
): PipelineDefinition {
  try {
    return validatePipelineDefinition({
      schema_version: "1.0",
      pipeline_id: slug,
      pipeline_version: version,
      stages,
      ...(budget !== undefined && budget !== null ? { budget } : {}),
      ...(rulesetBindings !== undefined && rulesetBindings !== null
        ? { ruleset_bindings: rulesetBindings }
        : {}),
    });
  } catch (error) {
    if (error instanceof PipelineDefinitionError) {
      throw new RulesError(422, "invalid_pipeline", error.message, {
        issues: error.issues,
      });
    }
    throw error;
  }
}

function definitionFromRow(row: PipelineProfileRow): PipelineDefinition {
  const raw = safeJson<Record<string, unknown>>(row.draft_definition_json, {});
  const stages = Array.isArray(raw.stages)
    ? raw.stages
    : clonePipelineDefinition(DEFAULT_PIPELINE).stages;
  const budget = raw.budget;
  const rulesetBindings = Array.isArray(raw.ruleset_bindings)
    ? raw.ruleset_bindings
    : undefined;
  return assertValidPipeline(
    row.slug,
    candidateVersion(row.slug, Number(row.next_seq ?? 1)),
    stages,
    budget,
    rulesetBindings,
  );
}

function parseVersionDefinition(row: PipelineVersionRow): PipelineDefinition {
  const raw = safeJson<unknown>(row.definition_json, null);
  try {
    return validatePipelineDefinition(raw);
  } catch {
    throw new RulesError(
      500,
      "corrupt_pipeline_version",
      `pipeline version ${row.pipeline_version} is invalid`,
    );
  }
}

function serializeVersion(
  row: PipelineVersionRow,
  extra: { profile_name?: string } = {},
): PipelineVersionView {
  const definition = parseVersionDefinition(row);
  return {
    id: row.id,
    profile_id: row.profile_id,
    project_id: row.project_id,
    slug: row.slug,
    ...(extra.profile_name !== undefined ? { profile_name: extra.profile_name } : {}),
    pipeline_version: row.pipeline_version,
    seq: Number(row.seq),
    status: row.status,
    definition,
    ruleset_bindings: definition.ruleset_bindings ? [...definition.ruleset_bindings] : [],
    approval_requested_by: row.approval_requested_by ?? null,
    approved_by: row.approved_by ?? null,
    approval_comment: row.approval_comment ?? null,
    requested_at: row.requested_at ?? null,
    decided_at: row.decided_at ?? null,
    published_at: row.published_at ?? null,
    rolled_back_at: row.rolled_back_at ?? null,
    linked_experiment_id: row.linked_experiment_id ?? null,
    created_by: row.created_by,
    created_at: row.created_at,
    activated_at: row.activated_at,
  };
}

function validateSlug(raw: unknown): string {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new RulesError(422, "invalid_pipeline", "slug is required");
  }
  const slug = raw.trim();
  if (!PIPELINE_ID_PATTERN.test(slug) || slug.length > 64) {
    throw new RulesError(
      422,
      "invalid_pipeline",
      "slug must be kebab-case [a-z0-9-] and at most 64 characters",
    );
  }
  return slug;
}

function validateName(raw: unknown, fallback: string): string {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new RulesError(422, "invalid_pipeline", "name must be a non-empty string");
  }
  const name = raw.trim();
  if (name.length > 120) throw new RulesError(422, "invalid_pipeline", "name is too long");
  return name;
}

function validateDescription(raw: unknown, fallback: string | null): string | null {
  if (raw === undefined) return fallback;
  if (raw === null) return null;
  if (typeof raw !== "string") {
    throw new RulesError(422, "invalid_pipeline", "description must be a string or null");
  }
  if (raw.length > 1000) throw new RulesError(422, "invalid_pipeline", "description is too long");
  return raw.trim() === "" ? null : raw.trim();
}

function extractStagesAndBudget(
  input: Record<string, unknown>,
  base?: { stages: PipelineStageDefinition[]; budget?: unknown },
): { stages: unknown; budget: unknown } {
  const source = isRecord(input.definition) ? input.definition : input;
  return {
    stages: source.stages !== undefined ? source.stages : base?.stages,
    budget: source.budget !== undefined ? source.budget : base?.budget,
  };
}

function normalizeRulesetIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    throw new RulesError(422, "invalid_params", "ruleset_ids must be an array of strings");
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string" || entry.trim() === "") {
      throw new RulesError(422, "invalid_params", "ruleset_ids entries must be non-empty strings");
    }
    const id = entry.trim();
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

async function loadProfileBindings(
  runtime: RulesRuntime,
  tenantId: string,
  profileId: string,
): Promise<PipelineRulesetBindingView[]> {
  const rows = await runtime.db.all<{
    id: string;
    ruleset_id: string;
    priority_order: number;
    ruleset_slug: string;
    ruleset_name: string;
    active_ruleset_version: string | null;
  }>(
    `SELECT b.id, b.ruleset_id, b.priority_order,
            r.slug AS ruleset_slug, r.name AS ruleset_name, r.active_ruleset_version
     FROM rule_pipeline_ruleset_bindings b
     INNER JOIN rule_sets r ON r.id = b.ruleset_id AND r.tenant_id = b.tenant_id
     WHERE b.tenant_id = ? AND b.profile_id = ?
     ORDER BY b.priority_order ASC, b.created_at ASC`,
    [tenantId, profileId],
  );
  const out: PipelineRulesetBindingView[] = [];
  for (const row of rows) {
    const count = await runtime.db.get<{ total: number | string }>(
      "SELECT COUNT(*) AS total FROM rule_items WHERE tenant_id = ? AND ruleset_id = ?",
      [tenantId, row.ruleset_id],
    );
    out.push({
      id: row.id,
      ruleset_id: row.ruleset_id,
      ruleset_slug: row.ruleset_slug,
      ruleset_name: row.ruleset_name,
      active_ruleset_version: row.active_ruleset_version,
      rule_count: Number(count?.total ?? 0),
      priority_order: Number(row.priority_order ?? 0),
    });
  }
  return out;
}

export async function listReferencingPipelinesForRuleset(
  runtime: RulesRuntime,
  tenantId: string,
  rulesetId: string,
): Promise<ReferencingPipelineView[]> {
  const rows = await runtime.db.all<{
    profile_id: string;
    slug: string;
    name: string;
    active_version: string | null;
    priority_order: number;
  }>(
    `SELECT p.id AS profile_id, p.slug, p.name, p.active_version, b.priority_order
     FROM rule_pipeline_ruleset_bindings b
     INNER JOIN rule_pipeline_profiles p ON p.id = b.profile_id AND p.tenant_id = b.tenant_id
     WHERE b.tenant_id = ? AND b.ruleset_id = ?
     ORDER BY p.slug ASC`,
    [tenantId, rulesetId],
  );
  return rows.map((row) => ({
    profile_id: row.profile_id,
    slug: row.slug,
    name: row.name,
    active_version: row.active_version,
    priority_order: Number(row.priority_order ?? 0),
  }));
}

export async function listReferencingPipelinesMap(
  runtime: RulesRuntime,
  tenantId: string,
  projectId?: string,
): Promise<Map<string, ReferencingPipelineView[]>> {
  const rows = projectId
    ? await runtime.db.all<{
        ruleset_id: string;
        profile_id: string;
        slug: string;
        name: string;
        active_version: string | null;
        priority_order: number;
      }>(
        `SELECT b.ruleset_id, p.id AS profile_id, p.slug, p.name, p.active_version, b.priority_order
         FROM rule_pipeline_ruleset_bindings b
         INNER JOIN rule_pipeline_profiles p ON p.id = b.profile_id AND p.tenant_id = b.tenant_id
         WHERE b.tenant_id = ? AND b.project_id = ?
         ORDER BY p.slug ASC`,
        [tenantId, projectId],
      )
    : await runtime.db.all<{
        ruleset_id: string;
        profile_id: string;
        slug: string;
        name: string;
        active_version: string | null;
        priority_order: number;
      }>(
        `SELECT b.ruleset_id, p.id AS profile_id, p.slug, p.name, p.active_version, b.priority_order
         FROM rule_pipeline_ruleset_bindings b
         INNER JOIN rule_pipeline_profiles p ON p.id = b.profile_id AND p.tenant_id = b.tenant_id
         WHERE b.tenant_id = ?
         ORDER BY p.slug ASC`,
        [tenantId],
      );
  const map = new Map<string, ReferencingPipelineView[]>();
  for (const row of rows) {
    const list = map.get(row.ruleset_id) ?? [];
    list.push({
      profile_id: row.profile_id,
      slug: row.slug,
      name: row.name,
      active_version: row.active_version,
      priority_order: Number(row.priority_order ?? 0),
    });
    map.set(row.ruleset_id, list);
  }
  return map;
}

async function replaceProfileBindings(
  runtime: RulesRuntime,
  tenantId: string,
  projectId: string,
  profileId: string,
  rulesetIds: string[],
): Promise<void> {
  const normalized = normalizeRulesetIds(rulesetIds);
  for (const rulesetId of normalized) {
    const rs = await runtime.db.get<RuleSetRow>(
      "SELECT * FROM rule_sets WHERE tenant_id = ? AND id = ?",
      [tenantId, rulesetId],
    );
    if (!rs) {
      throw new RulesError(404, "ruleset_not_found", `Ruleset not found: ${rulesetId}`);
    }
    if (rs.project_id !== projectId) {
      throw new RulesError(
        400,
        "cross_project_operation_forbidden",
        "Ruleset belongs to a different project",
      );
    }
  }
  const now = rulesNowIso(runtime);
  await runtime.db.transaction(async (tx) => {
    await tx.run(
      "DELETE FROM rule_pipeline_ruleset_bindings WHERE tenant_id = ? AND profile_id = ?",
      [tenantId, profileId],
    );
    for (let index = 0; index < normalized.length; index += 1) {
      await tx.run(
        `INSERT INTO rule_pipeline_ruleset_bindings
          (id, tenant_id, project_id, profile_id, ruleset_id, priority_order, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          randomId("rpb"),
          tenantId,
          projectId,
          profileId,
          normalized[index]!,
          index,
          now,
        ],
      );
    }
  });
}

async function serializeProfile(
  runtime: RulesRuntime,
  row: PipelineProfileRow,
): Promise<PipelineProfileView> {
  const bindings = await loadProfileBindings(runtime, row.tenant_id, row.id);
  const rawDraft = definitionFromRow(row);
  const draft: PipelineDefinition = {
    ...rawDraft,
    ...(bindings.length > 0
      ? { ruleset_bindings: bindings.map((binding) => binding.ruleset_id) }
      : {}),
  };
  return {
    id: row.id,
    project_id: row.project_id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    active_version: row.active_version,
    draft_version: draft.pipeline_version,
    next_seq: Number(row.next_seq ?? 1),
    draft,
    ruleset_bindings: bindings,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function listPipelineProfiles(
  runtime: RulesRuntime,
  tenantId: string,
  filters: { project_id?: string } = {},
): Promise<PipelineProfileView[]> {
  const project = await resolveRulesProject(runtime.db, tenantId, filters.project_id ?? null);
  const rows = await runtime.db.all<PipelineProfileRow>(
    `SELECT * FROM rule_pipeline_profiles
     WHERE tenant_id = ? AND project_id = ?
     ORDER BY created_at ASC, id ASC`,
    [tenantId, project.id],
  );
  const out: PipelineProfileView[] = [];
  for (const row of rows) {
    out.push(await serializeProfile(runtime, row));
  }
  return out;
}

export async function getPipelineProfile(
  runtime: RulesRuntime,
  tenantId: string,
  profileId: string,
): Promise<PipelineProfileView> {
  const row = await runtime.db.get<PipelineProfileRow>(
    "SELECT * FROM rule_pipeline_profiles WHERE tenant_id = ? AND id = ?",
    [tenantId, profileId],
  );
  if (!row) throw new RulesError(404, "pipeline_profile_not_found", "Pipeline profile not found");
  return serializeProfile(runtime, row);
}

export async function resolvePipelineProfileByIdOrSlug(
  runtime: RulesRuntime,
  tenantId: string,
  idOrSlug: string,
  projectId?: string,
): Promise<PipelineProfileView> {
  const byId = await runtime.db.get<PipelineProfileRow>(
    "SELECT * FROM rule_pipeline_profiles WHERE tenant_id = ? AND id = ?",
    [tenantId, idOrSlug],
  );
  if (byId) return serializeProfile(runtime, byId);
  let bySlug: PipelineProfileRow | undefined;
  if (projectId) {
    bySlug = await runtime.db.get<PipelineProfileRow>(
      "SELECT * FROM rule_pipeline_profiles WHERE tenant_id = ? AND slug = ? AND project_id = ?",
      [tenantId, idOrSlug, projectId],
    );
  } else {
    const rows = await runtime.db.all<PipelineProfileRow>(
      "SELECT * FROM rule_pipeline_profiles WHERE tenant_id = ? AND slug = ? ORDER BY created_at ASC, id ASC",
      [tenantId, idOrSlug],
    );
    if (rows.length > 1) {
      throw new RulesError(
        409,
        "ambiguous_pipeline_profile",
        "Multiple pipeline profiles share this slug; pass project_id or pipeline_profile_id",
      );
    }
    bySlug = rows[0];
  }
  if (!bySlug) throw new RulesError(404, "pipeline_profile_not_found", "Pipeline profile not found");
  return serializeProfile(runtime, bySlug);
}

export async function getPipelineRulesets(
  runtime: RulesRuntime,
  tenantId: string,
  profileId: string,
): Promise<PipelineRulesetBindingView[]> {
  const row = await runtime.db.get<PipelineProfileRow>(
    "SELECT * FROM rule_pipeline_profiles WHERE tenant_id = ? AND id = ?",
    [tenantId, profileId],
  );
  if (!row) throw new RulesError(404, "pipeline_profile_not_found", "Pipeline profile not found");
  return loadProfileBindings(runtime, tenantId, profileId);
}

export async function setPipelineRulesets(
  runtime: RulesRuntime,
  tenantId: string,
  profileId: string,
  rulesetIds: unknown,
): Promise<PipelineRulesetBindingView[]> {
  const row = await runtime.db.get<PipelineProfileRow>(
    "SELECT * FROM rule_pipeline_profiles WHERE tenant_id = ? AND id = ?",
    [tenantId, profileId],
  );
  if (!row) throw new RulesError(404, "pipeline_profile_not_found", "Pipeline profile not found");
  const normalized = normalizeRulesetIds(rulesetIds);
  await replaceProfileBindings(runtime, tenantId, row.project_id, profileId, normalized);
  const existing = definitionFromRow(row);
  const updatedDraft = assertValidPipeline(
    row.slug,
    candidateVersion(row.slug, Number(row.next_seq ?? 1)),
    existing.stages,
    existing.budget,
    normalized.length > 0 ? normalized : undefined,
  );
  const now = rulesNowIso(runtime);
  await runtime.db.run(
    "UPDATE rule_pipeline_profiles SET draft_definition_json = ?, updated_at = ? WHERE tenant_id = ? AND id = ?",
    [JSON.stringify(updatedDraft), now, tenantId, profileId],
  );
  return loadProfileBindings(runtime, tenantId, profileId);
}

export async function createPipelineProfile(
  runtime: RulesRuntime,
  tenantId: string,
  input: Record<string, unknown>,
): Promise<PipelineProfileView> {
  const project = await resolveRulesProject(
    runtime.db,
    tenantId,
    typeof input.project_id === "string" ? input.project_id : null,
  );
  const slug = validateSlug(input.slug);
  const name = validateName(input.name, slug);
  const description = validateDescription(input.description, null);
  const existing = await runtime.db.get<{ id: string }>(
    "SELECT id FROM rule_pipeline_profiles WHERE tenant_id = ? AND project_id = ? AND slug = ?",
    [tenantId, project.id, slug],
  );
  if (existing) {
    throw new RulesError(409, "pipeline_profile_exists", `pipeline profile ${slug} already exists`);
  }
  const source = isRecord(input.definition) ? input.definition : input;
  const stages =
    source.stages !== undefined ? source.stages : clonePipelineDefinition(DEFAULT_PIPELINE).stages;
  const budget = source.budget;
  const rulesetIds =
    input.ruleset_ids !== undefined ? normalizeRulesetIds(input.ruleset_ids) : [];
  for (const rulesetId of rulesetIds) {
    const rs = await runtime.db.get<RuleSetRow>(
      "SELECT * FROM rule_sets WHERE tenant_id = ? AND id = ?",
      [tenantId, rulesetId],
    );
    if (!rs) {
      throw new RulesError(404, "ruleset_not_found", `Ruleset not found: ${rulesetId}`);
    }
    if (rs.project_id !== project.id) {
      throw new RulesError(
        400,
        "cross_project_operation_forbidden",
        "Ruleset belongs to a different project",
      );
    }
  }
  const draft = assertValidPipeline(
    slug,
    candidateVersion(slug, 1),
    stages,
    budget,
    rulesetIds.length > 0 ? rulesetIds : undefined,
  );
  const now = rulesNowIso(runtime);
  const row: PipelineProfileRow = {
    id: randomId("rpp"),
    tenant_id: tenantId,
    project_id: project.id,
    slug,
    name,
    description,
    draft_definition_json: JSON.stringify(draft),
    active_version: null,
    next_seq: 1,
    created_by: typeof input.created_by === "string" ? input.created_by : null,
    created_at: now,
    updated_at: now,
  };
  await runtime.db.run(
    `INSERT INTO rule_pipeline_profiles
      (id, tenant_id, project_id, slug, name, description, draft_definition_json, active_version, next_seq, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.tenant_id,
      row.project_id,
      row.slug,
      row.name,
      row.description,
      row.draft_definition_json,
      row.active_version,
      row.next_seq,
      row.created_by,
      row.created_at,
      row.updated_at,
    ],
  );
  if (rulesetIds.length > 0) {
    await replaceProfileBindings(runtime, tenantId, project.id, row.id, rulesetIds);
  }
  return serializeProfile(runtime, row);
}

export async function updatePipelineProfile(
  runtime: RulesRuntime,
  tenantId: string,
  profileId: string,
  input: Record<string, unknown>,
): Promise<PipelineProfileView> {
  const row = await runtime.db.get<PipelineProfileRow>(
    "SELECT * FROM rule_pipeline_profiles WHERE tenant_id = ? AND id = ?",
    [tenantId, profileId],
  );
  if (!row) throw new RulesError(404, "pipeline_profile_not_found", "Pipeline profile not found");
  if (input.ruleset_ids !== undefined) {
    await replaceProfileBindings(
      runtime,
      tenantId,
      row.project_id,
      profileId,
      normalizeRulesetIds(input.ruleset_ids),
    );
  }
  const bindings = await loadProfileBindings(runtime, tenantId, profileId);
  const existing = definitionFromRow(row);
  const { stages, budget } = extractStagesAndBudget(input, {
    stages: existing.stages,
    budget: existing.budget,
  });
  const draft = assertValidPipeline(
    row.slug,
    candidateVersion(row.slug, Number(row.next_seq ?? 1)),
    stages,
    budget,
    bindings.length > 0 ? bindings.map((binding) => binding.ruleset_id) : undefined,
  );
  const name = validateName(input.name, row.name);
  const description = validateDescription(input.description, row.description);
  const now = rulesNowIso(runtime);
  await runtime.db.run(
    `UPDATE rule_pipeline_profiles
     SET name = ?, description = ?, draft_definition_json = ?, updated_at = ?
     WHERE tenant_id = ? AND id = ?`,
    [name, description, JSON.stringify(draft), now, tenantId, profileId],
  );
  return serializeProfile(runtime, {
    ...row,
    name,
    description,
    draft_definition_json: JSON.stringify(draft),
    updated_at: now,
  });
}

export async function deletePipelineProfile(
  runtime: RulesRuntime,
  tenantId: string,
  profileId: string,
): Promise<void> {
  const row = await runtime.db.get<PipelineProfileRow>(
    "SELECT * FROM rule_pipeline_profiles WHERE tenant_id = ? AND id = ?",
    [tenantId, profileId],
  );
  if (!row) throw new RulesError(404, "pipeline_profile_not_found", "Pipeline profile not found");
  await runtime.db.transaction(async (tx) => {
    await tx.run(
      "DELETE FROM rule_pipeline_ruleset_bindings WHERE tenant_id = ? AND profile_id = ?",
      [tenantId, profileId],
    );
    await tx.run("DELETE FROM rule_pipeline_versions WHERE tenant_id = ? AND profile_id = ?", [
      tenantId,
      profileId,
    ]);
    await tx.run("DELETE FROM rule_pipeline_profiles WHERE tenant_id = ? AND id = ?", [
      tenantId,
      profileId,
    ]);
  });
}

export async function listPipelineVersions(
  runtime: RulesRuntime,
  tenantId: string,
  profileId: string,
): Promise<PipelineVersionView[]> {
  const profile = await runtime.db.get<PipelineProfileRow>(
    "SELECT * FROM rule_pipeline_profiles WHERE tenant_id = ? AND id = ?",
    [tenantId, profileId],
  );
  if (!profile) throw new RulesError(404, "pipeline_profile_not_found", "Pipeline profile not found");
  const rows = await runtime.db.all<PipelineVersionRow>(
    `SELECT * FROM rule_pipeline_versions
     WHERE tenant_id = ? AND profile_id = ?
     ORDER BY seq DESC`,
    [tenantId, profileId],
  );
  return rows.map((row) => serializeVersion(row, { profile_name: profile.name }));
}

export async function listPipelineReleases(
  runtime: RulesRuntime,
  tenantId: string,
  filters: { project_id?: string; profile_id?: string; statuses?: string[] } = {},
): Promise<PipelineVersionView[]> {
  const clauses = ["v.tenant_id = ?"];
  const params: unknown[] = [tenantId];
  if (filters.project_id) {
    const project = await resolveRulesProject(runtime.db, tenantId, filters.project_id);
    clauses.push("v.project_id = ?");
    params.push(project.id);
  }
  if (filters.profile_id) {
    clauses.push("v.profile_id = ?");
    params.push(filters.profile_id);
  }
  if (filters.statuses && filters.statuses.length > 0) {
    clauses.push(`v.status IN (${filters.statuses.map(() => "?").join(", ")})`);
    params.push(...filters.statuses);
  }
  const rows = await runtime.db.all<PipelineVersionRow & { profile_name: string }>(
    `SELECT v.*, p.name AS profile_name
     FROM rule_pipeline_versions v
     LEFT JOIN rule_pipeline_profiles p ON p.id = v.profile_id AND p.tenant_id = v.tenant_id
     WHERE ${clauses.join(" AND ")}
     ORDER BY v.created_at DESC, v.seq DESC`,
    params,
  );
  return rows.map((row) => serializeVersion(row, { profile_name: row.profile_name }));
}

export async function getPipelineVersionByVersion(
  runtime: RulesRuntime,
  tenantId: string,
  version: string,
): Promise<PipelineVersionRow> {
  const row = await runtime.db.get<PipelineVersionRow>(
    "SELECT * FROM rule_pipeline_versions WHERE tenant_id = ? AND pipeline_version = ?",
    [tenantId, version],
  );
  if (!row) {
    throw new RulesError(404, "pipeline_version_not_found", "Pipeline version not found");
  }
  return row;
}

export async function createPipelineRelease(
  runtime: RulesRuntime,
  tenantId: string,
  profileId: string,
  actorId?: string,
): Promise<{ profile: PipelineProfileView; version: PipelineVersionView }> {
  const row = await runtime.db.get<PipelineProfileRow>(
    "SELECT * FROM rule_pipeline_profiles WHERE tenant_id = ? AND id = ?",
    [tenantId, profileId],
  );
  if (!row) throw new RulesError(404, "pipeline_profile_not_found", "Pipeline profile not found");
  const bindings = await loadProfileBindings(runtime, tenantId, profileId);
  const seq = Number(row.next_seq ?? 1);
  const version = candidateVersion(row.slug, seq);
  const draft = definitionFromRow(row);
  const bindingIds = bindings.map((binding) => binding.ruleset_id);
  const definition = assertValidPipeline(
    row.slug,
    version,
    draft.stages,
    draft.budget,
    bindingIds.length > 0 ? bindingIds : undefined,
  );
  const now = rulesNowIso(runtime);
  const versionRow: PipelineVersionRow = {
    id: randomId("rpv"),
    tenant_id: tenantId,
    project_id: row.project_id,
    profile_id: row.id,
    slug: row.slug,
    pipeline_version: version,
    seq,
    definition_json: JSON.stringify(definition),
    status: "draft",
    approval_requested_by: null,
    approved_by: null,
    approval_comment: null,
    requested_at: null,
    decided_at: null,
    published_at: null,
    rolled_back_at: null,
    linked_experiment_id: null,
    created_by: actorId ?? null,
    created_at: now,
    activated_at: null,
  };
  const nextDraft = assertValidPipeline(
    row.slug,
    candidateVersion(row.slug, seq + 1),
    draft.stages,
    draft.budget,
    bindingIds.length > 0 ? bindingIds : undefined,
  );
  const updatedProfile: PipelineProfileRow = {
    ...row,
    next_seq: seq + 1,
    draft_definition_json: JSON.stringify(nextDraft),
    updated_at: now,
  };
  await runtime.db.transaction(async (tx) => {
    await tx.run(
      `INSERT INTO rule_pipeline_versions
        (id, tenant_id, project_id, profile_id, slug, pipeline_version, seq, definition_json, status,
         approval_requested_by, approved_by, approval_comment, requested_at, decided_at, published_at, rolled_back_at, linked_experiment_id,
         created_by, created_at, activated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, ?, ?, NULL)`,
      [
        versionRow.id,
        versionRow.tenant_id,
        versionRow.project_id,
        versionRow.profile_id,
        versionRow.slug,
        versionRow.pipeline_version,
        versionRow.seq,
        versionRow.definition_json,
        versionRow.status,
        versionRow.created_by,
        versionRow.created_at,
      ],
    );
    await tx.run(
      `UPDATE rule_pipeline_profiles
       SET next_seq = ?, draft_definition_json = ?, updated_at = ?
       WHERE tenant_id = ? AND id = ?`,
      [updatedProfile.next_seq, updatedProfile.draft_definition_json, now, tenantId, profileId],
    );
  });
  return {
    profile: await serializeProfile(runtime, updatedProfile),
    version: serializeVersion(versionRow, { profile_name: row.name }),
  };
}

export async function submitPipelineApproval(
  runtime: RulesRuntime,
  tenantId: string,
  version: string,
  actorId: string,
): Promise<{ version: PipelineVersionView }> {
  const row = await getPipelineVersionByVersion(runtime, tenantId, version);
  assertPipelineVersionTransition(row.status, "pending_approval");
  const now = rulesNowIso(runtime);
  await runtime.db.run(
    `UPDATE rule_pipeline_versions
     SET status = 'pending_approval', approval_requested_by = ?, requested_at = ?,
         approved_by = NULL, approval_comment = NULL, decided_at = NULL
     WHERE tenant_id = ? AND id = ?`,
    [actorId, now, tenantId, row.id],
  );
  const updated = await getPipelineVersionByVersion(runtime, tenantId, version);
  return { version: serializeVersion(updated) };
}

export async function approvePipelineVersion(
  runtime: RulesRuntime,
  tenantId: string,
  version: string,
  approverId: string,
  comment?: string,
  options: ApprovalActorOptions = {},
): Promise<{ version: PipelineVersionView; event_id?: string }> {
  assertHumanApprovalActor(options);
  const row = await getPipelineVersionByVersion(runtime, tenantId, version);
  assertPipelineVersionTransition(row.status, "published_experiment");
  if (!approverId || approverId.trim() === "") {
    throw new RulesError(422, "invalid_params", "approverId is required");
  }
  const policy = await getProjectApprovalPolicy(runtime.db, tenantId, row.project_id);
  const selfRequested = Boolean(
    row.approval_requested_by && approverId === row.approval_requested_by,
  );
  if (selfRequested && policy.mode !== "self_review") {
    throw new RulesError(
      409,
      "dual_approval_required",
      "The approver must differ from the requester",
    );
  }
  const now = rulesNowIso(runtime);
  await runtime.db.run(
    `UPDATE rule_pipeline_versions
     SET status = 'published_experiment', approved_by = ?, approval_comment = ?,
         decided_at = ?, published_at = ?
     WHERE tenant_id = ? AND id = ?`,
    [approverId, comment ?? null, now, now, tenantId, row.id],
  );
  const updated = await getPipelineVersionByVersion(runtime, tenantId, version);
  let eventId: string | undefined;
  if (runtime.eventBus) {
    const result = await runtime.eventBus.publish({
      type: "rules.pipeline.published",
      tenantId,
      projectId: updated.project_id,
      source: "rules",
      payload: {
        profile_id: updated.profile_id,
        slug: updated.slug,
        pipeline_version: updated.pipeline_version,
        approved_by: approverId,
        published_at: now,
      },
    });
    eventId = result.event.id;
  }
  await appendAudit(runtime.db, {
    tenantId,
    actorId: approverId,
    actorType: "user",
    action: selfRequested ? "rules.pipeline.self_approved" : "rules.pipeline.approved",
    resourceType: "rule_pipeline_version",
    resourceId: updated.pipeline_version,
    detail: {
      project_id: updated.project_id,
      profile_id: updated.profile_id,
      pipeline_version: updated.pipeline_version,
      policy_mode: policy.mode,
      self_approved: selfRequested,
    },
    now: rulesNow(runtime),
  });
  return {
    version: serializeVersion(updated),
    ...(eventId ? { event_id: eventId } : {}),
  };
}

export async function rejectPipelineVersion(
  runtime: RulesRuntime,
  tenantId: string,
  version: string,
  approverId: string,
  comment?: string,
): Promise<{ version: PipelineVersionView }> {
  const row = await getPipelineVersionByVersion(runtime, tenantId, version);
  if (row.status !== "pending_approval") {
    throw new RulesError(
      409,
      "invalid_transition",
      `Pipeline version must be pending_approval (current: ${row.status})`,
    );
  }
  const now = rulesNowIso(runtime);
  await runtime.db.run(
    `UPDATE rule_pipeline_versions
     SET status = 'draft', approved_by = ?, approval_comment = ?, decided_at = ?
     WHERE tenant_id = ? AND id = ?`,
    [approverId, comment ?? null, now, tenantId, row.id],
  );
  const updated = await getPipelineVersionByVersion(runtime, tenantId, version);
  return { version: serializeVersion(updated) };
}

export async function activatePipelineVersion(
  runtime: RulesRuntime,
  tenantId: string,
  profileId: string | null,
  version: string,
): Promise<{ profile: PipelineProfileView; version: PipelineVersionView }> {
  const target = await getPipelineVersionByVersion(runtime, tenantId, version);
  if (profileId !== null && target.profile_id !== profileId) {
    throw new RulesError(404, "pipeline_version_not_found", "Pipeline version not found");
  }
  const profileRow = await runtime.db.get<PipelineProfileRow>(
    "SELECT * FROM rule_pipeline_profiles WHERE tenant_id = ? AND id = ?",
    [tenantId, target.profile_id],
  );
  if (!profileRow) {
    throw new RulesError(404, "pipeline_profile_not_found", "Pipeline profile not found");
  }
  if (target.status !== "active") {
    assertPipelineVersionTransition(target.status, "active");
  }
  const now = rulesNowIso(runtime);
  await runtime.db.transaction(async (tx) => {
    await tx.run(
      `UPDATE rule_pipeline_versions SET status = 'superseded'
       WHERE tenant_id = ? AND profile_id = ? AND status = 'active' AND id <> ?`,
      [tenantId, target.profile_id, target.id],
    );
    await tx.run(
      `UPDATE rule_pipeline_versions SET status = 'active', activated_at = ?
       WHERE tenant_id = ? AND id = ?`,
      [now, tenantId, target.id],
    );
    await tx.run(
      `UPDATE rule_pipeline_profiles SET active_version = ?, updated_at = ?
       WHERE tenant_id = ? AND id = ?`,
      [version, now, tenantId, target.profile_id],
    );
  });
  return {
    profile: await serializeProfile(runtime, {
      ...profileRow,
      active_version: version,
      updated_at: now,
    }),
    version: serializeVersion({ ...target, status: "active", activated_at: now }),
  };
}

export async function rollbackPipelineVersion(
  runtime: RulesRuntime,
  tenantId: string,
  version: string,
  reason?: string,
): Promise<{
  profile: PipelineProfileView;
  version: PipelineVersionView;
  reverted_to: string | null;
  event_id?: string;
}> {
  const target = await getPipelineVersionByVersion(runtime, tenantId, version);
  const profileRow = await runtime.db.get<PipelineProfileRow>(
    "SELECT * FROM rule_pipeline_profiles WHERE tenant_id = ? AND id = ?",
    [tenantId, target.profile_id],
  );
  if (!profileRow) {
    throw new RulesError(404, "pipeline_profile_not_found", "Pipeline profile not found");
  }
  if (target.status === "rolled_back") {
    return {
      profile: await serializeProfile(runtime, profileRow),
      version: serializeVersion(target),
      reverted_to: null,
    };
  }
  if (target.status !== "published_experiment" && target.status !== "active") {
    throw new RulesError(
      409,
      "invalid_transition",
      `Pipeline version cannot be rolled back from ${target.status}`,
    );
  }
  const now = rulesNowIso(runtime);
  let revertedTo: string | null = null;
  await runtime.db.transaction(async (tx) => {
    await tx.run(
      `UPDATE rule_pipeline_versions SET status = 'rolled_back', rolled_back_at = ?, approval_comment = COALESCE(?, approval_comment)
       WHERE tenant_id = ? AND id = ?`,
      [now, reason ?? null, tenantId, target.id],
    );
    if (profileRow.active_version === version) {
      const previous = await tx.get<PipelineVersionRow>(
        `SELECT * FROM rule_pipeline_versions
         WHERE tenant_id = ? AND profile_id = ? AND seq < ? AND status IN ('active', 'superseded')
         ORDER BY seq DESC LIMIT 1`,
        [tenantId, target.profile_id, target.seq],
      );
      if (previous) {
        revertedTo = previous.pipeline_version;
        await tx.run(
          "UPDATE rule_pipeline_versions SET status = 'active', activated_at = ? WHERE tenant_id = ? AND id = ?",
          [now, tenantId, previous.id],
        );
      }
      await tx.run(
        "UPDATE rule_pipeline_profiles SET active_version = ?, updated_at = ? WHERE tenant_id = ? AND id = ?",
        [revertedTo, now, tenantId, target.profile_id],
      );
    }
  });
  const updatedTarget = await getPipelineVersionByVersion(runtime, tenantId, version);
  const updatedProfile = (await runtime.db.get<PipelineProfileRow>(
    "SELECT * FROM rule_pipeline_profiles WHERE tenant_id = ? AND id = ?",
    [tenantId, target.profile_id],
  ))!;
  let eventId: string | undefined;
  if (runtime.eventBus) {
    const result = await runtime.eventBus.publish({
      type: "rules.pipeline.rolled_back",
      tenantId,
      projectId: target.project_id,
      source: "rules",
      payload: {
        profile_id: target.profile_id,
        slug: target.slug,
        pipeline_version: target.pipeline_version,
        reverted_to: revertedTo,
        reason: reason ?? null,
        rolled_back_at: now,
      },
    });
    eventId = result.event.id;
  }
  return {
    profile: await serializeProfile(runtime, updatedProfile),
    version: serializeVersion(updatedTarget),
    reverted_to: revertedTo,
    ...(eventId ? { event_id: eventId } : {}),
  };
}

export async function applyExperimentConcludedToPipeline(
  runtime: RulesRuntime,
  event: VerquaEventEnvelope<unknown>,
): Promise<void> {
  if (!isRecord(event.payload)) return;
  const payload = event.payload;
  const decision = payload.decision;
  if (decision !== "rollout" && decision !== "rollback") return;
  const experimentId = typeof payload.experiment_id === "string" ? payload.experiment_id : "";
  const pipelineVersion =
    typeof payload.pipeline_version === "string" ? payload.pipeline_version : "";
  let row: PipelineVersionRow | undefined;
  if (pipelineVersion) {
    row = await runtime.db.get<PipelineVersionRow>(
      "SELECT * FROM rule_pipeline_versions WHERE tenant_id = ? AND pipeline_version = ?",
      [event.tenantId, pipelineVersion],
    );
  }
  if (!row && experimentId) {
    row = await runtime.db.get<PipelineVersionRow>(
      `SELECT * FROM rule_pipeline_versions
       WHERE tenant_id = ? AND linked_experiment_id = ?
       ORDER BY seq DESC LIMIT 1`,
      [event.tenantId, experimentId],
    );
  }
  if (!row) return;
  if (experimentId && !row.linked_experiment_id) {
    await runtime.db.run(
      "UPDATE rule_pipeline_versions SET linked_experiment_id = ? WHERE tenant_id = ? AND id = ?",
      [experimentId, event.tenantId, row.id],
    );
  }
  if (decision === "rollout") {
    if (payload.activate_winner !== false && row.status === "published_experiment") {
      await activatePipelineVersion(runtime, event.tenantId, row.profile_id, row.pipeline_version);
    }
  } else if (row.status === "published_experiment" || row.status === "active") {
    await rollbackPipelineVersion(
      runtime,
      event.tenantId,
      row.pipeline_version,
      typeof payload.reason === "string" ? payload.reason : undefined,
    );
  }
}

export async function deliveryActivePipelineProfiles(
  runtime: RulesRuntime,
  tenantId: string,
  projectId?: string | null,
): Promise<{
  profiles: PipelineDefinition[];
  experiment_versions: Record<string, PipelineDefinition>;
  etag: string;
}> {
  const resolvedProject = projectId
    ? await resolveRulesProject(runtime.db, tenantId, projectId)
    : null;
  const rows = resolvedProject
    ? await runtime.db.all<PipelineVersionRow>(
        `SELECT * FROM rule_pipeline_versions
         WHERE tenant_id = ? AND project_id = ? AND status IN ('active', 'published_experiment')
         ORDER BY slug ASC, seq ASC`,
        [tenantId, resolvedProject.id],
      )
    : await runtime.db.all<PipelineVersionRow>(
        `SELECT * FROM rule_pipeline_versions
         WHERE tenant_id = ? AND status IN ('active', 'published_experiment')
         ORDER BY project_id ASC, slug ASC, seq ASC`,
        [tenantId],
      );
  const profiles: PipelineDefinition[] = [];
  const experiment_versions: Record<string, PipelineDefinition> = {};
  for (const row of rows) {
    const definition = parseVersionDefinition(row);
    if (row.status === "active") {
      profiles.push(definition);
    } else if (row.status === "published_experiment") {
      experiment_versions[row.pipeline_version] = definition;
    }
  }
  const digestSource = {
    profiles: profiles
      .map((profile) => ({
        pipeline_id: profile.pipeline_id,
        pipeline_version: profile.pipeline_version,
        stages: profile.stages,
        budget: profile.budget ?? null,
        ruleset_bindings: profile.ruleset_bindings ?? [],
      }))
      .sort(
        (left, right) =>
          left.pipeline_id.localeCompare(right.pipeline_id) ||
          left.pipeline_version.localeCompare(right.pipeline_version),
      ),
    experiment_versions: Object.keys(experiment_versions)
      .sort()
      .map((version) => {
        const def = experiment_versions[version]!;
        return {
          pipeline_id: def.pipeline_id,
          pipeline_version: def.pipeline_version,
          stages: def.stages,
          budget: def.budget ?? null,
          ruleset_bindings: def.ruleset_bindings ?? [],
        };
      }),
  };
  const hash = sha256Hex(JSON.stringify(digestSource)).slice(0, 16);
  return { profiles, experiment_versions, etag: `"pls-${hash}"` };
}

function extractTunablesByStage(def: PipelineDefinition): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const stage of def.stages) {
    if (stage.tunables && Object.keys(stage.tunables).length > 0) {
      out[stage.stage_id] = { ...stage.tunables };
    }
  }
  return out;
}

export async function getEligibleOptions(
  runtime: RulesRuntime,
  tenantId: string,
  projectId?: string | null,
): Promise<EligibleOptionsResponse> {
  const project = await resolveRulesProject(runtime.db, tenantId, projectId ?? null);
  const pipelineRows = await runtime.db.all<PipelineVersionRow & { profile_name: string }>(
    `SELECT v.*, p.name AS profile_name
     FROM rule_pipeline_versions v
     LEFT JOIN rule_pipeline_profiles p ON p.id = v.profile_id AND p.tenant_id = v.tenant_id
     WHERE v.tenant_id = ? AND v.project_id = ? AND v.status IN ('published_experiment', 'active')
     ORDER BY v.slug ASC, v.seq DESC`,
    [tenantId, project.id],
  );
  const pipelines: EligiblePipelineOption[] = [];
  const hasActiveDefault = pipelineRows.some(
    (row) => row.slug === DEFAULT_PIPELINE_ID && row.status === "active",
  );
  if (!hasActiveDefault) {
    pipelines.push({
      profile_id: null,
      slug: DEFAULT_PIPELINE_ID,
      name: "系统默认管线",
      version: DEFAULT_PIPELINE_VERSION,
      status: "system_preset",
      is_system_preset: true,
      tunables_by_stage: extractTunablesByStage(DEFAULT_PIPELINE),
    });
  }
  for (const row of pipelineRows) {
    const def = parseVersionDefinition(row);
    pipelines.push({
      profile_id: row.profile_id,
      slug: row.slug,
      name: row.profile_name ?? row.slug,
      version: row.pipeline_version,
      status: row.status,
      is_system_preset: false,
      tunables_by_stage: extractTunablesByStage(def),
    });
  }

  const releaseRows = await runtime.db.all<RuleReleaseRow & { ruleset_name: string }>(
    `SELECT r.*, s.name AS ruleset_name
     FROM rule_releases r
     LEFT JOIN rule_sets s ON s.id = r.ruleset_id AND s.tenant_id = r.tenant_id
     WHERE r.tenant_id = ? AND r.project_id = ? AND r.status IN ('published_experiment', 'active')
     ORDER BY r.ruleset_slug ASC, r.seq DESC`,
    [tenantId, project.id],
  );
  const rulesets: EligibleRulesetOption[] = releaseRows.map((row) => ({
    ruleset_id: row.ruleset_id,
    ruleset_slug: row.ruleset_slug,
    ruleset_name: row.ruleset_name ?? row.ruleset_slug,
    ruleset_version: row.ruleset_version,
    status: row.status,
  }));
  return { pipelines, rulesets };
}
