import type { Context, Hono, MiddlewareHandler } from "hono";
import {
  ChangeRequestError,
  type ChangeRequestService,
} from "./change-requests.js";
import type { PlatformEnv } from "./auth.js";
import type { PlatformDatabase } from "./db/database.js";
import { resolveTenantProject } from "./projects.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

async function readOptionalJsonObject(
  c: Context<PlatformEnv>,
): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await c.req.json();
    return isRecord(body) ? body : null;
  } catch {
    return {};
  }
}

function errorResponse(c: Context<PlatformEnv>, error: unknown): Response {
  if (error instanceof ChangeRequestError) {
    return c.json(
      {
        error: error.code,
        message: error.message,
        ...(error.details === undefined ? {} : { details: error.details }),
      },
      error.status as 400 | 403 | 404 | 409 | 422 | 500,
    );
  }
  return c.json(
    {
      error: "internal_error",
      message: error instanceof Error ? error.message : "internal error",
    },
    500,
  );
}

export function mountChangeRequestRoutes(
  app: Hono<PlatformEnv>,
  deps: {
    db: PlatformDatabase;
    service: ChangeRequestService;
  },
  auth: MiddlewareHandler<PlatformEnv>,
): void {
  const { db, service } = deps;

  app.post("/change-requests", auth, async (c) => {
    const body = await (async () => {
      try {
        const parsed: unknown = await c.req.json();
        return isRecord(parsed) ? parsed : null;
      } catch {
        return null;
      }
    })();
    if (!body) return c.json({ error: "invalid_request" }, 400);
    const tenant = c.get("tenant");
    const actor = c.get("auth");

    let proposer: { type: "user" | "ai" | "automation"; id?: string | null };
    if (actor.type === "user") {
      const userId = actor.userId ?? actor.id;
      if (!userId) return c.json({ error: "forbidden" }, 403);
      proposer = { type: "user", id: userId };
    } else {
      const scopes = actor.scopes ?? [];
      if (
        !scopes.includes("change_requests:propose") &&
        !scopes.includes("*")
      ) {
        return c.json(
          { error: "insufficient_scope", scope: "change_requests:propose" },
          403,
        );
      }
      proposer = { type: "automation", id: actor.id };
    }

    if (typeof body.kind !== "string" || !body.kind.trim()) {
      return c.json({ error: "invalid_request", field: "kind" }, 400);
    }
    if (typeof body.title !== "string" || !body.title.trim()) {
      return c.json({ error: "invalid_request", field: "title" }, 400);
    }
    if (!isRecord(body.payload)) {
      return c.json({ error: "invalid_request", field: "payload" }, 400);
    }
    let projectId: string | null = null;
    if (body.project_id !== undefined && body.project_id !== null) {
      if (typeof body.project_id !== "string" || !body.project_id.trim()) {
        return c.json({ error: "invalid_request", field: "project_id" }, 400);
      }
      const project = await resolveTenantProject(db, tenant.id, body.project_id);
      if (!project) return c.json({ error: "project_not_found" }, 404);
      projectId = project.id;
    }
    if (
      body.risk_level !== undefined &&
      typeof body.risk_level !== "string"
    ) {
      return c.json({ error: "invalid_request", field: "risk_level" }, 400);
    }
    if (body.summary !== undefined && body.summary !== null && typeof body.summary !== "string") {
      return c.json({ error: "invalid_request", field: "summary" }, 400);
    }
    if (
      body.expires_at !== undefined &&
      body.expires_at !== null &&
      typeof body.expires_at !== "string"
    ) {
      return c.json({ error: "invalid_request", field: "expires_at" }, 400);
    }
    if (
      body.idempotency_key !== undefined &&
      body.idempotency_key !== null &&
      typeof body.idempotency_key !== "string"
    ) {
      return c.json({ error: "invalid_request", field: "idempotency_key" }, 400);
    }
    try {
      const created = await service.create({
        tenantId: tenant.id,
        projectId,
        kind: body.kind.trim(),
        ...(typeof body.risk_level === "string"
          ? { riskLevel: body.risk_level as "low" | "medium" | "high" }
          : {}),
        title: body.title,
        ...(body.summary === undefined ? {} : { summary: body.summary as string | null }),
        ...(body.diff === undefined ? {} : { diff: body.diff }),
        payload: body.payload,
        proposer,
        ...(body.expires_at === undefined
          ? {}
          : { expiresAt: body.expires_at as string | null }),
        ...(body.idempotency_key === undefined
          ? {}
          : { idempotencyKey: body.idempotency_key as string | null }),
      });
      return c.json(created, 201);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.get("/change-requests", auth, async (c) => {
    const tenant = c.get("tenant");
    const limitRaw = Number(c.req.query("limit"));
    const offsetRaw = Number(c.req.query("offset"));
    try {
      const items = await service.list(tenant.id, {
        ...(c.req.query("project_id")
          ? { projectId: c.req.query("project_id")! }
          : {}),
        ...(c.req.query("status") ? { status: c.req.query("status")! } : {}),
        ...(c.req.query("kind") ? { kind: c.req.query("kind")! } : {}),
        ...(Number.isFinite(limitRaw) && limitRaw > 0 ? { limit: limitRaw } : {}),
        ...(Number.isFinite(offsetRaw) && offsetRaw >= 0 ? { offset: offsetRaw } : {}),
      });
      return c.json({ items });
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.get("/change-requests/:id", auth, async (c) => {
    const tenant = c.get("tenant");
    try {
      return c.json(await service.get(tenant.id, c.req.param("id")));
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post("/change-requests/:id/approve", auth, async (c) => {
    const body = await readOptionalJsonObject(c);
    if (!body) return c.json({ error: "invalid_request" }, 400);
    if (body.note !== undefined && body.note !== null && typeof body.note !== "string") {
      return c.json({ error: "invalid_request", field: "note" }, 400);
    }
    const tenant = c.get("tenant");
    const actor = c.get("auth");
    try {
      const result = await service.approve(tenant.id, c.req.param("id"), actor, {
        ...(body.note === undefined ? {} : { note: body.note as string | null }),
      });
      return c.json(result);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post("/change-requests/:id/reject", auth, async (c) => {
    const body = await readOptionalJsonObject(c);
    if (!body) return c.json({ error: "invalid_request" }, 400);
    if (body.note !== undefined && body.note !== null && typeof body.note !== "string") {
      return c.json({ error: "invalid_request", field: "note" }, 400);
    }
    const tenant = c.get("tenant");
    const actor = c.get("auth");
    try {
      const result = await service.reject(tenant.id, c.req.param("id"), actor, {
        ...(body.note === undefined ? {} : { note: body.note as string | null }),
      });
      return c.json(result);
    } catch (error) {
      return errorResponse(c, error);
    }
  });

  app.post("/change-requests/:id/apply", auth, async (c) => {
    const tenant = c.get("tenant");
    const actor = c.get("auth");
    try {
      return c.json(await service.apply(tenant.id, c.req.param("id"), actor));
    } catch (error) {
      return errorResponse(c, error);
    }
  });
}
