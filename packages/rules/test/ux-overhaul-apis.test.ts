import { describe, expect, it } from "vitest";
import { createDemoAdapter } from "@verqua/adapters";
import { signSessionToken } from "@verqua/platform";
import { createRulesRoutes, RulesService } from "../src/index.js";
import {
  OWNER_ID,
  PROJECT_ID,
  sessionToken,
  setupRulesDb,
  TENANT_ID,
  TEST_SESSION_SECRET,
} from "./helpers.js";

async function createApp() {
  const db = await setupRulesDb();
  const at = "2026-12-15T00:00:00.000Z";
  await db.run(
    "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
    ["usr_editor", "editor@rules.test", "Editor", "unused", at],
  );
  await db.run(
    "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
    ["mem_editor", TENANT_ID, "usr_editor", "editor", at],
  );
  const service = new RulesService({
    db,
    adapter: createDemoAdapter({ mode: "in-process" }),
  });
  const app = createRulesRoutes({
    db,
    sessionSecret: TEST_SESSION_SECRET,
    service,
  });
  return {
    db,
    service,
    app,
    ownerToken: sessionToken(OWNER_ID, TENANT_ID),
    editorToken: signSessionToken(
      { userId: "usr_editor", tenantId: TENANT_ID, role: "editor" },
      TEST_SESSION_SECRET,
    ),
  };
}

describe("rules UX overhaul backend APIs", () => {
  it("supports PATCH /rulesets/:id/rules/:ruleId for editing fields and toggling enabled", async () => {
    const { db, app, ownerToken } = await createApp();
    try {
      const rsRes = await app.request("/rulesets", {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ project_id: PROJECT_ID, slug: "main", name: "Main" }),
      });
      const rs = (await rsRes.json()) as { id: string };

      const addRes = await app.request(`/rulesets/${rs.id}/rules`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          type: "synonym",
          match: { mode: "contains", pattern: "耳机" },
          priority: 100,
          payload: { direction: "two_way", terms: ["耳机", "耳麦"] },
        }),
      });
      expect(addRes.status).toBe(201);
      const created = (await addRes.json()) as { id: string; enabled: boolean; priority: number };
      expect(created.enabled).toBe(true);

      const toggleRes = await app.request(`/rulesets/${rs.id}/rules/${created.id}`, {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${ownerToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ enabled: false }),
      });
      expect(toggleRes.status).toBe(200);
      const toggled = (await toggleRes.json()) as { enabled: boolean; priority: number };
      expect(toggled.enabled).toBe(false);
      expect(toggled.priority).toBe(100);

      const editRes = await app.request(`/rulesets/${rs.id}/rules/${created.id}`, {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${ownerToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          priority: 250,
          group_name: "audio",
          payload: { direction: "one_way", terms: ["耳机", "蓝牙耳机"] },
        }),
      });
      expect(editRes.status).toBe(200);
      const edited = (await editRes.json()) as {
        priority: number;
        group_name: string;
        enabled: boolean;
        payload: { direction: string; terms: string[] };
      };
      expect(edited.priority).toBe(250);
      expect(edited.group_name).toBe("audio");
      expect(edited.enabled).toBe(false);
      expect(edited.payload).toEqual({ direction: "one_way", terms: ["耳机", "蓝牙耳机"] });

      const missingRes = await app.request(`/rulesets/${rs.id}/rules/rul_missing`, {
        method: "PATCH",
        headers: {
          authorization: `Bearer ${ownerToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ enabled: false }),
      });
      expect(missingRes.status).toBe(404);
    } finally {
      await db.close();
    }
  });

  it("lists blocklist entries with reasons and removes entries respecting org admin RBAC", async () => {
    const { db, app, ownerToken, editorToken } = await createApp();
    try {
      await app.request("/blocklist/entries", {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          project_id: null,
          entries: [{ dimension: "blocked_query", value: "违禁词", match_mode: "exact", reason: "合规要求" }],
        }),
      });
      await app.request("/blocklist/entries", {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          project_id: PROJECT_ID,
          entries: [
            { dimension: "blocked_item", value: "sku_bad_1", match_mode: "exact", reason: "假冒伪劣" },
            { dimension: "blocked_item", value: "sku_bad_2", match_mode: "exact", reason: "下架商品" },
          ],
        }),
      });

      const listRes = await app.request(`/blocklist/entries?project_id=${PROJECT_ID}`, {
        headers: { authorization: `Bearer ${ownerToken}` },
      });
      expect(listRes.status).toBe(200);
      const listed = (await listRes.json()) as {
        blocklist_version: string;
        entries: Array<{ id: string; scope: string; value: string; reason: string }>;
      };
      expect(listed.blocklist_version).toBe("gb-org1-p1");
      expect(listed.entries.length).toBe(3);
      const orgEntry = listed.entries.find((e) => e.value === "违禁词")!;
      const item1 = listed.entries.find((e) => e.value === "sku_bad_1")!;
      const item2 = listed.entries.find((e) => e.value === "sku_bad_2")!;
      expect(orgEntry.scope).toBe("org");
      expect(orgEntry.reason).toBe("合规要求");
      expect(item1.reason).toBe("假冒伪劣");

      // Editor cannot delete org-level entry
      const forbiddenRes = await app.request(`/blocklist/entries/${orgEntry.id}?scope=org`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${editorToken}` },
      });
      expect(forbiddenRes.status).toBe(403);

      // Remove one project entry -> remaining stays
      const del1Res = await app.request(`/blocklist/entries/${item1.id}?project_id=${PROJECT_ID}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${ownerToken}` },
      });
      expect(del1Res.status).toBe(200);
      const del1 = (await del1Res.json()) as {
        deleted: boolean;
        envelope: { blocked_items: string[] };
      };
      expect(del1.deleted).toBe(true);
      expect(del1.envelope.blocked_items).toEqual(["sku_bad_2"]);

      // Re-fetch project entries to get new entry id for sku_bad_2 and delete the last one
      const listAfterRes = await app.request(`/blocklist/entries?project_id=${PROJECT_ID}`, {
        headers: { authorization: `Bearer ${ownerToken}` },
      });
      const listAfter = (await listAfterRes.json()) as {
        entries: Array<{ id: string; value: string; scope: string }>;
      };
      const item2Latest = listAfter.entries.find((e) => e.value === "sku_bad_2")!;
      expect(item2Latest.id).not.toBe(item2.id);

      const del2Res = await app.request(`/blocklist/entries/${item2Latest.id}?project_id=${PROJECT_ID}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${ownerToken}` },
      });
      expect(del2Res.status).toBe(200);
      const del2 = (await del2Res.json()) as {
        envelope: { blocked_items: string[]; blocked_queries: Array<{ pattern: string }> };
      };
      expect(del2.envelope.blocked_items).toEqual([]);
      expect(del2.envelope.blocked_queries.map((q) => q.pattern)).toEqual(["违禁词"]);
    } finally {
      await db.close();
    }
  });

  it("includes baseline before_items in POST /sandbox/preview", async () => {
    const { db, app, ownerToken } = await createApp();
    try {
      const res = await app.request("/sandbox/preview", {
        method: "POST",
        headers: {
          authorization: `Bearer ${ownerToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          project_id: PROJECT_ID,
          query: "耳机",
          top_k: 5,
          rules: [
            {
              type: "rewrite",
              match: { mode: "exact", pattern: "耳机" },
              priority: 100,
              payload: { target_query: "降噪耳机" },
            },
          ],
        }),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        before_items: Array<{ item_id: string; rank: number }>;
        result: { effective_query: string; items: Array<{ item_id: string; rank: number }> };
      };
      expect(Array.isArray(body.before_items)).toBe(true);
      expect(body.before_items.length).toBeGreaterThan(0);
      expect(body.before_items[0]?.rank).toBe(1);
      expect(body.result.effective_query).toBe("降噪耳机");
    } finally {
      await db.close();
    }
  });
});
