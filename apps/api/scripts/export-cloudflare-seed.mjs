#!/usr/bin/env node
/**
 * Exports a complete, repeatable Cloudflare D1 seed script for the Verqua demo:
 * migrations (CREATE TABLE/INDEX) + full demo seed rows, anchored to "now".
 *
 * The demo connector is seeded in in-process mode (no separate demo-search HTTP
 * server), while ranking endpoint URLs point at the deployed Worker origin
 * (`--public-url`), where `apps/api/src/cloudflare.ts` serves `/ranking/*`.
 *
 * Usage:
 *   node apps/api/scripts/export-cloudflare-seed.mjs \
 *     --out .local/cloudflare/verqua-seed.sql \
 *     --public-url https://verqua.<subdomain>.workers.dev
 * Optional:
 *   --now 2026-12-26T06:00:00.000Z
 *   --chunk-dir .local/cloudflare/chunks --chunk-size 300
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createSqliteDatabase } from "@verqua/platform";
import { runAllMigrations, seedDemoData } from "../dist/index.js";

function parseArgs(argv) {
  const options = {
    out: null,
    publicUrl: process.env.VERQUA_PUBLIC_URL ?? null,
    now: null,
    chunkDir: null,
    chunkSize: 300,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      const value = argv[index + 1];
      if (value === undefined) throw new Error(`missing value for ${arg}`);
      index += 1;
      return value;
    };
    if (arg === "--out") options.out = next();
    else if (arg.startsWith("--out=")) options.out = arg.slice("--out=".length);
    else if (arg === "--public-url") options.publicUrl = next();
    else if (arg.startsWith("--public-url=")) options.publicUrl = arg.slice("--public-url=".length);
    else if (arg === "--now") options.now = next();
    else if (arg.startsWith("--now=")) options.now = arg.slice("--now=".length);
    else if (arg === "--chunk-dir") options.chunkDir = next();
    else if (arg.startsWith("--chunk-dir=")) options.chunkDir = arg.slice("--chunk-dir=".length);
    else if (arg === "--chunk-size") options.chunkSize = Number.parseInt(next(), 10);
    else if (arg.startsWith("--chunk-size=")) {
      options.chunkSize = Number.parseInt(arg.slice("--chunk-size=".length), 10);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (!options.out) throw new Error("--out <path> is required");
  if (!options.publicUrl) {
    throw new Error("--public-url <url> (or VERQUA_PUBLIC_URL) is required");
  }
  if (!Number.isInteger(options.chunkSize) || options.chunkSize < 1) {
    throw new Error("--chunk-size must be a positive integer");
  }
  return options;
}

function sqlLiteral(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`cannot serialize non-finite number ${value}`);
    return String(value);
  }
  if (typeof value === "boolean") return value ? "1" : "0";
  if (value instanceof Date) return sqlLiteral(value.toISOString());
  if (value instanceof Uint8Array) {
    return `X'${Buffer.from(value).toString("hex")}'`;
  }
  return `'${String(value).replace(/'/g, "''")}'`;
}

/** Replaces `?` placeholders outside quoted strings with SQL literals. */
function interpolate(query, params) {
  let out = "";
  let index = 0;
  let paramIndex = 0;
  let quote = null;
  while (index < query.length) {
    const char = query[index];
    const next = query[index + 1];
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
      if (paramIndex >= params.length) {
        throw new Error(`missing SQL parameter #${paramIndex + 1} for: ${query.slice(0, 120)}`);
      }
      out += sqlLiteral(params[paramIndex]);
      paramIndex += 1;
      index += 1;
      continue;
    }
    out += char;
    index += 1;
  }
  if (paramIndex !== params.length) {
    throw new Error(
      `unused SQL parameters (${params.length - paramIndex}) for: ${query.slice(0, 120)}`,
    );
  }
  return out;
}

function terminate(statement) {
  const trimmed = statement.trim();
  if (trimmed === "") return null;
  return trimmed.endsWith(";") ? trimmed : `${trimmed};`;
}

function quoteIdentifier(name) {
  return `"${name.replace(/"/g, '""')}"`;
}

async function orderTablesByForeignKey(db, tables) {
  const known = new Set(tables);
  const parents = new Map();
  for (const table of tables) {
    const rows = await db.all(`PRAGMA foreign_key_list(${quoteIdentifier(table)})`);
    const tableParents = new Set();
    for (const row of rows) {
      if (typeof row?.table === "string" && known.has(row.table)) {
        tableParents.add(row.table);
      }
    }
    parents.set(table, tableParents);
  }
  const remaining = new Set(tables);
  const ordered = [];
  while (remaining.size > 0) {
    const ready = tables.find(
      (table) =>
        remaining.has(table) &&
        [...(parents.get(table) ?? [])].every((parent) => !remaining.has(parent)),
    );
    if (!ready) {
      throw new Error(`foreign-key cycle while ordering tables: ${[...remaining].join(", ")}`);
    }
    ordered.push(ready);
    remaining.delete(ready);
  }
  return ordered;
}

export async function buildCloudflareSeedSql(options) {
  const anchor = options.now ? new Date(options.now) : new Date();
  if (Number.isNaN(anchor.getTime())) throw new Error(`invalid --now timestamp: ${options.now}`);

  const base = await createSqliteDatabase({ filename: ":memory:" });
  const schemaStatements = [];
  const migrationLedgerStatements = [];
  const seedStatements = [];
  let phase = "schema";

  const record = (statement) => {
    const terminated = terminate(statement);
    if (!terminated) return;
    if (phase === "schema") {
      if (/^INSERT\s+(?:OR\s+IGNORE\s+)?INTO\s+"_verqua_migrations"/iu.test(terminated)) {
        migrationLedgerStatements.push(terminated);
      } else {
        schemaStatements.push(terminated);
      }
    } else {
      seedStatements.push(terminated);
    }
  };

  const db = {
    dialect: base.dialect,
    async run(query, params = []) {
      const sql = interpolate(query, params);
      const result = await base.run(query, params);
      record(sql);
      return result;
    },
    async get(query, params = []) {
      return base.get(query, params);
    },
    async all(query, params = []) {
      return base.all(query, params);
    },
    async exec(query) {
      const result = await base.exec(query);
      record(query);
      return result;
    },
    async transaction(fn) {
      await base.exec("BEGIN");
      try {
        const result = await fn(db);
        await base.exec("COMMIT");
        return result;
      } catch (error) {
        try {
          await base.exec("ROLLBACK");
        } catch {
          // Preserve the original failure.
        }
        throw error;
      }
    },
    async close() {
      await base.close();
    },
  };

  try {
    await runAllMigrations(db);
    phase = "seed";
    const seeded = await seedDemoData(db, {
      now: () => anchor,
      demoSearchUrl: "",
      rankingBaseUrl: options.publicUrl,
    });
    if (!seeded.seeded) throw new Error("demo seed did not insert a fresh tenant");

    const tables = (
      await base.all(
        `SELECT name FROM sqlite_master
          WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
          ORDER BY rowid`,
      )
    ).map((row) => row.name);
    const orderedTables = await orderTablesByForeignKey(base, tables);
    const wipeStatements = [...orderedTables]
      .reverse()
      .map((table) => `DELETE FROM ${quoteIdentifier(table)};`);

    const statements = [
      `-- Verqua Cloudflare demo seed generated at ${new Date().toISOString()}`,
      `-- anchor=${anchor.toISOString()} public_url=${options.publicUrl}`,
      ...schemaStatements,
      ...wipeStatements,
      ...migrationLedgerStatements,
      ...seedStatements,
    ];
    const sql = `${statements.join("\n")}\n`;

    // Verify the emitted SQL reproduces the same row counts on a fresh database.
    const verify = await createSqliteDatabase({ filename: ":memory:" });
    try {
      await verify.exec(sql);
      for (const table of tables) {
        const expected = await base.get(`SELECT COUNT(*) AS c FROM ${quoteIdentifier(table)}`);
        const actual = await verify.get(`SELECT COUNT(*) AS c FROM ${quoteIdentifier(table)}`);
        if ((expected?.c ?? 0) !== (actual?.c ?? 0)) {
          throw new Error(
            `seed verification mismatch for ${table}: expected ${expected?.c}, got ${actual?.c}`,
          );
        }
      }
    } finally {
      await verify.close();
    }

    let totalRows = 0;
    for (const table of tables) {
      const row = await base.get(`SELECT COUNT(*) AS c FROM ${quoteIdentifier(table)}`);
      totalRows += Number(row?.c ?? 0);
    }

    const chunkMeta = [];
    if (options.chunkDir) {
      mkdirSync(options.chunkDir, { recursive: true });
      const bodyStatements = [
        ...schemaStatements,
        ...wipeStatements,
        ...migrationLedgerStatements,
        ...seedStatements,
      ];
      for (let start = 0, part = 1; start < bodyStatements.length; start += options.chunkSize, part += 1) {
        const slice = bodyStatements.slice(start, start + options.chunkSize);
        const fileName = `seed-part-${String(part).padStart(3, "0")}.sql`;
        const filePath = join(options.chunkDir, fileName);
        writeFileSync(filePath, `${slice.join("\n")}\n`);
        chunkMeta.push(filePath);
      }
    }

    return {
      sql,
      statements,
      tables,
      rowCount: totalRows,
      schemaStatements,
      wipeStatements,
      seedStatements,
      chunks: chunkMeta,
    };
  } finally {
    await base.close();
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const result = await buildCloudflareSeedSql(options);
  const outPath = resolve(options.out);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, result.sql);
  process.stdout.write(
    [
      `Wrote Cloudflare seed SQL: ${outPath}`,
      `  tables=${result.tables.length} rows=${result.rowCount}`,
      `  statements: schema=${result.schemaStatements.length} wipe=${result.wipeStatements.length} seed=${result.seedStatements.length}`,
      ...(result.chunks.length > 0
        ? [`  chunks=${result.chunks.length} (${result.chunks[0]} .. ${result.chunks[result.chunks.length - 1]})`]
        : []),
      "",
    ].join("\n"),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
