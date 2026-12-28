import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import * as pgSchema from "../src/db/schema.pg.js";
import * as sqliteSchema from "../src/db/schema.sqlite.js";
import {
  CASES_MIGRATIONS,
  CASES_MIGRATION_SQL,
  CASES_PG_0002_PERSONALIZATION_SQL,
  CASES_PG_SQL,
  CASES_SQLITE_0002_PERSONALIZATION_SQL,
  CASES_SQLITE_SQL,
  applyCasesMigrations,
  splitCasesStatements,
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
  const alterRe = /ALTER TABLE "([^"]+)" ADD COLUMN (?:IF NOT EXISTS )?"([^"]+)"\s+([a-zA-Z]+)/giu;
  while ((match = alterRe.exec(sql)) !== null) {
    const cols = tables.get(match[1]!) ?? new Map<string, string>();
    cols.set(match[2]!, match[3]!.toLowerCase());
    tables.set(match[1]!, cols);
  }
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

describe("cases dual-dialect schema and migrations", () => {
  it("keeps migration constants byte-identical to canonical SQL files", () => {
    const sqliteFile = readFileSync(`${packageRoot}/drizzle/0001_init.sql`, "utf8");
    const pgFile = readFileSync(`${packageRoot}/drizzle-pg/0001_init.sql`, "utf8");
    expect(CASES_SQLITE_SQL.trim()).toBe(sqliteFile.trim());
    expect(CASES_PG_SQL.trim()).toBe(pgFile.trim());
    expect(CASES_MIGRATION_SQL.sqlite).toBe(CASES_SQLITE_SQL);
    expect(CASES_MIGRATION_SQL.pg).toBe(CASES_PG_SQL);
    expect(CASES_MIGRATIONS.map((step) => step.id)).toEqual([
      "0001_init",
      "0002_personalization_badcase",
    ]);
    expect(CASES_SQLITE_0002_PERSONALIZATION_SQL.trim()).toBe(
      readFileSync(`${packageRoot}/drizzle/0002_personalization_badcase.sql`, "utf8").trim(),
    );
    expect(splitCasesStatements(CASES_SQLITE_SQL).length).toBeGreaterThan(8);
  });

  it("defines exactly the five case_ tables in both dialects", () => {
    const expected = [
      "case_items",
      "case_clusters",
      "case_attributions",
      "case_history_events",
      "case_action_tickets",
    ];
    for (const sql of [CASES_SQLITE_SQL, CASES_PG_SQL]) {
      const parsed = parseSql(sql);
      expect([...parsed.tables.keys()].sort()).toEqual([...expected].sort());
      expect(sql).not.toMatch(/patrol|regression/iu);
      expect(sql).toContain("linked_ruleset_version");
      expect(sql).toContain("linked_experiment_id");
      expect(sql).toContain("severity_source");
      expect(sql).toContain("brief_json");
    }
  });

  it("matches both Drizzle schemas against their SQL migrations", () => {
    const sqlite = extractSchema(sqliteSchema as Record<string, unknown>, getSqliteTableConfig as never);
    const pg = extractSchema(pgSchema as Record<string, unknown>, getPgTableConfig as never);
    const combinedSqlite = CASES_MIGRATIONS.map((step) => step.sql.sqlite).join("\n");
    const combinedPg = CASES_MIGRATIONS.map((step) => step.sql.pg).join("\n");
    expectSchemaMatchesMigration(sqlite, combinedSqlite);
    expectSchemaMatchesMigration(pg, combinedPg);
    expect([...sqlite.tables.keys()].sort()).toEqual([...pg.tables.keys()].sort());
    for (const [table, columns] of sqlite.tables) {
      const pgCols = pg.tables.get(table)!;
      expect([...columns.keys()].sort()).toEqual([...pgCols.keys()].sort());
    }
    expect([...sqlite.indexes].sort()).toEqual([...pg.indexes].sort());
  });

  it("applies SQLite migrations idempotently", async () => {
    const db = await createSqliteDatabase();
    await applyCasesMigrations(db);
    await applyCasesMigrations(db);
    const tables = await db.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    );
    expect(tables.map((row) => row.name)).toEqual(
      expect.arrayContaining([
        "case_items",
        "case_clusters",
        "case_attributions",
        "case_history_events",
        "case_action_tickets",
      ]),
    );
    await db.close();
  });
});
