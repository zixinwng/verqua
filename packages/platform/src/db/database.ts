export type Dialect = "sqlite" | "pg";

export interface PlatformDatabase {
  readonly dialect: Dialect;
  run(query: string, params?: readonly unknown[]): Promise<{ changes: number }>;
  get<T = unknown>(query: string, params?: readonly unknown[]): Promise<T | undefined>;
  all<T = unknown>(query: string, params?: readonly unknown[]): Promise<T[]>;
  exec(query: string): Promise<void>;
  transaction<T>(fn: (tx: PlatformDatabase) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/* ------------------------------------------------------------------ */
/* Shared parameter/placeholder helpers                               */
/* ------------------------------------------------------------------ */

/** Rewrites `?` placeholders to PostgreSQL `$1`, `$2`, … ignoring quoted text. */
export function convertQuestionMarks(sql: string): string {
  let out = "";
  let index = 0;
  let param = 0;
  let quote: "'" | '"' | null = null;
  while (index < sql.length) {
    const char = sql[index]!;
    const next = sql[index + 1];
    if (quote !== null) {
      out += char;
      if (char === quote) {
        if (next === quote) {
          out += next;
          index += 2;
          continue;
        }
        quote = null;
      }
      index += 1;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      out += char;
      index += 1;
      continue;
    }
    if (char === "?") {
      param += 1;
      out += `$${param}`;
      index += 1;
      continue;
    }
    out += char;
    index += 1;
  }
  return out;
}

function sqliteParams(params: readonly unknown[] = []): unknown[] {
  return params.map((value) => {
    if (value === undefined) return null;
    if (typeof value === "boolean") return value ? 1 : 0;
    if (value instanceof Date) return value.toISOString();
    return value;
  });
}

function pgParams(params: readonly unknown[] = []): unknown[] {
  return params.map((value) => {
    if (value === undefined) return null;
    if (value instanceof Date) return value.toISOString();
    return value;
  });
}

/* ------------------------------------------------------------------ */
/* Node SQLite via better-sqlite3                                     */
/* ------------------------------------------------------------------ */

type BetterSqlite3Constructor = typeof import("better-sqlite3");
type BetterSqlite3Db = import("better-sqlite3").Database;

export interface SqliteDatabaseOptions {
  /** Defaults to an in-memory database. */
  filename?: string;
  /** Injected handle (useful for tests or shared connections). */
  client?: BetterSqlite3Db;
}

export async function createSqliteDatabase(
  options: SqliteDatabaseOptions = {},
): Promise<PlatformDatabase> {
  const mod = (await import("better-sqlite3")) as unknown as {
    default: BetterSqlite3Constructor;
  };
  const DatabaseCtor = mod.default;
  const client = options.client ?? new DatabaseCtor(options.filename ?? ":memory:");
  if (!options.client) client.pragma("foreign_keys = ON");

  const db: PlatformDatabase = {
    dialect: "sqlite",
    async run(query, params = []) {
      const info = client.prepare(query).run(...sqliteParams(params));
      return { changes: Number(info.changes ?? 0) };
    },
    async get<T = unknown>(query: string, params: readonly unknown[] = []) {
      const row = client.prepare(query).get(...sqliteParams(params));
      return row as T | undefined;
    },
    async all<T = unknown>(query: string, params: readonly unknown[] = []) {
      const rows = client.prepare(query).all(...sqliteParams(params));
      return rows as T[];
    },
    async exec(query) {
      client.exec(query);
    },
    async transaction<T>(fn: (tx: PlatformDatabase) => Promise<T>) {
      client.exec("BEGIN");
      try {
        const result = await fn(db);
        client.exec("COMMIT");
        return result;
      } catch (error) {
        try {
          client.exec("ROLLBACK");
        } catch {
          // Ignore rollback failure so the original error surfaces.
        }
        throw error;
      }
    },
    async close() {
      if (!client.open) return;
      client.close();
    },
  };
  return db;
}

/* ------------------------------------------------------------------ */
/* Cloudflare D1                                                      */
/* ------------------------------------------------------------------ */

export interface D1ResultLike<T = unknown> {
  results?: T[];
  success?: boolean;
  meta?: { changes?: number; [key: string]: unknown };
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  all<T = unknown>(): Promise<D1ResultLike<T>>;
  run(): Promise<D1ResultLike<unknown>>;
  first<T = unknown>(): Promise<T | null>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  exec(query: string): Promise<unknown>;
  batch?(statements: D1PreparedStatementLike[]): Promise<D1ResultLike<unknown>[]>;
}

export function createD1Database(d1: D1DatabaseLike): PlatformDatabase {
  const db: PlatformDatabase = {
    dialect: "sqlite",
    async run(query, params = []) {
      const result = await d1
        .prepare(query)
        .bind(...sqliteParams(params))
        .run();
      return { changes: Number(result.meta?.changes ?? 0) };
    },
    async get<T = unknown>(query: string, params: readonly unknown[] = []) {
      const result = await d1
        .prepare(query)
        .bind(...sqliteParams(params))
        .all<T>();
      return result.results?.[0];
    },
    async all<T = unknown>(query: string, params: readonly unknown[] = []) {
      const result = await d1
        .prepare(query)
        .bind(...sqliteParams(params))
        .all<T>();
      return result.results ?? [];
    },
    async exec(query) {
      await d1.exec(query);
    },
    async transaction<T>(fn: (tx: PlatformDatabase) => Promise<T>) {
      // D1 has no interactive transactions; callers should use single
      // statements or `batch()` for atomic multi-statement writes.
      return fn(db);
    },
    async close() {
      // D1 bindings are owned by the Workers runtime.
    },
  };
  return db;
}

/* ------------------------------------------------------------------ */
/* PostgreSQL via pg (Pool or Client)                                 */
/* ------------------------------------------------------------------ */

export interface PgQueryResultLike {
  rows?: unknown[];
  rowCount?: number | null;
}

export interface PgClientLike {
  query(text: string, values?: readonly unknown[]): Promise<PgQueryResultLike>;
  release?(): void;
}

export interface PgPoolLike extends PgClientLike {
  connect?(): Promise<PgClientLike>;
  end?(): Promise<void>;
}

export interface PgDatabaseOptions {
  client?: PgClientLike;
  pool?: PgPoolLike;
  connectionString?: string;
  max?: number;
}

class PgDatabase implements PlatformDatabase {
  readonly dialect = "pg" as const;

  constructor(
    private readonly client: PgClientLike,
    private readonly closeFn: () => Promise<void>,
    private readonly pool: PgPoolLike | undefined,
    private readonly inTransaction = false,
  ) {}

  async run(query: string, params: readonly unknown[] = []) {
    const result = await this.client.query(
      convertQuestionMarks(query),
      pgParams(params),
    );
    return { changes: Number(result.rowCount ?? 0) };
  }

  async get<T = unknown>(query: string, params: readonly unknown[] = []) {
    const result = await this.client.query(
      convertQuestionMarks(query),
      pgParams(params),
    );
    return result.rows?.[0] as T | undefined;
  }

  async all<T = unknown>(query: string, params: readonly unknown[] = []) {
    const result = await this.client.query(
      convertQuestionMarks(query),
      pgParams(params),
    );
    return (result.rows ?? []) as T[];
  }

  async exec(query: string) {
    await this.client.query(query);
  }

  async transaction<T>(fn: (tx: PlatformDatabase) => Promise<T>): Promise<T> {
    if (this.inTransaction || !this.pool?.connect) {
      await this.client.query("BEGIN");
      try {
        const result = await fn(this);
        await this.client.query("COMMIT");
        return result;
      } catch (error) {
        try {
          await this.client.query("ROLLBACK");
        } catch {
          // Preserve the original failure.
        }
        throw error;
      }
    }
    const dedicated = await this.pool.connect();
    const tx = new PgDatabase(
      dedicated,
      async () => {
        dedicated.release?.();
      },
      undefined,
      true,
    );
    try {
      await dedicated.query("BEGIN");
      const result = await fn(tx);
      await dedicated.query("COMMIT");
      return result;
    } catch (error) {
      try {
        await dedicated.query("ROLLBACK");
      } catch {
        // Preserve the original failure.
      }
      throw error;
    } finally {
      dedicated.release?.();
    }
  }

  async close() {
    await this.closeFn();
  }
}

export async function createPgDatabase(
  options: PgDatabaseOptions,
): Promise<PlatformDatabase> {
  if (options.client) {
    return new PgDatabase(options.client, async () => {}, undefined);
  }
  if (options.pool) {
    const pool = options.pool;
    return new PgDatabase(pool, async () => {
      if (pool.end) await pool.end();
    }, pool);
  }
  if (!options.connectionString) {
    throw new Error("createPgDatabase requires client, pool, or connectionString");
  }
  const mod = (await import("pg")) as unknown as {
    default?: { Pool: new (config: { connectionString: string; max?: number }) => PgPoolLike };
    Pool?: new (config: { connectionString: string; max?: number }) => PgPoolLike;
  };
  const PoolCtor = mod.Pool ?? mod.default?.Pool;
  if (!PoolCtor) throw new Error("pg Pool constructor is unavailable");
  const pool = new PoolCtor({
    connectionString: options.connectionString,
    ...(options.max !== undefined ? { max: options.max } : {}),
  });
  return new PgDatabase(pool, async () => {
    if (pool.end) await pool.end();
  }, pool);
}
