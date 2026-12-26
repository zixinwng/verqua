import {
  getProjectApprovalPolicy,
  randomId,
  safeJsonParse,
  type AiAnswerProfileRow,
  type AiAnswerVersionRow,
  type PlatformDatabase,
} from "@verqua/platform";
import {
  DEFAULT_AI_ANSWER_GUARDRAILS,
  DEFAULT_SYSTEM_PROMPT,
  DEFAULT_TRIGGER_POLICY,
  DEFAULT_USER_TEMPLATE,
  type AiAnswerContextStrategy,
  type AiAnswerGuardrailsConfig,
  type AiAnswerModelConfig,
  type TriggerPolicyConfig,
} from "@verqua/runtime";
import { AiAnswerError, serializeVersion, type AiAnswerVersionDto } from "./service.js";

async function writeAudit(
  db: PlatformDatabase,
  input: {
    tenantId: string;
    actorId: string;
    actorType: string;
    action: string;
    resourceId: string;
    detail: Record<string, unknown>;
    nowIso: string;
  },
) {
  await db.run(
    `INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, resource_type, resource_id, detail, created_at)
     VALUES (?, ?, ?, ?, ?, 'ai_answer_version', ?, ?, ?)`,
    [
      randomId("aud"),
      input.tenantId,
      input.actorId,
      input.actorType,
      input.action,
      input.resourceId,
      JSON.stringify(input.detail),
      input.nowIso,
    ],
  );
}

export async function listVersions(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  profileId: string,
): Promise<AiAnswerVersionDto[]> {
  const rows = await db.all<AiAnswerVersionRow>(
    `SELECT * FROM ai_answer_versions
     WHERE tenant_id = ? AND project_id = ? AND profile_id = ?
     ORDER BY seq DESC`,
    [tenantId, projectId, profileId],
  );
  return rows.map(serializeVersion);
}

export async function getVersion(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  versionId: string,
): Promise<AiAnswerVersionDto> {
  const row = await db.get<AiAnswerVersionRow>(
    `SELECT * FROM ai_answer_versions
     WHERE id = ? AND tenant_id = ? AND project_id = ?`,
    [versionId, tenantId, projectId],
  );
  if (!row) throw new AiAnswerError(404, "version_not_found", "AI Answer version not found");
  return serializeVersion(row);
}

export async function createVersion(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  profileId: string,
  actorId: string,
  body: Record<string, unknown>,
  now = new Date(),
): Promise<AiAnswerVersionDto> {
  const profile = await db.get<AiAnswerProfileRow>(
    `SELECT * FROM ai_answer_profiles
     WHERE id = ? AND tenant_id = ? AND project_id = ?`,
    [profileId, tenantId, projectId],
  );
  if (!profile) throw new AiAnswerError(404, "profile_not_found", "AI Answer profile not found");

  const maxRow = await db.get<{ max_seq: number | null }>(
    `SELECT MAX(seq) AS max_seq FROM ai_answer_versions WHERE profile_id = ?`,
    [profileId],
  );
  const seq = (Number(maxRow?.max_seq ?? 0) || 0) + 1;
  const version = `ap-${profile.slug}-v${seq}`;
  const id = randomId("aav");
  const nowIso = now.toISOString();

  const systemPrompt =
    typeof body.system_prompt === "string" && body.system_prompt.trim()
      ? body.system_prompt
      : DEFAULT_SYSTEM_PROMPT;
  const userTemplate =
    typeof body.user_template === "string" && body.user_template.trim()
      ? body.user_template
      : DEFAULT_USER_TEMPLATE;
  const contextStrategy: AiAnswerContextStrategy =
    body.context_strategy && typeof body.context_strategy === "object"
      ? (body.context_strategy as AiAnswerContextStrategy)
      : {};
  const modelConfig: AiAnswerModelConfig =
    body.model_config && typeof body.model_config === "object"
      ? (body.model_config as AiAnswerModelConfig)
      : { temperature: 0.2, max_tokens: 512 };
  const triggerSnapshot: TriggerPolicyConfig = {
    ...DEFAULT_TRIGGER_POLICY,
    ...safeJsonParse<TriggerPolicyConfig>(profile.trigger_policy_json, {}),
    ...(body.trigger_policy_snapshot && typeof body.trigger_policy_snapshot === "object"
      ? (body.trigger_policy_snapshot as TriggerPolicyConfig)
      : {}),
  };
  const guardrailsSnapshot: AiAnswerGuardrailsConfig = {
    ...DEFAULT_AI_ANSWER_GUARDRAILS,
    ...safeJsonParse<AiAnswerGuardrailsConfig>(profile.guardrails_json, {}),
    ...(body.guardrails_snapshot && typeof body.guardrails_snapshot === "object"
      ? (body.guardrails_snapshot as AiAnswerGuardrailsConfig)
      : {}),
  };

  await db.run(
    `INSERT INTO ai_answer_versions
      (id, tenant_id, project_id, profile_id, version, seq, status,
       system_prompt, user_template, context_strategy_json, model_config_json,
       trigger_policy_snapshot_json, guardrails_snapshot_json,
       created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      tenantId,
      projectId,
      profileId,
      version,
      seq,
      systemPrompt,
      userTemplate,
      JSON.stringify(contextStrategy),
      JSON.stringify(modelConfig),
      JSON.stringify(triggerSnapshot),
      JSON.stringify(guardrailsSnapshot),
      actorId,
      nowIso,
      nowIso,
    ],
  );
  await writeAudit(db, {
    tenantId,
    actorId,
    actorType: "user",
    action: "ai_answer.version_created",
    resourceId: id,
    detail: { project_id: projectId, profile_id: profileId, version },
    nowIso,
  });
  return getVersion(db, tenantId, projectId, id);
}

export interface VersionFieldDiff {
  field: string;
  changed: boolean;
  before: unknown;
  after: unknown;
}

export interface VersionDiffResult {
  target_version: string;
  base_version: string | null;
  changed_count: number;
  fields: VersionFieldDiff[];
  system_prompt_lines: Array<{ kind: "same" | "add" | "remove"; line: string }>;
}

function diffLines(before: string, after: string) {
  const bLines = before.split("\n");
  const aLines = after.split("\n");
  const bSet = new Set(bLines);
  const aSet = new Set(aLines);
  const out: Array<{ kind: "same" | "add" | "remove"; line: string }> = [];
  for (const line of bLines) {
    if (aSet.has(line)) out.push({ kind: "same", line });
    else out.push({ kind: "remove", line });
  }
  for (const line of aLines) {
    if (!bSet.has(line)) out.push({ kind: "add", line });
  }
  return out;
}

export async function diffVersions(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  profileId: string,
  versionId: string,
  against: string | null,
): Promise<VersionDiffResult> {
  const target = await getVersion(db, tenantId, projectId, versionId);
  let base: AiAnswerVersionDto | null = null;
  if (against === "active") {
    const profile = await db.get<AiAnswerProfileRow>(
      `SELECT * FROM ai_answer_profiles WHERE id = ? AND tenant_id = ? AND project_id = ?`,
      [profileId, tenantId, projectId],
    );
    if (profile?.active_version_id) {
      base = await getVersion(db, tenantId, projectId, profile.active_version_id).catch(() => null);
    }
  } else if (against) {
    base = await getVersion(db, tenantId, projectId, against).catch(() => null);
  }

  const compare = (field: string, before: unknown, after: unknown): VersionFieldDiff => ({
    field,
    changed: JSON.stringify(before) !== JSON.stringify(after),
    before,
    after,
  });

  const fields: VersionFieldDiff[] = [
    compare("system_prompt", base?.system_prompt ?? "", target.system_prompt),
    compare("user_template", base?.user_template ?? "", target.user_template),
    compare("context_strategy", base?.context_strategy ?? {}, target.context_strategy),
    compare("model_config", base?.model_config ?? {}, target.model_config),
    compare(
      "trigger_policy_snapshot",
      base?.trigger_policy_snapshot ?? {},
      target.trigger_policy_snapshot,
    ),
    compare("guardrails_snapshot", base?.guardrails_snapshot ?? {}, target.guardrails_snapshot),
  ];

  return {
    target_version: target.version,
    base_version: base?.version ?? null,
    changed_count: fields.filter((f) => f.changed).length,
    fields,
    system_prompt_lines: diffLines(base?.system_prompt ?? "", target.system_prompt),
  };
}

export async function submitVersionForApproval(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  versionId: string,
  actorId: string,
  now = new Date(),
): Promise<{ item: AiAnswerVersionDto; auto_admitted: boolean }> {
  const row = await db.get<AiAnswerVersionRow>(
    `SELECT * FROM ai_answer_versions WHERE id = ? AND tenant_id = ? AND project_id = ?`,
    [versionId, tenantId, projectId],
  );
  if (!row) throw new AiAnswerError(404, "version_not_found", "AI Answer version not found");
  if (row.status !== "draft" && row.status !== "rejected") {
    throw new AiAnswerError(
      409,
      "invalid_transition",
      `cannot submit version in status "${row.status}"`,
    );
  }
  const policy = await getProjectApprovalPolicy(db, tenantId, projectId);
  const nowIso = now.toISOString();
  const autoAdmitted = policy.mode === "gate_auto_admit" && row.gate_status === "passed";
  const nextStatus = autoAdmitted ? "approved" : "pending_approval";

  await db.run(
    `UPDATE ai_answer_versions
     SET status = ?, submitted_by = ?, submitted_at = ?,
         approved_by = ?, approved_at = ?, updated_at = ?
     WHERE id = ?`,
    [
      nextStatus,
      actorId,
      nowIso,
      autoAdmitted ? "gate_auto_admit" : null,
      autoAdmitted ? nowIso : null,
      nowIso,
      versionId,
    ],
  );
  await writeAudit(db, {
    tenantId,
    actorId,
    actorType: "user",
    action: autoAdmitted ? "ai_answer.version_auto_admitted" : "ai_answer.version_submitted",
    resourceId: versionId,
    detail: { project_id: projectId, version: row.version, policy_mode: policy.mode },
    nowIso,
  });
  return { item: await getVersion(db, tenantId, projectId, versionId), auto_admitted: autoAdmitted };
}

export async function approveVersion(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  versionId: string,
  actorId: string,
  reviewNote: string | null,
  now = new Date(),
): Promise<AiAnswerVersionDto> {
  const row = await db.get<AiAnswerVersionRow>(
    `SELECT * FROM ai_answer_versions WHERE id = ? AND tenant_id = ? AND project_id = ?`,
    [versionId, tenantId, projectId],
  );
  if (!row) throw new AiAnswerError(404, "version_not_found", "AI Answer version not found");
  if (row.status !== "pending_approval") {
    throw new AiAnswerError(
      409,
      "invalid_transition",
      `cannot approve version in status "${row.status}"`,
    );
  }
  const policy = await getProjectApprovalPolicy(db, tenantId, projectId);
  if (policy.mode === "dual_review" && row.submitted_by && row.submitted_by === actorId) {
    throw new AiAnswerError(
      403,
      "self_approval_forbidden",
      "dual_review policy forbids the submitter from approving their own version",
    );
  }
  const nowIso = now.toISOString();
  await db.run(
    `UPDATE ai_answer_versions
     SET status = 'approved', approved_by = ?, approved_at = ?, review_note = ?, updated_at = ?
     WHERE id = ?`,
    [actorId, nowIso, reviewNote, nowIso, versionId],
  );
  await writeAudit(db, {
    tenantId,
    actorId,
    actorType: "user",
    action: "ai_answer.version_approved",
    resourceId: versionId,
    detail: { project_id: projectId, version: row.version, policy_mode: policy.mode },
    nowIso,
  });
  return getVersion(db, tenantId, projectId, versionId);
}

export async function rejectVersion(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  versionId: string,
  actorId: string,
  reviewNote: string | null,
  now = new Date(),
): Promise<AiAnswerVersionDto> {
  const row = await db.get<AiAnswerVersionRow>(
    `SELECT * FROM ai_answer_versions WHERE id = ? AND tenant_id = ? AND project_id = ?`,
    [versionId, tenantId, projectId],
  );
  if (!row) throw new AiAnswerError(404, "version_not_found", "AI Answer version not found");
  if (row.status !== "pending_approval") {
    throw new AiAnswerError(
      409,
      "invalid_transition",
      `cannot reject version in status "${row.status}"`,
    );
  }
  const nowIso = now.toISOString();
  await db.run(
    `UPDATE ai_answer_versions
     SET status = 'rejected', rejected_by = ?, rejected_at = ?, review_note = ?, updated_at = ?
     WHERE id = ?`,
    [actorId, nowIso, reviewNote, nowIso, versionId],
  );
  await writeAudit(db, {
    tenantId,
    actorId,
    actorType: "user",
    action: "ai_answer.version_rejected",
    resourceId: versionId,
    detail: { project_id: projectId, version: row.version, review_note: reviewNote },
    nowIso,
  });
  return getVersion(db, tenantId, projectId, versionId);
}

export async function publishVersion(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  profileId: string,
  versionId: string,
  target: "active" | "published_experiment",
  actorId: string,
  now = new Date(),
): Promise<AiAnswerVersionDto> {
  const row = await db.get<AiAnswerVersionRow>(
    `SELECT * FROM ai_answer_versions
     WHERE id = ? AND tenant_id = ? AND project_id = ? AND profile_id = ?`,
    [versionId, tenantId, projectId, profileId],
  );
  if (!row) throw new AiAnswerError(404, "version_not_found", "AI Answer version not found");
  if (
    row.status !== "approved" &&
    row.status !== "published_experiment" &&
    row.status !== "active"
  ) {
    throw new AiAnswerError(
      409,
      "invalid_transition",
      `version must be approved before publishing (current: "${row.status}")`,
    );
  }
  const nowIso = now.toISOString();
  if (target === "active") {
    await db.run(
      `UPDATE ai_answer_versions
       SET status = 'published_experiment', updated_at = ?
       WHERE profile_id = ? AND status = 'active' AND id != ?`,
      [nowIso, profileId, versionId],
    );
    await db.run(
      `UPDATE ai_answer_profiles
       SET active_version_id = ?, active_version = ?, updated_at = ?
       WHERE id = ?`,
      [versionId, row.version, nowIso, profileId],
    );
  }
  await db.run(
    `UPDATE ai_answer_versions
     SET status = ?, published_at = COALESCE(published_at, ?), updated_at = ?
     WHERE id = ?`,
    [target, nowIso, nowIso, versionId],
  );
  await writeAudit(db, {
    tenantId,
    actorId,
    actorType: "user",
    action: target === "active" ? "ai_answer.version_activated" : "ai_answer.version_published_exp",
    resourceId: versionId,
    detail: { project_id: projectId, profile_id: profileId, version: row.version, target },
    nowIso,
  });
  return getVersion(db, tenantId, projectId, versionId);
}

export async function rollbackVersion(
  db: PlatformDatabase,
  tenantId: string,
  projectId: string,
  profileId: string,
  targetVersionId: string,
  actorId: string,
  now = new Date(),
): Promise<AiAnswerVersionDto> {
  return publishVersion(db, tenantId, projectId, profileId, targetVersionId, "active", actorId, now);
}
