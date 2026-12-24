import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import * as pgSchema from "../src/db/schema.pg.js";
import * as sqliteSchema from "../src/db/schema.sqlite.js";
import {
  RULES_MIGRATION_SQL,
  RULES_PG_SQL,
  RULES_SQLITE_SQL,
  applyRulesMigrations,
  splitRulesStatements,
} from "../src/db/migrations.js";
import { createSqliteDatabase } from "@verqua/platform";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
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

function expectSchemaMatchesMigration(schema: ReturnType<typeof extractSchema>, sql: string) {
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

describe("rules dual-dialect schema and migrations", () => {
  it("keeps inline migration constants in sync with canonical SQL files", () => {
    const sqliteFile = readFileSync(`${packageRoot}/drizzle/0001_init.sql`, "utf8");
    const pgFile = readFileSync(`${packageRoot}/drizzle-pg/0001_init.sql`, "utf8");
    expect(RULES_SQLITE_SQL.trim()).toBe(sqliteFile.trim());
    expect(RULES_PG_SQL.trim()).toBe(pgFile.trim());
    expect(RULES_MIGRATION_SQL.sqlite).toBe(RULES_SQLITE_SQL);
    expect(RULES_MIGRATION_SQL.pg).toBe(RULES_PG_SQL);
    expect(splitRulesStatements(RULES_SQLITE_SQL).length).toBeGreaterThan(12);
  });

  it("defines exactly the ten rule_ tables in both dialects", () => {
    const expected = [
      "rule_sets",
      "rule_items",
      "rule_releases",
      "rule_blocklist_entries",
      "rule_approvals",
      "rule_autopilot_runs",
      "rule_autopilot_settings",
      "rule_pipeline_profiles",
      "rule_pipeline_versions",
      "rule_pipeline_ruleset_bindings",
    ];
    for (const sql of [RULES_SQLITE_SQL, RULES_PG_SQL]) {
      const parsed = parseSql(sql);
      expect([...parsed.tables.keys()].sort()).toEqual([...expected].sort());
    }
  });

  it("matches Drizzle schemas against migrations and keeps dialects equivalent", () => {
    const sqlite = extractSchema(sqliteSchema as Record<string, unknown>, getSqliteTableConfig as never);
    const pg = extractSchema(pgSchema as Record<string, unknown>, getPgTableConfig as never);
    expectSchemaMatchesMigration(sqlite, RULES_SQLITE_SQL);
    expectSchemaMatchesMigration(pg, RULES_PG_SQL);
    expect([...sqlite.tables.keys()].sort()).toEqual([...pg.tables.keys()].sort());
    for (const [table, columns] of sqlite.tables) {
      const pgCols = pg.tables.get(table)!;
      expect([...columns.keys()].sort()).toEqual([...pgCols.keys()].sort());
      for (const [column, sqliteType] of columns) {
        const pgType = pgCols.get(column)!;
        const equivalent =
          pgType === sqliteType ||
          (pgType === "boolean" && sqliteType === "integer");
        expect(equivalent).toBe(true);
      }
    }
    expect([...sqlite.indexes].sort()).toEqual([...pg.indexes].sort());
  });

  it("applies SQLite migrations idempotently", async () => {
    const db = await createSqliteDatabase();
    await applyRulesMigrations(db);
    await applyRulesMigrations(db);
    const tables = await db.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    );
    expect(tables.map((row) => row.name)).toEqual(
      expect.arrayContaining([
        "rule_sets",
        "rule_items",
        "rule_releases",
        "rule_blocklist_entries",
        "rule_approvals",
        "rule_autopilot_runs",
        "rule_autopilot_settings",
      ]),
    );
    await db.close();
  });
});
