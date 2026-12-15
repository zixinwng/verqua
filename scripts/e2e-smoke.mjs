#!/usr/bin/env node
/**
 * End-to-end smoke test for the Wave 1 closing batch.
 *
 * Boots the bundled demo-search, a local RulePilot/TrafficLab control-plane
 * mock, and the Node gateway, then exercises every public endpoint plus the
 * three planted demo badcases. Run through `pnpm test:e2e` so the workspace is
 * built first.
 */
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startDemoSearchServer } from "../packages/demo-search/dist/server.js";
import { startNodeGateway } from "../apps/gateway/dist/node.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
if (!existsSync(resolve(root, "apps/gateway/dist/node.js"))) {
  process.stderr.write("dist/ missing; run `pnpm build` first\n");
  process.exit(1);
}

const results = [];
function check(name, condition, detail = "") {
  if (!condition) throw new Error(`${name}${detail ? `: ${detail}` : ""}`);
  results.push(name);
  process.stdout.write(`ok - ${name}\n`);
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function sendJson(response, status, body) {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(payload),
  });
  response.end(payload);
}

function rule(partial) {
  return {
    match: { mode: "any" },
    priority: 100,
    starts_at: null,
    expires_at: null,
    payload: {},
    ...partial,
  };
}

const ruleset = {
  schema_version: "2.0",
  ruleset_id: "rs_main",
  ruleset_slug: "main",
  ruleset_version: "rp-main-v2",
  status: "active",
  compiled_at: "2026-12-13T06:00:00Z",
  rules: [
    rule({
      rule_id: "smoke_synonym",
      type: "synonym",
      match: { mode: "exact", pattern: "iphone16pro" },
      payload: { direction: "one_way", terms: ["iphone 16 pro", "苹果 16 pro"] },
    }),
    rule({
      rule_id: "smoke_bury",
      type: "bury",
      priority: 90,
      match: { mode: "exact", pattern: "iphone16pro" },
      payload: { categories: ["配件"], mode: "demote_to_bottom" },
    }),
    rule({
      rule_id: "smoke_rewrite",
      type: "rewrite",
      match: { mode: "exact", pattern: "防晒冰袖男" },
      payload: { target_query: "冰袖 男士 防晒" },
    }),
    rule({
      rule_id: "smoke_pin",
      type: "pin",
      match: { mode: "exact", pattern: "测试商品" },
      payload: { pins: [{ item_id: "sku_violation_001", position: 1 }] },
    }),
  ],
};

const blocklist = {
  schema_version: "2.0",
  blocklist_version: "gb-v42",
  compiled_at: "2026-12-13T06:00:00Z",
  blocked_queries: [{ entry_id: "smoke_query", mode: "exact", pattern: "违禁测试词" }],
  blocked_items: ["sku_violation_001", "sku_violation_002"],
  blocked_categories: [],
  blocked_shops: [],
};

const QUERY_HASH_PATTERN = /^[a-f0-9]{64}$/;

/** Mirrors the real TrafficLab `/v1/assignment/config` camelCase response. */
const assignmentConfig = {
  salt: "smoke-layer-salt",
  experiments: [
    {
      id: "exp_wave2_smoke",
      name: "Wave2 smoke experiment",
      status: "running",
      experimentMode: "ab",
      rangeStart: 0,
      rangeEnd: 10000,
      unallocated: "control",
      configVersion: 7,
      requiresServerResolve: false,
      variants: [
        {
          key: "control",
          subStart: 0,
          subEnd: 5000,
          payload: {},
          isControl: true,
          rulesetVersion: "rp-main-v1",
        },
        {
          key: "treatment",
          subStart: 5000,
          subEnd: 10000,
          payload: {},
          isControl: false,
          rulesetVersion: "rp-main-v2",
        },
      ],
      assignmentUnit: "user",
      targeting: null,
      trigger: null,
      querySet: null,
    },
  ],
};

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Mirrors the real TrafficLab `event.ingest` row validation. */
function isValidWireEvent(event) {
  if (!isRecord(event)) return false;
  if (typeof event.unit_id !== "string" || event.unit_id === "") return false;
  if (typeof event.experiment_id !== "string" || event.experiment_id === "") return false;
  if (typeof event.event_name !== "string" || event.event_name === "") return false;
  if (!Number.isSafeInteger(event.ts) || event.ts <= 0) return false;
  if (event.variant_id !== undefined && (typeof event.variant_id !== "string" || event.variant_id === "")) {
    return false;
  }
  if (event.props !== undefined && !isRecord(event.props)) return false;
  if (event.context !== undefined && !isRecord(event.context)) return false;
  if (event.event_name === "zero_result") {
    const queryHash = event.context?.query_hash;
    if (queryHash !== undefined && (typeof queryHash !== "string" || !QUERY_HASH_PATTERN.test(queryHash))) {
      return false;
    }
    const resultCount = event.props?.result_count;
    if (
      resultCount !== undefined &&
      (!Number.isSafeInteger(resultCount) || resultCount < 0)
    ) {
      return false;
    }
    const policyBlocked = event.props?.policy_blocked;
    if (policyBlocked !== undefined && typeof policyBlocked !== "boolean") return false;
  }
  return true;
}

const events = [];
const controlCalls = [];
const control = createServer((request, response) => {
  void (async () => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;
    controlCalls.push(`${request.method} ${path}${url.search}`);
    if (request.method === "GET" && path === "/v1/delivery/rulesets/active") {
      sendJson(response, 200, { ruleset_id: "rs_main", ruleset_version: ruleset.ruleset_version });
      return;
    }
    if (request.method === "GET" && path.startsWith("/v1/delivery/rulesets/")) {
      sendJson(response, 200, ruleset);
      return;
    }
    if (request.method === "GET" && path === "/v1/delivery/blocklist/active") {
      sendJson(response, 200, blocklist);
      return;
    }
    if (
      (request.method === "GET" || request.method === "POST") &&
      path === "/v1/assignment/config"
    ) {
      const layerId = url.searchParams.get("layer_id");
      const capabilities = (url.searchParams.get("capabilities") ?? "").split(",");
      if (layerId === null || layerId === "" || !capabilities.includes("local_resolve")) {
        sendJson(response, 400, { error: "invalid_params" });
        return;
      }
      sendJson(response, 200, assignmentConfig);
      return;
    }
    if (request.method === "POST" && path === "/v1/assignment/resolve") {
      sendJson(response, 200, { variant_key: "control" });
      return;
    }
    if (request.method === "POST" && path === "/v1/events") {
      const parsed = JSON.parse(await readBody(request));
      const rows = Array.isArray(parsed.events) ? parsed.events : [];
      const valid = rows.filter((event) => isValidWireEvent(event));
      events.push(...valid);
      sendJson(response, 200, {
        accepted: valid.length,
        invalid: rows.length - valid.length,
        invalid_samples: [],
      });
      return;
    }
    sendJson(response, 404, { error: "not_found" });
  })().catch((error) => sendJson(response, 500, { error: String(error) }));
});

async function listen(server) {
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolveListen();
    });
  });
  return server.address().port;
}

async function waitFor(predicate, timeoutMs = 4_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
  }
  return false;
}

let demo;
let gateway;
try {
  const controlPort = await listen(control);
  const controlUrl = `http://127.0.0.1:${controlPort}`;
  demo = await startDemoSearchServer({ port: 0 });

  gateway = await startNodeGateway({
    startPolling: false,
    config: {
      adapter: { type: "demo", mode: "http", baseUrl: demo.url, timeoutMs: 2_000 },
      rulepilot: {
        baseUrl: controlUrl,
        deliveryToken: "smoke-delivery-token",
        defaultRulesetSlug: "main",
        blocklistPollMs: 0,
        activeTtlMs: 0,
        startPolling: false,
      },
      trafficlab: {
        baseUrl: controlUrl,
        token: "smoke-telemetry-token",
        layerId: "search",
        flushIntervalMs: 0,
        startPolling: false,
      },
      server: {
        port: 0,
        host: "127.0.0.1",
        internalToken: "smoke-internal-token",
        allowOverrideRulesetVersion: false,
      },
    },
  });
  const base = gateway.url;

  async function search(query, extra = {}) {
    const response = await fetch(`${base}/v1/search`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query, ...extra }),
    });
    return { response, body: await response.json() };
  }

  const health = await fetch(`${base}/healthz`);
  check("healthz returns 200", health.status === 200);

  const synonym = await search("iphone16pro", { top_k: 10 });
  check("synonym badcase: search returns 200", synonym.response.status === 200);
  check(
    "synonym badcase: phone ranks first",
    synonym.body.items[0]?.category === "手机",
    JSON.stringify(synonym.body.items.slice(0, 3).map((item) => [item.item_id, item.category])),
  );
  check(
    "meta exposes ruleset and trace versions",
    synonym.body.meta.ruleset_version === "rp-main-v2" &&
      synonym.body.meta.blocklist_version === "gb-v42" &&
      synonym.response.headers.get("x-searchlab-trace-id") === synonym.body.meta.trace_id,
  );
  check(
    "camelCase TrafficLab config drives local assignment",
    synonym.body.meta.experiment_id === "exp_wave2_smoke" &&
      ["control", "treatment"].includes(synonym.body.meta.variant_key),
    JSON.stringify({
      experiment_id: synonym.body.meta.experiment_id,
      variant_key: synonym.body.meta.variant_key,
    }),
  );

  const zero = await search("防晒冰袖男", { top_k: 10 });
  check("zero-result badcase: rewrite recalls apparel", zero.body.total > 0);
  check("zero-result badcase: first hit is apparel", zero.body.items[0]?.category === "服饰");

  const blocked = await search("违禁测试词");
  check(
    "global blocklist short-circuits the sensitive query",
    blocked.body.total === 0 &&
      blocked.body.meta.policy_blocked === true &&
      blocked.body.items.length === 0,
  );

  const pinned = await search("测试商品", { top_k: 10 });
  check(
    "global blocklist wins over pin and emits a warning",
    pinned.body.items.every((item) => !item.item_id.startsWith("sku_violation")) &&
      pinned.body.meta.warnings.some((warning) => warning.code === "GLOBAL_BLOCKLIST_OVERRIDES_PIN"),
    JSON.stringify(pinned.body.meta.warnings),
  );

  const empty = await search("绝对不存在的商品zzz");
  check("missing query returns a real zero result", empty.body.total === 0);
  check(
    "zero_result telemetry is flushed asynchronously",
    await waitFor(() => events.some((event) => event.event_name === "zero_result")),
    JSON.stringify(events.map((event) => event.event_name)),
  );
  check(
    "exposure telemetry is flushed asynchronously",
    events.some((event) => event.event_name === "exposure"),
  );

  const click = await fetch(`${base}/v1/events/click`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      trace_id: synonym.body.meta.trace_id,
      experiment_id: synonym.body.meta.experiment_id,
      variant_key: synonym.body.meta.variant_key,
      item_id: synonym.body.items[0]?.item_id,
      rank: 1,
    }),
  });
  check("click event returns 202", click.status === 202);
  check(
    "click event reaches TrafficLab",
    await waitFor(() => events.some((event) => event.event_name === "click")),
  );

  const invalidate = await fetch(`${base}/internal/cache/invalidate`, {
    method: "POST",
    headers: { authorization: "Bearer smoke-internal-token" },
  });
  const invalidated = await invalidate.json();
  check(
    "cache invalidate returns the current blocklist version",
    invalidate.status === 200 && invalidated.blocklist_version === "gb-v42",
  );
  const repeat = await fetch(`${base}/internal/cache/invalidate`, {
    method: "POST",
    headers: { authorization: "Bearer smoke-internal-token" },
  });
  const repeated = await repeat.json();
  check(
    "cache invalidate is idempotent",
    repeat.status === 200 && repeated.blocklist_version === invalidated.blocklist_version,
  );

  const ready = await fetch(`${base}/readyz`);
  const readyBody = await ready.json();
  check(
    "readyz returns 200 with config, ruleset and blocklist version fields",
    ready.status === 200 &&
      readyBody.config_version === 7 &&
      "ruleset_version" in readyBody &&
      readyBody.blocklist_version === "gb-v42",
    JSON.stringify(readyBody),
  );

  check(
    "control plane received delivery, layer-scoped assignment and telemetry calls",
    controlCalls.some((call) => call.includes("/v1/delivery/rulesets/")) &&
      controlCalls.some(
        (call) =>
          call.includes("/v1/assignment/config?") &&
          call.includes("layer_id=search") &&
          call.includes("capabilities=local_resolve"),
      ) &&
      controlCalls.some((call) => call.includes("/v1/events")),
  );

  process.stdout.write(`\nverqua e2e smoke passed (${results.length} checks)\n`);
} catch (error) {
  process.stderr.write(`\nverqua e2e smoke failed: ${error?.stack ?? error}\n`);
  process.exitCode = 1;
} finally {
  await gateway?.close().catch(() => undefined);
  await demo?.close().catch(() => undefined);
  await new Promise((resolveClose) => control.close(resolveClose));
  control.closeAllConnections?.();
}
