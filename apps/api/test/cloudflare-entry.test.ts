import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { D1DatabaseLike, D1PreparedStatementLike } from "@verqua/platform";
import cloudflareWorker, { type CloudflareWorkerEnv } from "../src/cloudflare.js";
import { createApi } from "../src/index.js";
import { DEMO_ADMIN_EMAIL, DEMO_ADMIN_PASSWORD, DEMO_TENANT_SLUG, seedDemoData } from "../src/seed.js";
import { TEST_ENCRYPTION_KEY, TEST_SESSION_SECRET } from "./helpers.js";

function createD1Like(): D1DatabaseLike {
  const db = new DatabaseSync(":memory:");
  const prepare = (sql: string, params: unknown[] = []): D1PreparedStatementLike => {
    const statement = db.prepare(sql);
    return {
      bind(...values: unknown[]) {
        return prepare(sql, values);
      },
      async all<T = unknown>() {
        return {
          success: true,
          results: statement.all(...(params as never[])) as T[],
        };
      },
      async run() {
        const result = statement.run(...(params as never[]));
        return { success: true, meta: { changes: Number(result.changes ?? 0) } };
      },
      async first<T = unknown>() {
        const row = statement.get(...(params as never[]));
        return (row ?? null) as T | null;
      },
    };
  };
  return {
    prepare(sql: string) {
      return prepare(sql);
    },
    async exec(sql: string) {
      db.exec(sql);
    },
  };
}

const ctx = { waitUntil() {} };

describe("Cloudflare Workers entry", () => {
  it("serves API, ranking routes and static assets fallback with pre-seeded D1 data", async () => {
    const d1 = createD1Like();
    const seedApi = await createApi({
      d1,
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    try {
      await seedDemoData(seedApi.db, {
        now: () => new Date("2026-12-20T08:00:00.000Z"),
        demoSearchUrl: "",
        rankingBaseUrl: "https://verqua.test",
      });

      const seededUser = await seedApi.db.get<{ password_hash: string }>(
        "SELECT password_hash FROM users WHERE email = ?",
        [DEMO_ADMIN_EMAIL],
      );
      expect(seededUser?.password_hash.startsWith("pbkdf2$sha256$1000$")).toBe(true);

      const connector = await seedApi.db.get<{ config_json: string }>(
        "SELECT config_json FROM connectors WHERE id = ?",
        ["con_demo_main"],
      );
      expect(JSON.parse(connector?.config_json ?? "{}")).toEqual({ mode: "in-process" });

      const endpoint = await seedApi.db.get<{ endpoint_url: string }>(
        "SELECT endpoint_url FROM ranking_endpoints WHERE id = ?",
        ["rke_demo_main_gmv"],
      );
      expect(endpoint?.endpoint_url).toBe("https://verqua.test/ranking/v1/score");
    } finally {
      await seedApi.close();
    }

    let execCalls = 0;
    const trackedD1: D1DatabaseLike = {
      prepare: (sql) => d1.prepare(sql),
      async exec(sql) {
        execCalls += 1;
        await d1.exec(sql);
      },
    };
    const assets: string[] = [];
    const env: CloudflareWorkerEnv = {
      DB: trackedD1,
      VERQUA_RUN_MIGRATIONS: "false",
      VERQUA_SESSION_SECRET: TEST_SESSION_SECRET,
      VERQUA_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
      ASSETS: {
        async fetch(request: Request) {
          assets.push(new URL(request.url).pathname);
          return new Response("<div id=\"app\"></div>", {
            headers: { "content-type": "text/html" },
          });
        },
      },
    };

    const health = await cloudflareWorker.fetch(
      new Request("https://verqua.test/healthz"),
      env,
      ctx,
    );
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ status: "ok", service: "verqua-api" });
    expect(execCalls).toBe(0);

    const login = await cloudflareWorker.fetch(
      new Request("https://verqua.test/api/platform/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: DEMO_ADMIN_EMAIL,
          password: DEMO_ADMIN_PASSWORD,
          tenant_slug: DEMO_TENANT_SLUG,
        }),
      }),
      env,
      ctx,
    );
    expect(login.status).toBe(200);
    const { token } = (await login.json()) as { token: string };
    expect(typeof token).toBe("string");

    const me = await cloudflareWorker.fetch(
      new Request("https://verqua.test/api/platform/auth/me", {
        headers: { authorization: `Bearer ${token}` },
      }),
      env,
      ctx,
    );
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ user: { email: DEMO_ADMIN_EMAIL } });

    const rankingHealth = await cloudflareWorker.fetch(
      new Request("https://verqua.test/ranking/healthz"),
      env,
      ctx,
    );
    expect(rankingHealth.status).toBe(200);
    expect(await rankingHealth.json()).toMatchObject({ ok: true });

    const score = await cloudflareWorker.fetch(
      new Request("https://verqua.test/ranking/v1/score", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          query: "降噪耳机",
          candidates: [
            { item_id: "sku_a", title: "降噪耳机" },
            { item_id: "sku_b", title: "手机壳" },
          ],
        }),
      }),
      env,
      ctx,
    );
    expect(score.status).toBe(200);
    expect(await score.json()).toMatchObject({ model_version: "main-gmv-ltr:v3" });

    const invalidScore = await cloudflareWorker.fetch(
      new Request("https://verqua.test/ranking/v1/score", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: "降噪耳机" }),
      }),
      env,
      ctx,
    );
    expect(invalidScore.status).toBe(400);
    expect(await invalidScore.json()).toMatchObject({ error: "invalid_request" });

    const page = await cloudflareWorker.fetch(
      new Request("https://verqua.test/login"),
      env,
      ctx,
    );
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("<div id=\"app\">");
    expect(assets).toEqual(["/login"]);
  });

  it("can skip runtime migrations when the schema was applied out of band", async () => {
    const d1 = createD1Like();
    let execCalls = 0;
    const trackedD1: D1DatabaseLike = {
      prepare: (sql) => d1.prepare(sql),
      async exec(sql) {
        execCalls += 1;
        await d1.exec(sql);
      },
    };
    const env: CloudflareWorkerEnv = {
      DB: trackedD1,
      VERQUA_RUN_MIGRATIONS: "false",
      VERQUA_SESSION_SECRET: TEST_SESSION_SECRET,
      VERQUA_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    };
    const health = await cloudflareWorker.fetch(
      new Request("https://verqua.test/healthz"),
      env,
      ctx,
    );
    expect(health.status).toBe(200);
    expect(execCalls).toBe(0);
  });
});
