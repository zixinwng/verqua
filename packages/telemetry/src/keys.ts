import {
  appendAudit,
  randomToken,
  type AuthActor,
} from "@verqua/platform";
import { sha256Hex } from "@verqua/shared";
import { TelemetryError } from "./errors.js";
import {
  runtimeNow,
  serializeIngestKey,
  type CreatedIngestKeyResult,
  type IngestKeyDto,
  type TelIngestKeyRow,
  type TelemetryRuntime,
} from "./model.js";

export const INGEST_KEY_TOKEN_PREFIX = "vtk";

export interface IngestKeyAuth {
  tenantId: string;
  projectId: string;
  keyId: string;
}

export function assertHumanAdmin(actor: AuthActor): string {
  if (
    actor.type !== "user" ||
    (actor.role !== "owner" && actor.role !== "admin")
  ) {
    throw new TelemetryError(
      403,
      "forbidden",
      "An authenticated owner/admin human session is required",
    );
  }
  const userId = actor.userId ?? actor.id;
  if (!userId) {
    throw new TelemetryError(403, "forbidden", "User identity is required");
  }
  return userId;
}

export function generateIngestKey(): {
  key: string;
  keyPrefix: string;
  keyHash: string;
} {
  const key = randomToken(INGEST_KEY_TOKEN_PREFIX);
  return {
    key,
    keyPrefix: key.slice(0, 12),
    keyHash: sha256Hex(key),
  };
}

export function hashIngestKey(key: string): string {
  return sha256Hex(key);
}

export async function createIngestKey(
  runtime: TelemetryRuntime,
  input: {
    tenantId: string;
    projectId: string;
    name: string;
    actor: AuthActor;
  },
): Promise<CreatedIngestKeyResult> {
  const userId = assertHumanAdmin(input.actor);
  const name = input.name?.trim();
  if (!name) {
    throw new TelemetryError(422, "invalid_params", "name is required");
  }
  if (name.length > 120) {
    throw new TelemetryError(422, "invalid_params", "name exceeds 120 characters");
  }
  const generated = generateIngestKey();
  const at = runtimeNow(runtime);
  const id = `tik_${generated.keyHash.slice(0, 20)}`;
  await runtime.db.run(
    `INSERT INTO tel_ingest_keys
       (id, tenant_id, project_id, name, key_prefix, key_hash, created_by, created_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
    [
      id,
      input.tenantId,
      input.projectId,
      name,
      generated.keyPrefix,
      generated.keyHash,
      userId,
      at,
    ],
  );
  await appendAudit(runtime.db, {
    tenantId: input.tenantId,
    actorId: userId,
    actorType: "user",
    action: "telemetry.ingest_key.created",
    resourceType: "telemetry_ingest_key",
    resourceId: id,
    detail: { project_id: input.projectId, name, key_prefix: generated.keyPrefix },
    now: runtime.now ? runtime.now() : new Date(),
  });
  const row = await runtime.db.get<TelIngestKeyRow>(
    "SELECT * FROM tel_ingest_keys WHERE id = ? AND tenant_id = ?",
    [id, input.tenantId],
  );
  return { key: generated.key, item: serializeIngestKey(row!) };
}

export async function listIngestKeys(
  runtime: TelemetryRuntime,
  tenantId: string,
  projectId?: string,
): Promise<IngestKeyDto[]> {
  const rows = projectId
    ? await runtime.db.all<TelIngestKeyRow>(
        `SELECT * FROM tel_ingest_keys
         WHERE tenant_id = ? AND project_id = ?
         ORDER BY created_at DESC, id DESC`,
        [tenantId, projectId],
      )
    : await runtime.db.all<TelIngestKeyRow>(
        `SELECT * FROM tel_ingest_keys
         WHERE tenant_id = ?
         ORDER BY created_at DESC, id DESC`,
        [tenantId],
      );
  return rows.map(serializeIngestKey);
}

export async function revokeIngestKey(
  runtime: TelemetryRuntime,
  input: { tenantId: string; id: string; actor: AuthActor },
): Promise<IngestKeyDto> {
  const userId = assertHumanAdmin(input.actor);
  const row = await runtime.db.get<TelIngestKeyRow>(
    "SELECT * FROM tel_ingest_keys WHERE id = ? AND tenant_id = ?",
    [input.id, input.tenantId],
  );
  if (!row) {
    throw new TelemetryError(404, "ingest_key_not_found", "Ingest key not found");
  }
  if (!row.revoked_at) {
    const at = runtimeNow(runtime);
    await runtime.db.run(
      "UPDATE tel_ingest_keys SET revoked_at = ? WHERE id = ? AND tenant_id = ?",
      [at, input.id, input.tenantId],
    );
    await appendAudit(runtime.db, {
      tenantId: input.tenantId,
      actorId: userId,
      actorType: "user",
      action: "telemetry.ingest_key.revoked",
      resourceType: "telemetry_ingest_key",
      resourceId: row.id,
      detail: { project_id: row.project_id },
      now: runtime.now ? runtime.now() : new Date(),
    });
  }
  const updated = await runtime.db.get<TelIngestKeyRow>(
    "SELECT * FROM tel_ingest_keys WHERE id = ? AND tenant_id = ?",
    [input.id, input.tenantId],
  );
  return serializeIngestKey(updated!);
}

export async function authenticateIngestKey(
  runtime: TelemetryRuntime,
  rawKey: string | null | undefined,
): Promise<IngestKeyAuth | null> {
  if (typeof rawKey !== "string") return null;
  const key = rawKey.trim();
  if (!key.startsWith(`${INGEST_KEY_TOKEN_PREFIX}_`)) return null;
  const row = await runtime.db.get<TelIngestKeyRow>(
    "SELECT * FROM tel_ingest_keys WHERE key_hash = ?",
    [hashIngestKey(key)],
  );
  if (!row || row.revoked_at) return null;
  return { tenantId: row.tenant_id, projectId: row.project_id, keyId: row.id };
}
