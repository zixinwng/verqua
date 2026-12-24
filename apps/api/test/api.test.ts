import { describe, expect, it } from "vitest";
import { createApi } from "../src/index.js";
import {
  TENANT_ID,
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
  seedTenant,
} from "./helpers.js";

const ALL_TABLES = [
  // platform
  "tenants",
  "users",
  "memberships",
  "api_tokens",
  "audit_logs",
  "connectors",
  "llm_providers",
  "outbound_webhooks",
  "webhook_deliveries",
  "projects",
  // eval
  "eval_project_configs",
  "eval_rounds",
  "eval_queries",
  "eval_items",
  "eval_judgments",
  "eval_gold_labels",
  "eval_calibration_runs",
  "eval_gate_runs",
  // cases
  "case_items",
  "case_clusters",
  "case_attributions",
  "case_history_events",
  // rules
  "rule_sets",
  "rule_items",
  "rule_releases",
  "rule_blocklist_entries",
  "rule_approvals",
  "rule_autopilot_runs",
  // experiments
  "exp_layers",
  "exp_experiments",
  "exp_variants",
  "exp_events",
  "exp_alerts",
  "exp_lifecycle_events",
  "exp_conclusions",
];

describe("apps/api unified host", () => {
  it("applies all five package migrations and exposes health/readiness", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    try {
      const tables = await api.db.all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
      );
      const names = tables.map((row) => row.name);
      for (const table of ALL_TABLES) {
        expect(names).toContain(table);
      }

      const health = await api.app.request("/healthz");
      expect(health.status).toBe(200);
      expect(await health.json()).toMatchObject({
        status: "ok",
        service: "verqua-api",
        dialect: "sqlite",
      });

      const ready = await api.app.request("/readyz");
      expect(ready.status).toBe(200);
      expect(await ready.json()).toMatchObject({
        status: "ready",
        dialect: "sqlite",
      });
    } finally {
      await api.close();
    }
  });

  it("requires authentication and mounts both /v1 and /api aliases", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    try {
      const seeded = await seedTenant(api.db);

      const unauth = await api.app.request("/v1/eval/rounds");
      expect(unauth.status).toBe(401);

      const v1 = await api.app.request("/v1/eval/rounds", {
        headers: { authorization: `Bearer ${seeded.token}` },
      });
      expect(v1.status).toBe(200);
      expect(await v1.json()).toMatchObject({ items: [] });

      const apiAlias = await api.app.request("/api/eval/rounds", {
        headers: { authorization: `Bearer ${seeded.token}` },
      });
      expect(apiAlias.status).toBe(200);

      const platformAlias = await api.app.request("/api/platform/auth/me", {
        headers: { authorization: `Bearer ${seeded.token}` },
      });
      expect(platformAlias.status).toBe(200);
      const me = (await platformAlias.json()) as {
        auth: { tenantId: string };
        tenant: { id: string };
      };
      expect(me.tenant.id).toBe(TENANT_ID);

      const missing = await api.app.request("/does-not-exist");
      expect(missing.status).toBe(404);
      expect(await missing.json()).toMatchObject({ error: "not_found" });
    } finally {
      await api.close();
    }
  });

  it("blocks disabled-module routes with 403 module_disabled and skips bus dispatch", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    try {
      const seeded = await seedTenant(api.db, {
        enabledModules: ["eval", "rules", "experiments"],
      });

      const casesRoute = await api.app.request("/v1/cases/clusters", {
        headers: { authorization: `Bearer ${seeded.token}` },
      });
      expect(casesRoute.status).toBe(403);
      expect(await casesRoute.json()).toEqual({
        error: "module_disabled",
        module: "cases",
      });

      const evalRoute = await api.app.request("/v1/eval/rounds", {
        headers: { authorization: `Bearer ${seeded.token}` },
      });
      expect(evalRoute.status).toBe(200);

      const skipped = await api.bus.publish({
        type: "cases.cluster.handoff",
        tenantId: TENANT_ID,
        projectId: "proj_1",
        source: "cases",
        payload: {
          event: "cluster.handoff",
          cluster_id: "clu_disabled",
          title: "disabled module event",
        },
      });
      expect(skipped.skipped).toBe(true);
      expect(skipped.skippedReason).toBe("module_disabled");
      expect(skipped.handled).toBe(0);
      expect(
        await api.services.rules.listSuggestions(TENANT_ID, {
          source_cluster_id: "clu_disabled",
        }),
      ).toHaveLength(0);
    } finally {
      await api.close();
    }
  });
});
