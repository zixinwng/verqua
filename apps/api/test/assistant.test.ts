import { describe, expect, it } from "vitest";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";
import { hashPassword, signSessionToken } from "@verqua/platform";
import { createApiApp } from "../src/app.js";
import { createApi } from "../src/index.js";
import {
  seedTenant,
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
} from "./helpers.js";
import { createVerquaAgentTools } from "../src/assistant/mcp-bridge.js";

function makeUsage() {
  return {
    inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 10, text: 10, reasoning: 0 },
  };
}

function makeTextStreamModel(text: string) {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: "stream-start", warnings: [] },
          { type: "text-start", id: "txt_1" },
          { type: "text-delta", id: "txt_1", delta: text },
          { type: "text-end", id: "txt_1" },
          {
            type: "finish",
            finishReason: { unified: "stop", raw: "stop" },
            usage: makeUsage(),
          },
        ],
      }),
    }),
  });
}

function makeToolThenTextModel() {
  let calls = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      calls += 1;
      if (calls === 1) {
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: "stream-start", warnings: [] },
              {
                type: "tool-call",
                toolCallId: "tc_overview_1",
                toolName: "get_overview_summary",
                input: JSON.stringify({ days: 7 }),
              },
              {
                type: "finish",
                finishReason: { unified: "tool-calls", raw: "tool_calls" },
                usage: makeUsage(),
              },
            ],
          }),
        };
      }
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: "stream-start", warnings: [] },
            { type: "text-start", id: "txt_2" },
            { type: "text-delta", id: "txt_2", delta: "Summary report ready." },
            { type: "text-end", id: "txt_2" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage: makeUsage(),
            },
          ],
        }),
      };
    },
  });
}

async function setupBase() {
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
  const projRes = await api.app.request("/api/platform/projects", {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "Main Search", slug: "main-search", is_default: true }),
  });
  expect(projRes.status).toBe(201);
  const project = ((await projRes.json()) as { item: { id: string } }).item;
  return { api, seeded, headers, project };
}

describe("assistant API and MCP bridge", () => {
  it("returns 503 llm_not_configured when no LLM provider is configured", async () => {
    const { api, headers, project } = await setupBase();
    try {
      const res = await api.app.request("/v1/platform/assistant/chat", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "Hello" }] }],
        }),
      });
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "llm_not_configured" });
    } finally {
      await api.close();
    }
  });

  it("returns 403 ai_capability_disabled when project master AI switch is off", async () => {
    const { api, headers, project } = await setupBase();
    try {
      await api.db.run("UPDATE projects SET ai_capabilities_json = ? WHERE id = ?", [
        JSON.stringify({ enabled: false }),
        project.id,
      ]);
      const res = await api.app.request("/v1/platform/assistant/chat", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "Status?" }] }],
        }),
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({
        error: "ai_capability_disabled",
        project_id: project.id,
        capability: "assistant",
        master_disabled: true,
      });
    } finally {
      await api.close();
    }
  });

  it("never exposes restricted L2 tools and enforces RBAC passthrough via MCP bridge", async () => {
    const { api, seeded, project } = await setupBase();
    try {
      const pw = await hashPassword("pw123");
      const at = "2026-12-25T00:00:00.000Z";
      await api.db.run(
        "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
        ["usr_viewer_1", "viewer1@example.com", "Viewer", pw, at],
      );
      await api.db.run(
        "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
        ["mem_viewer_1", seeded.tenantId, "usr_viewer_1", "viewer", at],
      );
      const viewerToken = signSessionToken(
        { userId: "usr_viewer_1", tenantId: seeded.tenantId, role: "viewer" },
        TEST_SESSION_SECRET,
      );

      const tools = createVerquaAgentTools({
        app: api.app,
        token: viewerToken,
        projectId: project.id,
      });
      expect("conclude_experiment" in tools).toBe(false);
      expect("get_overview_summary" in tools).toBe(true);
      expect("create_eval_round" in tools).toBe(true);
      expect((tools.create_eval_round as { needsApproval?: boolean }).needsApproval).toBe(true);

      // Viewer calling write tool create_experiment receives forbidden error payload
      const expRes = await (tools.create_experiment as { execute: Function }).execute(
        {
          layer_id: "lyr_missing",
          name: "Unauthorized Exp",
          variants: [{ variant_key: "control", is_control: true, weight: 100 }],
        },
        { toolCallId: "tc_1", messages: [] },
      );
      expect(expRes).toMatchObject({ ok: false, status: 403 });
    } finally {
      await api.close();
    }
  });

  it("streams multi-step read tool calls and persists conversation CRUD", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    const seeded = await seedTenant(api.db);
    const appWithModel = createApiApp({
      db: api.db,
      bus: api.bus,
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      services: api.services,
      registerEvents: false,
      assistantModel: makeToolThenTextModel(),
    });
    const headers = {
      authorization: `Bearer ${seeded.token}`,
      "content-type": "application/json",
    };
    const projRes = await appWithModel.request("/api/platform/projects", {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Main Search", slug: "main-search", is_default: true }),
    });
    const project = ((await projRes.json()) as { item: { id: string } }).item;

    try {
      const chatRes = await appWithModel.request("/v1/platform/assistant/chat", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          messages: [
            {
              id: "msg_user_1",
              role: "user",
              parts: [{ type: "text", text: "给我一份近 7 天搜索概览报告" }],
            },
          ],
        }),
      });
      expect(chatRes.status).toBe(200);
      const convId = chatRes.headers.get("x-verqua-conversation-id");
      expect(convId).toBeTruthy();
      const sseText = await chatRes.text();
      expect(sseText).toContain("Summary report ready.");
      expect(sseText).toContain("get_overview_summary");

      // List conversations
      const listRes = await appWithModel.request("/api/platform/assistant/conversations", {
        headers: { authorization: `Bearer ${seeded.token}` },
      });
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as { items: Array<{ id: string; title: string }> };
      expect(listBody.items).toHaveLength(1);
      expect(listBody.items[0]!.id).toBe(convId);
      expect(listBody.items[0]!.title).toContain("搜索概览报告");

      // Get conversation detail with persisted messages
      const detailRes = await appWithModel.request(
        `/api/platform/assistant/conversations/${convId}`,
        { headers: { authorization: `Bearer ${seeded.token}` } },
      );
      expect(detailRes.status).toBe(200);
      const detailBody = (await detailRes.json()) as {
        conversation: { id: string };
        messages: Array<{ role: string; parts: unknown[] }>;
      };
      expect(detailBody.conversation.id).toBe(convId);
      expect(detailBody.messages.some((m) => m.role === "user")).toBe(true);
      expect(detailBody.messages.some((m) => m.role === "assistant")).toBe(true);

      // Delete conversation
      const delRes = await appWithModel.request(
        `/api/platform/assistant/conversations/${convId}`,
        { method: "DELETE", headers: { authorization: `Bearer ${seeded.token}` } },
      );
      expect(delRes.status).toBe(200);
      const afterDel = await appWithModel.request(
        `/api/platform/assistant/conversations/${convId}`,
        { headers: { authorization: `Bearer ${seeded.token}` } },
      );
      expect(afterDel.status).toBe(404);
    } finally {
      await api.close();
    }
  });

  it("supports plain text streaming with injected assistantModel", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    const seeded = await seedTenant(api.db);
    const appWithModel = createApiApp({
      db: api.db,
      bus: api.bus,
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      services: api.services,
      registerEvents: false,
      assistantModel: makeTextStreamModel("Hello from Verqua!"),
    });
    try {
      const res = await appWithModel.request("/api/platform/assistant/chat", {
        method: "POST",
        headers: {
          authorization: `Bearer ${seeded.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "Hi" }] }],
        }),
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("Hello from Verqua!");
    } finally {
      await api.close();
    }
  });
});
