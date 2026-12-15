#!/usr/bin/env node
/**
 * Generates the hash-based golden vectors independently of the runtime
 * implementation. Uses node:crypto so any drift in the pure-TS SHA-256 kernel
 * fails the vector regression gate.
 *
 * Usage: node scripts/generate-vectors.mjs
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const vectorDir = join(root, "contracts", "vectors");
mkdirSync(vectorDir, { recursive: true });

const CONTRACT_VERSION = "2.0.1";

function normalize(raw) {
  return raw.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

function queryHash(raw) {
  return createHash("sha256").update(normalize(raw), "utf8").digest("hex");
}

function bucketFor(unitId, layerId, salt) {
  const digest = createHash("sha256").update(`${unitId}:${layerId}:${salt}`, "utf8").digest("hex");
  let remainder = 0;
  for (let index = 0; index < digest.length; index += 2) {
    remainder = (remainder * 256 + Number.parseInt(digest.slice(index, index + 2), 16)) % 10000;
  }
  return remainder;
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortKeys(value[key])]),
    );
  }
  return value;
}

function writeVector(file, cases) {
  const payload = sortKeys({
    vector_version: 1,
    contract_version: CONTRACT_VERSION,
    cases: [...cases].sort((left, right) => left.id.localeCompare(right.id)),
  });
  writeFileSync(join(vectorDir, file), `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  console.log(`wrote ${file} (${cases.length} cases)`);
}

const queryCases = [
  ["qh-01-case-trim-collapse", "case + leading/trailing + repeated whitespace", "  iPhone   16 Pro  "],
  ["qh-02-lowercase", "plain lowercase query", "iphone 16 pro"],
  ["qh-03-fullwidth", "full-width Latin letters normalize through NFKC", "ｉＰｈｏｎｅ　１６　Ｐｒｏ"],
  ["qh-04-empty", "empty query still hashes deterministically", ""],
  ["qh-05-whitespace-only", "whitespace-only query normalizes to empty", " \t\n  "],
  ["qh-06-compat-decomposition", "combining accent decomposes through NFKC", "Cafe\u0301"],
  ["qh-07-composed-accent", "precomposed accent stays stable", "Café"],
  ["qh-08-ideographic-space", "ideographic space collapses to ASCII space", "Apple　iPhone"],
  ["qh-09-cjk-mixed", "CJK + tabs + Latin", "東京\tTOKYO"],
  ["qh-10-turkish-dot", "Turkish dotted capital I lowercases after NFKC", "İstanbul"],
  ["qh-11-nbsp", "non-breaking space collapses", "iphone\u00a016"],
];

writeVector(
  "query-hash.json",
  queryCases.map(([id, description, query]) => ({
    id,
    description,
    input: { query },
    expected: { query_hash: queryHash(query) },
  })),
);

const queryUnit = queryHash("iPhone 16 Pro");
const traceUnit = "0190f000-0000-7000-8000-000000000001";
const bucketLayer = "layer_search";
const bucketSalt = "salt_2026_01";

const bucketCases = [
  {
    id: "bk-01-user",
    description: "user-level assignment uses user_id",
    unit: "user",
    unit_id: "u_1001",
    user_context: { user_id: "u_1001", session_id: "s_2002" },
    query: "iPhone 16 Pro",
    trace_id: traceUnit,
  },
  {
    id: "bk-02-session",
    description: "session-level assignment uses session_id",
    unit: "session",
    unit_id: "s_2002",
    user_context: { user_id: "u_1001", session_id: "s_2002" },
    query: "iPhone 16 Pro",
    trace_id: traceUnit,
  },
  {
    id: "bk-03-query",
    description: "query-level assignment uses the normalized query_hash",
    unit: "query",
    unit_id: queryUnit,
    query: "iPhone 16 Pro",
    trace_id: traceUnit,
  },
  {
    id: "bk-04-request",
    description: "request-level assignment uses trace_id",
    unit: "request",
    unit_id: traceUnit,
    query: "iPhone 16 Pro",
    trace_id: traceUnit,
  },
  {
    id: "bk-05-user-session-fallback",
    description: "user unit falls back to session_id when user_id is absent",
    unit: "user",
    unit_id: "s_2002",
    user_context: { session_id: "s_2002" },
    query: "iPhone 16 Pro",
    trace_id: traceUnit,
  },
  {
    id: "bk-06-user-query-fallback",
    description: "user unit falls back to query_hash when no identity exists",
    unit: "user",
    unit_id: queryUnit,
    query: "iPhone 16 Pro",
    trace_id: traceUnit,
  },
];

writeVector(
  "bucketing.json",
  bucketCases.map(({ id, description, unit, unit_id, user_context, query, trace_id }) => ({
    id,
    description,
    input: {
      unit,
      unit_id,
      layer_id: bucketLayer,
      salt: bucketSalt,
      query,
      trace_id,
      user_context,
    },
    expected: {
      bucket: bucketFor(unit_id, bucketLayer, bucketSalt),
      unit_id,
    },
  })),
);

// Hand-authored scenario vectors are normalized too, so regenerating always
// produces byte-identical files.
for (const file of ["pipeline.json", "fail-open.json"]) {
  const path = join(vectorDir, file);
  const payload = JSON.parse(readFileSync(path, "utf8"));
  payload.cases.sort((left, right) => left.id.localeCompare(right.id));
  writeFileSync(path, `${JSON.stringify(sortKeys(payload), null, 2)}\n`, "utf8");
  console.log(`normalized ${file} (${payload.cases.length} cases)`);
}
