#!/usr/bin/env node
/**
 * One-click local demo: builds (if needed), boots `demo-search` and, when the
 * Batch 3 gateway bundle exists, the HTTP search proxy on top of it.
 *
 *   pnpm demo
 *   DEMO_SEARCH_PORT=7811 GATEWAY_PORT=8787 pnpm demo
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const demoSearchCli = resolve(root, "packages/demo-search/dist/cli.js");
const gatewayCli = resolve(root, "apps/gateway/dist/cli.js");

const demoSearchPort = Number.parseInt(process.env.DEMO_SEARCH_PORT ?? "7801", 10);
const gatewayPort = Number.parseInt(process.env.GATEWAY_PORT ?? "8787", 10);
const host = "127.0.0.1";

function ensureBuild() {
  if (existsSync(demoSearchCli)) return;
  process.stdout.write("dist/ missing, running `pnpm build` …\n");
  const build = spawnSync("pnpm", ["build"], { cwd: root, stdio: "inherit" });
  if (build.status !== 0) process.exit(build.status ?? 1);
}

async function waitForHealth(url, attempts = 60) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return true;
    } catch {
      // server not up yet
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  return false;
}

const children = [];

function shutdown(code = 0) {
  for (const child of children) {
    if (!child.killed) child.kill("SIGTERM");
  }
  process.exit(code);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

ensureBuild();

const demoSearch = spawn(process.execPath, [demoSearchCli], {
  cwd: root,
  env: { ...process.env, DEMO_SEARCH_PORT: String(demoSearchPort) },
  stdio: "inherit",
});
children.push(demoSearch);

const demoUrl = `http://${host}:${demoSearchPort}`;
if (!(await waitForHealth(`${demoUrl}/healthz`))) {
  process.stderr.write("demo-search did not become healthy in time\n");
  shutdown(1);
}

let gatewayUrl = null;
if (existsSync(gatewayCli)) {
  const gateway = spawn(process.execPath, [gatewayCli], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(gatewayPort),
      GATEWAY_PORT: String(gatewayPort),
      GATEWAY_INTERNAL_TOKEN: process.env.GATEWAY_INTERNAL_TOKEN ?? "dev-internal-token",
      DEMO_SEARCH_URL: demoUrl,
    },
    stdio: "inherit",
  });
  children.push(gateway);
  gatewayUrl = `http://${host}:${gatewayPort}`;
  if (!(await waitForHealth(`${gatewayUrl}/healthz`))) {
    process.stderr.write("gateway did not become healthy in time\n");
    shutdown(1);
  }
} else {
  process.stdout.write(
    "gateway bundle not found (Batch 3); serving demo-search directly.\n",
  );
}

const searchUrl = gatewayUrl ? `${gatewayUrl}/v1/search` : `${demoUrl}/v1/search`;

process.stdout.write(
  [
    "",
    "Verqua demo is up:",
    `  demo-search : ${demoUrl}`,
    `  gateway     : ${gatewayUrl ?? "not built yet (Batch 3)"}`,
    "",
    "Try the three planted badcases:",
    `  curl -s ${searchUrl} -H 'content-type: application/json' -d '{"query":"iphone16pro","top_k":3}'`,
    `  curl -s ${searchUrl} -H 'content-type: application/json' -d '{"query":"防晒冰袖男"}'`,
    `  curl -s ${searchUrl} -H 'content-type: application/json' -d '{"query":"违禁测试词"}'`,
    "",
    "Press Ctrl+C to stop.",
    "",
  ].join("\n"),
);
