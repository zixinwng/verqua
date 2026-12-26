import {
  MIGRATIONS_TABLE,
  MIGRATIONS_TABLE_SQL,
  migrationRecordId,
  parseAlterAddColumn,
  splitMigrationStatements,
  type PackageMigrationSpec,
} from "@verqua/platform";

export interface RemoteD1State {
  appliedIds: ReadonlySet<string>;
  existingTables: ReadonlySet<string>;
  existingColumnsByTable?: ReadonlyMap<string, ReadonlySet<string>>;
}

export interface CloudflareMigrationPlan {
  needsLedgerTable: boolean;
  adoptedBaselineIds: string[];
  pendingStepIds: string[];
  skippedStepIds: string[];
  statements: string[];
}

function sqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function terminateStatement(sql: string): string {
  const trimmed = sql.trim();
  return trimmed.endsWith(";") ? trimmed : `${trimmed};`;
}

/**
 * Returns existing remote table names targeted by `ALTER TABLE ADD COLUMN` in
 * pending (non-adopted) SQLite migrations, so the deploy script can query
 * `PRAGMA table_info` read-only before generating final SQL.
 */
export function findAlterTableAddColumns(
  packages: readonly PackageMigrationSpec[],
  remoteState: RemoteD1State,
): string[] {
  const tables = new Set<string>();
  for (const { pkg, steps } of packages) {
    for (const step of steps) {
      const recordId = migrationRecordId(pkg, step.id);
      if (remoteState.appliedIds.has(recordId)) continue;
      if (
        step.id === "0001_init" &&
        step.baselineTable &&
        remoteState.existingTables.has(step.baselineTable)
      ) {
        continue;
      }
      for (const statement of splitMigrationStatements(step.sql.sqlite)) {
        const alter = parseAlterAddColumn(statement);
        if (alter && remoteState.existingTables.has(alter.table)) {
          tables.add(alter.table);
        }
      }
    }
  }
  return [...tables].sort();
}

/**
 * Computes the minimal SQLite/D1 migration plan against remote D1 state.
 * Returns `statements: []` (0 writes) when every migration step is already recorded.
 */
export function buildCloudflareMigrationPlan(
  packages: readonly PackageMigrationSpec[],
  remoteState: RemoteD1State,
  nowIso: string = new Date().toISOString(),
): CloudflareMigrationPlan {
  const adoptedBaselineIds: string[] = [];
  const pendingStepIds: string[] = [];
  const skippedStepIds: string[] = [];
  const bodyStatements: string[] = [];

  for (const { pkg, steps } of packages) {
    for (const step of steps) {
      const recordId = migrationRecordId(pkg, step.id);
      if (remoteState.appliedIds.has(recordId)) {
        skippedStepIds.push(recordId);
        continue;
      }
      const recordSql = `INSERT OR IGNORE INTO "${MIGRATIONS_TABLE}" ("id", "package", "applied_at") VALUES (${sqlString(recordId)}, ${sqlString(pkg)}, ${sqlString(nowIso)});`;
      if (
        step.id === "0001_init" &&
        step.baselineTable &&
        remoteState.existingTables.has(step.baselineTable)
      ) {
        adoptedBaselineIds.push(recordId);
        bodyStatements.push(recordSql);
        continue;
      }

      pendingStepIds.push(recordId);
      for (const statement of splitMigrationStatements(step.sql.sqlite)) {
        const alter = parseAlterAddColumn(statement);
        if (
          alter &&
          remoteState.existingColumnsByTable?.get(alter.table)?.has(alter.column)
        ) {
          continue;
        }
        bodyStatements.push(terminateStatement(statement));
      }
      bodyStatements.push(recordSql);
    }
  }

  const needsLedgerTable =
    bodyStatements.length > 0 && !remoteState.existingTables.has(MIGRATIONS_TABLE);
  const statements = needsLedgerTable
    ? [terminateStatement(MIGRATIONS_TABLE_SQL), ...bodyStatements]
    : bodyStatements;

  return {
    needsLedgerTable,
    adoptedBaselineIds,
    pendingStepIds,
    skippedStepIds,
    statements,
  };
}
