import { randomId } from "@verqua/platform";
import { sha256Hex } from "@verqua/shared";
import {
  DEFAULT_PIPELINE,
  PIPELINE_ID_PATTERN,
  PipelineDefinitionError,
  clonePipelineDefinition,
  validatePipelineDefinition,
  type PipelineDefinition,
  type PipelineStageDefinition,
} from "@verqua/runtime";
import { RulesError } from "./errors.js";
import {
  isRecord,
  resolveRulesProject,
  rulesNowIso,
  safeJson,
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
  created_by: string | null;
  created_at: string;
  activated_at: string | null;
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
  created_at: string;
  updated_at: string;
}

export interface PipelineVersionView {
  id: string;
  profile_id: string;
  project_id: string;
  slug: string;
  pipeline_version: string;
  seq: number;
  status: string;
  definition: PipelineDefinition;
  created_by: string | null;
  created_at: string;
  activated_at: string | null;
}

function candidateVersion(slug: string, seq: number): string {
  return `pl-${slug}-v${seq}`;
}

function assertValidPipeline(
  slug: string,
  version: string,
  stages: unknown,
  budget: unknown,
): PipelineDefinition {
  try {
    return validatePipelineDefinition({
      schema_version: "1.0",
      pipeline_id: slug,
      pipeline_version: version,
      stages,
      ...(budget !== undefined && budget !== null ? { budget } : {}),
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
  const stages = Array.isArray(raw.stages) ? raw.stages : clonePipelineDefinition(DEFAULT_PIPELINE).stages;
  const budget = raw.budget;
  return assertValidPipeline(
    row.slug,
    candidateVersion(row.slug, Number(row.next_seq ?? 1)),
    stages,
    budget,
  );
}

function serializeProfile(row: PipelineProfileRow): PipelineProfileView {
  const draft = definitionFromRow(row);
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
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function parseVersionDefinition(row: PipelineVersionRow): PipelineDefinition {
  const raw = safeJson<unknown>(row.definition_json, null);
  try {
    return validatePipelineDefinition(raw);
  } catch {
    throw new RulesError(500, "corrupt_pipeline_version", `pipeline version ${row.pipeline_version} is invalid`);
  }
}

function serializeVersion(row: PipelineVersionRow): PipelineVersionView {
  return {
    id: row.id,
    profile_id: row.profile_id,
    project_id: row.project_id,
    slug: row.slug,
    pipeline_version: row.pipeline_version,
    seq: Number(row.seq),
    status: row.status,
    definition: parseVersionDefinition(row),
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
  return rows.map(serializeProfile);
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
  return serializeProfile(row);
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
  const stages = source.stages !== undefined ? source.stages : clonePipelineDefinition(DEFAULT_PIPELINE).stages;
  const budget = source.budget;
  const draft = assertValidPipeline(slug, candidateVersion(slug, 1), stages, budget);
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
  return serializeProfile(row);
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
  return serializeProfile({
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
  return rows.map(serializeVersion);
}

export async function publishPipelineProfile(
  runtime: RulesRuntime,
  tenantId: string,
  profileId: string,
  input: { created_by?: string } = {},
): Promise<{ profile: PipelineProfileView; version: PipelineVersionView }> {
  const row = await runtime.db.get<PipelineProfileRow>(
    "SELECT * FROM rule_pipeline_profiles WHERE tenant_id = ? AND id = ?",
    [tenantId, profileId],
  );
  if (!row) throw new RulesError(404, "pipeline_profile_not_found", "Pipeline profile not found");
  const seq = Number(row.next_seq ?? 1);
  const version = candidateVersion(row.slug, seq);
  const draft = definitionFromRow(row);
  const definition = assertValidPipeline(row.slug, version, draft.stages, draft.budget);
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
    status: "active",
    created_by: input.created_by ?? null,
    created_at: now,
    activated_at: now,
  };
  let updatedProfile: PipelineProfileRow = {
    ...row,
    active_version: version,
    next_seq: seq + 1,
    draft_definition_json: JSON.stringify(definition),
    updated_at: now,
  };
  await runtime.db.transaction(async (tx) => {
    await tx.run(
      `UPDATE rule_pipeline_versions SET status = 'superseded'
       WHERE tenant_id = ? AND profile_id = ? AND status = 'active'`,
      [tenantId, profileId],
    );
    await tx.run(
      `INSERT INTO rule_pipeline_versions
        (id, tenant_id, project_id, profile_id, slug, pipeline_version, seq, definition_json, status, created_by, created_at, activated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        versionRow.activated_at,
      ],
    );
    await tx.run(
      `UPDATE rule_pipeline_profiles
       SET active_version = ?, next_seq = ?, draft_definition_json = ?, updated_at = ?
       WHERE tenant_id = ? AND id = ?`,
      [
        updatedProfile.active_version,
        updatedProfile.next_seq,
        updatedProfile.draft_definition_json,
        updatedProfile.updated_at,
        tenantId,
        profileId,
      ],
    );
  });
  updatedProfile = {
    ...updatedProfile,
    draft_definition_json: JSON.stringify(
      assertValidPipeline(row.slug, candidateVersion(row.slug, seq + 1), definition.stages, definition.budget),
    ),
  };
  return {
    profile: serializeProfile(updatedProfile),
    version: serializeVersion(versionRow),
  };
}

export async function activatePipelineVersion(
  runtime: RulesRuntime,
  tenantId: string,
  profileId: string,
  version: string,
): Promise<{ profile: PipelineProfileView; version: PipelineVersionView }> {
  const row = await runtime.db.get<PipelineProfileRow>(
    "SELECT * FROM rule_pipeline_profiles WHERE tenant_id = ? AND id = ?",
    [tenantId, profileId],
  );
  if (!row) throw new RulesError(404, "pipeline_profile_not_found", "Pipeline profile not found");
  const target = await runtime.db.get<PipelineVersionRow>(
    "SELECT * FROM rule_pipeline_versions WHERE tenant_id = ? AND profile_id = ? AND pipeline_version = ?",
    [tenantId, profileId, version],
  );
  if (!target) throw new RulesError(404, "pipeline_version_not_found", "Pipeline version not found");
  const now = rulesNowIso(runtime);
  await runtime.db.transaction(async (tx) => {
    await tx.run(
      `UPDATE rule_pipeline_versions SET status = 'superseded'
       WHERE tenant_id = ? AND profile_id = ? AND status = 'active'`,
      [tenantId, profileId],
    );
    await tx.run(
      `UPDATE rule_pipeline_versions SET status = 'active', activated_at = ?
       WHERE tenant_id = ? AND id = ?`,
      [now, tenantId, target.id],
    );
    await tx.run(
      `UPDATE rule_pipeline_profiles SET active_version = ?, updated_at = ?
       WHERE tenant_id = ? AND id = ?`,
      [version, now, tenantId, profileId],
    );
  });
  return {
    profile: serializeProfile({ ...row, active_version: version, updated_at: now }),
    version: serializeVersion({ ...target, status: "active", activated_at: now }),
  };
}

export async function deliveryActivePipelineProfiles(
  runtime: RulesRuntime,
  tenantId: string,
  projectId?: string | null,
): Promise<{ profiles: PipelineDefinition[]; etag: string }> {
  const resolvedProject = projectId
    ? await resolveRulesProject(runtime.db, tenantId, projectId)
    : null;
  const rows = resolvedProject
    ? await runtime.db.all<PipelineVersionRow>(
        `SELECT * FROM rule_pipeline_versions
         WHERE tenant_id = ? AND project_id = ? AND status = 'active'
         ORDER BY slug ASC, pipeline_version ASC`,
        [tenantId, resolvedProject.id],
      )
    : await runtime.db.all<PipelineVersionRow>(
        `SELECT * FROM rule_pipeline_versions
         WHERE tenant_id = ? AND status = 'active'
         ORDER BY project_id ASC, slug ASC, pipeline_version ASC`,
        [tenantId],
      );
  const profiles: PipelineDefinition[] = [];
  for (const row of rows) {
    const definition = parseVersionDefinition(row);
    profiles.push(definition);
  }
  const hash = sha256Hex(
    JSON.stringify(
      profiles
        .map((profile) => ({
          pipeline_id: profile.pipeline_id,
          pipeline_version: profile.pipeline_version,
          stages: profile.stages,
          budget: profile.budget ?? null,
        }))
        .sort((left, right) =>
          left.pipeline_id.localeCompare(right.pipeline_id) ||
          left.pipeline_version.localeCompare(right.pipeline_version),
        ),
    ),
  ).slice(0, 16);
  return { profiles, etag: `"pls-${hash}"` };
}
