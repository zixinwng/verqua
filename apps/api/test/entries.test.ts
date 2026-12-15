import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type {
  D1DatabaseLike,
  D1PreparedStatementLike,
} from "@verqua/platform";
import {
  createWorkerApiFromEnv,
  startNodeApi,
  type NodeApi,
} from "../src/index.js";
import {
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
  seedTenant,
} from "./helpers.js";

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
        return {
          success: true,
          meta: { changes: Number(result.changes ?? 0) },
        };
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

const running: NodeApi[] = [];
afterEach(async () => {
  await Promise.all(running.splice(0).map((api) => api.close()));
});

describe("apps/api Node and Workers entries", () => {
  it("starts a real Node HTTP server with health endpoints", async () => {
    const api = await startNodeApi({
      host: "127.0.0.1",
      port: 0,
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    running.push(api);

    const health = await fetch(`${api.url}/healthz`);
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({
      status: "ok",
      service: "verqua-api",
    });

    const ready = await fetch(`${api.url}/readyz`);
    expect(ready.status).toBe(200);
    expect(await ready.json()).toMatchObject({ status: "ready" });
  });

  it("serves the unified app through the Cloudflare Workers D1 entry", async () => {
    const worker = await createWorkerApiFromEnv({
      DB: createD1Like(),
      VERQUA_SESSION_SECRET: TEST_SESSION_SECRET,
      VERQUA_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    });
    try {
      const health = await worker.fetch(
        new Request("https://api.verqua.test/healthz"),
        { waitUntil() {} },
      );
      expect(health.status).toBe(200);
      expect(await health.json()).toMatchObject({ status: "ok", dialect: "sqlite" });

      const seeded = await seedTenant(worker.db);
      const projects = await worker.fetch(
        new Request("https://api.verqua.test/v1/eval/projects", {
          headers: { authorization: `Bearer ${seeded.token}` },
        }),
        { waitUntil() {} },
      );
      expect(projects.status).toBe(200);
      expect(await projects.json()).toMatchObject({ items: [] });
    } finally {
      await worker.close();
    }
  });
});
