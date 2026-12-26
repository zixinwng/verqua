/**
 * PostgreSQL validation gate for the full Verqua schema surface:
 * @verqua/platform, @verqua/eval, @verqua/cases, @verqua/rules and
 * @verqua/experiments.
 *
 * For every package:
 * 1. Type-checks the PostgreSQL Drizzle schema in isolation (`tsconfig.pg.json`).
 * 2. Compiles the package so the schemas and migrations can be inspected.
 * 3. Verifies the compiled PG + SQLite Drizzle table definitions match their
 *    cumulative migration sequences (`drizzle-pg/0001_*.sql .. 000N_*.sql` and
 *    `drizzle/0001_*.sql .. 000N_*.sql`) table-for-table and column-for-column.
 * 4. Verifies both dialects stay structurally equivalent and that every inline
 *    migration step bundled for Workers matches the canonical SQL files.
 * Finally, verifies table names are unique across the whole database.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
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
    migrationsExport: "PLATFORM_MIGRATIONS",
  },
  {
    name: "@verqua/eval",
    dir: "packages/eval",
    sqliteConst: "EVAL_SQLITE_INIT_SQL",
    pgConst: "EVAL_PG_INIT_SQL",
    migrationsExport: "EVAL_MIGRATIONS",
  },
  {
    name: "@verqua/telemetry",
    dir: "packages/telemetry",
    sqliteConst: "TEL_SQLITE_SQL",
    pgConst: "TEL_PG_SQL",
    migrationsExport: "TELEMETRY_MIGRATIONS",
  },
  {
    name: "@verqua/cases",
    dir: "packages/cases",
    sqliteConst: "CASES_SQLITE_SQL",
    pgConst: "CASES_PG_SQL",
    migrationsExport: "CASES_MIGRATIONS",
  },
  {
    name: "@verqua/rules",
    dir: "packages/rules",
    sqliteConst: "RULES_SQLITE_SQL",
    pgConst: "RULES_PG_SQL",
    migrationsExport: "RULES_MIGRATIONS",
  },
  {
    name: "@verqua/experiments",
    dir: "packages/experiments",
    sqliteConst: "EXP_SQLITE_INIT_SQL",
    pgConst: "EXP_PG_INIT_SQL",
    migrationsExport: "EXPERIMENT_MIGRATIONS",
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

function listMigrationFiles(dir) {
  return readdirSync(dir)
    .filter((name) => /^\d{4}_.+\.sql$/u.test(name))
    .sort();
}

function replayMigrationSequence(label, sqlEntries) {
  const tables = new Map();
  const indexes = new Set();

  for (const { file, sql } of sqlEntries) {
    const statements = sql
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    for (const statement of statements) {
      const createTable = /^CREATE TABLE IF NOT EXISTS "([^"]+)" \(([\s\S]*?)\);?$/u.exec(statement);
      if (createTable) {
        const [, tableName, body] = createTable;
        const columns = tables.get(tableName) ?? new Map();
        for (const rawLine of body.split("\n")) {
          const line = rawLine.trim().replace(/,$/u, "");
          if (!line) continue;
          const col = /^"([^"]+)"\s+([a-zA-Z]+)/u.exec(line);
          if (!col) continue;
          columns.set(col[1], col[2].toLowerCase());
        }
        tables.set(tableName, columns);
        continue;
      }

      const addColumn = /^ALTER TABLE "([^"]+)" ADD COLUMN (?:IF NOT EXISTS )?"([^"]+)"\s+([a-zA-Z]+)/iu.exec(statement);
      if (addColumn) {
        const [, tableName, colName, colType] = addColumn;
        const columns = tables.get(tableName);
        if (!columns) {
          fail(`${label} (${file}): ALTER TABLE ADD COLUMN targets unknown table "${tableName}"`);
        }
        if (columns.has(colName)) {
          fail(`${label} (${file}): duplicate column "${tableName}.${colName}" in ADD COLUMN`);
        }
        columns.set(colName, colType.toLowerCase());
        continue;
      }

      const dropColumn = /^ALTER TABLE "([^"]+)" DROP COLUMN (?:IF EXISTS )?"([^"]+)"/iu.exec(statement);
      if (dropColumn) {
        const [, tableName, colName] = dropColumn;
        const columns = tables.get(tableName);
        if (!columns) {
          fail(`${label} (${file}): ALTER TABLE DROP COLUMN targets unknown table "${tableName}"`);
        }
        columns.delete(colName);
        continue;
      }

      const renameColumn = /^ALTER TABLE "([^"]+)" RENAME COLUMN "([^"]+)" TO "([^"]+)"/iu.exec(statement);
      if (renameColumn) {
        const [, tableName, oldName, newName] = renameColumn;
        const columns = tables.get(tableName);
        if (!columns || !columns.has(oldName)) {
          fail(`${label} (${file}): ALTER TABLE RENAME COLUMN missing "${tableName}.${oldName}"`);
        }
        const type = columns.get(oldName);
        columns.delete(oldName);
        columns.set(newName, type);
        continue;
      }

      const createIndex = /^CREATE (?:UNIQUE )?INDEX IF NOT EXISTS "([^"]+)"/iu.exec(statement);
      if (createIndex) {
        indexes.add(createIndex[1]);
        continue;
      }

      const dropIndex = /^DROP INDEX (?:IF EXISTS )?"([^"]+)"/iu.exec(statement);
      if (dropIndex) {
        indexes.delete(dropIndex[1]);
        continue;
      }

      fail(`${label} (${file}): unsupported DDL statement in build:pg replay:\n  ${statement.slice(0, 120)}`);
    }
  }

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

  const pgDir = join(packageDir, "drizzle-pg");
  const sqliteDir = join(packageDir, "drizzle");
  const pgFiles = listMigrationFiles(pgDir);
  const sqliteFiles = listMigrationFiles(sqliteDir);

  if (JSON.stringify(pgFiles) !== JSON.stringify(sqliteFiles)) {
    fail(
      `${spec.name} migration file lists differ: pg=${JSON.stringify(pgFiles)} sqlite=${JSON.stringify(sqliteFiles)}`,
    );
  }

  const pgEntries = pgFiles.map((file) => ({
    file,
    id: file.replace(/\.sql$/u, ""),
    sql: readFileSync(join(pgDir, file), "utf8"),
  }));
  const sqliteEntries = sqliteFiles.map((file) => ({
    file,
    id: file.replace(/\.sql$/u, ""),
    sql: readFileSync(join(sqliteDir, file), "utf8"),
  }));

  compareMigration(
    `${spec.name} PostgreSQL`,
    pgSchema,
    replayMigrationSequence(`${spec.name} PG`, pgEntries),
  );
  compareMigration(
    `${spec.name} SQLite`,
    sqliteSchema,
    replayMigrationSequence(`${spec.name} SQLite`, sqliteEntries),
  );
  compareDialectEquivalence(spec.name, pgSchema, sqliteSchema);

  const migrationSteps = migrationsModule[spec.migrationsExport];
  if (!Array.isArray(migrationSteps)) {
    fail(`${spec.name} does not export ${spec.migrationsExport} array`);
  }
  const expectedIds = sqliteEntries.map((e) => e.id);
  const actualIds = migrationSteps.map((s) => s.id);
  if (JSON.stringify(actualIds) !== JSON.stringify(expectedIds)) {
    fail(
      `${spec.name} ${spec.migrationsExport} IDs mismatch: code=${JSON.stringify(actualIds)} files=${JSON.stringify(expectedIds)}`,
    );
  }
  for (let i = 0; i < migrationSteps.length; i += 1) {
    const step = migrationSteps[i];
    if (step.sql?.sqlite?.trim() !== sqliteEntries[i].sql.trim()) {
      fail(`${spec.name} ${spec.migrationsExport}[${step.id}].sql.sqlite differs from ${spec.dir}/drizzle/${sqliteEntries[i].file}`);
    }
    if (step.sql?.pg?.trim() !== pgEntries[i].sql.trim()) {
      fail(`${spec.name} ${spec.migrationsExport}[${step.id}].sql.pg differs from ${spec.dir}/drizzle-pg/${pgEntries[i].file}`);
    }
  }

  if (migrationsModule[spec.sqliteConst]?.trim() !== sqliteEntries[0].sql.trim()) {
    fail(
      `${spec.sqliteConst} constant differs from ${spec.dir}/drizzle/${sqliteEntries[0].file}`,
    );
  }
  if (migrationsModule[spec.pgConst]?.trim() !== pgEntries[0].sql.trim()) {
    fail(`${spec.pgConst} constant differs from ${spec.dir}/drizzle-pg/${pgEntries[0].file}`);
  }
  return {
    pgCount: pgSchema.tables.size,
    sqliteCount: sqliteSchema.tables.size,
    migrationCount: migrationSteps.length,
    tables: [...pgSchema.tables.keys()],
  };
}

const owners = new Map();
let totalTables = 0;
let totalMigrations = 0;
for (const spec of PACKAGES) {
  const result = await validatePackage(spec);
  totalTables += result.pgCount;
  totalMigrations += result.migrationCount;
  for (const table of result.tables) {
    const existing = owners.get(table);
    if (existing) {
      fail(`duplicate table "${table}" declared in both ${existing} and ${spec.name}`);
    }
    owners.set(table, spec.name);
  }
}

console.log(
  `build:pg ok — ${totalTables} tables validated across ${PACKAGES.length} packages (${totalMigrations} total migration steps) for PostgreSQL and SQLite; migrations consistent.`,
);
