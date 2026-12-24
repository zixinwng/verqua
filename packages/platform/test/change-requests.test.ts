import { beforeEach, describe, expect, it } from "vitest";
import {
  ChangeRequestError,
  ChangeRequestService,
  createSqliteDatabase,
  applyMigrations,
  type AuthActor,
  type PlatformDatabase,
} from "../src/index.js";
import { createTestDb, seedTenant, TENANT_ID, OWNER_ID, EDITOR_ID } from "./helpers.js";

const owner: AuthActor = {
  type: "user",
  id: OWNER_ID,
  userId: OWNER_ID,
  tenantId: TENANT_ID,
  role: "owner",
};
const token: AuthActor = {
  type: "token",
  id: "tok_1",
  tenantId: TENANT_ID,
  scopes: ["*"],
};

describe("ChangeRequestService", () => {
  let db: PlatformDatabase;
  let service: ChangeRequestService;
  let appliedCount: number;

  beforeEach(async () => {
    db = await createTestDb();
    await seedTenant(db);
    appliedCount = 0;
    service = new ChangeRequestService({ db });
    service.registerHandler("test.change", {
      validate: ({ payload }) => {
        if (typeof payload.value !== "number") {
          throw new ChangeRequestError(422, "invalid_params", "value must be a number");
        }
      },
      apply: ({ request }) => {
        appliedCount += 1;
        return { applied: appliedCount, value: request.payload.value };
      },
    });
  });

  async function createTestRequest(extra: Record<string, unknown> = {}) {
    return service.create({
      tenantId: TENANT_ID,
      kind: "test.change",
      title: "Test production change",
      summary: "testing",
      diff: { before: 1, after: 2 },
      payload: { value: 2 },
      proposer: { type: "user", id: OWNER_ID },
      ...extra,
    });
  }

  it("runs pending -> approved -> applied with audit entries", async () => {
    const created = await createTestRequest();
    expect(created.status).toBe("pending");
    expect(created.expires_at).toBeTruthy();

    const approved = await service.approve(TENANT_ID, created.id, owner, {
      note: "looks safe",
    });
    expect(approved.status).toBe("approved");
    expect(approved.decided_by).toBe(OWNER_ID);
    expect(approved.decision_note).toBe("looks safe");

    const applied = await service.apply(TENANT_ID, created.id, owner);
    expect(applied.status).toBe("applied");
    expect(applied.applied_by).toBe(OWNER_ID);
    expect(applied.apply_result).toEqual({ applied: 1, value: 2 });
    expect(appliedCount).toBe(1);

    const audits = await db.all<{ action: string }>(
      "SELECT action FROM audit_logs WHERE tenant_id = ? ORDER BY created_at ASC, id ASC",
      [TENANT_ID],
    );
    expect(audits.map((row) => row.action)).toEqual(
      expect.arrayContaining([
        "change_request.created",
        "change_request.approved",
        "change_request.applied",
      ]),
    );
  });

  it("rejects token approval and keeps the request pending", async () => {
    const created = await createTestRequest();
    await expect(service.approve(TENANT_ID, created.id, token)).rejects.toMatchObject({
      status: 403,
      code: "human_approval_required",
    });
    expect((await service.get(TENANT_ID, created.id)).status).toBe("pending");
  });

  it("returns 409 when applying rejected or expired requests", async () => {
    const rejected = await createTestRequest();
    await service.reject(TENANT_ID, rejected.id, owner, { note: "no" });
    await expect(service.apply(TENANT_ID, rejected.id, owner)).rejects.toMatchObject({
      status: 409,
      code: "change_request_not_approved",
    });

    const expired = await createTestRequest({
      expiresAt: "2020-01-01T00:00:00.000Z",
    });
    await expect(service.approve(TENANT_ID, expired.id, owner)).rejects.toMatchObject({
      status: 409,
      code: "change_request_expired",
    });
    expect((await service.get(TENANT_ID, expired.id)).status).toBe("expired");
    await expect(service.apply(TENANT_ID, expired.id, owner)).rejects.toMatchObject({
      status: 409,
    });
  });

  it("does not re-execute the handler on repeated apply", async () => {
    const created = await createTestRequest();
    await service.approve(TENANT_ID, created.id, owner);
    const first = await service.apply(TENANT_ID, created.id, owner);
    const second = await service.apply(TENANT_ID, created.id, owner);
    expect(appliedCount).toBe(1);
    expect(second.apply_result).toEqual(first.apply_result);
  });

  it("marks the request failed and records error when handler throws", async () => {
    service.registerHandler("test.fail", {
      apply: () => {
        throw new Error("boom");
      },
    });
    const created = await service.create({
      tenantId: TENANT_ID,
      kind: "test.fail",
      title: "Will fail",
      payload: {},
      proposer: { type: "ai", id: "agent" },
    });
    await service.approve(TENANT_ID, created.id, owner);
    await expect(service.apply(TENANT_ID, created.id, owner)).rejects.toMatchObject({
      status: 500,
      code: "apply_failed",
    });
    const row = await service.get(TENANT_ID, created.id);
    expect(row.status).toBe("failed");
    expect(row.apply_error).toBe("boom");
    expect(row.apply_result).toBeNull();
  });

  it("validates kinds/payloads, dedupes idempotency keys and lists filters", async () => {
    await expect(
      service.create({
        tenantId: TENANT_ID,
        kind: "unknown.kind",
        title: "x",
        payload: {},
        proposer: { type: "user", id: OWNER_ID },
      }),
    ).rejects.toMatchObject({ status: 422, code: "unknown_change_kind" });

    await expect(
      createTestRequest({ payload: { value: "nope" } }),
    ).rejects.toMatchObject({ status: 422 });

    const first = await createTestRequest({ idempotencyKey: "idem-1" });
    const second = await createTestRequest({ idempotencyKey: "idem-1" });
    expect(second.id).toBe(first.id);

    const pending = await service.list(TENANT_ID, { status: "pending" });
    expect(pending.map((item) => item.id)).toEqual([first.id]);
    const approved = await service.approve(TENANT_ID, first.id, owner);
    expect(approved.status).toBe("approved");
    expect((await service.list(TENANT_ID, { status: "approved" })).length).toBe(1);
    expect((await service.list(TENANT_ID, { status: "pending" })).length).toBe(0);
  });

  it("allows tenant owner/admin or matching project admin only for project-scoped requests", async () => {
    const at = "2026-12-15T00:00:00.000Z";
    await db.run(
      `INSERT INTO projects (id, tenant_id, slug, name, status, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'active', 0, ?, ?)`,
      ["prj_1", TENANT_ID, "p1", "Project 1", at, at],
    );
    await db.run(
      `INSERT INTO users (id, email, name, password_hash, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [EDITOR_ID, "editor@example.com", "Editor", "unused", at],
    );
    await db.run(
      `INSERT INTO memberships (id, tenant_id, user_id, role, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      ["mem_editor", TENANT_ID, EDITOR_ID, "editor", at],
    );
    const editor: AuthActor = {
      type: "user",
      id: EDITOR_ID,
      userId: EDITOR_ID,
      tenantId: TENANT_ID,
      role: "editor",
    };
    const projectScoped = await createTestRequest({ projectId: "prj_1" });
    await expect(
      service.approve(TENANT_ID, projectScoped.id, editor),
    ).rejects.toMatchObject({ status: 403, code: "insufficient_role" });

    await db.run(
      `INSERT INTO project_memberships (id, tenant_id, project_id, user_id, role, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ["pm_1", TENANT_ID, "prj_1", EDITOR_ID, "project_admin", at, at],
    );
    const approved = await service.approve(TENANT_ID, projectScoped.id, editor);
    expect(approved.status).toBe("approved");

    const tenantScoped = await createTestRequest();
    await expect(
      service.approve(TENANT_ID, tenantScoped.id, editor),
    ).rejects.toMatchObject({ status: 403, code: "insufficient_role" });
  });
});
