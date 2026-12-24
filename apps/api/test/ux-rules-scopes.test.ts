import { describe, expect, it } from "vitest";
import { createApi } from "../src/index.js";
import {
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
  seedTenant,
} from "./helpers.js";

type App = Awaited<ReturnType<typeof createApi>>["app"];

async function request(
  app: App,
  path: string,
  init: RequestInit = {},
): Promise<{ status: number; body: any }> {
  const response = await app.request(path, init);
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // keep raw text
  }
  return { status: response.status, body };
}

async function setup() {
  const api = await createApi({
    sqlite: ":memory:",
    sessionSecret: TEST_SESSION_SECRET,
    encryptionKey: TEST_ENCRYPTION_KEY,
  });
  const seeded = await seedTenant(api.db);
  const headers = {
    authorization: `Bearer ${seeded.token}`,
    "content-type": "application/json",
  };
  const connectorRes = await request(api.app, "/v1/platform/connectors", {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "Demo", type: "demo", is_default: true }),
  });
  expect(connectorRes.status).toBe(201);
  const projectRes = await request(api.app, "/v1/platform/projects", {
    method: "POST",
    headers,
    body: JSON.stringify({
      name: "Main Search",
      slug: "main-search",
      primary_connector_id: connectorRes.body.item.id,
      is_default: true,
    }),
  });
  expect(projectRes.status).toBe(201);
  return {
    api,
    headers,
    tenantId: seeded.tenantId,
    projectId: projectRes.body.item.id as string,
  };
}

describe("Rules UX scope APIs (UX-RU-02)", () => {
  it("exposes shop and hierarchical category scope options derived from the demo catalog", async () => {
    const { api, headers } = await setup();
    try {
      const scopes = await request(api.app, "/api/rules/scope-options", { headers });
      expect(scopes.status).toBe(200);
      const shop = scopes.body.shops.find((entry: any) => entry.id === "shop_official_delonghi");
      expect(shop).toMatchObject({ name: "德龙官方旗舰店" });
      const accessories = scopes.body.categories.find((entry: any) => entry.name === "配件");
      expect(accessories.sub_categories).toEqual(
        expect.arrayContaining(["保护膜", "支架"]),
      );
      const appliances = scopes.body.categories.find((entry: any) => entry.name === "家电");
      expect(appliances.sub_categories).toContain("咖啡机");
    } finally {
      await api.close?.();
    }
  });

  it("creates and previews boost/bury rules for shops and parent/sub categories", async () => {
    const { api, headers, tenantId, projectId } = await setup();
    try {
      const ruleset = await api.services.rules.createRuleset(tenantId, {
        project_id: projectId,
        slug: "ux-scopes",
        name: "商家与层级类目规则",
      });
      const shopRule = await api.services.rules.addRule(tenantId, ruleset.id, {
        type: "boost",
        match: { mode: "contains", pattern: "咖啡机" },
        priority: 100,
        payload: {
          scope: "shops",
          values: ["shop_official_delonghi"],
          mode: "multiply",
          weight: 1.5,
        },
      });
      const hierarchyRule = await api.services.rules.addRule(tenantId, ruleset.id, {
        type: "bury",
        match: { mode: "contains", pattern: "手机膜" },
        priority: 100,
        payload: {
          scope: "categories",
          parent_category: "配件",
          sub_categories: ["保护膜"],
          mode: "multiply",
          weight: 0.5,
        },
      });

      const shopPreview = await request(api.app, "/api/rules/sandbox/preview", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: projectId,
          ruleset_id: ruleset.id,
          query: "咖啡机",
          top_k: 10,
        }),
      });
      if (shopPreview.status !== 200) throw new Error(JSON.stringify(shopPreview.body));
      expect(shopPreview.body.applied_rule_ids).toContain(shopRule.id);
      expect(shopPreview.body.applied_rules).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            rule_id: shopRule.id,
            payload: expect.objectContaining({
              shops: ["shop_official_delonghi"],
              mode: "multiply",
              multiplier: 1.5,
            }),
          }),
        ]),
      );
      const shopDiffItem = shopPreview.body.serp_diff.items.find(
        (item: any) => item.shop_id === "shop_official_delonghi",
      );
      expect(shopDiffItem).toBeTruthy();
      expect(shopDiffItem.after_score).toBeCloseTo(shopDiffItem.before_score * 1.5, 5);
      expect(shopDiffItem.matched_rules).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            rule_id: shopRule.id,
            payload: expect.objectContaining({ shops: ["shop_official_delonghi"] }),
          }),
        ]),
      );

      const hierarchyPreview = await request(api.app, "/api/rules/sandbox/preview", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: projectId,
          ruleset_id: ruleset.id,
          query: "手机膜",
          top_k: 10,
        }),
      });
      expect(hierarchyPreview.status).toBe(200);
      expect(hierarchyPreview.body.applied_rule_ids).toContain(hierarchyRule.id);
      const hierarchyApplied = hierarchyPreview.body.applied_rules.find(
        (rule: any) => rule.rule_id === hierarchyRule.id,
      );
      expect(hierarchyApplied.payload).toMatchObject({
        parent_category: "配件",
        sub_categories: ["保护膜"],
        mode: "multiply",
        multiplier: 0.5,
      });
      const matchingItems = hierarchyPreview.body.serp_diff.items.filter(
        (item: any) => item.category === "配件",
      );
      expect(matchingItems.length).toBeGreaterThan(0);
      for (const item of matchingItems) {
        expect(item.after_score).toBeCloseTo(item.before_score * 0.5, 5);
      }
      const untouched = hierarchyPreview.body.serp_diff.items.find(
        (item: any) => item.category !== "配件",
      );
      if (untouched) {
        expect(untouched.after_score).toBeCloseTo(untouched.before_score, 5);
      }
    } finally {
      await api.close?.();
    }
  });
});
