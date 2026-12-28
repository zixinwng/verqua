import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { getTableConfig as getPgTableConfig } from "drizzle-orm/pg-core";
import { getTableConfig as getSqliteTableConfig } from "drizzle-orm/sqlite-core";
import * as evalIndex from "../src/index.js";
import * as pgSchemaModule from "../src/db/schema.pg.js";
import * as sqliteSchemaModule from "../src/db/schema.sqlite.js";
import { createEvalTestDb } from "./helpers.js";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));

const EXPECTED_TABLES = [
  "eval_project_configs",
  "eval_rounds",
  "eval_queries",
  "eval_items",
  "eval_judgments",
  "eval_gold_labels",
  "eval_calibration_runs",
  "eval_gate_runs",
  "eval_rater_qualifications",
  "eval_exam_attempts",
  "eval_golden_assignments",
  "eval_golden_results",
  "eval_resample_tasks",
  "eval_ai_answer_items",
  "eval_ai_answer_scores",
  "eval_personas",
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
  const idxAddRe = /ALTER TABLE "([^"]+)" ADD COLUMN (?:IF NOT EXISTS )?"([^"]+)"\s+([a-zA-Z]+)/giu;
  while ((match = idxAddRe.exec(sql)) !== null) {
    const cols = tables.get(match[1]!) ?? new Map<string, string>();
    cols.set(match[2]!, match[3]!.toLowerCase());
    tables.set(match[1]!, cols);
  }
  const indexes = new Set<string>();
  const idxRe = /CREATE (?:UNIQUE )?INDEX IF NOT EXISTS "([^"]+)"/gu;
  while ((match = idxRe.exec(sql)) !== null) indexes.add(match[1]!);
  const dropIdxRe = /DROP INDEX IF EXISTS "([^"]+)"/giu;
  while ((match = dropIdxRe.exec(sql)) !== null) indexes.delete(match[1]!);
  return { tables, indexes };
}

function cumulativeSql(dialect: "sqlite" | "pg"): string {
  return evalIndex.EVAL_MIGRATIONS.map((step) =>
    dialect === "sqlite" ? step.sql.sqlite : step.sql.pg,
  ).join("\n");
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

describe("eval dual-dialect schema and migrations", () => {
  it("keeps inline migration constants in sync with canonical SQL files", () => {
    const sqliteFile = readFileSync(`${packageRoot}/drizzle/0001_init.sql`, "utf8");
    const pgFile = readFileSync(`${packageRoot}/drizzle-pg/0001_init.sql`, "utf8");
    expect(evalIndex.EVAL_SQLITE_INIT_SQL.trim()).toBe(sqliteFile.trim());
    expect(evalIndex.EVAL_PG_INIT_SQL.trim()).toBe(pgFile.trim());
    expect(evalIndex.EVAL_SQLITE_0002_PERSONAS_SQL.trim()).toBe(
      readFileSync(`${packageRoot}/drizzle/0002_eval_personas.sql`, "utf8").trim(),
    );
    expect(evalIndex.EVAL_PG_0002_PERSONAS_SQL.trim()).toBe(
      readFileSync(`${packageRoot}/drizzle-pg/0002_eval_personas.sql`, "utf8").trim(),
    );
    expect(evalIndex.EVAL_MIGRATIONS.map((step) => step.id)).toEqual([
      "0001_init",
      "0002_eval_personas",
    ]);
    for (const table of EXPECTED_TABLES) {
      expect(cumulativeSql("sqlite")).toContain(`CREATE TABLE IF NOT EXISTS "${table}"`);
      expect(cumulativeSql("pg")).toContain(`CREATE TABLE IF NOT EXISTS "${table}"`);
    }
  });

  it("matches Drizzle schema tables/columns against both migration SQL files", () => {
    const sqliteSchema = extractSchemaTables(sqliteSchemaModule, getSqliteTableConfig);
    const pgSchemaTables = extractSchemaTables(pgSchemaModule, getPgTableConfig);
    const sqliteSql = parseSql(cumulativeSql("sqlite"));
    const pgSql = parseSql(cumulativeSql("pg"));

    const expected = [...EXPECTED_TABLES].sort();
    expect([...sqliteSchema.tables.keys()].sort()).toEqual(expected);
    expect([...pgSchemaTables.tables.keys()].sort()).toEqual(expected);
    expect([...sqliteSql.tables.keys()].sort()).toEqual(expected);
    expect([...pgSql.tables.keys()].sort()).toEqual(expected);

    for (const table of expected) {
      const schemaCols = [...sqliteSchema.tables.get(table)!.keys()].sort();
      expect(schemaCols).toEqual([...sqliteSql.tables.get(table)!.keys()].sort());
      expect(schemaCols).toEqual([...pgSchemaTables.tables.get(table)!.keys()].sort());
      expect(schemaCols).toEqual([...pgSql.tables.get(table)!.keys()].sort());
      const schemaTypes = sqliteSchema.tables.get(table)!;
      const pgTypes = pgSchemaTables.tables.get(table)!;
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
    expect([...pgSchemaTables.indexes].sort()).toEqual([...pgSql.indexes].sort());
  });

  it("applies SQLite migrations idempotently and enforces tenant foreign keys", async () => {
    const db = await createEvalTestDb();
    await evalIndex.applyEvalMigrations(db);
    const tables = await db.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    );
    expect(tables.map((row) => row.name)).toEqual(
      expect.arrayContaining(EXPECTED_TABLES),
    );

    const at = "2026-12-15T00:00:00.000Z";
    await expect(
      db.run(
        `INSERT INTO eval_projects
          (id, tenant_id, name, grading_levels, fingerprint_fields, qc_ratio, symptom_tags_config, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ["p1", "missing_tenant", "P", 4, "[]", 0.1, "{}", at, at],
      ),
    ).rejects.toThrow();
    await db.close();
  });
});
