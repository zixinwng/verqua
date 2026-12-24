#!/usr/bin/env node
/**
 * One-click full-stack local dev:
 *  - demo-search HTTP search engine (default 127.0.0.1:7801)
 *  - @verqua/api Node host with migrations + demo seed (default 127.0.0.1:8790)
 *  - @verqua/web Vite dev server (default 127.0.0.1:5173, proxies /api + /v1 to API)
 *
 *   pnpm dev:fullstack
 *   DEMO_SEARCH_PORT=7811 VERQUA_PORT=8791 WEB_PORT=5174 pnpm dev:fullstack
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const demoSearchCli = resolve(root, "packages/demo-search/dist/cli.js");
const apiEntry = resolve(root, "apps/api/dist/node.js");
const viteBin = resolve(root, "apps/web/node_modules/vite/bin/vite.js");

function parsePort(raw, fallback, name) {
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    process.stderr.write(`Invalid ${name} value: ${String(raw)}\n`);
    process.exit(1);
  }
  return value;
}

const host = "127.0.0.1";
const demoSearchPort = parsePort(process.env.DEMO_SEARCH_PORT, 7801, "DEMO_SEARCH_PORT");
const apiPort = parsePort(
  process.env.VERQUA_PORT ?? process.env.PORT,
  8790,
  "VERQUA_PORT / PORT",
);
const webPort = parsePort(process.env.WEB_PORT, 5173, "WEB_PORT");

if (new Set([demoSearchPort, apiPort, webPort]).size !== 3) {
  process.stderr.write(
    `Ports must be distinct (demo-search=${demoSearchPort}, api=${apiPort}, web=${webPort})\n`,
  );
  process.exit(1);
}

function ensureBuild() {
  if (existsSync(demoSearchCli) && existsSync(apiEntry)) return;
  process.stdout.write("dist/ missing, running `pnpm build` …\n");
  const build = spawnSync("pnpm", ["build"], { cwd: root, stdio: "inherit" });
  if (build.status !== 0) process.exit(build.status ?? 1);
}

if (!existsSync(viteBin)) {
  process.stderr.write("Vite is missing from apps/web/node_modules; run `pnpm install` first\n");
  process.exit(1);
}
ensureBuild();

const demoUrl = `http://${host}:${demoSearchPort}`;
const apiUrl = `http://${host}:${apiPort}`;
const webUrl = `http://${host}:${webPort}`;

const children = [];
let shuttingDown = false;
let failureReason = "";

function noteFailure(reason) {
  if (!failureReason) failureReason = reason;
}

function trackChild(name, child) {
  children.push(child);
  child.once("error", (error) => {
    if (shuttingDown) return;
    noteFailure(`${name} failed to start: ${error.message}`);
    void shutdown(1);
  });
  child.once("exit", (code, signal) => {
    if (shuttingDown) return;
    noteFailure(
      signal
        ? `${name} terminated by signal ${signal}`
        : `${name} exited unexpectedly with code ${String(code)}`,
    );
    void shutdown(1);
  });
}

async function shutdown(code = 0, reason) {
  if (shuttingDown) {
    if (reason && !failureReason) failureReason = reason;
    return;
  }
  shuttingDown = true;
  const message = reason ?? failureReason;
  if (message) process.stderr.write(`${message}\n`);

  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGTERM");
      } catch {
        // already gone
      }
    }
  }
  const forceTimer = setTimeout(() => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill("SIGKILL");
        } catch {
          // already gone
        }
      }
    }
  }, 1500);
  await Promise.all(
    children.map(
      (child) =>
        new Promise((resolveExit) => {
          if (child.exitCode !== null || child.signalCode !== null) {
            resolveExit();
            return;
          }
          child.once("exit", resolveExit);
          setTimeout(resolveExit, 2000);
        }),
    ),
  );
  clearTimeout(forceTimer);
  process.exit(code);
}

process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));

async function waitForUrl(url, label, attempts = 150) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (shuttingDown) return false;
    try {
      const response = await fetch(url);
      if (response.ok) return true;
    } catch {
      // service not ready yet
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 200));
  }
  noteFailure(`${label} did not become ready in time (${url})`);
  return false;
}

async function main() {
  const demoSearch = spawn(process.execPath, [demoSearchCli], {
    cwd: root,
    env: { ...process.env, DEMO_SEARCH_PORT: String(demoSearchPort) },
    stdio: "inherit",
  });
  trackChild("demo-search", demoSearch);

  if (!(await waitForUrl(`${demoUrl}/healthz`, "demo-search"))) {
    await shutdown(1, failureReason || "demo-search did not become healthy in time");
    return;
  }

  const api = spawn(process.execPath, [apiEntry], {
    cwd: root,
    env: {
      ...process.env,
      VERQUA_HOST: process.env.VERQUA_HOST ?? host,
      VERQUA_PORT: String(apiPort),
      PORT: String(apiPort),
      DEMO_SEARCH_URL: demoUrl,
    },
    stdio: "inherit",
  });
  trackChild("api", api);

  if (!(await waitForUrl(`${apiUrl}/healthz`, "api"))) {
    await shutdown(1, failureReason || "api did not become healthy in time");
    return;
  }

  const web = spawn(
    process.execPath,
    [viteBin, "--host", host, "--port", String(webPort), "--strictPort"],
    {
      cwd: resolve(root, "apps/web"),
      env: { ...process.env, VERQUA_API_URL: apiUrl },
      stdio: "inherit",
    },
  );
  trackChild("web", web);

  if (!(await waitForUrl(`${webUrl}/`, "web"))) {
    await shutdown(1, failureReason || "web console did not become ready in time");
    return;
  }

  process.stdout.write(
    [
      "",
      "Verqua fullstack dev is up:",
      `  web         : ${webUrl}`,
      `  api         : ${apiUrl}`,
      `  demo-search : ${demoUrl}`,
      "",
      "Demo accounts (tenant: demo, password: verqua123):",
      "  admin       : admin@verqua.dev (owner，可进入系统设置与审批队列)",
      "  reviewer    : reviewer@verqua.dev (editor，可在发布与审批中审批他人提交的发布)",
      "  双人审批体验：一个浏览器用 admin 提交规则/管线发布，另一个浏览器或无痕窗口用 reviewer 登录审批。",
      "",
      "Press Ctrl+C to stop all services.",
      "",
    ].join("\n"),
  );
}

await main();
