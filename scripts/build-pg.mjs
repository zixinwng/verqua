/**
 * PostgreSQL validation gate for the full Verqua schema surface:
 * @verqua/platform, @verqua/eval, @verqua/cases, @verqua/rules and
 * @verqua/experiments.
 *
 * For every package:
 * 1. Type-checks the PostgreSQL Drizzle schema in isolation (`tsconfig.pg.json`).
 * 2. Compiles the package so the schemas and migrations can be inspected.
 * 3. Verifies the compiled PG + SQLite Drizzle table definitions match their
 *    baseline migration SQL (`drizzle-pg/0001_init.sql` / `drizzle/0001_init.sql`)
 *    table-for-table and column-for-column.
 * 4. Verifies both dialects stay structurally equivalent and that the inline
 *    migration constants bundled for Workers match the canonical SQL files.
 * Finally, verifies table names are unique across the whole database.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const rootRequire = createRequire(import.meta.url);
const tscBin = rootRequire.resolve("typescript/bin/tsc");

const PACKAGES = [
  {
    name: "@verqua/platform",
    dir: "packages/platform",
    sqliteConst: "SQLITE_BASELINE_SQL",
    pgConst: "PG_BASELINE_SQL",
  },
  {
    name: "@verqua/eval",
    dir: "packages/eval",
    sqliteConst: "EVAL_SQLITE_INIT_SQL",
    pgConst: "EVAL_PG_INIT_SQL",
  },
  {
    name: "@verqua/telemetry",
    dir: "packages/telemetry",
    sqliteConst: "TEL_SQLITE_SQL",
    pgConst: "TEL_PG_SQL",
  },
  {
    name: "@verqua/cases",
    dir: "packages/cases",
    sqliteConst: "CASES_SQLITE_SQL",
    pgConst: "CASES_PG_SQL",
  },
  {
    name: "@verqua/rules",
    dir: "packages/rules",
    sqliteConst: "RULES_SQLITE_SQL",
    pgConst: "RULES_PG_SQL",
  },
  {
    name: "@verqua/experiments",
    dir: "packages/experiments",
    sqliteConst: "EXP_SQLITE_INIT_SQL",
    pgConst: "EXP_PG_INIT_SQL",
  },
];

function fail(message) {
  console.error(`build:pg failed: ${message}`);
  process.exit(1);
}

function runTsc(cwd, args) {
  execFileSync(process.execPath, [tscBin, ...args], {
    cwd,
    stdio: "inherit",
  });
}

function parseMigrationSql(sql) {
  const tables = new Map();
  const tableRe = /CREATE TABLE IF NOT EXISTS "([^"]+)" \(([\s\S]*?)\);/g;
  let match;
  while ((match = tableRe.exec(sql)) !== null) {
    const [, tableName, body] = match;
    const columns = new Map();
    for (const rawLine of body.split("\n")) {
      const line = rawLine.trim().replace(/,$/u, "");
      if (!line) continue;
      const col = /^"([^"]+)"\s+([a-zA-Z]+)/u.exec(line);
      if (!col) continue;
      columns.set(col[1], col[2].toLowerCase());
    }
    tables.set(tableName, columns);
  }
  const indexes = new Set();
  const indexRe = /CREATE (?:UNIQUE )?INDEX IF NOT EXISTS "([^"]+)"/g;
  while ((match = indexRe.exec(sql)) !== null) indexes.add(match[1]);
  return { tables, indexes };
}

function extractSchemaTables(schemaModule, getTableConfig) {
  const tables = new Map();
  const indexes = new Set();
  for (const value of Object.values(schemaModule)) {
    if (!value || typeof value !== "object") continue;
    let config;
    try {
      config = getTableConfig(value);
    } catch {
      continue;
    }
    if (!config?.name || !Array.isArray(config.columns)) continue;
    const columns = new Map();
    for (const column of config.columns) {
      const type = String(column.getSQLType()).toLowerCase().split(/\s+/u)[0];
      columns.set(column.name, type);
    }
    tables.set(config.name, columns);
    for (const index of config.indexes ?? []) {
      if (index?.config?.name) indexes.add(index.config.name);
    }
  }
  return { tables, indexes };
}

function compareMigration(label, schema, migration) {
  const errors = [];
  const schemaTables = [...schema.tables.keys()].sort();
  const sqlTables = [...migration.tables.keys()].sort();
  if (JSON.stringify(schemaTables) !== JSON.stringify(sqlTables)) {
    errors.push(
      `table set mismatch: schema=${JSON.stringify(schemaTables)} sql=${JSON.stringify(sqlTables)}`,
    );
  }
  for (const table of schemaTables) {
    const schemaCols = schema.tables.get(table);
    const sqlCols = migration.tables.get(table);
    if (!sqlCols) continue;
    const schemaNames = [...schemaCols.keys()].sort();
    const sqlNames = [...sqlCols.keys()].sort();
    if (JSON.stringify(schemaNames) !== JSON.stringify(sqlNames)) {
      errors.push(
        `${table} columns mismatch: schema=${JSON.stringify(schemaNames)} sql=${JSON.stringify(sqlNames)}`,
      );
      continue;
    }
    for (const column of schemaNames) {
      const schemaType = schemaCols.get(column);
      const sqlType = sqlCols.get(column);
      if (schemaType !== sqlType) {
        errors.push(
          `${table}.${column} type mismatch: schema=${schemaType} sql=${sqlType}`,
        );
      }
    }
  }
  const missingIndexes = [...schema.indexes].filter((name) => !migration.indexes.has(name));
  if (missingIndexes.length > 0) {
    errors.push(`indexes missing from migration: ${missingIndexes.join(", ")}`);
  }
  if (errors.length > 0) {
    fail(`${label} migration mismatch:\n  - ${errors.join("\n  - ")}`);
  }
}

function compareDialectEquivalence(label, pgSchema, sqliteSchema) {
  const errors = [];
  const pgTables = [...pgSchema.tables.keys()].sort();
  const sqliteTables = [...sqliteSchema.tables.keys()].sort();
  if (JSON.stringify(pgTables) !== JSON.stringify(sqliteTables)) {
    errors.push(
      `dialect table mismatch: pg=${JSON.stringify(pgTables)} sqlite=${JSON.stringify(sqliteTables)}`,
    );
  }
  for (const table of pgTables) {
    const pgCols = pgSchema.tables.get(table);
    const sqliteCols = sqliteSchema.tables.get(table);
    if (!pgCols || !sqliteCols) continue;
    const pgNames = [...pgCols.keys()].sort();
    const sqliteNames = [...sqliteCols.keys()].sort();
    if (JSON.stringify(pgNames) !== JSON.stringify(sqliteNames)) {
      errors.push(
        `${table} dialect columns mismatch: pg=${JSON.stringify(pgNames)} sqlite=${JSON.stringify(sqliteNames)}`,
      );
      continue;
    }
    for (const column of pgNames) {
      const pgType = pgCols.get(column);
      const sqliteType = sqliteCols.get(column);
      const equivalent =
        pgType === sqliteType ||
        (pgType === "boolean" && sqliteType === "integer") ||
        (pgType === "integer" && sqliteType === "integer");
      if (!equivalent) {
        errors.push(
          `${table}.${column} dialect type mismatch: pg=${pgType} sqlite=${sqliteType}`,
        );
      }
    }
  }
  if (JSON.stringify([...pgSchema.indexes].sort()) !== JSON.stringify([...sqliteSchema.indexes].sort())) {
    errors.push("dialect index sets differ");
  }
  if (errors.length > 0) {
    fail(`${label} dialect equivalence check failed:\n  - ${errors.join("\n  - ")}`);
  }
}

async function validatePackage(spec) {
  const packageDir = join(repo, spec.dir);
  console.log(`build:pg — ${spec.name}: checking PostgreSQL schema compilation...`);
  runTsc(packageDir, ["-p", "tsconfig.pg.json"]);
  console.log(`build:pg — ${spec.name}: compiling schemas...`);
  runTsc(packageDir, ["-b", packageDir]);

  const pgSchemaModule = await import(
    pathToFileURL(join(packageDir, "dist/db/schema.pg.js")).href
  );
  const sqliteSchemaModule = await import(
    pathToFileURL(join(packageDir, "dist/db/schema.sqlite.js")).href
  );
  const migrationsModule = await import(
    pathToFileURL(join(packageDir, "dist/db/migrations.js")).href
  );
  const packageRequire = createRequire(join(packageDir, "package.json"));
  const { getTableConfig: getPgTableConfig } = packageRequire("drizzle-orm/pg-core");
  const { getTableConfig: getSqliteTableConfig } = packageRequire("drizzle-orm/sqlite-core");

  const pgSchema = extractSchemaTables(pgSchemaModule, getPgTableConfig);
  const sqliteSchema = extractSchemaTables(sqliteSchemaModule, getSqliteTableConfig);

  const pgSqlFile = readFileSync(join(packageDir, "drizzle-pg/0001_init.sql"), "utf8");
  const sqliteSqlFile = readFileSync(join(packageDir, "drizzle/0001_init.sql"), "utf8");

  compareMigration(`${spec.name} PostgreSQL`, pgSchema, parseMigrationSql(pgSqlFile));
  compareMigration(`${spec.name} SQLite`, sqliteSchema, parseMigrationSql(sqliteSqlFile));
  compareDialectEquivalence(spec.name, pgSchema, sqliteSchema);

  if (migrationsModule[spec.sqliteConst]?.trim() !== sqliteSqlFile.trim()) {
    fail(
      `${spec.sqliteConst} constant differs from ${spec.dir}/drizzle/0001_init.sql`,
    );
  }
  if (migrationsModule[spec.pgConst]?.trim() !== pgSqlFile.trim()) {
    fail(`${spec.pgConst} constant differs from ${spec.dir}/drizzle-pg/0001_init.sql`);
  }
  return {
    pgCount: pgSchema.tables.size,
    sqliteCount: sqliteSchema.tables.size,
    tables: [...pgSchema.tables.keys()],
  };
}

const owners = new Map();
let totalTables = 0;
for (const spec of PACKAGES) {
  const result = await validatePackage(spec);
  totalTables += result.pgCount;
  for (const table of result.tables) {
    const existing = owners.get(table);
    if (existing) {
      fail(`duplicate table "${table}" declared in both ${existing} and ${spec.name}`);
    }
    owners.set(table, spec.name);
  }
}

console.log(
  `build:pg ok — ${totalTables} tables validated across ${PACKAGES.length} packages for PostgreSQL and SQLite; migrations consistent.`,
);
