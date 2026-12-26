import type { Dialect, PlatformDatabase } from "./database.js";

export const MIGRATIONS_TABLE = "_verqua_migrations";

export const MIGRATIONS_TABLE_SQL = `CREATE TABLE IF NOT EXISTS "${MIGRATIONS_TABLE}" (
  "id" text PRIMARY KEY NOT NULL,
  "package" text NOT NULL,
  "applied_at" text NOT NULL
)`;

export interface MigrationStep {
  /** Ordered migration ID without `.sql` extension, e.g. `0001_init`. */
  id: string;
  /** Dialect-specific SQL statements separated by `--> statement-breakpoint`. */
  sql: Record<Dialect, string>;
  /**
   * Optional sentinel table used on `0001_init` to recognize pre-ledger databases
   * (e.g. existing Cloudflare D1 instances created before `_verqua_migrations`).
   * Must be a table introduced at the end of the frozen `0001_init` baseline so
   * partial test fixtures are not falsely adopted.
   */
  baselineTable?: string;
}

export interface PackageMigrationSpec {
  pkg: string;
  steps: readonly MigrationStep[];
}

export interface AppliedMigrationRow {
  id: string;
  package: string;
  applied_at: string;
}

export interface MigrationRunResult {
  applied: string[];
  adopted: string[];
  skipped: string[];
}

export function migrationRecordId(pkg: string, stepId: string): string {
  return `${pkg}:${stepId}`;
}

export function splitMigrationStatements(sql: string): string[] {
  return sql
    .split("--> statement-breakpoint")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
}

/** Matches SQLite/PG `ALTER TABLE "table" ADD COLUMN [IF NOT EXISTS] "col" ...`. */
export function parseAlterAddColumn(
  statement: string,
): { table: string; column: string } | null {
  const match =
    /^ALTER\s+TABLE\s+"([^"]+)"\s+ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?"([^"]+)"/iu.exec(
      statement.trim(),
    );
  if (!match) return null;
  return { table: match[1]!, column: match[2]! };
}

export async function ensureMigrationsTable(db: PlatformDatabase): Promise<void> {
  await db.exec(MIGRATIONS_TABLE_SQL);
}

export async function tableExists(
  db: PlatformDatabase,
  tableName: string,
): Promise<boolean> {
  if (db.dialect === "sqlite") {
    const row = await db.get<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
      [tableName],
    );
    return Boolean(row?.name);
  }
  const row = await db.get<{ name: string }>(
    `SELECT table_name AS name
       FROM information_schema.tables
      WHERE table_schema = current_schema() AND table_name = ?`,
    [tableName],
  );
  return Boolean(row?.name);
}

export async function sqliteColumnExists(
  db: PlatformDatabase,
  tableName: string,
  columnName: string,
): Promise<boolean> {
  const escaped = tableName.replace(/"/g, '""');
  const columns = await db.all<{ name: string }>(`PRAGMA table_info("${escaped}")`);
  return columns.some((column) => column.name === columnName);
}

export function formatRecordMigrationSql(
  dialect: Dialect,
): string {
  if (dialect === "sqlite") {
    return `INSERT OR IGNORE INTO "${MIGRATIONS_TABLE}" ("id", "package", "applied_at") VALUES (?, ?, ?)`;
  }
  return `INSERT INTO "${MIGRATIONS_TABLE}" ("id", "package", "applied_at") VALUES (?, ?, ?) ON CONFLICT ("id") DO NOTHING`;
}

export async function recordMigration(
  db: PlatformDatabase,
  pkg: string,
  stepId: string,
  appliedAt: string,
): Promise<void> {
  await db.run(formatRecordMigrationSql(db.dialect), [
    migrationRecordId(pkg, stepId),
    pkg,
    appliedAt,
  ]);
}

/**
 * Applies a package's ordered migrations idempotently, tracking applied steps in
 * `_verqua_migrations`. Pre-ledger databases that already contain a step's
 * `baselineTable` adopt `0001_init` without replaying baseline DDL.
 */
export async function applyPackageMigrations(
  db: PlatformDatabase,
  pkg: string,
  steps: readonly MigrationStep[],
  now: () => Date = () => new Date(),
): Promise<MigrationRunResult> {
  await ensureMigrationsTable(db);
  const existingRows = await db.all<{ id: string }>(
    `SELECT "id" FROM "${MIGRATIONS_TABLE}" WHERE "package" = ?`,
    [pkg],
  );
  const appliedIds = new Set(existingRows.map((row) => row.id));
  const result: MigrationRunResult = { applied: [], adopted: [], skipped: [] };

  for (const step of steps) {
    const recordId = migrationRecordId(pkg, step.id);
    if (appliedIds.has(recordId)) {
      result.skipped.push(recordId);
      continue;
    }
    const appliedAt = now().toISOString();
    if (
      step.id === "0001_init" &&
      step.baselineTable &&
      (await tableExists(db, step.baselineTable))
    ) {
      await recordMigration(db, pkg, step.id, appliedAt);
      appliedIds.add(recordId);
      result.adopted.push(recordId);
      continue;
    }

    for (const statement of splitMigrationStatements(step.sql[db.dialect])) {
      if (db.dialect === "sqlite") {
        const alter = parseAlterAddColumn(statement);
        if (alter && (await sqliteColumnExists(db, alter.table, alter.column))) {
          continue;
        }
      }
      await db.exec(statement);
    }
    await recordMigration(db, pkg, step.id, appliedAt);
    appliedIds.add(recordId);
    result.applied.push(recordId);
  }

  return result;
}
