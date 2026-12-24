import {
  appendAudit,
  decryptSecret,
  encryptSecret,
  randomId,
  type AuthActor,
} from "@verqua/platform";
import type { MetricGranularity } from "@verqua/shared";
import { TEL_METRIC_SOURCES } from "./db/schema.shared.js";
import { TelemetryError } from "./errors.js";
import { assertHumanAdmin } from "./keys.js";
import { normalizeMetricsWindow } from "./metrics.js";
import {
  isRecord,
  runtimeNow,
  safeJson,
  serializeSource,
  serializeSyncRun,
  type TelemetryRuntime,
  type TelemetrySourceDto,
  type TelMetricsSourceRow,
  type TelMetricsSyncRunRow,
} from "./model.js";
import { createDefaultTelemetryRegistry, type TelemetryProviderRegistry } from "./providers.js";

export interface SourceSecretsInput {
  [key: string]: unknown;
}

export async function encryptSourceSecrets(
  runtime: TelemetryRuntime,
  secrets: unknown,
): Promise<string> {
  if (!isRecord(secrets)) {
    throw new TelemetryError(422, "invalid_params", "secrets must be an object");
  }
  if (!runtime.encryptionKey) {
    throw new TelemetryError(
      500,
      "encryption_key_missing",
      "Encryption key is required to store source secrets",
    );
  }
  return encryptSecret(runtime.encryptionKey, JSON.stringify(secrets));
}

export async function decryptSourceSecrets(
  runtime: TelemetryRuntime,
  encrypted: string | null,
): Promise<Record<string, unknown> | null> {
  if (!encrypted) return null;
  if (!runtime.encryptionKey) {
    throw new TelemetryError(
      500,
      "encryption_key_missing",
      "Encryption key is required to decrypt source secrets",
    );
  }
  let json: string;
  try {
    json = await decryptSecret(runtime.encryptionKey, encrypted);
  } catch {
    throw new TelemetryError(500, "source_secrets_invalid", "Failed to decrypt source secrets");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new TelemetryError(500, "source_secrets_invalid", "Stored source secrets are invalid");
  }
  if (!isRecord(parsed)) {
    throw new TelemetryError(500, "source_secrets_invalid", "Stored source secrets are invalid");
  }
  return parsed;
}

async function getSourceRow(
  runtime: TelemetryRuntime,
  tenantId: string,
  sourceId: string,
): Promise<TelMetricsSourceRow> {
  const row = await runtime.db.get<TelMetricsSourceRow>(
    "SELECT * FROM tel_metrics_sources WHERE id = ? AND tenant_id = ?",
    [sourceId, tenantId],
  );
  if (!row) {
    throw new TelemetryError(404, "source_not_found", "Telemetry source not found");
  }
  return row;
}

function validateName(name: unknown): string {
  if (typeof name !== "string" || !name.trim()) {
    throw new TelemetryError(422, "invalid_params", "name is required");
  }
  const trimmed = name.trim();
  if (trimmed.length > 120) {
    throw new TelemetryError(422, "invalid_params", "name exceeds 120 characters");
  }
  return trimmed;
}

export async function createTelemetrySource(
  runtime: TelemetryRuntime,
  registry: TelemetryProviderRegistry,
  input: {
    tenantId: string;
    projectId: string;
    name: string;
    kind: string;
    config: unknown;
    secrets?: unknown;
    actor: AuthActor;
  },
): Promise<TelemetrySourceDto> {
  const userId = assertHumanAdmin(input.actor);
  const name = validateName(input.name);
  if (typeof input.kind !== "string" || !input.kind.trim()) {
    throw new TelemetryError(422, "invalid_params", "kind is required");
  }
  if (!isRecord(input.config)) {
    throw new TelemetryError(422, "invalid_params", "config must be an object");
  }
  const provider = registry.getPullProvider(input.kind.trim());
  provider.validateConfig(input.config);
  const conflict = await runtime.db.get<{ id: string }>(
    "SELECT id FROM tel_metrics_sources WHERE tenant_id = ? AND project_id = ? AND name = ?",
    [input.tenantId, input.projectId, name],
  );
  if (conflict) {
    throw new TelemetryError(409, "source_name_conflict", "A source with this name already exists");
  }
  const encryptedSecrets =
    input.secrets === undefined || input.secrets === null
      ? null
      : await encryptSourceSecrets(runtime, input.secrets);
  const id = randomId("tms");
  const at = runtimeNow(runtime);
  await runtime.db.run(
    `INSERT INTO tel_metrics_sources
       (id, tenant_id, project_id, name, kind, config_json, encrypted_secrets, status,
        watermark, last_sync_at, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', NULL, NULL, ?, ?, ?)`,
    [
      id,
      input.tenantId,
      input.projectId,
      name,
      input.kind.trim(),
      JSON.stringify(input.config),
      encryptedSecrets,
      userId,
      at,
      at,
    ],
  );
  await appendAudit(runtime.db, {
    tenantId: input.tenantId,
    actorId: userId,
    actorType: "user",
    action: "telemetry.source.created",
    resourceType: "telemetry_source",
    resourceId: id,
    detail: { project_id: input.projectId, name, kind: input.kind.trim() },
    now: runtime.now ? runtime.now() : new Date(),
  });
  return serializeSource(await getSourceRow(runtime, input.tenantId, id));
}

export async function listTelemetrySources(
  runtime: TelemetryRuntime,
  tenantId: string,
  projectId?: string,
): Promise<TelemetrySourceDto[]> {
  const rows = projectId
    ? await runtime.db.all<TelMetricsSourceRow>(
        `SELECT * FROM tel_metrics_sources
         WHERE tenant_id = ? AND project_id = ?
         ORDER BY created_at DESC, id DESC`,
        [tenantId, projectId],
      )
    : await runtime.db.all<TelMetricsSourceRow>(
        `SELECT * FROM tel_metrics_sources
         WHERE tenant_id = ?
         ORDER BY created_at DESC, id DESC`,
        [tenantId],
      );
  return rows.map(serializeSource);
}

export async function getTelemetrySource(
  runtime: TelemetryRuntime,
  tenantId: string,
  sourceId: string,
): Promise<TelemetrySourceDto> {
  return serializeSource(await getSourceRow(runtime, tenantId, sourceId));
}

export async function updateDraftTelemetrySource(
  runtime: TelemetryRuntime,
  registry: TelemetryProviderRegistry,
  input: {
    tenantId: string;
    sourceId: string;
    name?: unknown;
    config?: unknown;
    secrets?: unknown;
    actor: AuthActor;
  },
): Promise<TelemetrySourceDto> {
  const userId = assertHumanAdmin(input.actor);
  const row = await getSourceRow(runtime, input.tenantId, input.sourceId);
  if (row.status === "active") {
    throw new TelemetryError(
      409,
      "change_request_required",
      "Active telemetry sources can only be modified through an approved change request",
    );
  }
  const provider = registry.getPullProvider(row.kind);
  const sets: string[] = [];
  const params: unknown[] = [];
  const changed: string[] = [];
  if (input.name !== undefined) {
    const name = validateName(input.name);
    const conflict = await runtime.db.get<{ id: string }>(
      `SELECT id FROM tel_metrics_sources
       WHERE tenant_id = ? AND project_id = ? AND name = ? AND id <> ?`,
      [row.tenant_id, row.project_id, name, row.id],
    );
    if (conflict) {
      throw new TelemetryError(409, "source_name_conflict", "A source with this name already exists");
    }
    sets.push("name = ?");
    params.push(name);
    changed.push("name");
  }
  if (input.config !== undefined) {
    if (!isRecord(input.config)) {
      throw new TelemetryError(422, "invalid_params", "config must be an object");
    }
    provider.validateConfig(input.config);
    sets.push("config_json = ?");
    params.push(JSON.stringify(input.config));
    changed.push("config");
  }
  if (input.secrets !== undefined) {
    const encrypted =
      input.secrets === null ? null : await encryptSourceSecrets(runtime, input.secrets);
    sets.push("encrypted_secrets = ?");
    params.push(encrypted);
    changed.push("secrets");
  }
  if (sets.length === 0) {
    throw new TelemetryError(422, "invalid_params", "No updatable fields supplied");
  }
  const at = runtimeNow(runtime);
  sets.push("updated_at = ?");
  params.push(at, row.id, input.tenantId);
  await runtime.db.run(
    `UPDATE tel_metrics_sources SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`,
    params,
  );
  await appendAudit(runtime.db, {
    tenantId: input.tenantId,
    actorId: userId,
    actorType: "user",
    action: "telemetry.source.updated",
    resourceType: "telemetry_source",
    resourceId: row.id,
    detail: { project_id: row.project_id, fields: changed },
    now: runtime.now ? runtime.now() : new Date(),
  });
  return serializeSource(await getSourceRow(runtime, input.tenantId, row.id));
}

export async function deleteDraftTelemetrySource(
  runtime: TelemetryRuntime,
  input: { tenantId: string; sourceId: string; actor: AuthActor },
): Promise<{ id: string; deleted: boolean }> {
  const userId = assertHumanAdmin(input.actor);
  const row = await getSourceRow(runtime, input.tenantId, input.sourceId);
  if (row.status === "active") {
    throw new TelemetryError(
      409,
      "change_request_required",
      "Active telemetry sources can only be removed after being disabled",
    );
  }
  await runtime.db.run(
    "DELETE FROM tel_metrics_sources WHERE id = ? AND tenant_id = ?",
    [row.id, input.tenantId],
  );
  await appendAudit(runtime.db, {
    tenantId: input.tenantId,
    actorId: userId,
    actorType: "user",
    action: "telemetry.source.deleted",
    resourceType: "telemetry_source",
    resourceId: row.id,
    detail: { project_id: row.project_id, name: row.name },
    now: runtime.now ? runtime.now() : new Date(),
  });
  return { id: row.id, deleted: true };
}

export async function applySourceActivation(
  runtime: TelemetryRuntime,
  registry: TelemetryProviderRegistry,
  input: { tenantId: string; sourceId: string; actorId: string | null },
): Promise<TelemetrySourceDto> {
  const row = await getSourceRow(runtime, input.tenantId, input.sourceId);
  const provider = registry.getPullProvider(row.kind);
  provider.validateConfig(safeJson<Record<string, unknown>>(row.config_json, {}));
  const at = runtimeNow(runtime);
  await runtime.db.run(
    "UPDATE tel_metrics_sources SET status = 'active', updated_at = ? WHERE id = ? AND tenant_id = ?",
    [at, row.id, input.tenantId],
  );
  await appendAudit(runtime.db, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    actorType: "user",
    action: "telemetry.source.activated",
    resourceType: "telemetry_source",
    resourceId: row.id,
    detail: { project_id: row.project_id, kind: row.kind },
    now: runtime.now ? runtime.now() : new Date(),
  });
  return serializeSource(await getSourceRow(runtime, input.tenantId, row.id));
}

export interface SourceUpdateChanges {
  name?: string;
  config?: Record<string, unknown>;
  secrets_encrypted?: string | null;
}

export async function applySourceUpdate(
  runtime: TelemetryRuntime,
  registry: TelemetryProviderRegistry,
  input: { tenantId: string; sourceId: string; changes: SourceUpdateChanges; actorId: string | null },
): Promise<TelemetrySourceDto> {
  const row = await getSourceRow(runtime, input.tenantId, input.sourceId);
  const provider = registry.getPullProvider(row.kind);
  const sets: string[] = [];
  const params: unknown[] = [];
  const changed: string[] = [];
  if (input.changes.name !== undefined) {
    const name = validateName(input.changes.name);
    const conflict = await runtime.db.get<{ id: string }>(
      `SELECT id FROM tel_metrics_sources
       WHERE tenant_id = ? AND project_id = ? AND name = ? AND id <> ?`,
      [row.tenant_id, row.project_id, name, row.id],
    );
    if (conflict) {
      throw new TelemetryError(409, "source_name_conflict", "A source with this name already exists");
    }
    sets.push("name = ?");
    params.push(name);
    changed.push("name");
  }
  if (input.changes.config !== undefined) {
    if (!isRecord(input.changes.config)) {
      throw new TelemetryError(422, "invalid_params", "config must be an object");
    }
    provider.validateConfig(input.changes.config);
    sets.push("config_json = ?");
    params.push(JSON.stringify(input.changes.config));
    changed.push("config");
  }
  if (input.changes.secrets_encrypted !== undefined) {
    sets.push("encrypted_secrets = ?");
    params.push(input.changes.secrets_encrypted);
    changed.push("secrets");
  }
  if (sets.length === 0) {
    throw new TelemetryError(422, "invalid_params", "No updatable fields supplied");
  }
  const at = runtimeNow(runtime);
  sets.push("updated_at = ?");
  params.push(at, row.id, input.tenantId);
  await runtime.db.run(
    `UPDATE tel_metrics_sources SET ${sets.join(", ")} WHERE id = ? AND tenant_id = ?`,
    params,
  );
  await appendAudit(runtime.db, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    actorType: "user",
    action: "telemetry.source.updated",
    resourceType: "telemetry_source",
    resourceId: row.id,
    detail: { project_id: row.project_id, fields: changed },
    now: runtime.now ? runtime.now() : new Date(),
  });
  return serializeSource(await getSourceRow(runtime, input.tenantId, row.id));
}

export async function applySourceDisable(
  runtime: TelemetryRuntime,
  input: { tenantId: string; sourceId: string; actorId: string | null },
): Promise<TelemetrySourceDto> {
  const row = await getSourceRow(runtime, input.tenantId, input.sourceId);
  const at = runtimeNow(runtime);
  await runtime.db.run(
    "UPDATE tel_metrics_sources SET status = 'disabled', updated_at = ? WHERE id = ? AND tenant_id = ?",
    [at, row.id, input.tenantId],
  );
  await appendAudit(runtime.db, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    actorType: "user",
    action: "telemetry.source.disabled",
    resourceType: "telemetry_source",
    resourceId: row.id,
    detail: { project_id: row.project_id },
    now: runtime.now ? runtime.now() : new Date(),
  });
  return serializeSource(await getSourceRow(runtime, input.tenantId, row.id));
}

export async function syncTelemetrySource(
  runtime: TelemetryRuntime,
  registry: TelemetryProviderRegistry,
  input: {
    tenantId: string;
    sourceId: string;
    from: string;
    to: string;
    granularity: MetricGranularity;
    changeRequestId?: string | null;
  },
): Promise<{ run: ReturnType<typeof serializeSyncRun>; rows_upserted: number }> {
  const { fromIso, toIso } = normalizeMetricsWindow(input.from, input.to);
  if (input.granularity !== "hour" && input.granularity !== "day") {
    throw new TelemetryError(422, "invalid_params", "granularity must be hour or day");
  }
  const source = await getSourceRow(runtime, input.tenantId, input.sourceId);
  if (source.status !== "active") {
    throw new TelemetryError(
      409,
      "source_not_active",
      "Telemetry source must be active before syncing",
    );
  }
  const provider = registry.getPullProvider(source.kind);
  const config = safeJson<Record<string, unknown>>(source.config_json, {});
  provider.validateConfig(config);
  const secrets = await decryptSourceSecrets(runtime, source.encrypted_secrets);
  const startedAt = runtimeNow(runtime);
  const runId = randomId("tsr");
  await runtime.db.run(
    `INSERT INTO tel_metrics_sync_runs
       (id, tenant_id, project_id, source_id, change_request_id, status, window_from, window_to,
        granularity, rows_upserted, watermark, error, started_at, finished_at)
     VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?, 0, NULL, NULL, ?, NULL)`,
    [
      runId,
      input.tenantId,
      source.project_id,
      source.id,
      input.changeRequestId ?? null,
      fromIso,
      toIso,
      input.granularity,
      startedAt,
    ],
  );

  try {
    const result = await provider.pull({
      sourceId: source.id,
      config,
      secrets,
      from: fromIso,
      to: toIso,
      granularity: input.granularity,
      fetchImpl: runtime.fetchImpl ?? fetch,
    });
    const sourceTag = `${TEL_METRIC_SOURCES.pullPrefix}${source.id}`;
    const table =
      input.granularity === "hour"
        ? "tel_query_metrics_hourly"
        : "tel_query_metrics_daily";
    const finishedAt = runtimeNow(runtime);
    await runtime.db.transaction(async (tx) => {
      await tx.run(
        `DELETE FROM ${table}
         WHERE tenant_id = ? AND project_id = ? AND env = ? AND source = ?
           AND bucket_start >= ? AND bucket_start < ?`,
        [input.tenantId, source.project_id, "production", sourceTag, fromIso, toIso],
      );
      for (const row of result.rows) {
        await tx.run(
          `INSERT INTO ${table}
             (id, tenant_id, project_id, env, query_hash, query, bucket_start, source,
              pv, zero_result_count, clicks, conversions, updated_at)
           VALUES (?, ?, ?, 'production', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            randomId("tqm"),
            input.tenantId,
            source.project_id,
            row.query_hash,
            row.query,
            row.bucket_start,
            sourceTag,
            row.pv,
            row.zero_result_count,
            row.clicks,
            row.conversions,
            finishedAt,
          ],
        );
      }
      await tx.run(
        `UPDATE tel_metrics_sources
         SET watermark = ?, last_sync_at = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`,
        [result.watermark ?? toIso, finishedAt, finishedAt, source.id, input.tenantId],
      );
      await tx.run(
        `UPDATE tel_metrics_sync_runs
         SET status = 'success', rows_upserted = ?, watermark = ?, finished_at = ?
         WHERE id = ? AND tenant_id = ?`,
        [result.rows.length, result.watermark ?? toIso, finishedAt, runId, input.tenantId],
      );
    });
    await appendAudit(runtime.db, {
      tenantId: input.tenantId,
      actorId: null,
      actorType: "system",
      action: "telemetry.source.synced",
      resourceType: "telemetry_source",
      resourceId: source.id,
      detail: {
        project_id: source.project_id,
        run_id: runId,
        rows_upserted: result.rows.length,
        window_from: fromIso,
        window_to: toIso,
        granularity: input.granularity,
      },
      now: runtime.now ? runtime.now() : new Date(),
    });
    const run = await runtime.db.get<TelMetricsSyncRunRow>(
      "SELECT * FROM tel_metrics_sync_runs WHERE id = ? AND tenant_id = ?",
      [runId, input.tenantId],
    );
    return { run: serializeSyncRun(run!), rows_upserted: result.rows.length };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failedAt = runtimeNow(runtime);
    await runtime.db.run(
      `UPDATE tel_metrics_sync_runs
       SET status = 'failed', error = ?, finished_at = ?
       WHERE id = ? AND tenant_id = ?`,
      [message, failedAt, runId, input.tenantId],
    );
    await appendAudit(runtime.db, {
      tenantId: input.tenantId,
      actorId: null,
      actorType: "system",
      action: "telemetry.source.sync_failed",
      resourceType: "telemetry_source",
      resourceId: source.id,
      detail: { project_id: source.project_id, run_id: runId, error: message },
      now: runtime.now ? runtime.now() : new Date(),
    });
    if (error instanceof TelemetryError) throw error;
    throw new TelemetryError(502, "pull_failed", message);
  }
}

export async function listTelemetrySyncRuns(
  runtime: TelemetryRuntime,
  tenantId: string,
  sourceId?: string,
): Promise<ReturnType<typeof serializeSyncRun>[]> {
  const rows = sourceId
    ? await runtime.db.all<TelMetricsSyncRunRow>(
        `SELECT * FROM tel_metrics_sync_runs
         WHERE tenant_id = ? AND source_id = ?
         ORDER BY started_at DESC, id DESC LIMIT 100`,
        [tenantId, sourceId],
      )
    : await runtime.db.all<TelMetricsSyncRunRow>(
        `SELECT * FROM tel_metrics_sync_runs
         WHERE tenant_id = ?
         ORDER BY started_at DESC, id DESC LIMIT 100`,
        [tenantId],
      );
  return rows.map(serializeSyncRun);
}

export function defaultTelemetryRegistry(runtime: TelemetryRuntime): TelemetryProviderRegistry {
  return createDefaultTelemetryRegistry(runtime);
}
