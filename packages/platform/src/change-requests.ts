import { appendAudit } from "./audit.js";
import type { PlatformDatabase } from "./db/database.js";
import { randomId } from "./ids.js";
import { resolveProjectRole } from "./rbac.js";
import type { AuthActor, ChangeRequestRow, Role } from "./types.js";

export const CHANGE_REQUEST_RISK_LEVELS = ["low", "medium", "high"] as const;
export type ChangeRequestRiskLevel = (typeof CHANGE_REQUEST_RISK_LEVELS)[number];

export const CHANGE_REQUEST_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "expired",
  "applied",
  "failed",
] as const;
export type ChangeRequestStatus = (typeof CHANGE_REQUEST_STATUSES)[number];

export const CHANGE_REQUEST_PROPOSER_TYPES = ["user", "ai", "automation"] as const;
export type ChangeRequestProposerType = (typeof CHANGE_REQUEST_PROPOSER_TYPES)[number];

export const DEFAULT_CHANGE_REQUEST_TTL_HOURS = 72;

export class ChangeRequestError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message?: string,
    public readonly details?: unknown,
  ) {
    super(message ?? code);
    this.name = "ChangeRequestError";
  }
}

export interface ChangeApplyContext {
  request: ChangeRequestDto;
  actor: AuthActor;
}

export interface ChangeApplyHandler {
  riskLevel?: ChangeRequestRiskLevel;
  validate?: (input: {
    tenantId: string;
    projectId: string | null;
    payload: Record<string, unknown>;
  }) => void | Promise<void>;
  apply: (
    context: ChangeApplyContext,
  ) => Record<string, unknown> | void | Promise<Record<string, unknown> | void>;
}

export interface ChangeRequestDto {
  id: string;
  tenant_id: string;
  project_id: string | null;
  kind: string;
  risk_level: ChangeRequestRiskLevel;
  title: string;
  summary: string | null;
  diff: unknown;
  payload: Record<string, unknown>;
  proposer_type: ChangeRequestProposerType;
  proposer_id: string | null;
  status: ChangeRequestStatus;
  expires_at: string | null;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  applied_by: string | null;
  applied_at: string | null;
  apply_result: unknown;
  apply_error: string | null;
  idempotency_key: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateChangeRequestInput {
  tenantId: string;
  projectId?: string | null;
  kind: string;
  riskLevel?: ChangeRequestRiskLevel;
  title: string;
  summary?: string | null;
  diff?: unknown;
  payload: Record<string, unknown>;
  proposer: { type: ChangeRequestProposerType; id?: string | null };
  expiresAt?: string | null;
  idempotencyKey?: string | null;
}

export interface ListChangeRequestsFilters {
  projectId?: string;
  status?: ChangeRequestStatus | ChangeRequestStatus[] | string;
  kind?: string;
  limit?: number;
  offset?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function serializeChangeRequest(row: ChangeRequestRow): ChangeRequestDto {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id,
    kind: row.kind,
    risk_level: row.risk_level as ChangeRequestRiskLevel,
    title: row.title,
    summary: row.summary,
    diff: parseJson<unknown>(row.diff_json, null),
    payload: parseJson<Record<string, unknown>>(row.payload_json, {}),
    proposer_type: row.proposer_type as ChangeRequestProposerType,
    proposer_id: row.proposer_id,
    status: row.status as ChangeRequestStatus,
    expires_at: row.expires_at,
    decided_by: row.decided_by,
    decided_at: row.decided_at,
    decision_note: row.decision_note,
    applied_by: row.applied_by,
    applied_at: row.applied_at,
    apply_result: parseJson<unknown>(row.apply_result_json, null),
    apply_error: row.apply_error,
    idempotency_key: row.idempotency_key,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function actorUserId(actor: AuthActor): string | null {
  return actor.userId ?? (actor.type === "user" ? actor.id : null);
}

export class ChangeRequestService {
  private readonly handlers = new Map<string, ChangeApplyHandler>();
  private readonly db: PlatformDatabase;
  private readonly now: () => Date;
  private readonly ttlHours: number;

  constructor(options: {
    db: PlatformDatabase;
    now?: () => Date;
    ttlHours?: number;
  }) {
    this.db = options.db;
    this.now = options.now ?? (() => new Date());
    this.ttlHours = options.ttlHours ?? DEFAULT_CHANGE_REQUEST_TTL_HOURS;
  }

  registerHandler(kind: string, handler: ChangeApplyHandler): void {
    if (!kind.trim()) throw new Error("change request kind is required");
    this.handlers.set(kind, handler);
  }

  hasHandler(kind: string): boolean {
    return this.handlers.has(kind);
  }

  private async getRow(tenantId: string, id: string): Promise<ChangeRequestRow> {
    const row = await this.db.get<ChangeRequestRow>(
      "SELECT * FROM change_requests WHERE id = ? AND tenant_id = ?",
      [id, tenantId],
    );
    if (!row) {
      throw new ChangeRequestError(404, "change_request_not_found", "Change request not found");
    }
    return row;
  }

  async create(input: CreateChangeRequestInput): Promise<ChangeRequestDto> {
    const handler = this.handlers.get(input.kind);
    if (!handler) {
      throw new ChangeRequestError(
        422,
        "unknown_change_kind",
        `Unknown change request kind: ${input.kind}`,
      );
    }
    const title = input.title?.trim();
    if (!title) {
      throw new ChangeRequestError(422, "invalid_params", "title is required");
    }
    if (!isRecord(input.payload)) {
      throw new ChangeRequestError(422, "invalid_params", "payload must be an object");
    }
    const proposerType = input.proposer?.type;
    if (!(CHANGE_REQUEST_PROPOSER_TYPES as readonly string[]).includes(proposerType)) {
      throw new ChangeRequestError(422, "invalid_params", "invalid proposer type");
    }
    const riskLevel = input.riskLevel ?? handler.riskLevel ?? "medium";
    if (!(CHANGE_REQUEST_RISK_LEVELS as readonly string[]).includes(riskLevel)) {
      throw new ChangeRequestError(422, "invalid_params", "invalid risk_level");
    }
    if (input.expiresAt !== undefined && input.expiresAt !== null) {
      if (
        typeof input.expiresAt !== "string" ||
        !Number.isFinite(Date.parse(input.expiresAt))
      ) {
        throw new ChangeRequestError(422, "invalid_params", "expiresAt must be ISO-8601");
      }
    }
    const tenantId = input.tenantId;
    const projectId = input.projectId ?? null;
    if (handler.validate) {
      try {
        await handler.validate({
          tenantId,
          projectId,
          payload: input.payload,
        });
      } catch (error) {
        const status =
          error instanceof ChangeRequestError ? error.status : 422;
        const code =
          error instanceof ChangeRequestError ? error.code : "invalid_change_payload";
        throw new ChangeRequestError(
          status,
          code,
          error instanceof Error ? error.message : "Invalid change payload",
          error instanceof ChangeRequestError ? error.details : undefined,
        );
      }
    }

    if (input.idempotencyKey) {
      const existing = await this.db.get<ChangeRequestRow>(
        "SELECT * FROM change_requests WHERE tenant_id = ? AND idempotency_key = ?",
        [tenantId, input.idempotencyKey],
      );
      if (existing) return serializeChangeRequest(existing);
    }

    const at = this.now().toISOString();
    const expiresAt =
      input.expiresAt === undefined || input.expiresAt === null
        ? new Date(this.now().getTime() + this.ttlHours * 60 * 60 * 1000).toISOString()
        : input.expiresAt;
    const id = randomId("chr");
    const diffJson =
      input.diff === undefined ? null : JSON.stringify(input.diff);
    try {
      await this.db.run(
        `INSERT INTO change_requests (
           id, tenant_id, project_id, kind, risk_level, title, summary, diff_json, payload_json,
           proposer_type, proposer_id, status, expires_at, created_at, updated_at, idempotency_key
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
        [
          id,
          tenantId,
          projectId,
          input.kind,
          riskLevel,
          title,
          input.summary ?? null,
          diffJson,
          JSON.stringify(input.payload),
          proposerType,
          input.proposer.id ?? null,
          expiresAt,
          at,
          at,
          input.idempotencyKey ?? null,
        ],
      );
    } catch (error) {
      if (input.idempotencyKey) {
        const existing = await this.db.get<ChangeRequestRow>(
          "SELECT * FROM change_requests WHERE tenant_id = ? AND idempotency_key = ?",
          [tenantId, input.idempotencyKey],
        );
        if (existing) return serializeChangeRequest(existing);
      }
      throw error;
    }

    await appendAudit(this.db, {
      tenantId,
      actorId: input.proposer.id ?? null,
      actorType: input.proposer.type,
      action: "change_request.created",
      resourceType: "change_request",
      resourceId: id,
      detail: {
        kind: input.kind,
        risk_level: riskLevel,
        project_id: projectId,
        proposer_type: proposerType,
      },
      now: this.now(),
    });
    return serializeChangeRequest(await this.getRow(tenantId, id));
  }

  async get(tenantId: string, id: string): Promise<ChangeRequestDto> {
    return serializeChangeRequest(await this.getRow(tenantId, id));
  }

  async list(
    tenantId: string,
    filters: ListChangeRequestsFilters = {},
  ): Promise<ChangeRequestDto[]> {
    const clauses = ["tenant_id = ?"];
    const params: unknown[] = [tenantId];
    if (filters.projectId) {
      clauses.push("project_id = ?");
      params.push(filters.projectId);
    }
    const statuses =
      typeof filters.status === "string"
        ? filters.status.split(",").map((value) => value.trim()).filter(Boolean)
        : Array.isArray(filters.status)
          ? filters.status
          : [];
    if (statuses.length > 0) {
      clauses.push(`status IN (${statuses.map(() => "?").join(", ")})`);
      params.push(...statuses);
    }
    if (filters.kind) {
      clauses.push("kind = ?");
      params.push(filters.kind);
    }
    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    const offset = Math.max(filters.offset ?? 0, 0);
    params.push(limit, offset);
    const rows = await this.db.all<ChangeRequestRow>(
      `SELECT * FROM change_requests
       WHERE ${clauses.join(" AND ")}
       ORDER BY created_at DESC, id DESC
       LIMIT ? OFFSET ?`,
      params,
    );
    return rows.map(serializeChangeRequest);
  }

  private async assertHumanApprover(
    tenantId: string,
    request: ChangeRequestRow,
    actor: AuthActor,
  ): Promise<string> {
    if (actor.type !== "user") {
      throw new ChangeRequestError(
        403,
        "human_approval_required",
        "Change requests require a human user approver",
      );
    }
    const userId = actorUserId(actor);
    if (!userId) {
      throw new ChangeRequestError(403, "human_approval_required");
    }
    if (request.project_id) {
      const projectRole = await resolveProjectRole(
        this.db,
        tenantId,
        request.project_id,
        userId,
        actor.role ?? null,
      );
      if (projectRole !== "project_admin") {
        throw new ChangeRequestError(
          403,
          "insufficient_role",
          "Project admin role is required to decide this change request",
        );
      }
    } else if (actor.role !== "owner" && actor.role !== "admin") {
      throw new ChangeRequestError(
        403,
        "insufficient_role",
        "Tenant owner or admin role is required to decide this change request",
      );
    }
    return userId;
  }

  private async expireIfNeeded(row: ChangeRequestRow): Promise<ChangeRequestRow> {
    if (
      row.status === "pending" &&
      row.expires_at &&
      Date.parse(row.expires_at) <= this.now().getTime()
    ) {
      const at = this.now().toISOString();
      await this.db.run(
        `UPDATE change_requests SET status = 'expired', updated_at = ?
         WHERE id = ? AND tenant_id = ? AND status = 'pending'`,
        [at, row.id, row.tenant_id],
      );
      return this.getRow(row.tenant_id, row.id);
    }
    return row;
  }

  async approve(
    tenantId: string,
    id: string,
    actor: AuthActor,
    options: { note?: string | null } = {},
  ): Promise<ChangeRequestDto> {
    let row = await this.getRow(tenantId, id);
    const userId = await this.assertHumanApprover(tenantId, row, actor);
    row = await this.expireIfNeeded(row);
    if (row.status !== "pending") {
      throw new ChangeRequestError(
        409,
        row.status === "expired" ? "change_request_expired" : "change_request_not_pending",
        `Change request is ${row.status}`,
      );
    }
    const at = this.now().toISOString();
    const result = await this.db.run(
      `UPDATE change_requests
       SET status = 'approved', decided_by = ?, decided_at = ?, decision_note = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ? AND status = 'pending'`,
      [userId, at, options.note ?? null, at, id, tenantId],
    );
    if (result.changes === 0) {
      throw new ChangeRequestError(409, "change_request_not_pending");
    }
    await appendAudit(this.db, {
      tenantId,
      actorId: userId,
      actorType: "user",
      action: "change_request.approved",
      resourceType: "change_request",
      resourceId: id,
      detail: { kind: row.kind, project_id: row.project_id, note: options.note ?? null },
      now: this.now(),
    });
    return serializeChangeRequest(await this.getRow(tenantId, id));
  }

  async reject(
    tenantId: string,
    id: string,
    actor: AuthActor,
    options: { note?: string | null } = {},
  ): Promise<ChangeRequestDto> {
    let row = await this.getRow(tenantId, id);
    const userId = await this.assertHumanApprover(tenantId, row, actor);
    row = await this.expireIfNeeded(row);
    if (row.status !== "pending") {
      throw new ChangeRequestError(
        409,
        row.status === "expired" ? "change_request_expired" : "change_request_not_pending",
        `Change request is ${row.status}`,
      );
    }
    const at = this.now().toISOString();
    const result = await this.db.run(
      `UPDATE change_requests
       SET status = 'rejected', decided_by = ?, decided_at = ?, decision_note = ?, updated_at = ?
       WHERE id = ? AND tenant_id = ? AND status = 'pending'`,
      [userId, at, options.note ?? null, at, id, tenantId],
    );
    if (result.changes === 0) {
      throw new ChangeRequestError(409, "change_request_not_pending");
    }
    await appendAudit(this.db, {
      tenantId,
      actorId: userId,
      actorType: "user",
      action: "change_request.rejected",
      resourceType: "change_request",
      resourceId: id,
      detail: { kind: row.kind, project_id: row.project_id, note: options.note ?? null },
      now: this.now(),
    });
    return serializeChangeRequest(await this.getRow(tenantId, id));
  }

  async apply(
    tenantId: string,
    id: string,
    actor: AuthActor,
  ): Promise<ChangeRequestDto> {
    const row = await this.getRow(tenantId, id);
    const userId = await this.assertHumanApprover(tenantId, row, actor);
    if (row.status === "applied") {
      return serializeChangeRequest(row);
    }
    if (row.status !== "approved") {
      throw new ChangeRequestError(
        409,
        "change_request_not_approved",
        `Change request is ${row.status}`,
      );
    }
    const handler = this.handlers.get(row.kind);
    if (!handler) {
      const at = this.now().toISOString();
      await this.db.run(
        `UPDATE change_requests SET status = 'failed', apply_error = ?, applied_by = ?, applied_at = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ? AND status = 'approved'`,
        ["unknown_change_kind", userId, at, at, id, tenantId],
      );
      throw new ChangeRequestError(500, "apply_failed", "Unknown change handler");
    }
    const at = this.now().toISOString();
    const claim = await this.db.run(
      `UPDATE change_requests
       SET status = 'applied', applied_by = ?, applied_at = ?, apply_error = NULL, updated_at = ?
       WHERE id = ? AND tenant_id = ? AND status = 'approved'`,
      [userId, at, at, id, tenantId],
    );
    if (claim.changes === 0) {
      const current = await this.getRow(tenantId, id);
      if (current.status === "applied") return serializeChangeRequest(current);
      throw new ChangeRequestError(409, "change_request_not_approved");
    }

    try {
      const request = serializeChangeRequest(await this.getRow(tenantId, id));
      const result = await handler.apply({ request, actor });
      const appliedAt = this.now().toISOString();
      await this.db.run(
        `UPDATE change_requests SET apply_result_json = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`,
        [result === undefined ? null : JSON.stringify(result), appliedAt, id, tenantId],
      );
      await appendAudit(this.db, {
        tenantId,
        actorId: userId,
        actorType: "user",
        action: "change_request.applied",
        resourceType: "change_request",
        resourceId: id,
        detail: { kind: row.kind, project_id: row.project_id },
        now: this.now(),
      });
      return serializeChangeRequest(await this.getRow(tenantId, id));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failedAt = this.now().toISOString();
      await this.db.run(
        `UPDATE change_requests SET status = 'failed', apply_error = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?`,
        [message, failedAt, id, tenantId],
      );
      await appendAudit(this.db, {
        tenantId,
        actorId: userId,
        actorType: "user",
        action: "change_request.failed",
        resourceType: "change_request",
        resourceId: id,
        detail: { kind: row.kind, project_id: row.project_id, error: message },
        now: this.now(),
      });
      const failed = serializeChangeRequest(await this.getRow(tenantId, id));
      throw new ChangeRequestError(500, "apply_failed", message, { request: failed });
    }
  }
}

export function createChangeRequestService(options: {
  db: PlatformDatabase;
  now?: () => Date;
  ttlHours?: number;
}): ChangeRequestService {
  return new ChangeRequestService(options);
}

export function isChangeRequestError(error: unknown): error is ChangeRequestError {
  return error instanceof ChangeRequestError;
}
