#!/usr/bin/env node
/**
 * Full-stack HTTP E2E for Verqua Wave 5.
 *
 * Boots three real HTTP services on OS-assigned random ports:
 *  - @verqua/demo-search (catalog + HTTP search server)
 *  - @verqua/api (Node HTTP API backed by a temp SQLite file, all 6 package
 *    migrations and the DomainEventBus)
 *  - @verqua/gateway (Node HTTP gateway wired to demo-search and apps/api via
 *    the unified `/v1/experiments` and `/v1/rules/delivery` API paths)
 *
 * Then drives the complete loop over real HTTP requests:
 *   gateway search → badcase ingest/cluster/handoff → rule suggestion draft →
 *   ruleset + rp-<slug>-v1 → eval gate → dual approval → published_experiment →
 *   TrafficLab experiment assignment → gateway fetch config/ruleset → query
 *   fixed → experiment rollout conclusion → active release + cases verified.
 *
 * Run through `pnpm test:e2e:fullstack` so the workspace is built first.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const apiCli = resolve(root, "apps/api/dist/node.js");
const gatewayCli = resolve(root, "apps/gateway/dist/cli.js");
const demoSearchCli = resolve(root, "packages/demo-search/dist/cli.js");
const requiredDist = [
  apiCli,
  gatewayCli,
  demoSearchCli,
  resolve(root, "apps/api/dist/bootstrap.js"),
  resolve(root, "packages/platform/dist/index.js"),
  resolve(root, "packages/runtime/dist/index.js"),
];
for (const file of requiredDist) {
  if (!existsSync(file)) {
    process.stderr.write(`dist/ missing (${file}); run \`pnpm build\` first\n`);
    process.exit(1);
  }
}

const { createSqliteDatabase, hashPassword } = await import(
  resolve(root, "packages/platform/dist/index.js")
);
const { runAllMigrations } = await import(resolve(root, "apps/api/dist/bootstrap.js"));
const { bucketFor } = await import(resolve(root, "packages/runtime/dist/index.js"));

const QUERY = "防晒冰袖男";
const REWRITE_QUERY = "冰袖 男士 防晒";
const OWNER_EMAIL = "wave5-owner@verqua.test";
const APPROVER_EMAIL = "wave5-approver@verqua.test";
const PASSWORD = "wave5-e2e-password";
const SESSION_SECRET = "wave5-e2e-session-secret-at-least-32-bytes-long";
const ENCRYPTION_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const INTERNAL_TOKEN = "wave5-e2e-internal-token";

const results = [];
function check(name, condition, detail = "") {
  if (!condition) throw new Error(`${name}${detail ? `: ${detail}` : ""}`);
  results.push(name);
  process.stdout.write(`ok - ${name}\n`);
}

function expectStatus(name, response, expected) {
  if (response.status !== expected) {
    throw new Error(
      `${name}: expected HTTP ${expected}, got ${response.status}: ${response.raw}`,
    );
  }
}

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function waitFor(predicate, timeoutMs = 8_000, intervalMs = 50) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await predicate();
    if (last) return last;
    await sleep(intervalMs);
  }
  return last ?? null;
}

const tempDir = mkdtempSync(join(tmpdir(), "verqua-e2e-fullstack-"));
const dbPath = join(tempDir, "verqua.sqlite");
const gatewayConfigPath = join(tempDir, "gateway.yaml");
const launched = [];
let apiProcess;
let demoProcess;
let gatewayProcess;

async function launchService(name, scriptPath, env, urlPattern) {
  const child = spawn(process.execPath, [scriptPath], {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const logs = { stdout: "", stderr: "" };
  const service = { name, child, logs };
  launched.push(service);

  const url = await new Promise((resolveUrl, rejectUrl) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      finish(
        rejectUrl,
        new Error(
          `${name} did not report its URL in time\nstdout:\n${logs.stdout}\nstderr:\n${logs.stderr}`,
        ),
      );
    }, 15_000);
    child.stdout.on("data", (chunk) => {
      logs.stdout += chunk.toString();
      const match = urlPattern.exec(logs.stdout);
      if (match && !settled) finish(resolveUrl, match[1]);
    });
    child.stderr.on("data", (chunk) => {
      logs.stderr += chunk.toString();
    });
    child.once("exit", (code, signal) => {
      finish(
        rejectUrl,
        new Error(
          `${name} exited before startup (${code ?? signal})\nstdout:\n${logs.stdout}\nstderr:\n${logs.stderr}`,
        ),
      );
    });
    child.once("error", (error) => finish(rejectUrl, error));
  });

  return { ...service, url };
}

async function waitForHealth(name, url, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await sleep(50);
  }
  throw new Error(`${name} did not become healthy at ${url}: ${lastError?.message ?? lastError}`);
}

async function stopService(service) {
  if (!service) return;
  const { child } = service;
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((resolveStop) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolveStop();
    };
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // already gone
      }
      finish();
    }, 5_000);
    child.once("exit", finish);
    if (child.exitCode !== null || child.signalCode !== null) {
      finish();
      return;
    }
    try {
      child.kill("SIGTERM");
    } catch {
      finish();
    }
  });
}

async function http(baseUrl, path, options = {}) {
  const { method = "GET", token, body } = options;
  const headers = { accept: "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const raw = await response.text();
  let parsed = null;
  if (raw.trim() !== "") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
  }
  return {
    status: response.status,
    ok: response.ok,
    headers: response.headers,
    body: parsed,
    raw,
  };
}

try {
  // ------------------------------------------------------------------
  // Seed a fresh SQLite database with a tenant and two approving users.
  // The API process applies all six package migrations on startup too.
  // ------------------------------------------------------------------
  const now = new Date().toISOString();
  const passwordHash = await hashPassword(PASSWORD);
  const seedDb = await createSqliteDatabase({ filename: dbPath });
  try {
    await runAllMigrations(seedDb);
    await seedDb.run(
      `INSERT INTO tenants (id, slug, name, enabled_modules, settings, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        "ten_wave5_e2e",
        "wave5-e2e",
        "Wave 5 E2E Tenant",
        JSON.stringify(["eval", "cases", "rules", "experiments"]),
        "{}",
        now,
        now,
      ],
    );
    for (const [userId, email, name, role] of [
      ["usr_wave5_owner", OWNER_EMAIL, "Wave 5 Owner", "owner"],
      ["usr_wave5_approver", APPROVER_EMAIL, "Wave 5 Approver", "admin"],
    ]) {
      await seedDb.run(
        `INSERT INTO users (id, email, name, password_hash, created_at)
         VALUES (?, ?, ?, ?, ?)`,
        [userId, email, name, passwordHash, now],
      );
      await seedDb.run(
        `INSERT INTO memberships (id, tenant_id, user_id, role, created_at)
         VALUES (?, ?, ?, ?, ?)`,
        [`mem_${userId}`, "ten_wave5_e2e", userId, role, now],
      );
    }
  } finally {
    await seedDb.close();
  }

  // ------------------------------------------------------------------
  // 1. Start the real @verqua/api Node HTTP server (SQLite + migrations +
  //    DomainEventBus) on a random free port.
  // ------------------------------------------------------------------
  apiProcess = await launchService(
    "verqua-api",
    apiCli,
    {
      VERQUA_HOST: "127.0.0.1",
      VERQUA_PORT: "0",
      VERQUA_SQLITE_PATH: dbPath,
      VERQUA_SESSION_SECRET: SESSION_SECRET,
      VERQUA_ENCRYPTION_KEY: ENCRYPTION_KEY,
    },
    /verqua-api listening on (http:\/\/127\.0\.0\.1:\d+)/u,
  );
  const apiUrl = apiProcess.url;
  await waitForHealth("verqua-api", `${apiUrl}/healthz`);
  await waitForHealth("verqua-api readyz", `${apiUrl}/readyz`);

  const health = await http(apiUrl, "/healthz");
  expectStatus("api healthz", health, 200);
  check(
    "verqua-api boots with all six package migrations and DomainEventBus",
    health.body?.status === "ok" && health.body?.dialect === "sqlite",
    JSON.stringify(health.body),
  );

  // ------------------------------------------------------------------
  // Real HTTP login + scoped API tokens for the gateway.
  // ------------------------------------------------------------------
  const ownerLogin = await http(apiUrl, "/v1/platform/auth/login", {
    method: "POST",
    body: { email: OWNER_EMAIL, password: PASSWORD },
  });
  expectStatus("owner login", ownerLogin, 200);
  const ownerToken = ownerLogin.body.token;
  const ownerId = ownerLogin.body.user.id;

  const approverLogin = await http(apiUrl, "/v1/platform/auth/login", {
    method: "POST",
    body: { email: APPROVER_EMAIL, password: PASSWORD },
  });
  expectStatus("approver login", approverLogin, 200);
  const approverToken = approverLogin.body.token;
  const approverId = approverLogin.body.user.id;
  check(
    "owner and approver log in as distinct users",
    typeof ownerToken === "string" && typeof approverToken === "string" && ownerId !== approverId,
  );

  async function createApiToken(name, scopes) {
    const response = await http(apiUrl, "/v1/platform/api-tokens", {
      method: "POST",
      token: ownerToken,
      body: { name, scopes },
    });
    expectStatus(`create api token ${name}`, response, 201);
    return response.body.token;
  }
  const trafficToken = await createApiToken("wave5-trafficlab", [
    "experiments:read",
    "experiments:write",
  ]);
  const deliveryToken = await createApiToken("wave5-rulepilot-delivery", ["delivery:read"]);
  const caseloopToken = await createApiToken("wave5-caseloop-ingest", ["cases:ingest"]);
  check(
    "scoped API tokens are issued for TrafficLab, RulePilot delivery and CaseLoop ingest",
    [trafficToken, deliveryToken, caseloopToken].every(
      (token) => typeof token === "string" && token.startsWith("vqt"),
    ),
  );

  const systemProjectResponse = await http(apiUrl, "/v1/platform/projects", {
    method: "POST",
    token: ownerToken,
    body: { slug: "wave5-e2e", name: "Wave 5 E2E Project", is_default: true },
  });
  expectStatus("create system project", systemProjectResponse, 201);
  const projectId = systemProjectResponse.body.item.id;

  const layerResponse = await http(apiUrl, "/v1/experiments/layers", {
    method: "POST",
    token: ownerToken,
    body: { name: "search", description: "Wave 5 E2E search layer" },
  });
  expectStatus("create experiment layer", layerResponse, 201);
  const layerId = layerResponse.body.id;
  const layerSalt = layerResponse.body.salt;

  // ------------------------------------------------------------------
  // 2. Start demo-search and the Node gateway (pointing at the real API
  //    with unified module path prefixes) on random free ports.
  // ------------------------------------------------------------------
  demoProcess = await launchService(
    "demo-search",
    demoSearchCli,
    { DEMO_SEARCH_PORT: "0" },
    /demo-search listening on (http:\/\/127\.0\.0\.1:\d+)/u,
  );
  const demoUrl = demoProcess.url;
  await waitForHealth("demo-search", `${demoUrl}/healthz`);

  writeFileSync(
    gatewayConfigPath,
    [
      "adapter:",
      "  type: demo",
      "  mode: http",
      `  baseUrl: "${demoUrl}"`,
      "  timeoutMs: 2000",
      "rulepilot:",
      `  baseUrl: "${apiUrl}"`,
      '  apiBasePath: "/v1/rules/delivery"',
      `  deliveryToken: "${deliveryToken}"`,
      "  blocklistPollMs: 5000",
      "  activeTtlMs: 500",
      "trafficlab:",
      `  baseUrl: "${apiUrl}"`,
      '  apiBasePath: "/v1/experiments"',
      `  token: "${trafficToken}"`,
      `  layerId: "${layerId}"`,
      "  pollIntervalMs: 100",
      "  requestTimeoutMs: 2000",
      "  flushIntervalMs: 100",
      "  maxBatchSize: 20",
      "server:",
      "  port: 0",
      '  host: "127.0.0.1"',
      `  internalToken: "${INTERNAL_TOKEN}"`,
      "  allowOverrideRulesetVersion: false",
      "",
    ].join("\n"),
  );

  gatewayProcess = await launchService(
    "verqua-gateway",
    gatewayCli,
    { GATEWAY_CONFIG: gatewayConfigPath },
    /@verqua\/gateway listening on (http:\/\/127\.0\.0\.1:\d+)/u,
  );
  const gatewayUrl = gatewayProcess.url;
  await waitForHealth("verqua-gateway", `${gatewayUrl}/healthz`);
  check(
    "demo-search, verqua-api and verqua-gateway are all serving HTTP",
    demoProcess.url !== apiUrl &&
      apiUrl !== gatewayUrl &&
      gatewayUrl !== demoProcess.url,
    JSON.stringify({ demo: demoProcess.url, api: apiUrl, gateway: gatewayUrl }),
  );

  async function gatewaySearch(query, extra = {}) {
    return http(gatewayUrl, "/v1/search", {
      method: "POST",
      body: { query, top_k: 10, ...extra },
    });
  }

  const initial = await gatewaySearch(QUERY);
  expectStatus("initial gateway search", initial, 200);
  check(
    "gateway search reproduces the demo-search zero-result badcase",
    initial.body.total === 0 &&
      Array.isArray(initial.body.items) &&
      initial.body.items.length === 0,
    JSON.stringify(initial.body),
  );
  check(
    "initial search has no active ruleset or experiment assignment",
    initial.body.meta?.ruleset_version === null &&
      initial.body.meta?.experiment_id === null,
    JSON.stringify(initial.body.meta),
  );

  // ------------------------------------------------------------------
  // 3. Badcase ingest → cluster → attribute → handoff → draft suggestion.
  // ------------------------------------------------------------------
  const ingest = await http(apiUrl, "/v1/cases/ingest/badcases", {
    method: "POST",
    token: caseloopToken,
    body: {
      source: "online_signal",
      batch_id: "wave5-e2e-badcase-1",
      items: [
        {
          query: QUERY,
          signal_type: "zero_result",
          severity: "high",
          affected_pv: 1200,
          title: "冰袖查询零结果",
          description: "线上搜索对该查询未召回任何商品",
          symptom_tags: ["zero_result"],
          reasons: ["原始搜索无结果"],
        },
      ],
    },
  });
  expectStatus("ingest badcase", ingest, 200);
  check(
    "badcase ingest creates a case and assigns it to a cluster",
    ingest.body.ingested === 1 &&
      Array.isArray(ingest.body.cluster_ids) &&
      ingest.body.cluster_ids.length === 1,
    JSON.stringify(ingest.body),
  );
  const clusterId = ingest.body.cluster_ids[0];

  const initialCluster = await http(apiUrl, `/v1/cases/clusters/${clusterId}`, {
    token: ownerToken,
  });
  expectStatus("get cluster", initialCluster, 200);
  check(
    "ingested badcase is clustered as an open zero-result cluster",
    initialCluster.body.status === "open" &&
      initialCluster.body.case_count === 1 &&
      initialCluster.body.affected_pv === 1200,
    JSON.stringify(initialCluster.body),
  );

  const attributed = await http(apiUrl, `/v1/cases/clusters/${clusterId}/attribute`, {
    method: "POST",
    token: ownerToken,
    body: { force_rule: true },
  });
  expectStatus("attribute cluster", attributed, 200);
  check(
    "cluster attribution completes via deterministic fallback",
    attributed.body.status === "attributed" &&
      typeof attributed.body.root_cause_category === "string" &&
      attributed.body.root_cause_category.length > 0,
    JSON.stringify(attributed.body),
  );

  const handoff = await http(apiUrl, `/v1/cases/clusters/${clusterId}/handoff`, {
    method: "POST",
    token: ownerToken,
    body: {},
  });
  expectStatus("handoff cluster", handoff, 200);
  check(
    "cluster handoff publishes a handoff event to RulePilot",
    handoff.body.published === true && typeof handoff.body.event_id === "string",
    JSON.stringify(handoff.body),
  );

  const suggestions = await http(
    apiUrl,
    `/v1/rules/ai/suggestions?source_cluster_id=${encodeURIComponent(clusterId)}`,
    { token: ownerToken },
  );
  expectStatus("list rule suggestions", suggestions, 200);
  const suggestion = suggestions.body.items?.[0];
  check(
    "handoff generates a RulePilot draft rule suggestion",
    Boolean(suggestion) &&
      suggestion.source_cluster_id === clusterId &&
      Array.isArray(suggestion.rules) &&
      suggestion.rules.length > 0,
    JSON.stringify(suggestions.body),
  );

  const linkedCases = await http(
    apiUrl,
    `/v1/cases/cases?cluster_id=${encodeURIComponent(clusterId)}`,
    { token: ownerToken },
  );
  expectStatus("list cluster cases", linkedCases, 200);
  const caseItem = linkedCases.body.items?.[0];
  check(
    "cluster exposes its associated case",
    Boolean(caseItem) && caseItem.query === QUERY && caseItem.cluster_id === clusterId,
    JSON.stringify(linkedCases.body),
  );
  const caseId = caseItem.id;

  // ------------------------------------------------------------------
  // 4. RulePilot: ruleset + rp-*-v1 + eval gate + dual approval.
  // ------------------------------------------------------------------
  const rulesetResponse = await http(apiUrl, "/v1/rules/rulesets", {
    method: "POST",
    token: ownerToken,
    body: { slug: "main", name: "Wave 5 E2E Main Rules" },
  });
  expectStatus("create ruleset", rulesetResponse, 201);
  const rulesetId = rulesetResponse.body.id;
  check(
    "RulePilot creates the main ruleset",
    rulesetResponse.body.slug === "main" &&
      rulesetResponse.body.kind === "main" &&
      typeof rulesetId === "string",
    JSON.stringify(rulesetResponse.body),
  );

  const ruleResponse = await http(apiUrl, `/v1/rules/rulesets/${rulesetId}/rules`, {
    method: "POST",
    token: ownerToken,
    body: {
      type: "synonym",
      match: { mode: "exact", pattern: QUERY },
      priority: 100,
      payload: { direction: "one_way", terms: [QUERY, REWRITE_QUERY] },
      enabled: true,
      source_cluster_id: clusterId,
      source_case_id: caseId,
    },
  });
  expectStatus("add synonym rule", ruleResponse, 201);
  check(
    "synonym rule is linked to the source cluster and case",
    ruleResponse.body.type === "synonym" &&
      ruleResponse.body.source_cluster_id === clusterId &&
      ruleResponse.body.source_case_id === caseId,
    JSON.stringify(ruleResponse.body),
  );

  const releaseResponse = await http(
    apiUrl,
    `/v1/rules/rulesets/${rulesetId}/releases`,
    { method: "POST", token: ownerToken, body: {} },
  );
  expectStatus("create release draft", releaseResponse, 201);
  const version = releaseResponse.body.ruleset_version;
  check(
    "release draft is versioned as rp-<project_slug>-<slug>-v1",
    version === "rp-wave5-e2e-main-v1" && releaseResponse.body.status === "draft",
    JSON.stringify(releaseResponse.body),
  );

  const gateRequest = {
    idempotency_key: `${version}-wave5-e2e-gate`,
    mode: "hybrid_async",
    source_ref: {
      system: "rulepilot",
      ruleset_id: rulesetId,
      ruleset_version: version,
    },
    thresholds: {
      max_ndcg_drop: 0.01,
      max_single_query_drop: 0.2,
      max_zero_result_rate_increase: 0.01,
      min_improved_target_queries_ratio: 0.5,
    },
    queries: [
      {
        query: QUERY,
        role: "target",
        baseline_items: [
          {
            rank: 1,
            product_id: "sku_wave5_baseline",
            title: "基线无关商品",
            category: "其他",
            image_url: null,
            price: "9.9",
            attrs: null,
          },
        ],
        candidate_items: [
          {
            rank: 1,
            product_id: "sku_wave5_fix",
            title: "男士防晒冰袖",
            category: "服饰",
            image_url: null,
            price: "39",
            attrs: null,
          },
        ],
      },
    ],
  };

  const gateRequestResponse = await http(
    apiUrl,
    `/v1/rules/releases/${version}/gate/request`,
    {
      method: "POST",
      token: ownerToken,
      body: { project_id: projectId, request: gateRequest },
    },
  );
  expectStatus("request eval gate", gateRequestResponse, 200);
  check(
    "gate request moves the release to pending_gate and publishes an event",
    gateRequestResponse.body.release?.status === "pending_gate" &&
      typeof gateRequestResponse.body.event_id === "string",
    JSON.stringify(gateRequestResponse.body),
  );

  const gate = await waitFor(async () => {
    const response = await http(apiUrl, `/v1/eval/projects/${projectId}/gates`, {
      token: ownerToken,
    });
    if (response.status !== 200) return null;
    return (
      response.body.items?.find(
        (entry) => entry.source_ref?.ruleset_version === version,
      ) ?? null
    );
  });
  check(
    "eval gate creates baseline and candidate review rounds",
    Boolean(gate) &&
      gate.mode === "hybrid_async" &&
      typeof gate.baseline_round_id === "string" &&
      typeof gate.candidate_round_id === "string",
    JSON.stringify(gate),
  );

  async function judgeRound(roundId, grade, reason) {
    const detail = await http(apiUrl, `/v1/eval/rounds/${roundId}`, {
      token: ownerToken,
    });
    expectStatus(`fetch round ${roundId}`, detail, 200);
    for (const query of detail.body.queries ?? []) {
      for (const item of query.items ?? []) {
        const judgment = await http(apiUrl, "/v1/eval/judgments", {
          method: "POST",
          token: ownerToken,
          body: {
            round_id: roundId,
            item_row_id: item.id,
            grade,
            reason,
            source: "human",
          },
        });
        expectStatus("submit judgment", judgment, 201);
      }
    }
    const completed = await http(apiUrl, `/v1/eval/rounds/${roundId}/complete`, {
      method: "POST",
      token: ownerToken,
      body: {},
    });
    expectStatus(`complete round ${roundId}`, completed, 200);
    return completed.body;
  }

  const baselineDone = await judgeRound(gate.baseline_round_id, 0, "基线结果不相关");
  check(
    "baseline review round is completed with human judgments",
    baselineDone.round?.status === "done",
    JSON.stringify(baselineDone.round),
  );
  const candidateDone = await judgeRound(gate.candidate_round_id, 3, "候选修复结果相关");
  check(
    "candidate review round is completed with human judgments",
    candidateDone.round?.status === "done",
    JSON.stringify(candidateDone.round),
  );

  const gateDetail = await http(apiUrl, `/v1/eval/gates/${gate.gate_run_id}`, {
    token: ownerToken,
  });
  expectStatus("get gate detail", gateDetail, 200);
  check(
    "eval gate completes with a pass verdict",
    gateDetail.body.status === "completed" && gateDetail.body.verdict === "pass",
    JSON.stringify(gateDetail.body),
  );

  const releaseAfterGate = await http(apiUrl, `/v1/rules/releases/${version}`, {
    token: ownerToken,
  });
  expectStatus("get release after gate", releaseAfterGate, 200);
  check(
    "passed gate moves the release to pending_approval",
    releaseAfterGate.body.status === "pending_approval" &&
      releaseAfterGate.body.gate_verdict === "pass" &&
      releaseAfterGate.body.gate_run_id === gate.gate_run_id,
    JSON.stringify(releaseAfterGate.body),
  );

  const approveResponse = await http(
    apiUrl,
    `/v1/rules/releases/${version}/approve`,
    {
      method: "POST",
      token: approverToken,
      body: { comment: "Wave 5 E2E approval" },
    },
  );
  expectStatus("approve release", approveResponse, 200);
  check(
    "second approver publishes the release as published_experiment",
    approveResponse.body.release?.status === "published_experiment" &&
      approveResponse.body.release?.approved_by === approverId,
    JSON.stringify(approveResponse.body),
  );

  const clusterAfterPublish = await http(
    apiUrl,
    `/v1/cases/clusters/${clusterId}`,
    { token: ownerToken },
  );
  expectStatus("get cluster after publish", clusterAfterPublish, 200);
  check(
    "published ruleset links the cluster and advances it to fixing",
    clusterAfterPublish.body.status === "fixing" &&
      clusterAfterPublish.body.linked_ruleset_version === version,
    JSON.stringify(clusterAfterPublish.body),
  );
  const caseAfterPublish = await http(
    apiUrl,
    `/v1/cases/cases/${caseId}`,
    { token: ownerToken },
  );
  expectStatus("get case after publish", caseAfterPublish, 200);
  check(
    "published ruleset links the case and advances it to fixing",
    caseAfterPublish.body.status === "fixing" &&
      caseAfterPublish.body.linked_ruleset_version === version,
    JSON.stringify(caseAfterPublish.body),
  );

  // ------------------------------------------------------------------
  // 5. TrafficLab experiment → gateway pulls assignment config and ruleset
  //    from the unified API paths → the same query is fixed through gateway.
  // ------------------------------------------------------------------
  const experimentResponse = await http(apiUrl, "/v1/experiments/experiments", {
    method: "POST",
    token: ownerToken,
    body: {
      layer_id: layerId,
      name: "Wave 5 E2E Ruleset Rollout",
      description: "Verify synonym fix end-to-end through the gateway",
      status: "running",
      assignment_unit: "user",
      targeting: { query_match: { mode: "exact", patterns: [QUERY] } },
      variants: [
        {
          variant_key: "control",
          name: "Control",
          weight: 50,
          is_control: true,
          payload: {},
        },
        {
          variant_key: "treatment",
          name: "Treatment",
          weight: 50,
          is_control: false,
          ruleset_version: version,
          payload: { rule: "synonym-fix" },
        },
      ],
    },
  });
  expectStatus("create experiment", experimentResponse, 201);
  const experimentId = experimentResponse.body.id;
  const treatmentVariant = experimentResponse.body.variants?.find(
    (variant) => variant.variant_key === "treatment",
  );
  check(
    "TrafficLab creates a running experiment linking treatment to the ruleset version",
    experimentResponse.body.status === "running" &&
      treatmentVariant?.ruleset_version === version &&
      treatmentVariant?.is_control === false,
    JSON.stringify(experimentResponse.body),
  );

  let treatmentUserId = null;
  for (let index = 0; index < 20_000; index += 1) {
    const candidate = `wave5-e2e-user-${index}`;
    if (bucketFor(candidate, layerId, layerSalt) >= 5000) {
      treatmentUserId = candidate;
      break;
    }
  }
  if (!treatmentUserId) throw new Error("could not find a treatment bucket user id");

  const assignmentConfig = await http(
    apiUrl,
    `/v1/experiments/assignment/config?layer_id=${encodeURIComponent(layerId)}&capabilities=local_resolve`,
    { token: trafficToken },
  );
  expectStatus("fetch unified assignment config", assignmentConfig, 200);
  const compiledExperiment = assignmentConfig.body.experiments?.find(
    (entry) => entry.experiment_id === experimentId,
  );
  check(
    "unified API serves assignment config at /v1/experiments/assignment/config",
    Boolean(compiledExperiment) &&
      compiledExperiment.variants.some(
        (variant) =>
          variant.variant_key === "treatment" && variant.ruleset_version === version,
      ),
    JSON.stringify(assignmentConfig.body),
  );

  const deliveryRuleset = await http(
    apiUrl,
    `/v1/rules/delivery/rulesets/${encodeURIComponent(version)}`,
    { token: deliveryToken },
  );
  expectStatus("fetch unified ruleset delivery", deliveryRuleset, 200);
  check(
    "unified API serves the ruleset at /v1/rules/delivery/rulesets/:version",
    deliveryRuleset.body.ruleset_version === version &&
      Array.isArray(deliveryRuleset.body.rules) &&
      deliveryRuleset.body.rules.length === 1,
    JSON.stringify(deliveryRuleset.body),
  );

  let fixed = null;
  let lastSearch = null;
  const searchDeadline = Date.now() + 8_000;
  while (Date.now() < searchDeadline) {
    lastSearch = await gatewaySearch(QUERY, {
      user_context: { user_id: treatmentUserId },
    });
    if (
      lastSearch.status === 200 &&
      lastSearch.body.meta?.experiment_id === experimentId &&
      lastSearch.body.meta?.variant_key === "treatment" &&
      lastSearch.body.meta?.ruleset_version === version &&
      lastSearch.body.total > 0
    ) {
      fixed = lastSearch;
      break;
    }
    await sleep(100);
  }
  if (!fixed) {
    throw new Error(
      `gateway did not pick up the treatment ruleset in time; last response: ${JSON.stringify(lastSearch?.body)}`,
    );
  }
  check(
    "gateway refreshes assignment config and assigns the treatment variant",
    fixed.body.meta.experiment_id === experimentId &&
      fixed.body.meta.variant_key === "treatment" &&
      fixed.body.meta.ruleset_version === version,
    JSON.stringify(fixed.body.meta),
  );
  check(
    "gateway fetches the published ruleset and fixes the query through the synonym rule",
    fixed.body.total > 0 &&
      fixed.body.items[0]?.category === "服饰" &&
      fixed.body.meta.expanded_queries?.includes(REWRITE_QUERY) === true &&
      fixed.body.meta.applied_rules_count >= 1,
    JSON.stringify({
      meta: fixed.body.meta,
      first: fixed.body.items[0],
    }),
  );

  // ------------------------------------------------------------------
  // 6. Experiment rollout conclusion → RulePilot active + CaseLoop verified.
  // ------------------------------------------------------------------
  const conclusion = await http(
    apiUrl,
    `/v1/experiments/experiments/${experimentId}/conclusions`,
    {
      method: "POST",
      token: approverToken,
      body: {
        decision: "rollout",
        variant_key: "treatment",
        reason: "Wave 5 E2E 全链路修复验证通过",
        human_confirmed: true,
      },
    },
  );
  expectStatus("confirm experiment conclusion", conclusion, 201);
  check(
    "human-confirmed rollout conclusion publishes experiments.concluded",
    conclusion.body.event_published === true &&
      conclusion.body.conclusion?.decision === "rollout" &&
      conclusion.body.conclusion?.human_confirmed === true &&
      conclusion.body.conclusion?.ruleset_version === version,
    JSON.stringify(conclusion.body),
  );

  const finalRelease = await http(apiUrl, `/v1/rules/releases/${version}`, {
    token: ownerToken,
  });
  expectStatus("get final release", finalRelease, 200);
  check(
    "RulePilot automatically promotes the release to active on rollout",
    finalRelease.body.status === "active" &&
      finalRelease.body.linked_experiment_id === experimentId,
    JSON.stringify(finalRelease.body),
  );

  const finalCluster = await http(apiUrl, `/v1/cases/clusters/${clusterId}`, {
    token: ownerToken,
  });
  expectStatus("get final cluster", finalCluster, 200);
  check(
    "CaseLoop closes the linked cluster loop as verified",
    finalCluster.body.status === "verified" &&
      finalCluster.body.linked_ruleset_version === version,
    JSON.stringify(finalCluster.body),
  );
  const finalCase = await http(apiUrl, `/v1/cases/cases/${caseId}`, {
    token: ownerToken,
  });
  expectStatus("get final case", finalCase, 200);
  check(
    "CaseLoop closes the linked case loop as verified",
    finalCase.body.status === "verified" &&
      finalCase.body.linked_ruleset_version === version,
    JSON.stringify(finalCase.body),
  );

  const activeDelivery = await http(
    apiUrl,
    "/v1/rules/delivery/rulesets/active?ruleset_slug=main",
    { token: deliveryToken },
  );
  expectStatus("fetch active delivery ruleset", activeDelivery, 200);
  check(
    "active delivery pointer serves the promoted ruleset",
    activeDelivery.body.ruleset_version === version,
    JSON.stringify(activeDelivery.body),
  );

  // ------------------------------------------------------------------
  // 6. P0-2 verification: Connector binding, real-engine sandbox,
  //    connector-mode eval round, and two-tier blocklist isolation.
  // ------------------------------------------------------------------
  const connectorResponse = await http(apiUrl, "/v1/platform/connectors", {
    method: "POST",
    token: ownerToken,
    body: {
      name: "E2E Demo Search",
      type: "demo",
      config: { base_url: demoUrl },
      is_default: true,
    },
  });
  expectStatus("create demo connector", connectorResponse, 201);
  const connectorId = connectorResponse.body.item.id;

  const bindRes = await http(apiUrl, `/v1/platform/projects/${projectId}`, {
    method: "PATCH",
    token: ownerToken,
    body: { primary_connector_id: connectorId },
  });
  expectStatus("bind connector to project", bindRes, 200);

  const shopProjectRes = await http(apiUrl, "/v1/platform/projects", {
    method: "POST",
    token: ownerToken,
    body: { slug: "shop-e2e", name: "Shop E2E", primary_connector_id: connectorId },
  });
  expectStatus("create second project", shopProjectRes, 201);
  const shopProjectId = shopProjectRes.body.item.id;

  const sandboxRes = await http(apiUrl, "/v1/rules/sandbox/preview", {
    method: "POST",
    token: ownerToken,
    body: { project_id: projectId, query: "耳机", rules: [] },
  });
  expectStatus("connector-backed sandbox preview", sandboxRes, 200);
  check(
    "sandbox preview resolves the project connector and returns engine items",
    sandboxRes.body.connector?.id === connectorId &&
      Array.isArray(sandboxRes.body.result?.items) &&
      sandboxRes.body.result.items.length > 0,
    JSON.stringify(sandboxRes.body),
  );

  const evalConnRoundRes = await http(apiUrl, `/v1/eval/projects/${projectId}/rounds`, {
    method: "POST",
    token: ownerToken,
    body: {
      name: "E2E Connector Fetch Round",
      source_mode: "connector",
      top_k: 5,
      queries: ["耳机"],
    },
  });
  expectStatus("connector-mode eval round", evalConnRoundRes, 201);
  check(
    "eval round in connector mode fetches SERPs from the bound connector",
    evalConnRoundRes.body.round?.source_mode === "connector" &&
      evalConnRoundRes.body.round?.connector_id === connectorId &&
      evalConnRoundRes.body.queries?.[0]?.items?.length > 0,
    JSON.stringify(evalConnRoundRes.body),
  );

  const orgBlockRes = await http(apiUrl, "/v1/rules/blocklist/entries", {
    method: "POST",
    token: ownerToken,
    body: {
      project_id: null,
      entries: [{ dimension: "blocked_query", value: "违禁词E2E" }],
    },
  });
  expectStatus("add org blocklist entry", orgBlockRes, 201);
  const shopBlockRes = await http(apiUrl, "/v1/rules/blocklist/entries", {
    method: "POST",
    token: ownerToken,
    body: {
      project_id: shopProjectId,
      entries: [{ dimension: "blocked_query", value: "商家黑名单E2E" }],
    },
  });
  expectStatus("add shop project blocklist entry", shopBlockRes, 201);

  const mainBlDelivery = await http(
    apiUrl,
    `/v1/rules/delivery/blocklist/active?project_id=${projectId}`,
    { token: deliveryToken },
  );
  expectStatus("fetch main project blocklist delivery", mainBlDelivery, 200);
  const shopBlDelivery = await http(
    apiUrl,
    `/v1/rules/delivery/blocklist/active?project_id=${shopProjectId}`,
    { token: deliveryToken },
  );
  expectStatus("fetch shop project blocklist delivery", shopBlDelivery, 200);
  check(
    "two-tier blocklist merges org entries into every project without leaking project entries",
    mainBlDelivery.body.blocked_queries.some((q) => q.pattern === "违禁词E2E") &&
      !mainBlDelivery.body.blocked_queries.some((q) => q.pattern === "商家黑名单E2E") &&
      shopBlDelivery.body.blocked_queries.some((q) => q.pattern === "违禁词E2E") &&
      shopBlDelivery.body.blocked_queries.some((q) => q.pattern === "商家黑名单E2E"),
    JSON.stringify({ main: mainBlDelivery.body, shop: shopBlDelivery.body }),
  );

  process.stdout.write(
    `\nverqua full-stack e2e passed (${results.length} checks)\n`,
  );
} catch (error) {
  process.stderr.write(
    `\nverqua full-stack e2e failed: ${error?.stack ?? error}\n`,
  );
  for (const service of launched) {
    if (service.logs.stderr.trim()) {
      process.stderr.write(
        `\n[${service.name} stderr]\n${service.logs.stderr.trim()}\n`,
      );
    }
  }
  process.exitCode = 1;
} finally {
  await stopService(gatewayProcess).catch(() => undefined);
  await stopService(demoProcess).catch(() => undefined);
  await stopService(apiProcess).catch(() => undefined);
  rmSync(tempDir, { recursive: true, force: true });
}
