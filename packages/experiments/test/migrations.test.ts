import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { getTableConfig as getPgTableConfig } from "drizzle-orm/pg-core";
import { getTableConfig as getSqliteTableConfig } from "drizzle-orm/sqlite-core";
import * as expIndex from "../src/index.js";
import * as pgSchemaModule from "../src/db/schema.pg.js";
import * as sqliteSchemaModule from "../src/db/schema.sqlite.js";
import { createExperimentTestDb } from "./helpers.js";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));

const EXPECTED_TABLES = [
  "exp_layers",
  "exp_experiments",
  "exp_variants",
  "exp_events",
  "exp_alerts",
  "exp_lifecycle_events",
  "exp_conclusions",
  "exp_metrics",
];

function parseSql(sql: string) {
  const tables = new Map<string, Map<string, string>>();
  const tableRe = /CREATE TABLE IF NOT EXISTS "([^"]+)" \(([\s\S]*?)\);/gu;
  let match: RegExpExecArray | null;
  while ((match = tableRe.exec(sql)) !== null) {
    const [, tableName, body] = match;
    const columns = new Map<string, string>();
    for (const rawLine of body!.split("\n")) {
      const line = rawLine.trim().replace(/,$/u, "");
      if (!line) continue;
      const col = /^"([^"]+)"\s+([a-zA-Z]+)/u.exec(line);
      if (col) columns.set(col[1]!, col[2]!.toLowerCase());
    }
    tables.set(tableName!, columns);
  }
  const indexes = new Set<string>();
  const idxRe = /CREATE (?:UNIQUE )?INDEX IF NOT EXISTS "([^"]+)"/gu;
  while ((match = idxRe.exec(sql)) !== null) indexes.add(match[1]!);
  return { tables, indexes };
}

function extractSchemaTables(
  schemaModule: Record<string, unknown>,
  getTableConfig: (value: unknown) => {
    name?: string;
    columns?: Array<{ name: string; getSQLType: () => string }>;
    indexes?: Array<{ config?: { name?: string } }>;
  },
) {
  const tables = new Map<string, Map<string, string>>();
  const indexes = new Set<string>();
  for (const value of Object.values(schemaModule)) {
    if (!value || typeof value !== "object") continue;
    let config: ReturnType<typeof getTableConfig>;
    try {
      config = getTableConfig(value);
    } catch {
      continue;
    }
    if (!config.name || !Array.isArray(config.columns)) continue;
    const columns = new Map<string, string>();
    for (const column of config.columns) {
      columns.set(column.name, column.getSQLType().toLowerCase().split(/\s+/u)[0]!);
    }
    tables.set(config.name, columns);
    for (const index of config.indexes ?? []) {
      if (index.config?.name) indexes.add(index.config.name);
    }
  }
  return { tables, indexes };
}

function allSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...allSourceFiles(path));
    else if (entry.name.endsWith(".ts")) out.push(path);
  }
  return out;
}

describe("experiments dual-dialect schema and migrations", () => {
  it("keeps inline migration constants in sync with canonical SQL files", () => {
    const sqliteFile = readFileSync(`${packageRoot}/drizzle/0001_init.sql`, "utf8");
    const pgFile = readFileSync(`${packageRoot}/drizzle-pg/0001_init.sql`, "utf8");
    expect(expIndex.EXP_SQLITE_INIT_SQL.trim()).toBe(sqliteFile.trim());
    expect(expIndex.EXP_PG_INIT_SQL.trim()).toBe(pgFile.trim());
    for (const table of EXPECTED_TABLES) {
      expect(sqliteFile).toContain(`CREATE TABLE IF NOT EXISTS "${table}"`);
      expect(pgFile).toContain(`CREATE TABLE IF NOT EXISTS "${table}"`);
    }
  });

  it("matches Drizzle schema tables/columns against both migration SQL files", () => {
    const sqliteSchema = extractSchemaTables(sqliteSchemaModule, getSqliteTableConfig);
    const pgSchema = extractSchemaTables(pgSchemaModule, getPgTableConfig);
    const sqliteSql = parseSql(readFileSync(`${packageRoot}/drizzle/0001_init.sql`, "utf8"));
    const pgSql = parseSql(readFileSync(`${packageRoot}/drizzle-pg/0001_init.sql`, "utf8"));

    const expected = [...EXPECTED_TABLES].sort();
    expect([...sqliteSchema.tables.keys()].sort()).toEqual(expected);
    expect([...pgSchema.tables.keys()].sort()).toEqual(expected);
    expect([...sqliteSql.tables.keys()].sort()).toEqual(expected);
    expect([...pgSql.tables.keys()].sort()).toEqual(expected);

    for (const table of expected) {
      const schemaCols = [...sqliteSchema.tables.get(table)!.keys()].sort();
      expect(schemaCols).toEqual([...sqliteSql.tables.get(table)!.keys()].sort());
      expect(schemaCols).toEqual([...pgSchema.tables.get(table)!.keys()].sort());
      expect(schemaCols).toEqual([...pgSql.tables.get(table)!.keys()].sort());
      const schemaTypes = sqliteSchema.tables.get(table)!;
      const pgTypes = pgSchema.tables.get(table)!;
      for (const col of schemaCols) {
        const pgType = pgTypes.get(col)!;
        const sqliteType = schemaTypes.get(col)!;
        expect(
          pgType === sqliteType ||
            (pgType === "boolean" && sqliteType === "integer") ||
            (pgType === "integer" && sqliteType === "integer"),
        ).toBe(true);
      }
    }
    expect([...sqliteSchema.indexes].sort()).toEqual([...sqliteSql.indexes].sort());
    expect([...pgSchema.indexes].sort()).toEqual([...pgSql.indexes].sort());
  });

  it("applies SQLite migrations idempotently and enforces tenant foreign keys", async () => {
    const db = await createExperimentTestDb();
    await expIndex.applyExperimentMigrations(db);
    const tables = await db.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    );
    expect(tables.map((row) => row.name)).toEqual(expect.arrayContaining(EXPECTED_TABLES));
    const at = "2026-12-15T00:00:00.000Z";
    await expect(
      db.run(
        `INSERT INTO exp_layers
          (id, tenant_id, name, description, salt, allocation_version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ["l1", "missing_tenant", "L", null, "0123456789abcdef", 0, at, at],
      ),
    ).rejects.toThrow();
    await db.close();
  });

  it("never reintroduces the deprecated sbEnabled / experiment.sb.configure red line", () => {
    const files = allSourceFiles(join(packageRoot, "src"));
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      expect(content).not.toContain("sbEnabled");
      expect(content).not.toContain("experiment.sb.configure");
    }
  });
});
