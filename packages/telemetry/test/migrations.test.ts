import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import * as pgSchema from "../src/db/schema.pg.js";
import * as sqliteSchema from "../src/db/schema.sqlite.js";
import {
  TEL_MIGRATION_SQL,
  TEL_PG_0004_USER_PROFILES_SQL,
  TEL_SQLITE_0004_USER_PROFILES_SQL,
  TEL_PG_0002_TEL_EVENTS_INDEX_SQL,
  TEL_PG_0003_ITEM_STATS_SQL,
  TEL_PG_SQL,
  TEL_SQLITE_0002_TEL_EVENTS_INDEX_SQL,
  TEL_SQLITE_0003_ITEM_STATS_SQL,
  TEL_SQLITE_SQL,
  TELEMETRY_MIGRATIONS,
  applyTelemetryMigrations,
  splitTelemetryStatements,
} from "../src/db/migrations.js";
import { createSqliteDatabase } from "@verqua/platform";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const TENANT_ID = "ten_tel";
const require = createRequire(import.meta.url);
const { getTableConfig: getPgTableConfig } = require("drizzle-orm/pg-core");
const { getTableConfig: getSqliteTableConfig } = require("drizzle-orm/sqlite-core");

function parseSql(sql: string) {
  const tables = new Map<string, Map<string, string>>();
  const tableRe = /CREATE TABLE IF NOT EXISTS "([^"]+)" \(([\s\S]*?)\);/g;
  let match: RegExpExecArray | null;
  while ((match = tableRe.exec(sql)) !== null) {
    const columns = new Map<string, string>();
    for (const rawLine of match[2]!.split("\n")) {
      const line = rawLine.trim().replace(/,$/u, "");
      const col = /^"([^"]+)"\s+([a-zA-Z]+)/u.exec(line);
      if (col) columns.set(col[1]!, col[2]!.toLowerCase());
    }
    tables.set(match[1]!, columns);
  }
  const indexes = new Set<string>();
  const indexRe = /CREATE (?:UNIQUE )?INDEX IF NOT EXISTS "([^"]+)"/g;
  while ((match = indexRe.exec(sql)) !== null) indexes.add(match[1]!);
  return { tables, indexes };
}

function extractSchema(module: Record<string, unknown>, getConfig: typeof getPgTableConfig) {
  const tables = new Map<string, Map<string, string>>();
  const indexes = new Set<string>();
  for (const value of Object.values(module)) {
    if (!value || typeof value !== "object") continue;
    let config;
    try {
      config = getConfig(value as never);
    } catch {
      continue;
    }
    if (!config?.name || !Array.isArray(config.columns)) continue;
    const columns = new Map<string, string>();
    for (const column of config.columns) {
      columns.set(column.name, String(column.getSQLType()).toLowerCase().split(/\s+/u)[0]!);
    }
    tables.set(config.name, columns);
    for (const index of config.indexes ?? []) {
      if (index?.config?.name) indexes.add(index.config.name);
    }
  }
  return { tables, indexes };
}

function expectSchemaMatchesMigration(
  schema: ReturnType<typeof extractSchema>,
  sql: string,
) {
  const migration = parseSql(sql);
  expect([...schema.tables.keys()].sort()).toEqual([...migration.tables.keys()].sort());
  for (const [table, columns] of schema.tables) {
    const sqlCols = migration.tables.get(table)!;
    expect([...columns.keys()].sort()).toEqual([...sqlCols.keys()].sort());
    for (const [column, type] of columns) {
      expect(sqlCols.get(column)).toBe(type);
    }
  }
  for (const index of schema.indexes) {
    expect(migration.indexes.has(index)).toBe(true);
  }
}

const EXPECTED_TABLES = [
  "tel_ingest_keys",
  "tel_events",
  "tel_query_metrics_hourly",
  "tel_query_metrics_daily",
  "tel_metrics_sources",
  "tel_metrics_sync_runs",
];
const EXPECTED_ALL_TABLES = [...EXPECTED_TABLES, "tel_item_daily_stats", "tel_user_profiles"];

describe("telemetry dual-dialect schema and migrations", () => {
  it("keeps migration constants byte-identical to canonical SQL files", () => {
    const sqliteFile = readFileSync(`${packageRoot}/drizzle/0001_init.sql`, "utf8");
    const pgFile = readFileSync(`${packageRoot}/drizzle-pg/0001_init.sql`, "utf8");
    const sqlite0002 = readFileSync(
      `${packageRoot}/drizzle/0002_tel_events_perf_indexes.sql`,
      "utf8",
    );
    const pg0002 = readFileSync(
      `${packageRoot}/drizzle-pg/0002_tel_events_perf_indexes.sql`,
      "utf8",
    );
    const sqlite0003 = readFileSync(
      `${packageRoot}/drizzle/0003_tel_item_daily_stats.sql`,
      "utf8",
    );
    const pg0003 = readFileSync(
      `${packageRoot}/drizzle-pg/0003_tel_item_daily_stats.sql`,
      "utf8",
    );
    expect(TEL_SQLITE_SQL.trim()).toBe(sqliteFile.trim());
    expect(TEL_PG_SQL.trim()).toBe(pgFile.trim());
    expect(TEL_SQLITE_0002_TEL_EVENTS_INDEX_SQL.trim()).toBe(sqlite0002.trim());
    expect(TEL_PG_0002_TEL_EVENTS_INDEX_SQL.trim()).toBe(pg0002.trim());
    const sqlite0004 = readFileSync(`${packageRoot}/drizzle/0004_tel_user_profiles.sql`, "utf8");
    const pg0004 = readFileSync(`${packageRoot}/drizzle-pg/0004_tel_user_profiles.sql`, "utf8");
    expect(TEL_SQLITE_0004_USER_PROFILES_SQL.trim()).toBe(sqlite0004.trim());
    expect(TEL_PG_0004_USER_PROFILES_SQL.trim()).toBe(pg0004.trim());
    expect(TEL_SQLITE_0003_ITEM_STATS_SQL.trim()).toBe(sqlite0003.trim());
    expect(TEL_PG_0003_ITEM_STATS_SQL.trim()).toBe(pg0003.trim());
    expect(TELEMETRY_MIGRATIONS.map((step) => step.id)).toEqual([
      "0001_init",
      "0002_tel_events_perf_indexes",
      "0003_tel_item_daily_stats",
      "0004_tel_user_profiles",
    ]);
    expect(TEL_MIGRATION_SQL.sqlite).toBe(TEL_SQLITE_SQL);
    expect(TEL_MIGRATION_SQL.pg).toBe(TEL_PG_SQL);
    expect(splitTelemetryStatements(TEL_SQLITE_SQL).length).toBeGreaterThan(12);
  });

  it("keeps six baseline tables and adds tel_item_daily_stats and tel_user_profiles incrementally", () => {
    for (const sql of [TEL_SQLITE_SQL, TEL_PG_SQL]) {
      const parsed = parseSql(sql);
      expect([...parsed.tables.keys()].sort()).toEqual([...EXPECTED_TABLES].sort());
    }
    const sqlite = parseSql(TELEMETRY_MIGRATIONS.map((step) => step.sql.sqlite).join("\n"));
    const pg = parseSql(TELEMETRY_MIGRATIONS.map((step) => step.sql.pg).join("\n"));
    expect([...sqlite.tables.keys()].sort()).toEqual([...EXPECTED_ALL_TABLES].sort());
    expect([...pg.tables.keys()].sort()).toEqual([...EXPECTED_ALL_TABLES].sort());
  });

  it("matches both Drizzle schemas against their SQL migrations", () => {
    const sqlite = extractSchema(
      sqliteSchema as Record<string, unknown>,
      getSqliteTableConfig as never,
    );
    const pg = extractSchema(pgSchema as Record<string, unknown>, getPgTableConfig as never);
    const sqliteMigrations = TELEMETRY_MIGRATIONS.map((step) => step.sql.sqlite).join("\n");
    const pgMigrations = TELEMETRY_MIGRATIONS.map((step) => step.sql.pg).join("\n");
    expectSchemaMatchesMigration(sqlite, sqliteMigrations);
    expectSchemaMatchesMigration(pg, pgMigrations);
    expect([...sqlite.tables.keys()].sort()).toEqual([...pg.tables.keys()].sort());
    for (const [table, columns] of sqlite.tables) {
      const pgCols = pg.tables.get(table)!;
      expect([...columns.keys()].sort()).toEqual([...pgCols.keys()].sort());
    }
    expect([...sqlite.indexes].sort()).toEqual([...pg.indexes].sort());
  });

  it("applies SQLite migrations idempotently", async () => {
    const db = await createSqliteDatabase();
    await applyTelemetryMigrations(db);
    await applyTelemetryMigrations(db);
    const tables = await db.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    );
    expect(tables.map((row) => row.name)).toEqual(
      expect.arrayContaining([...EXPECTED_ALL_TABLES]),
    );
    await db.close();
  });

  it("uses the telemetry experiment occurrence index without a temporary sort", async () => {
    const db = await createSqliteDatabase();
    await applyTelemetryMigrations(db);
    const plan = await db.all<{ detail: string }>(
      `EXPLAIN QUERY PLAN
       SELECT event_name, variant_key, unit_id, session_id, occurred_at, received_at,
              query, query_hash, trace_id, result_count, rank, item_id, dwell_ms,
              latency_ms, value, props_json, context_json, event_id, ruleset_version
       FROM tel_events
       WHERE experiment_id = ? AND tenant_id = ?
       ORDER BY occurred_at ASC, id ASC`,
      ["exp_demo_search_rank", TENANT_ID],
    );
    const planText = plan.map((row) => row.detail).join(" | ");
    expect(planText).toContain("tel_events_tenant_experiment_occurred_idx");
    expect(planText).not.toContain("TEMP B-TREE");

    const latencyPlan = await db.all<{ detail: string }>(
      `EXPLAIN QUERY PLAN
       SELECT latency_ms, received_at
       FROM tel_events
       WHERE tenant_id = ? AND occurred_at >= ? AND occurred_at < ?
         AND latency_ms IS NOT NULL AND project_id = ?`,
      [TENANT_ID, "2026-12-21T00:00:00.000Z", "2026-12-28T00:00:00.000Z", "prj_tel_main"],
    );
    const latencyPlanText = latencyPlan.map((row) => row.detail).join(" | ");
    expect(latencyPlanText).toContain(
      "COVERING INDEX tel_events_tenant_project_occurred_latency_idx",
    );
    await db.close();
  });
});
