import type { PlatformDatabase } from "@verqua/platform";

/**
 * Dialect-safe multi-row insert helper. Chunks rows so neither SQLite nor
 * PostgreSQL parameter limits are exceeded.
 */
export async function insertBatch(
  tx: PlatformDatabase,
  table: string,
  columns: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<unknown>>,
  options: { maxParams?: number } = {},
): Promise<void> {
  if (rows.length === 0) return;
  const maxParams = options.maxParams ?? 900;
  const perStatement = Math.max(1, Math.floor(maxParams / columns.length));
  const placeholderRow = `(${columns.map(() => "?").join(", ")})`;
  const columnList = columns.map((column) => `"${column}"`).join(", ");
  for (let offset = 0; offset < rows.length; offset += perStatement) {
    const chunk = rows.slice(offset, offset + perStatement);
    const valuesSql = chunk.map(() => placeholderRow).join(", ");
    const params = chunk.flatMap((row) => row);
    await tx.run(
      `INSERT INTO "${table}" (${columnList}) VALUES ${valuesSql}`,
      params,
    );
  }
}
