import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  applyMigrations,
  BASELINE_SQL,
  convertQuestionMarks,
  createD1Database,
  createPgDatabase,
  createSqliteDatabase,
  MIGRATIONS_TABLE,
  PG_0002_SEARCH_API_KEYS_SQL,
  PG_0003_PERSONALIZATION_SQL,
  PG_BASELINE_SQL,
  PLATFORM_MIGRATIONS,
  SQLITE_0002_SEARCH_API_KEYS_SQL,
  SQLITE_0003_PERSONALIZATION_SQL,
  SQLITE_BASELINE_SQL,
  splitMigrationStatements,
} from "../src/index.js";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));

describe("dual-dialect migrations", () => {
  it("keeps inline migration constants in sync with canonical SQL files", () => {
    const sqliteFile = readFileSync(`${packageRoot}/drizzle/0001_init.sql`, "utf8");
    const pgFile = readFileSync(`${packageRoot}/drizzle-pg/0001_init.sql`, "utf8");
    const sqlite0002 = readFileSync(`${packageRoot}/drizzle/0002_search_api_keys.sql`, "utf8");
    const pg0002 = readFileSync(`${packageRoot}/drizzle-pg/0002_search_api_keys.sql`, "utf8");
    expect(SQLITE_BASELINE_SQL.trim()).toBe(sqliteFile.trim());
    expect(PG_BASELINE_SQL.trim()).toBe(pgFile.trim());
    expect(SQLITE_0002_SEARCH_API_KEYS_SQL.trim()).toBe(sqlite0002.trim());
    expect(PG_0002_SEARCH_API_KEYS_SQL.trim()).toBe(pg0002.trim());
    expect(BASELINE_SQL.sqlite).toBe(SQLITE_BASELINE_SQL);
    expect(BASELINE_SQL.pg).toBe(PG_BASELINE_SQL);
    const sqlite0003 = readFileSync(`${packageRoot}/drizzle/0003_personalization.sql`, "utf8");
    const pg0003 = readFileSync(`${packageRoot}/drizzle-pg/0003_personalization.sql`, "utf8");
    expect(SQLITE_0003_PERSONALIZATION_SQL.trim()).toBe(sqlite0003.trim());
    expect(PG_0003_PERSONALIZATION_SQL.trim()).toBe(pg0003.trim());
    expect(PLATFORM_MIGRATIONS.map((step) => step.id)).toEqual([
      "0001_init",
      "0002_search_api_keys",
      "0003_personalization",
      "0004_ranking_personalization",
    ]);
    expect(splitMigrationStatements(SQLITE_BASELINE_SQL).length).toBeGreaterThan(15);
  });

  it("defines the platform tables across the ordered migrations in both dialects", () => {
    const expected = [
      "tenants",
      "users",
      "memberships",
      "api_tokens",
      "audit_logs",
      "connectors",
      "llm_providers",
      "outbound_webhooks",
      "webhook_deliveries",
      "change_requests",
      "agent_conversations",
      "agent_messages",
      "ranking_endpoints",
      "ranking_models",
      "ranking_model_versions",
      "ranking_training_jobs",
      "suggest_configs",
      "suggest_dictionary_entries",
      "ai_answer_knowledge_sources",
      "ai_answer_profiles",
      "ai_answer_versions",
      "ai_answer_usage_daily",
      "search_api_keys",
      "personalization_profile_providers",
      "personalization_settings",
    ];
    const combinedSqlite = PLATFORM_MIGRATIONS.map((s) => s.sql.sqlite).join("\n");
    const combinedPg = PLATFORM_MIGRATIONS.map((s) => s.sql.pg).join("\n");
    for (const sql of [combinedSqlite, combinedPg]) {
      for (const table of expected) {
        expect(sql).toContain(`CREATE TABLE IF NOT EXISTS "${table}"`);
      }
    }
    expect(SQLITE_BASELINE_SQL).not.toContain(`"search_api_keys"`);
    expect(PG_BASELINE_SQL).not.toContain(`"search_api_keys"`);
    expect(SQLITE_BASELINE_SQL).not.toContain(`"gateway_public_url"`);
    expect(PG_BASELINE_SQL).not.toContain(`"gateway_public_url"`);
  });

  it("adopts a pre-ledger 583a62c SQLite baseline and applies only 0002_search_api_keys", async () => {
    const db = await createSqliteDatabase();
    // Simulate existing Cloudflare D1 deployed at 583a62c (no _verqua_migrations table).
    await db.exec(SQLITE_BASELINE_SQL);
    const at = "2026-12-26T00:00:00.000Z";
    await db.run(
      "INSERT INTO tenants (id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      ["t_live", "demo", "Demo", at, at],
    );
    await db.run(
      "INSERT INTO projects (id, tenant_id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      ["p_live", "t_live", "main", "Main", at, at],
    );

    await applyMigrations(db);
    await applyMigrations(db);

    const ledger = await db.all<{ id: string }>(
      `SELECT "id" FROM "${MIGRATIONS_TABLE}" ORDER BY "id"`,
    );
    expect(ledger.map((row) => row.id)).toEqual([
      "platform:0001_init",
      "platform:0002_search_api_keys",
      "platform:0003_personalization",
      "platform:0004_ranking_personalization",
    ]);

    const project = await db.get<{ id: string; gateway_public_url: string | null }>(
      "SELECT id, gateway_public_url FROM projects WHERE id = ?",
      ["p_live"],
    );
    expect(project).toEqual({ id: "p_live", gateway_public_url: null });

    const keyTable = await db.get<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'search_api_keys'",
    );
    expect(keyTable?.name).toBe("search_api_keys");
    await db.close();
  });

  it("skips ALTER TABLE ADD COLUMN on SQLite when the column already exists", async () => {
    const db = await createSqliteDatabase();
    await db.exec(SQLITE_BASELINE_SQL);
    await db.exec(`ALTER TABLE "projects" ADD COLUMN "gateway_public_url" text;`);

    await applyMigrations(db);

    const ledger = await db.all<{ id: string }>(
      `SELECT "id" FROM "${MIGRATIONS_TABLE}" ORDER BY "id"`,
    );
    expect(ledger.map((row) => row.id)).toEqual([
      "platform:0001_init",
      "platform:0002_search_api_keys",
      "platform:0003_personalization",
      "platform:0004_ranking_personalization",
    ]);
    await db.close();
  });

  it("applies the SQLite baseline idempotently and preserves defaults", async () => {
    const db = await createSqliteDatabase();
    expect(db.dialect).toBe("sqlite");
    await applyMigrations(db);
    await applyMigrations(db);

    const tables = await db.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    );
    expect(tables.map((row) => row.name)).toEqual(
      expect.arrayContaining([
        "tenants",
        "users",
        "memberships",
        "api_tokens",
        "audit_logs",
        "connectors",
        "llm_providers",
        "outbound_webhooks",
        "webhook_deliveries",
        "change_requests",
        "agent_conversations",
        "agent_messages",
        "ranking_endpoints",
        "ranking_models",
        "ranking_model_versions",
        "ranking_training_jobs",
        "suggest_configs",
        "suggest_dictionary_entries",
        "ai_answer_knowledge_sources",
        "ai_answer_profiles",
        "ai_answer_versions",
        "ai_answer_usage_daily",
        "search_api_keys",
      ]),
    );

    await db.run(
      "INSERT INTO tenants (id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      ["t1", "acme", "Acme", "2026-01-01", "2026-01-01"],
    );
    const tenant = await db.get<{ enabled_modules: string; settings: string }>(
      "SELECT enabled_modules, settings FROM tenants WHERE id = ?",
      ["t1"],
    );
    expect(JSON.parse(tenant!.enabled_modules)).toEqual([
      "eval",
      "cases",
      "rules",
      "experiments",
    ]);
    expect(tenant!.settings).toBe("{}");
    await db.close();
  });

  it("idempotently adds ai_capabilities_json to pre-existing SQLite projects table", async () => {
    const db = await createSqliteDatabase();
    await db.exec(`
      CREATE TABLE "tenants" (
        "id" text PRIMARY KEY NOT NULL,
        "slug" text NOT NULL,
        "name" text NOT NULL,
        "enabled_modules" text NOT NULL DEFAULT '["eval","cases","rules","experiments"]',
        "settings" text NOT NULL DEFAULT '{}',
        "created_at" text NOT NULL,
        "updated_at" text NOT NULL
      );
      CREATE TABLE "projects" (
        "id" text PRIMARY KEY NOT NULL,
        "tenant_id" text NOT NULL REFERENCES "tenants"("id"),
        "slug" text NOT NULL,
        "name" text NOT NULL,
        "description" text,
        "primary_connector_id" text,
        "staging_connector_id" text,
        "field_mapping_json" text NOT NULL DEFAULT '{}',
        "approval_policy_json" text NOT NULL DEFAULT '{}',
        "status" text NOT NULL DEFAULT 'active',
        "is_default" integer NOT NULL DEFAULT 0,
        "created_at" text NOT NULL,
        "updated_at" text NOT NULL
      );
    `);
    await applyMigrations(db);
    await applyMigrations(db);
    const columns = await db.all<{ name: string; dflt_value: string | null }>(
      'PRAGMA table_info("projects")',
    );
    const col = columns.find((c) => c.name === "ai_capabilities_json");
    expect(col).toBeDefined();
    expect(col?.dflt_value).toBe("'{}'");
    const gatewayUrlCol = columns.find((c) => c.name === "gateway_public_url");
    expect(gatewayUrlCol).toBeDefined();
    await db.close();
  });

  it("supports CRUD across all platform tables on SQLite", async () => {
    const db = await createSqliteDatabase();
    await applyMigrations(db);
    const at = "2026-12-15T00:00:00.000Z";

    await db.run(
      "INSERT INTO tenants (id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      ["t1", "acme", "Acme", at, at],
    );
    await db.run(
      "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
      ["u1", "a@example.com", "Alice", "hash", at],
    );
    await db.run(
      "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
      ["m1", "t1", "u1", "owner", at],
    );
    await db.run(
      `INSERT INTO api_tokens
        (id, tenant_id, name, token_hash, token_prefix, scopes, expires_at, revoked_at, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["tok1", "t1", "ci", "hash", "vqt_", '["rules:write"]', null, null, "u1", at],
    );
    await db.run(
      `INSERT INTO audit_logs
        (id, tenant_id, actor_id, actor_type, action, resource_type, resource_id, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["aud1", "t1", "u1", "user", "tenant.updated", "tenant", "t1", "{}", at],
    );
    await db.run(
      `INSERT INTO connectors
        (id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["con1", "t1", "Demo", "demo", "{}", null, true, at, at],
    );
    await db.run(
      `INSERT INTO llm_providers
        (id, tenant_id, name, kind, base_url, model, encrypted_api_key, is_default, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["llm1", "t1", "Judge", "openai_compatible", "https://api.test/v1", "gpt", "enc", true, at],
    );
    await db.run(
      `INSERT INTO outbound_webhooks
        (id, tenant_id, name, url, events, encrypted_secret, enabled, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ["wh1", "t1", "Hook", "https://hook.test", '["*"]', "enc", true, at],
    );
    await db.run(
      `INSERT INTO webhook_deliveries
        (id, tenant_id, delivery_id, source, event, status, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ["whd1", "t1", "dlv1", "platform", "eval.round.completed", "delivered", at, at],
    );
    await db.run(
      `INSERT INTO change_requests
        (id, tenant_id, project_id, kind, risk_level, title, summary, diff_json, payload_json,
         proposer_type, proposer_id, status, expires_at, decided_by, decided_at, decision_note,
         applied_by, applied_at, apply_result_json, apply_error, idempotency_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        "chr1",
        "t1",
        null,
        "telemetry.source.activate",
        "medium",
        "Activate source",
        null,
        "{}",
        "{}",
        "user",
        "u1",
        "pending",
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        "idem-1",
        at,
        at,
      ],
    );

    expect((await db.all("SELECT * FROM tenants")).length).toBe(1);
    expect((await db.get<{ role: string }>("SELECT role FROM memberships WHERE id = ?", ["m1"]))?.role).toBe("owner");
    expect((await db.get<{ is_default: number }>("SELECT is_default FROM connectors WHERE id = ?", ["con1"]))?.is_default).toBe(1);
    const delivery = await db.get<{ delivery_id: string }>(
      "SELECT delivery_id FROM webhook_deliveries WHERE id = ?",
      ["whd1"],
    );
    expect(delivery?.delivery_id).toBe("dlv1");
    const changeRequest = await db.get<{ status: string; idempotency_key: string }>(
      "SELECT status, idempotency_key FROM change_requests WHERE id = ?",
      ["chr1"],
    );
    expect(changeRequest).toEqual({ status: "pending", idempotency_key: "idem-1" });

    await db.run(
      `INSERT INTO agent_conversations
        (id, tenant_id, project_id, user_id, title, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ["conv1", "t1", null, "u1", "Search quality check", at, at],
    );
    await db.run(
      `INSERT INTO agent_messages
        (id, tenant_id, conversation_id, role, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      ["msg1", "t1", "conv1", "user", at],
    );
    await db.run(
      `INSERT INTO agent_messages
        (id, tenant_id, conversation_id, role, parts_json, usage_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        "msg2",
        "t1",
        "conv1",
        "assistant",
        '[{"type":"text","text":"ok"}]',
        '{"total_tokens":42}',
        at,
      ],
    );
    const conv = await db.get<{ title: string; project_id: string | null }>(
      "SELECT title, project_id FROM agent_conversations WHERE id = ?",
      ["conv1"],
    );
    expect(conv).toEqual({ title: "Search quality check", project_id: null });
    const msg1 = await db.get<{ parts_json: string; usage_json: string | null }>(
      "SELECT parts_json, usage_json FROM agent_messages WHERE id = ?",
      ["msg1"],
    );
    expect(msg1).toEqual({ parts_json: "[]", usage_json: null });
    await db.run("DELETE FROM agent_conversations WHERE id = ?", ["conv1"]);
    expect(
      (await db.all("SELECT id FROM agent_messages WHERE conversation_id = ?", ["conv1"])).length,
    ).toBe(0);

    await db.transaction(async (tx) => {
      await tx.run("UPDATE tenants SET name = ? WHERE id = ?", ["Acme 2", "t1"]);
      await tx.run("UPDATE tenants SET settings = ? WHERE id = ?", ['{"a":1}', "t1"]);
    });
    const updated = await db.get<{ name: string; settings: string }>(
      "SELECT name, settings FROM tenants WHERE id = ?",
      ["t1"],
    );
    expect(updated).toEqual({ name: "Acme 2", settings: '{"a":1}' });

    await expect(
      db.transaction(async (tx) => {
        await tx.run("UPDATE tenants SET name = ? WHERE id = ?", ["Bad", "t1"]);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    const rolledBack = await db.get<{ name: string }>(
      "SELECT name FROM tenants WHERE id = ?",
      ["t1"],
    );
    expect(rolledBack?.name).toBe("Acme 2");
    await db.close();
  });

  it("enforces foreign keys on SQLite", async () => {
    const db = await createSqliteDatabase();
    await applyMigrations(db);
    await expect(
      db.run(
        "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
        ["m1", "missing-tenant", "missing-user", "owner", "2026-01-01"],
      ),
    ).rejects.toThrow();
    await db.close();
  });
});

describe("D1 adapter", () => {
  it("wraps prepared statements, binds sqlite-safe params, and reports changes", async () => {
    const calls: Array<{ sql: string; bound: unknown[] }> = [];
    const d1 = {
      prepare(sql: string) {
        let bound: unknown[] = [];
        const statement = {
          bind(...values: unknown[]) {
            bound = values;
            return statement;
          },
          async all<T>() {
            calls.push({ sql, bound });
            return { results: [{ ok: 1 } as T], success: true };
          },
          async run() {
            calls.push({ sql, bound });
            return { meta: { changes: 2 } };
          },
          async first<T>() {
            return { ok: 1 } as T;
          },
        };
        return statement;
      },
      async exec() {
        return [];
      },
    };

    const db = createD1Database(d1);
    expect(db.dialect).toBe("sqlite");
    const row = await db.get<{ ok: number }>("SELECT ? AS ok", [true]);
    expect(row).toEqual({ ok: 1 });
    expect(calls[0]).toEqual({ sql: "SELECT ? AS ok", bound: [1] });
    const result = await db.run("UPDATE t SET a = ? WHERE id = ?", [false, undefined]);
    expect(result.changes).toBe(2);
    expect(calls[1]!.bound).toEqual([0, null]);
    await db.exec("CREATE TABLE x (id text)");
    await db.transaction(async (tx) => {
      expect(tx.dialect).toBe("sqlite");
    });
  });
});

describe("PostgreSQL adapter", () => {
  it("rewrites placeholders outside quotes and reports rowCount", async () => {
    expect(convertQuestionMarks("SELECT '?' AS q, name FROM t WHERE a = ? AND b = ?")).toBe(
      "SELECT '?' AS q, name FROM t WHERE a = $1 AND b = $2",
    );

    const queries: Array<{ text: string; values: readonly unknown[] | undefined }> = [];
    const fakeClient = {
      async query(text: string, values?: readonly unknown[]) {
        queries.push({ text, values });
        if (text.startsWith("SELECT")) return { rows: [{ id: "r1" }] };
        return { rowCount: 3, rows: [] };
      },
    };
    const db = await createPgDatabase({ client: fakeClient });
    expect(db.dialect).toBe("pg");
    const row = await db.get<{ id: string }>("SELECT id FROM t WHERE id = ? AND flag = ?", [
      "r1",
      true,
    ]);
    expect(row).toEqual({ id: "r1" });
    expect(queries[0]).toEqual({
      text: "SELECT id FROM t WHERE id = $1 AND flag = $2",
      values: ["r1", true],
    });
    const result = await db.run("UPDATE t SET a = ? WHERE id = ?", [undefined, "x"]);
    expect(result.changes).toBe(3);
    expect(queries[1]!.values).toEqual([null, "x"]);

    const txQueries: string[] = [];
    const txClient = {
      async query(text: string) {
        txQueries.push(text);
        if (text.startsWith("SELECT")) return { rows: [{ ok: true }] };
        return { rowCount: 1, rows: [] };
      },
    };
    const txDb = await createPgDatabase({ client: txClient });
    await txDb.transaction(async (tx) => {
      await tx.get("SELECT 1");
    });
    expect(txQueries[0]).toBe("BEGIN");
    expect(txQueries.at(-1)).toBe("COMMIT");
  });

  it("rolls back PostgreSQL transactions on error", async () => {
    const txQueries: string[] = [];
    const client = {
      async query(text: string) {
        txQueries.push(text);
        if (text.startsWith("SELECT")) return { rows: [] };
        return { rowCount: 1, rows: [] };
      },
    };
    const db = await createPgDatabase({ client });
    await expect(
      db.transaction(async (tx) => {
        await tx.run("UPDATE t SET x = ?", [1]);
        throw new Error("fail");
      }),
    ).rejects.toThrow("fail");
    expect(txQueries).toEqual(["BEGIN", "UPDATE t SET x = $1", "ROLLBACK"]);
  });
});
