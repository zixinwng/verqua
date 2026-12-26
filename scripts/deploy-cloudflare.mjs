#!/usr/bin/env node
/**
 * One-shot Cloudflare Workers deployment for the Verqua demo.
 *
 *   cp apps/api/wrangler.example.jsonc apps/api/wrangler.jsonc
 *   # edit apps/api/wrangler.jsonc and replace REPLACE_WITH_YOUR_D1_DATABASE_ID
 *   VERQUA_PUBLIC_URL=https://verqua.<your-subdomain>.workers.dev pnpm deploy:cloudflare
 *
 * Default mode uses LOW-WRITE incremental D1 migrations (safe for D1 Free daily
 * write quotas). Pass `--reseed` explicitly only when creating or resetting demo data.
 *
 * Steps (default):
 *   1. Build @verqua/api project graph + Web SPA bundle.
 *   2. Ensure Worker secrets (VERQUA_SESSION_SECRET / VERQUA_ENCRYPTION_KEY)
 *      exist (set them from env or `wrangler secret put` if missing).
 *   3. Apply only pending incremental migrations to the `verqua` D1 database
 *      (adopts existing pre-ledger `0001_init` baselines; 0 writes when up to date).
 *   4. Deploy the `verqua` Worker (API + /ranking/* + SPA assets).
 *   5. Smoke test the public URL.
 *
 * Flags:
 *   --migrate-only   Build @verqua/api (unless --skip-build) and apply pending D1 migrations only
 *   --reseed         Wipe and re-import the full demo seed (high D1 write usage)
 *   --skip-migrate   Skip the D1 migration step in default mode
 *   --seed-only      Build and run full demo seed only (alias for --reseed without deploy)
 *   --smoke-only     Run smoke tests only
 *   --skip-build     Skip build step
 *   --skip-smoke     Skip smoke tests
 *
 * Env:
 *   VERQUA_PUBLIC_URL       required (alias: VERQUA_CF_PUBLIC_URL)
 *   VERQUA_WRANGLER_CONFIG  optional path override (default apps/api/wrangler.jsonc)
 *   VERQUA_SESSION_SECRET   optional, only used when the secret is missing
 *   VERQUA_ENCRYPTION_KEY   optional, only used when the secret is missing
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const config = resolve(root, process.env.VERQUA_WRANGLER_CONFIG ?? "apps/api/wrangler.jsonc");
const seedGenerator = resolve(root, "apps/api/scripts/export-cloudflare-seed.mjs");
const seedChunkDir = resolve(root, ".local/cloudflare/chunks");
const pendingMigrationsFile = resolve(root, ".local/cloudflare/pending-migrations.sql");
const D1_BINDING = "DB";
const D1_PLACEHOLDER_ID = "REPLACE_WITH_YOUR_D1_DATABASE_ID";

const argv = new Set(process.argv.slice(2));
const skipBuild = argv.has("--skip-build");
const skipSeed = argv.has("--skip-seed");
const skipMigrate = argv.has("--skip-migrate");
const reseed = argv.has("--reseed");
const migrateOnly = argv.has("--migrate-only");
const seedOnly = argv.has("--seed-only");
const smokeOnly = argv.has("--smoke-only");
const skipSmoke = argv.has("--skip-smoke");
const publicUrl = (
  process.env.VERQUA_PUBLIC_URL ??
  process.env.VERQUA_CF_PUBLIC_URL ??
  ""
)
  .trim()
  .replace(/\/+$/u, "");

function ensurePublicUrl() {
  if (!publicUrl || !/^https?:\/\/.+/iu.test(publicUrl)) {
    throw new Error(
      "VERQUA_PUBLIC_URL is required (e.g. VERQUA_PUBLIC_URL=https://verqua.<your-subdomain>.workers.dev pnpm deploy:cloudflare).",
    );
  }
}

function ensureWranglerConfig() {
  if (!existsSync(config)) {
    throw new Error(
      `Wrangler config not found at ${config}.\n` +
        "Copy apps/api/wrangler.example.jsonc to apps/api/wrangler.jsonc and set your D1 database_id before deploying.",
    );
  }
  const contents = readFileSync(config, "utf8");
  if (contents.includes(D1_PLACEHOLDER_ID)) {
    throw new Error(
      `${config} still contains placeholder database_id "${D1_PLACEHOLDER_ID}".\n` +
        "Replace it with your real Cloudflare D1 database_id before deploying.",
    );
  }
}

function run(command, args, options = {}) {
  process.stdout.write(`\n==> ${command} ${args.join(" ")}\n`);
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? root,
    env: { ...process.env, WRANGLER_HIDE_BANNER: "true", ...(options.env ?? {}) },
    stdio: options.capture ? ["pipe", "pipe", "pipe"] : "inherit",
    encoding: "utf8",
  });
  if (result.status !== 0) {
    if (options.capture) {
      if (result.stdout) process.stderr.write(result.stdout);
      if (result.stderr) process.stderr.write(result.stderr);
    }
    throw new Error(
      `${command} ${args.join(" ")} failed with exit code ${String(result.status)}`,
    );
  }
  return result.stdout ?? "";
}

function wrangler(args, options = {}) {
  return run(
    "pnpm",
    ["exec", "wrangler", ...args, "--config", config],
    { ...options, capture: options.capture ?? false },
  );
}

function build() {
  run("pnpm", ["exec", "tsc", "-b", "apps/api"]);
  run("pnpm", ["--filter", "@verqua/web", "build"]);
}

function queryD1Json(sql) {
  const raw = wrangler(
    ["d1", "execute", D1_BINDING, "--remote", "--json", "--command", sql],
    { capture: true },
  );
  const parsed = JSON.parse(raw);
  const first = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!first || first.success === false) {
    throw new Error(`D1 query failed for: ${sql}`);
  }
  return Array.isArray(first.results) ? first.results : [];
}

async function migrateD1() {
  const apiDistUrl = pathToFileURL(resolve(root, "apps/api/dist/index.js")).href;
  const {
    ALL_PACKAGE_MIGRATIONS,
    buildCloudflareMigrationPlan,
    findAlterTableAddColumns,
  } = await import(apiDistUrl);
  const { MIGRATIONS_TABLE } = await import(
    pathToFileURL(resolve(root, "packages/platform/dist/index.js")).href
  );

  const tableRows = queryD1Json(
    "SELECT name FROM sqlite_master WHERE type = 'table';",
  );
  const existingTables = new Set(
    tableRows.map((row) => row?.name).filter((name) => typeof name === "string"),
  );

  const appliedIds = new Set();
  if (existingTables.has(MIGRATIONS_TABLE)) {
    const appliedRows = queryD1Json(`SELECT "id" FROM "${MIGRATIONS_TABLE}";`);
    for (const row of appliedRows) {
      if (typeof row?.id === "string") appliedIds.add(row.id);
    }
  }

  const tablesToInspect = findAlterTableAddColumns(ALL_PACKAGE_MIGRATIONS, {
    appliedIds,
    existingTables,
  });
  const existingColumnsByTable = new Map();
  for (const table of tablesToInspect) {
    const escaped = table.replace(/"/g, '""');
    const colRows = queryD1Json(`PRAGMA table_info("${escaped}");`);
    existingColumnsByTable.set(
      table,
      new Set(colRows.map((row) => row?.name).filter((name) => typeof name === "string")),
    );
  }

  const plan = buildCloudflareMigrationPlan(ALL_PACKAGE_MIGRATIONS, {
    appliedIds,
    existingTables,
    existingColumnsByTable,
  });

  if (plan.statements.length === 0) {
    process.stdout.write(
      `D1 schema is up to date (${plan.skippedStepIds.length} applied, 0 pending, 0 writes).\n`,
    );
    return;
  }

  mkdirSync(dirname(pendingMigrationsFile), { recursive: true });
  writeFileSync(pendingMigrationsFile, `${plan.statements.join("\n")}\n`, "utf8");
  process.stdout.write(
    `Applying D1 migration plan: adopted=${plan.adoptedBaselineIds.length} pending=${plan.pendingStepIds.length} statements=${plan.statements.length}\n`,
  );
  if (plan.adoptedBaselineIds.length > 0) {
    process.stdout.write(`  adopted: ${plan.adoptedBaselineIds.join(", ")}\n`);
  }
  if (plan.pendingStepIds.length > 0) {
    process.stdout.write(`  pending: ${plan.pendingStepIds.join(", ")}\n`);
  }
  wrangler([
    "d1",
    "execute",
    D1_BINDING,
    "--remote",
    "--file",
    pendingMigrationsFile,
    "--yes",
  ]);
  process.stdout.write("Applied incremental D1 migrations.\n");
}

function seedD1() {
  if (existsSync(seedChunkDir)) {
    rmSync(seedChunkDir, { recursive: true, force: true });
  }
  run("node", [
    seedGenerator,
    "--out",
    resolve(root, ".local/cloudflare/verqua-seed.sql"),
    "--public-url",
    publicUrl,
    "--chunk-dir",
    seedChunkDir,
    "--chunk-size",
    "300",
  ]);
  const chunks = readdirSync(seedChunkDir)
    .filter((name) => /^seed-part-\d+\.sql$/u.test(name))
    .sort();
  if (chunks.length === 0) {
    throw new Error(`no seed SQL chunks found in ${seedChunkDir}`);
  }
  for (const name of chunks) {
    wrangler([
      "d1",
      "execute",
      D1_BINDING,
      "--remote",
      "--file",
      resolve(seedChunkDir, name),
      "--yes",
    ]);
  }
  const applied = chunks.length;
  process.stdout.write(`Applied ${applied} seed SQL chunk(s) to D1 ${D1_BINDING}.\n`);
}

function ensureSecrets() {
  const required = ["VERQUA_SESSION_SECRET", "VERQUA_ENCRYPTION_KEY"];
  let existing = new Set();
  try {
    const listRaw = wrangler(["secret", "list", "--format", "json"], { capture: true });
    const parsed = JSON.parse(listRaw);
    existing = new Set((Array.isArray(parsed) ? parsed : []).map((item) => item.name));
  } catch {
    // Worker does not exist yet or secret list failed; upload from env below.
    existing = new Set();
  }
  for (const name of required) {
    if (existing.has(name)) continue;
    const value = process.env[name];
    if (!value) {
      throw new Error(
        `Worker secret ${name} is missing. Set ${name} in the environment or run:\n` +
          `  printf '%s' "$VALUE" | pnpm exec wrangler secret put ${name} --config apps/api/wrangler.jsonc`,
      );
    }
    process.stdout.write(`\n==> wrangler secret put ${name}\n`);
    const result = spawnSync(
      "pnpm",
      ["exec", "wrangler", "secret", "put", name, "--config", config],
      {
        cwd: root,
        env: { ...process.env, WRANGLER_HIDE_BANNER: "true" },
        input: value,
        stdio: ["pipe", "inherit", "inherit"],
        encoding: "utf8",
      },
    );
    if (result.status !== 0) throw new Error(`failed to upload secret ${name}`);
  }
}

async function smokeTest() {
  const base = publicUrl;
  const failures = [];
  const check = async (label, fn) => {
    try {
      await fn();
      process.stdout.write(`  ok  ${label}\n`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      process.stdout.write(` FAIL ${label}: ${message}\n`);
      failures.push(`${label}: ${message}`);
    }
  };
  const getJson = async (path, init) => {
    const response = await fetch(`${base}${path}`, init);
    const text = await response.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // Non-JSON response; surfaces in assertion errors below.
    }
    return { response, text, json };
  };

  process.stdout.write(`\n==> Smoke testing ${base}\n`);
  let ready = false;
  for (let attempt = 1; attempt <= 12; attempt += 1) {
    try {
      const response = await fetch(`${base}/healthz`);
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      // Propagation/network retry.
    }
    if (attempt < 12) await new Promise((resolveDelay) => setTimeout(resolveDelay, 2500));
  }
  if (!ready) throw new Error(`Worker did not become healthy at ${base}/healthz`);

  await check("GET /healthz", async () => {
    const { response, json } = await getJson("/healthz");
    if (!response.ok || json?.status !== "ok" || json?.service !== "verqua-api") {
      throw new Error(`unexpected response ${response.status}`);
    }
  });
  await check("GET / serves the SPA shell", async () => {
    const response = await fetch(`${base}/`);
    const html = await response.text();
    if (!response.ok || !html.includes('<div id="app">')) {
      throw new Error(`status ${response.status}, shell missing`);
    }
  });
  await check("GET /login serves the SPA fallback", async () => {
    const response = await fetch(`${base}/login`);
    const html = await response.text();
    if (!response.ok || !html.includes('<div id="app">')) {
      throw new Error(`status ${response.status}, shell missing`);
    }
  });
  await check("GET /ranking/healthz", async () => {
    const { response, json } = await getJson("/ranking/healthz");
    if (!response.ok || json?.ok !== true) throw new Error(`unexpected response ${response.status}`);
  });
  await check("POST /ranking/v1/score", async () => {
    const { response, json } = await getJson("/ranking/v1/score", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        query: "降噪耳机",
        candidates: [
          { item_id: "sku_a", title: "降噪耳机" },
          { item_id: "sku_b", title: "手机壳" },
        ],
      }),
    });
    if (!response.ok || !json || typeof json.model_version !== "string") {
      throw new Error(`unexpected response ${response.status}`);
    }
  });

  let token = null;
  await check("POST /api/platform/auth/login (demo owner)", async () => {
    const { response, json } = await getJson("/api/platform/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "admin@verqua.dev",
        password: "verqua123",
        tenant_slug: "demo",
      }),
    });
    if (!response.ok || typeof json?.token !== "string") {
      throw new Error(`status ${response.status}: ${JSON.stringify(json)}`);
    }
    token = json.token;
  });

  if (token) {
    const authHeaders = { authorization: `Bearer ${token}` };
    await check("GET /api/platform/auth/me", async () => {
      const { response, json } = await getJson("/api/platform/auth/me", {
        headers: authHeaders,
      });
      if (!response.ok || json?.user?.email !== "admin@verqua.dev") {
        throw new Error(`status ${response.status}: ${JSON.stringify(json)}`);
      }
    });
    await check("GET /api/overview?project_id=proj_demo_main", async () => {
      const { response, json } = await getJson(
        "/api/overview?project_id=proj_demo_main&days=7",
        { headers: authHeaders },
      );
      if (!response.ok || !json || json.error) {
        throw new Error(`status ${response.status}: ${JSON.stringify(json)?.slice(0, 200)}`);
      }
    });
  }

  if (failures.length > 0) {
    throw new Error(`smoke test failed:\n- ${failures.join("\n- ")}`);
  }
}

async function main() {
  if (migrateOnly) {
    ensureWranglerConfig();
    if (!skipBuild) run("pnpm", ["exec", "tsc", "-b", "apps/api"]);
    await migrateD1();
    return;
  }
  ensurePublicUrl();
  process.stdout.write(`Verqua Cloudflare deploy -> ${publicUrl}\n`);
  if (!smokeOnly) {
    ensureWranglerConfig();
    if (seedOnly) {
      if (!skipBuild) build();
      seedD1();
    } else {
      if (!skipBuild) build();
      ensureSecrets();
      if (reseed) {
        if (!skipSeed) seedD1();
      } else if (!skipMigrate) {
        await migrateD1();
      }
      wrangler(["deploy"]);
    }
  }
  if (!skipSmoke) await smokeTest();
  process.stdout.write(
    [
      "",
      `Deployed: ${publicUrl}`,
      "Demo accounts (tenant: demo / password: verqua123):",
      "  admin@verqua.dev (owner), reviewer@verqua.dev (editor), annotator@verqua.dev (viewer), ops@verqua.dev (admin)",
      "",
    ].join("\n"),
  );
}

main().catch((error) => {
  process.stderr.write(`\n${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
