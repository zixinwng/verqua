import { beforeEach, describe, expect, it } from "vitest";
import {
  ChangeRequestService,
  createPlatformRoutes,
  hashPassword,
  type PlatformDatabase,
} from "../src/index.js";
import {
  createTestDb,
  seedTenant,
  TENANT_ID,
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
} from "./helpers.js";

async function setup() {
  const db = await createTestDb();
  await seedTenant(db);
  const password = await hashPassword("owner-pass");
  await db.run("UPDATE users SET password_hash = ? WHERE id = ?", [password, "usr_owner"]);
  const service = new ChangeRequestService({ db });
  let applied = 0;
  service.registerHandler("test.change", {
    validate: ({ payload }) => {
      if (typeof payload.value !== "number") throw new Error("value must be a number");
    },
    apply: ({ request }) => {
      applied += 1;
      return { applied, value: request.payload.value };
    },
  });
  const app = createPlatformRoutes({
    db,
    sessionSecret: TEST_SESSION_SECRET,
    encryptionKey: TEST_ENCRYPTION_KEY,
    changeRequests: service,
  });
  return { db, app, service, getApplied: () => applied };
}

function postJson(body: unknown, token?: string) {
  return {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  };
}

async function login(
  app: ReturnType<typeof createPlatformRoutes>,
  email: string,
  password: string,
): Promise<string> {
  const res = await app.request(
    "/auth/login",
    postJson({ email, password }),
  );
  expect(res.status).toBe(200);
  return ((await res.json()) as { token: string }).token;
}

async function createToken(
  app: ReturnType<typeof createPlatformRoutes>,
  ownerToken: string,
  scopes: string[],
): Promise<string> {
  const res = await app.request(
    "/api-tokens",
    postJson({ name: "change proposer", scopes }, ownerToken),
  );
  expect(res.status).toBe(201);
  return ((await res.json()) as { token: string }).token;
}

describe("platform change request routes", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let ownerToken: string;

  beforeEach(async () => {
    ctx = await setup();
    ownerToken = await login(ctx.app, "usr_owner@example.com", "owner-pass");
  });

  it("requires auth and validates create payloads", async () => {
    const unauth = await ctx.app.request("/change-requests", postJson({ kind: "test.change" }));
    expect(unauth.status).toBe(401);

    const bad = await ctx.app.request(
      "/change-requests",
      postJson({ kind: "test.change", title: "x", payload: [] }, ownerToken),
    );
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: "invalid_request", field: "payload" });

    const unknown = await ctx.app.request(
      "/change-requests",
      postJson(
        {
          kind: "unknown.kind",
          title: "x",
          payload: {},
        },
        ownerToken,
      ),
    );
    expect(unknown.status).toBe(422);
    expect(await unknown.json()).toMatchObject({ error: "unknown_change_kind" });
  });

  it("creates user requests, dedupes idempotency keys, lists and approves with a single human", async () => {
    const payload = {
      kind: "test.change",
      title: "Apply production change",
      summary: "needs one approval",
      diff: { before: 1, after: 2 },
      payload: { value: 2 },
      risk_level: "high",
      idempotency_key: "idem-route-1",
    };
    const first = await ctx.app.request("/change-requests", postJson(payload, ownerToken));
    expect(first.status).toBe(201);
    const created = (await first.json()) as {
      id: string;
      status: string;
      proposer_type: string;
      risk_level: string;
    };
    expect(created).toMatchObject({
      status: "pending",
      proposer_type: "user",
      risk_level: "high",
    });

    const repeat = await ctx.app.request("/change-requests", postJson(payload, ownerToken));
    expect(((await repeat.json()) as { id: string }).id).toBe(created.id);

    const list = await ctx.app.request("/change-requests?status=pending", {
      headers: { authorization: `Bearer ${ownerToken}` },
    });
    expect(list.status).toBe(200);
    expect(((await list.json()) as { items: Array<{ id: string }> }).items.map((i) => i.id)).toEqual([
      created.id,
    ]);

    const approve = await ctx.app.request(
      `/change-requests/${created.id}/approve`,
      postJson({ note: "lgtm" }, ownerToken),
    );
    expect(approve.status).toBe(200);
    expect(await approve.json()).toMatchObject({
      id: created.id,
      status: "approved",
      decision_note: "lgtm",
    });

    const apply = await ctx.app.request(
      `/change-requests/${created.id}/apply`,
      postJson({}, ownerToken),
    );
    expect(apply.status).toBe(200);
    expect(await apply.json()).toMatchObject({
      status: "applied",
      apply_result: { applied: 1, value: 2 },
    });
    expect(ctx.getApplied()).toBe(1);
  });

  it("allows scoped tokens to propose automation requests but never approve or apply them", async () => {
    const scoped = await createToken(ctx.app, ownerToken, ["change_requests:propose"]);
    const noScope = await createToken(ctx.app, ownerToken, ["rules:read"]);

    const forbiddenCreate = await ctx.app.request(
      "/change-requests",
      postJson({ kind: "test.change", title: "x", payload: { value: 1 } }, noScope),
    );
    expect(forbiddenCreate.status).toBe(403);
    expect(await forbiddenCreate.json()).toMatchObject({
      error: "insufficient_scope",
      scope: "change_requests:propose",
    });

    const proposed = await ctx.app.request(
      "/change-requests",
      postJson({ kind: "test.change", title: "AI suggestion", payload: { value: 3 } }, scoped),
    );
    expect(proposed.status).toBe(201);
    const body = (await proposed.json()) as { id: string; proposer_type: string };
    expect(body.proposer_type).toBe("automation");

    const tokenApprove = await ctx.app.request(
      `/change-requests/${body.id}/approve`,
      postJson({}, scoped),
    );
    expect(tokenApprove.status).toBe(403);
    expect(await tokenApprove.json()).toMatchObject({ error: "human_approval_required" });

    const ownerApprove = await ctx.app.request(
      `/change-requests/${body.id}/approve`,
      postJson({}, ownerToken),
    );
    expect(ownerApprove.status).toBe(200);
    const ownerApply = await ctx.app.request(
      `/change-requests/${body.id}/apply`,
      postJson({}, ownerToken),
    );
    expect(ownerApply.status).toBe(200);
    expect(ctx.getApplied()).toBe(1);
  });

  it("rejects request lifecycle conflicts and reports handler failures", async () => {
    const created = (await (
      await ctx.app.request(
        "/change-requests",
        postJson({ kind: "test.change", title: "x", payload: { value: 1 } }, ownerToken),
      )
    ).json()) as { id: string };

    const pendingApply = await ctx.app.request(
      `/change-requests/${created.id}/apply`,
      postJson({}, ownerToken),
    );
    expect(pendingApply.status).toBe(409);

    await ctx.app.request(
      `/change-requests/${created.id}/reject`,
      postJson({ note: "no" }, ownerToken),
    );
    const rejectedApply = await ctx.app.request(
      `/change-requests/${created.id}/apply`,
      postJson({}, ownerToken),
    );
    expect(rejectedApply.status).toBe(409);
    expect(await rejectedApply.json()).toMatchObject({ error: "change_request_not_approved" });

    ctx.service.registerHandler("test.fail", {
      apply: () => {
        throw new Error("boom");
      },
    });
    const failing = (await (
      await ctx.app.request(
        "/change-requests",
        postJson({ kind: "test.fail", title: "fail", payload: {} }, ownerToken),
      )
    ).json()) as { id: string };
    await ctx.app.request(
      `/change-requests/${failing.id}/approve`,
      postJson({}, ownerToken),
    );
    const failedApply = await ctx.app.request(
      `/change-requests/${failing.id}/apply`,
      postJson({}, ownerToken),
    );
    expect(failedApply.status).toBe(500);
    expect(await failedApply.json()).toMatchObject({ error: "apply_failed" });
    const failedRow = (await (
      await ctx.app.request(`/change-requests/${failing.id}`, {
        headers: { authorization: `Bearer ${ownerToken}` },
      })
    ).json()) as { status: string; apply_error: string };
    expect(failedRow).toMatchObject({ status: "failed", apply_error: "boom" });
  });
});
