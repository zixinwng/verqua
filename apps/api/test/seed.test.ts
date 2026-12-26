import { afterEach, describe, expect, it } from "vitest";
import { createApi, startNodeApi, type NodeApi } from "../src/index.js";
import {
  DEMO_ADMIN_EMAIL,
  DEMO_ADMIN_PASSWORD,
  DEMO_ANNOTATOR_EMAIL,
  DEMO_CONNECTOR_URL,
  DEMO_OPS_EMAIL,
  DEMO_REVIEWER_EMAIL,
  DEMO_TENANT_SLUG,
  seedDemoData,
} from "../src/seed.js";
import { TEST_ENCRYPTION_KEY, TEST_SESSION_SECRET } from "./helpers.js";

async function login(app: Awaited<ReturnType<typeof createApi>>, email: string, password: string) {
  return app.app.request("/api/platform/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password, tenant_slug: DEMO_TENANT_SLUG }),
  });
}

const running: NodeApi[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map((api) => api.close()));
});

describe("demo seed", () => {
  it("seeds the demo tenant, four accounts, projects, connectors and blocklists idempotently", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    try {
      const first = await seedDemoData(api.db, {
        now: () => new Date("2026-12-15T08:00:00.000Z"),
      });
      expect(first.seeded).toBe(true);
      expect(first.tenantId).toBeTruthy();

      const second = await seedDemoData(api.db);
      expect(second.seeded).toBe(false);
      expect(second.tenantId).toBe(first.tenantId);

      const tenants = await api.db.all<{ slug: string; name: string; enabled_modules: string }>(
        "SELECT slug, name, enabled_modules FROM tenants",
      );
      expect(tenants).toEqual([
        {
          slug: "demo",
          name: "Verqua Demo",
          enabled_modules: JSON.stringify(["eval", "cases", "rules", "experiments"]),
        },
      ]);

      const users = await api.db.all<{ email: string }>(
        "SELECT email FROM users ORDER BY email ASC",
      );
      expect(users.map((row) => row.email)).toEqual([
        "admin@verqua.dev",
        "annotator@verqua.dev",
        "ops@verqua.dev",
        "reviewer@verqua.dev",
      ]);

      const memberships = await api.db.all<{ email: string; role: string }>(
        `SELECT u.email AS email, m.role AS role
         FROM memberships m INNER JOIN users u ON u.id = m.user_id
         ORDER BY u.email ASC`,
      );
      expect(memberships).toEqual([
        { email: "admin@verqua.dev", role: "owner" },
        { email: "annotator@verqua.dev", role: "viewer" },
        { email: "ops@verqua.dev", role: "admin" },
        { email: "reviewer@verqua.dev", role: "editor" },
      ]);

      const projectMemberships = await api.db.all<{
        email: string;
        project_id: string;
        role: string;
      }>(
        `SELECT u.email AS email, pm.project_id AS project_id, pm.role AS role
         FROM project_memberships pm INNER JOIN users u ON u.id = pm.user_id
         ORDER BY u.email ASC, pm.project_id ASC`,
      );
      expect(projectMemberships).toEqual([
        { email: "annotator@verqua.dev", project_id: "proj_demo_main", role: "annotator" },
        { email: "reviewer@verqua.dev", project_id: "proj_demo_main", role: "editor" },
        { email: "reviewer@verqua.dev", project_id: "proj_demo_shop", role: "viewer" },
      ]);

      const connectors = await api.db.all<{
        name: string;
        type: string;
        config_json: string;
        is_default: number | boolean;
      }>("SELECT name, type, config_json, is_default FROM connectors ORDER BY is_default DESC, name ASC");
      expect(connectors).toHaveLength(2);
      expect(connectors[0]).toMatchObject({ name: "demo-main-search", type: "demo", is_default: 1 });
      expect(connectors[1]).toMatchObject({ name: "demo-staging-search", type: "demo", is_default: 0 });
      expect(JSON.parse(connectors[0]!.config_json)).toMatchObject({
        baseUrl: DEMO_CONNECTOR_URL,
      });

      const projects = await api.db.all<{
        slug: string;
        name: string;
        is_default: number | boolean;
        staging_connector_id: string | null;
        ai_capabilities_json: string;
      }>(
        "SELECT slug, name, is_default, staging_connector_id, ai_capabilities_json FROM projects ORDER BY is_default DESC, slug ASC",
      );
      expect(projects).toEqual([
        {
          slug: "main-search",
          name: "主搜",
          is_default: 1,
          staging_connector_id: "con_demo_staging",
          ai_capabilities_json: JSON.stringify({ enabled: true, search_ai_answer: true }),
        },
        {
          slug: "shop-search",
          name: "商家搜索",
          is_default: 0,
          staging_connector_id: "con_demo_staging",
          ai_capabilities_json: "{}",
        },
      ]);

      const blocklists = await api.db.all<{
        project_id: string | null;
        dimension: string;
        value: string;
      }>(
        "SELECT project_id, dimension, value FROM rule_blocklist_entries ORDER BY dimension ASC, value ASC",
      );
      expect(blocklists).toEqual([
        { project_id: "proj_demo_main", dimension: "blocked_item", value: "sku_violation_001" },
        { project_id: "proj_demo_main", dimension: "blocked_query", value: "测试刷单" },
        { project_id: null, dimension: "blocked_query", value: "违禁测试词" },
        { project_id: "proj_demo_shop", dimension: "blocked_shop", value: "shop_violation_test" },
      ]);

      const adminLogin = await login(api, DEMO_ADMIN_EMAIL, DEMO_ADMIN_PASSWORD);
      expect(adminLogin.status).toBe(200);
      expect(await adminLogin.json()).toMatchObject({
        token_type: "bearer",
        role: "owner",
        user: { email: DEMO_ADMIN_EMAIL },
        tenant: {
          slug: "demo",
          name: "Verqua Demo",
          enabled_modules: ["eval", "cases", "rules", "experiments"],
        },
      });

      const reviewerLogin = await login(api, DEMO_REVIEWER_EMAIL, DEMO_ADMIN_PASSWORD);
      expect(reviewerLogin.status).toBe(200);
      expect(await reviewerLogin.json()).toMatchObject({
        role: "editor",
        user: { email: DEMO_REVIEWER_EMAIL },
      });

      const annotatorLogin = await login(api, DEMO_ANNOTATOR_EMAIL, DEMO_ADMIN_PASSWORD);
      expect(annotatorLogin.status).toBe(200);
      expect(await annotatorLogin.json()).toMatchObject({
        role: "viewer",
        user: { email: DEMO_ANNOTATOR_EMAIL },
      });

      const opsLogin = await login(api, DEMO_OPS_EMAIL, DEMO_ADMIN_PASSWORD);
      expect(opsLogin.status).toBe(200);
      expect(await opsLogin.json()).toMatchObject({
        role: "admin",
        user: { email: DEMO_OPS_EMAIL },
      });

      // No fake LLM providers are seeded.
      expect(await api.db.all("SELECT id FROM llm_providers")).toEqual([]);
    } finally {
      await api.close();
    }
  });

  it("does not overwrite existing demo tenant data on repeated seed", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    try {
      await seedDemoData(api.db);
      await api.db.run("UPDATE tenants SET name = ? WHERE slug = ?", ["Custom Demo", "demo"]);
      const second = await seedDemoData(api.db);
      expect(second.seeded).toBe(false);
      const tenant = await api.db.get<{ name: string }>(
        "SELECT name FROM tenants WHERE slug = ?",
        ["demo"],
      );
      expect(tenant?.name).toBe("Custom Demo");
    } finally {
      await api.close();
    }
  });

  it("auto-seeds when the Node API starts unless VERQUA_AUTO_SEED=false", async () => {
    const auto = await startNodeApi({
      host: "127.0.0.1",
      port: 0,
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    running.push(auto);
    const autoLogin = await fetch(`${auto.url}/api/platform/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: DEMO_ADMIN_EMAIL,
        password: DEMO_ADMIN_PASSWORD,
        tenant_slug: DEMO_TENANT_SLUG,
      }),
    });
    expect(autoLogin.status).toBe(200);

    const disabled = await startNodeApi({
      host: "127.0.0.1",
      port: 0,
      sqlite: ":memory:",
      env: { VERQUA_AUTO_SEED: "false" },
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    running.push(disabled);
    const disabledLogin = await fetch(`${disabled.url}/api/platform/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: DEMO_ADMIN_EMAIL,
        password: DEMO_ADMIN_PASSWORD,
        tenant_slug: DEMO_TENANT_SLUG,
      }),
    });
    expect(disabledLogin.status).toBe(401);
  });
});
