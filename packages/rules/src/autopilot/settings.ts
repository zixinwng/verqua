import { randomId, resolveRuntimeLlmClient } from "@verqua/platform";
import {
  AUTOPILOT_MODES,
  type AutopilotMode,
} from "../db/schema.shared.js";
import {
  resolveRulesProject,
  rulesNowIso,
  safeJson,
  type RuleAutopilotSettingsRow,
  type RulesRuntime,
} from "../model.js";
import { RulesError } from "../errors.js";

export function isAutopilotMode(value: unknown): value is AutopilotMode {
  return (
    typeof value === "string" &&
    (AUTOPILOT_MODES as readonly string[]).includes(value)
  );
}

export interface AutopilotSettingsRecord {
  project_id: string;
  mode: AutopilotMode;
  last_patrol_at: string | null;
  last_patrol_summary: Record<string, unknown> | null;
  llm_available: boolean;
  updated_at: string | null;
}

async function settingsRow(
  runtime: RulesRuntime,
  tenantId: string,
  projectId: string,
): Promise<RuleAutopilotSettingsRow | undefined> {
  return runtime.db.get<RuleAutopilotSettingsRow>(
    "SELECT * FROM rule_autopilot_settings WHERE tenant_id = ? AND project_id = ?",
    [tenantId, projectId],
  );
}

function serializeSettings(
  runtime: RulesRuntime,
  projectId: string,
  row: RuleAutopilotSettingsRow | undefined,
  llmAvailable: boolean,
): AutopilotSettingsRecord {
  return {
    project_id: projectId,
    mode: isAutopilotMode(row?.mode) ? row.mode : "suggest",
    last_patrol_at: row?.last_patrol_at ?? null,
    last_patrol_summary: row?.last_patrol_summary_json
      ? safeJson<Record<string, unknown> | null>(row.last_patrol_summary_json, null)
      : null,
    llm_available: llmAvailable,
    updated_at: row?.updated_at ?? null,
  };
}

export async function getAutopilotSettings(
  runtime: RulesRuntime,
  tenantId: string,
  projectIdOrSlug: string | undefined,
): Promise<AutopilotSettingsRecord> {
  const project = await resolveRulesProject(runtime.db, tenantId, projectIdOrSlug);
  const row = await settingsRow(runtime, tenantId, project.id);
  const client = await resolveRuntimeLlmClient(runtime, tenantId);
  return serializeSettings(runtime, project.id, row, Boolean(client));
}

export async function updateAutopilotSettings(
  runtime: RulesRuntime,
  tenantId: string,
  input: { project_id?: string; mode: unknown; actor_id?: string },
): Promise<AutopilotSettingsRecord> {
  if (!isAutopilotMode(input.mode)) {
    throw new RulesError(
      422,
      "invalid_params",
      "mode must be one of suggest, semi_auto, guarded_auto",
    );
  }
  const project = await resolveRulesProject(runtime.db, tenantId, input.project_id);
  const existing = await settingsRow(runtime, tenantId, project.id);
  const now = rulesNowIso(runtime);
  if (existing) {
    await runtime.db.run(
      `UPDATE rule_autopilot_settings
       SET mode = ?, updated_by = ?, updated_at = ?
       WHERE tenant_id = ? AND project_id = ?`,
      [input.mode, input.actor_id ?? existing.updated_by, now, tenantId, project.id],
    );
  } else {
    await runtime.db.run(
      `INSERT INTO rule_autopilot_settings
         (id, tenant_id, project_id, mode, last_patrol_at, last_patrol_summary_json,
          updated_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, ?)`,
      [
        randomId("aps"),
        tenantId,
        project.id,
        input.mode,
        input.actor_id ?? null,
        now,
        now,
      ],
    );
  }
  return serializeSettings(
    runtime,
    project.id,
    await settingsRow(runtime, tenantId, project.id),
    Boolean(await resolveRuntimeLlmClient(runtime, tenantId)),
  );
}

export async function recordAutopilotPatrol(
  runtime: RulesRuntime,
  tenantId: string,
  projectId: string,
  summary: Record<string, unknown>,
  actorId?: string,
): Promise<AutopilotSettingsRecord> {
  const existing = await settingsRow(runtime, tenantId, projectId);
  const now = rulesNowIso(runtime);
  if (existing) {
    await runtime.db.run(
      `UPDATE rule_autopilot_settings
       SET last_patrol_at = ?, last_patrol_summary_json = ?, updated_by = ?, updated_at = ?
       WHERE tenant_id = ? AND project_id = ?`,
      [now, JSON.stringify(summary), actorId ?? existing.updated_by, now, tenantId, projectId],
    );
  } else {
    await runtime.db.run(
      `INSERT INTO rule_autopilot_settings
         (id, tenant_id, project_id, mode, last_patrol_at, last_patrol_summary_json,
          updated_by, created_at, updated_at)
       VALUES (?, ?, ?, 'suggest', ?, ?, ?, ?, ?)`,
      [
        randomId("aps"),
        tenantId,
        projectId,
        now,
        JSON.stringify(summary),
        actorId ?? null,
        now,
        now,
      ],
    );
  }
  return serializeSettings(
    runtime,
    projectId,
    await settingsRow(runtime, tenantId, projectId),
    Boolean(await resolveRuntimeLlmClient(runtime, tenantId)),
  );
}

export async function getAutopilotSettingsRaw(
  runtime: RulesRuntime,
  tenantId: string,
  projectId: string,
): Promise<AutopilotSettingsRecord> {
  const row = await settingsRow(runtime, tenantId, projectId);
  const client = await resolveRuntimeLlmClient(runtime, tenantId);
  return serializeSettings(runtime, projectId, row, Boolean(client));
}
