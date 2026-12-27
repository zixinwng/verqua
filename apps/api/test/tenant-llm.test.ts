import { describe, expect, it } from "vitest";
import { createApi } from "../src/index.js";
import {
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
  seedTenant,
} from "./helpers.js";

describe("tenant-configured default LLM provider", () => {
  it("powers overview availability, autopilot settings, workbench diagnosis and case clustering", async () => {
    let organizeCaseIds: string[] = [];
    const llmCalls: Array<{
      url: string;
      authorization: string | undefined;
      model: string | undefined;
    }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      if (!url.endsWith("/chat/completions")) {
        return new Response(`unexpected ${url}`, { status: 500 });
      }
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        model?: string;
        messages?: Array<{ role: string; content: string }>;
      };
      const headers = (init?.headers ?? {}) as Record<string, string>;
      llmCalls.push({
        url,
        authorization: headers.authorization,
        model: body.model,
      });
      const user = body.messages?.find((message) => message.role === "user")?.content ?? "";
      let content: unknown;
      if (user.includes('"before_items"')) {
        content = {
          summary: "LLM 判断：租户默认提供方已生效。",
          root_cause: "zero_result",
          root_cause_inclination: "recall",
          issues: ["zero_result"],
          evidence: ["租户默认 LLM 生效"],
          suggested_tags: ["llm_configured"],
          suggested_signal_type: "zero_result",
          suggested_severity: "high",
          suggested_rule: {
            type: "fallback",
            match: { mode: "contains", pattern: "完全不存在zzzz" },
            priority: 90,
            payload: {
              min_results: 3,
              strategy: "fallback_query",
              fallback_query: "完全不存在zzzz 推荐",
            },
            reason: "LLM 建议兜底",
          },
        };
      } else if (user.includes('"cases"')) {
        content = {
          clusters: [
            {
              title: "租户 LLM 语义归簇",
              summary: "由后台配置的默认 LLM 归并",
              case_ids: organizeCaseIds,
            },
          ],
        };
      } else {
        content = { ok: true };
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(content) } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      fetchImpl,
    });
    try {
      const seeded = await seedTenant(api.db);
      const headers = {
        authorization: `Bearer ${seeded.token}`,
        "content-type": "application/json",
      };
      const connectorRes = await api.app.request("/v1/platform/connectors", {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "Demo", type: "demo", is_default: true }),
      });
      expect(connectorRes.status).toBe(201);
      const connector = ((await connectorRes.json()) as { item: { id: string } }).item;
      const projectRes = await api.app.request("/v1/platform/projects", {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Main Search",
          slug: "main-search",
          primary_connector_id: connector.id,
          is_default: true,
        }),
      });
      expect(projectRes.status).toBe(201);
      const project = ((await projectRes.json()) as { item: { id: string } }).item;

      const before = await api.app.request(`/v1/overview?project_id=${project.id}`, {
        headers,
      });
      expect(before.status).toBe(200);
      expect(((await before.json()) as { llm_available: boolean }).llm_available).toBe(false);

      const providerRes = await api.app.request("/v1/platform/llm-providers", {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Tenant Default",
          kind: "openai_compatible",
          base_url: "https://tenant-llm.example/v1",
          model: "tenant-model",
          api_key: "sk-tenant-secret",
        }),
      });
      expect(providerRes.status).toBe(201);
      expect(
        ((await providerRes.json()) as { item: { is_default: boolean } }).item.is_default,
      ).toBe(true);

      const overview = await api.app.request(`/v1/overview?project_id=${project.id}`, {
        headers,
      });
      expect(overview.status).toBe(200);
      expect(((await overview.json()) as { llm_available: boolean }).llm_available).toBe(true);

      const settings = await api.app.request(
        `/v1/rules/autopilot/settings?project_id=${project.id}`,
        { headers },
      );
      expect(settings.status).toBe(200);
      expect(((await settings.json()) as { llm_available: boolean }).llm_available).toBe(true);

      const diagnose = await api.app.request("/v1/platform/workbench/ai-diagnose", {
        method: "POST",
        headers,
        body: JSON.stringify({ project_id: project.id, query: "完全不存在zzzz" }),
      });
      expect(diagnose.status).toBe(200);
      const diagnosis = (await diagnose.json()) as {
        source: string;
        fallback: boolean;
        llm_available: boolean;
        diagnosis: { summary: string };
      };
      expect(diagnosis).toMatchObject({
        source: "llm",
        fallback: false,
        llm_available: true,
      });
      expect(diagnosis.diagnosis.summary).toContain("租户默认提供方已生效");

      const ingest = await api.app.request("/v1/cases/ingest/badcases", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          batch_id: "batch_tenant_llm",
          items: [{ query: "降噪耳机" }, { query: "蓝牙耳机" }],
        }),
      });
      expect(ingest.status).toBe(200);
      const rows = await api.db.all<{ id: string }>(
        "SELECT id FROM case_items WHERE tenant_id = ? AND project_id = ? AND batch_id = ?",
        [seeded.tenantId, project.id, "batch_tenant_llm"],
      );
      organizeCaseIds = rows.map((row) => row.id);
      expect(organizeCaseIds).toHaveLength(2);
      const organize = await api.app.request("/v1/cases/organize", {
        method: "POST",
        headers,
        body: JSON.stringify({
          project_id: project.id,
          batch_id: "batch_tenant_llm",
        }),
      });
      expect(organize.status).toBe(200);
      const organized = (await organize.json()) as {
        source: string;
        fallback: boolean;
        clusters: Array<{ title: string }>;
      };
      expect(organized).toMatchObject({ source: "ai", fallback: false });
      expect(organized.clusters[0]?.title).toBe("租户 LLM 语义归簇");

      expect(llmCalls.length).toBeGreaterThanOrEqual(2);
      expect(llmCalls.every((call) => call.url === "https://tenant-llm.example/v1/chat/completions")).toBe(
        true,
      );
      expect(llmCalls.every((call) => call.authorization === "Bearer sk-tenant-secret")).toBe(true);
      expect(llmCalls.every((call) => call.model === "tenant-model")).toBe(true);
    } finally {
      await api.close();
    }
  });
});
