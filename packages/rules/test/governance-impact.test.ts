import { describe, expect, it } from "vitest";
import type { PlatformDatabase } from "@verqua/platform";
import {
  addRule,
  createRuleset,
  createRulesRoutes,
  diagnoseRuleset,
  estimateBlocklistImpact,
  listRules,
  type RulesRuntime,
} from "../src/index.js";
import { executeRuleset } from "@verqua/runtime";
import {
  PROJECT_ID,
  sessionToken,
  setupRulesDb,
  TENANT_ID,
  TEST_SESSION_SECRET,
} from "./helpers.js";

const NOW = new Date("2026-12-16T12:00:00.000Z");

async function createGovernanceRuleset(db: PlatformDatabase) {
  const runtime: RulesRuntime = { db, now: () => NOW };
  const ruleset = await createRuleset(runtime, TENANT_ID, {
    project_id: PROJECT_ID,
    slug: "main",
    name: "Main",
  });
  await addRule(runtime, TENANT_ID, ruleset.id, {
    type: "rewrite",
    match: { mode: "contains", pattern: "蓝牙" },
    priority: 200,
    payload: { target_query: "蓝牙耳机" },
    group_name: "device-mobile",
    conditions: { device: ["mobile"], category_l1: ["3C"] },
  });
  await addRule(runtime, TENANT_ID, ruleset.id, {
    type: "synonym",
    match: { mode: "exact", pattern: "耳机" },
    priority: 100,
    payload: { direction: "two_way", terms: ["耳机", "耳麦"] },
  });
  await addRule(runtime, TENANT_ID, ruleset.id, {
    type: "synonym",
    match: { mode: "exact", pattern: "耳机" },
    priority: 50,
    payload: { direction: "two_way", terms: ["耳机", "耳塞"] },
  });
  await addRule(runtime, TENANT_ID, ruleset.id, {
    type: "boost",
    match: { mode: "contains", pattern: "耳机" },
    priority: 10,
    expires_at: "2026-12-15T00:00:00.000Z",
    payload: { scope: "items", values: ["sku_1"], mode: "multiply", weight: 2 },
  });
  await addRule(runtime, TENANT_ID, ruleset.id, {
    type: "boost",
    match: { mode: "contains", pattern: "耳机" },
    priority: 5,
    enabled: false,
    payload: { scope: "items", values: ["sku_2"], mode: "multiply", weight: 2 },
  });
  return { runtime, ruleset };
}

describe("rule lifecycle governance and conditional evaluation", () => {
  it("persists group_name/conditions and supports conditional executeRuleset matching", async () => {
    const db = await setupRulesDb();
    const { runtime, ruleset } = await createGovernanceRuleset(db);
    const rules = await listRules(runtime, TENANT_ID, ruleset.id);
    const conditional = rules.find((rule) => rule.group_name === "device-mobile")!;
    expect(conditional.conditions).toEqual({
      device: ["mobile"],
      category_l1: ["3C"],
    });

    const compiled = {
      schema_version: "2.0" as const,
      ruleset_id: "rs_cond",
      ruleset_slug: "cond",
      ruleset_version: "rp-cond-v1",
      status: "active",
      compiled_at: NOW.toISOString(),
      rules: [
        {
          rule_id: conditional.id,
          type: "rewrite" as const,
          match: { mode: "contains" as const, pattern: "蓝牙" },
          priority: 200,
          starts_at: null,
          expires_at: null,
          payload: { target_query: "蓝牙耳机" },
          conditions: { device: ["mobile"], category_l1: ["3C"] },
        },
      ],
    };
    const blocklist = {
      schema_version: "2.0" as const,
      blocklist_version: "gb-v1",
      compiled_at: NOW.toISOString(),
      blocked_queries: [],
      blocked_items: [],
      blocked_categories: [],
      blocked_shops: [],
    };
    const adapter = {
      async search(request: { query: string; top_k: number }) {
        return {
          total: request.query === "蓝牙耳机" ? 1 : 0,
          took_ms: 1,
          items:
            request.query === "蓝牙耳机"
              ? [
                  {
                    item_id: "sku_1",
                    title: "蓝牙耳机",
                    score: 1,
                    rank: 1,
                    category: "3C",
                    brand: "",
                    shop_id: "",
                    price: 1,
                    image_url: "",
                    attributes: {},
                    raw: {},
                  },
                ]
              : [],
        };
      },
    };
    const matched = await executeRuleset({
      request: {
        query: "蓝牙",
        top_k: 5,
        user_context: { device: "mobile" },
        filters: { category_l1: ["3C"] },
      },
      ruleset: compiled,
      blocklist,
      adapter,
      now: NOW,
    });
    expect(matched.effective_query).toBe("蓝牙耳机");
    expect(matched.items).toHaveLength(1);

    const unmatched = await executeRuleset({
      request: {
        query: "蓝牙",
        top_k: 5,
        user_context: { device: "desktop" },
        filters: { category_l1: ["3C"] },
      },
      ruleset: compiled,
      blocklist,
      adapter,
      now: NOW,
    });
    expect(unmatched.effective_query).toBe("蓝牙");
    expect(unmatched.items).toHaveLength(0);
  });

  it("diagnoses expired, shadowed and disabled rules", async () => {
    const db = await setupRulesDb();
    const { runtime, ruleset } = await createGovernanceRuleset(db);
    const diagnostics = await diagnoseRuleset(runtime, TENANT_ID, ruleset.id);
    expect(diagnostics.expired_rules).toHaveLength(1);
    expect(diagnostics.shadowed_rules).toHaveLength(1);
    expect(diagnostics.shadowed_rules[0]!.shadowed_by).toBeTruthy();
    expect(diagnostics.disabled_rules).toHaveLength(1);
    expect(diagnostics.summary).toMatchObject({
      total_rules: 5,
      expired_count: 1,
      shadowed_count: 1,
      disabled_count: 1,
      healthy: false,
    });
  });

  it("estimates blocklist impact from eval queries and case items via HTTP", async () => {
    const db = await setupRulesDb();
    const { runtime } = await createGovernanceRuleset(db);
    const at = "2026-12-16T00:00:00.000Z";
    await db.run(
      `CREATE TABLE eval_queries (
        id text PRIMARY KEY, tenant_id text, project_id text, text text,
        query_hash text, category text, daily_pv integer, created_at text
      )`,
    );
    await db.run(
      `CREATE TABLE case_items (
        id text PRIMARY KEY, tenant_id text, project_id text, query text, affected_pv integer
      )`,
    );
    await db.run(
      `INSERT INTO eval_queries (id, tenant_id, project_id, text, query_hash, category, daily_pv, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?, ?), (?, ?, ?, ?, ?, NULL, ?, ?), (?, ?, ?, ?, ?, NULL, ?, ?)`,
      [
        "q1", TENANT_ID, PROJECT_ID, "蓝牙耳机", "h1", 120, at,
        "q2", TENANT_ID, PROJECT_ID, "降噪蓝牙耳机", "h2", 80, at,
        "q3", TENANT_ID, PROJECT_ID, "手机壳", "h3", 500, at,
      ],
    );
    await db.run(
      `INSERT INTO case_items (id, tenant_id, project_id, query, affected_pv)
       VALUES (?, ?, ?, ?, ?)`,
      ["c1", TENANT_ID, PROJECT_ID, "蓝牙耳机", 30],
    );

    const impact = await estimateBlocklistImpact(runtime, TENANT_ID, {
      project_id: PROJECT_ID,
      dimension: "blocked_query",
      value: "蓝牙耳机",
      match_mode: "contains",
    });
    expect(impact.matched_queries).toBe(2);
    expect(impact.estimated_daily_pv).toBe(200);
    expect(impact.sample_queries).toEqual(
      expect.arrayContaining(["蓝牙耳机", "降噪蓝牙耳机"]),
    );

    const app = createRulesRoutes({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      now: () => NOW,
    });
    const headers = {
      authorization: `Bearer ${sessionToken()}`,
      "content-type": "application/json",
    };
    const res = await app.request("/blocklist/impact", {
      method: "POST",
      headers,
      body: JSON.stringify({
        project_id: PROJECT_ID,
        dimension: "blocked_query",
        value: "耳机",
        match_mode: "contains",
      }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      matched_queries: 2,
      estimated_daily_pv: 200,
      sample_queries: expect.arrayContaining(["蓝牙耳机", "降噪蓝牙耳机"]),
    });
  });
});
