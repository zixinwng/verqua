import { describe, expect, it } from "vitest";
import { createApi } from "../src/index.js";
import { seedTenant, TEST_ENCRYPTION_KEY, TEST_SESSION_SECRET } from "./helpers.js";

describe("Search AI Answer protocol, opt-in guard & delivery API", () => {
  async function setup(fetchImpl?: typeof fetch) {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      ...(fetchImpl ? { fetchImpl } : {}),
    });
    const seeded = await seedTenant(api.db);
    const headers = {
      authorization: `Bearer ${seeded.token}`,
      "content-type": "application/json",
    };
    const projRes = await api.app.request("/api/platform/projects", {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "AI Search Project",
        slug: "ai-search",
        is_default: true,
      }),
    });
    expect(projRes.status).toBe(201);
    const project = ((await projRes.json()) as { item: { id: string } }).item;
    return { api, headers, project, seeded };
  }

  it("blocks mutations when search_ai_answer is disabled by default and returns disabled delivery", async () => {
    const { api, headers, project } = await setup();
    try {
      const statusRes = await api.app.request(`/api/ai-answer/projects/${project.id}/status`, {
        headers,
      });
      expect(statusRes.status).toBe(200);
      expect(await statusRes.json()).toMatchObject({ enabled: false });

      const blocked = await api.app.request(`/api/ai-answer/projects/${project.id}/sources`, {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "SERP", slug: "serp", source_type: "serp_top_k" }),
      });
      expect(blocked.status).toBe(403);
      expect(await blocked.json()).toMatchObject({
        error: "ai_capability_disabled",
        capability: "search_ai_answer",
      });

      const delivRes = await api.app.request(
        `/v1/rules/delivery/ai-answer?project_id=${project.id}`,
        { headers },
      );
      expect(delivRes.status).toBe(200);
      expect(await delivRes.json()).toEqual({ config: { enabled: false } });
    } finally {
      await api.close();
    }
  });

  it("manages knowledge sources, profiles, delivery ETag, preview and SSE stream once opted in", async () => {
    const { api, headers, project } = await setup();
    try {
      // Enable search_ai_answer
      const patchProj = await api.app.request(`/api/platform/projects/${project.id}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ ai_capabilities: { search_ai_answer: true } }),
      });
      expect(patchProj.status).toBe(200);

      // Add embedded KB source
      const srcRes = await api.app.request(`/api/ai-answer/projects/${project.id}/sources`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "FAQ KB",
          slug: "faq-kb",
          source_type: "external_http_retriever",
          config: {
            entries: [
              {
                id: "faq_1",
                title: "降噪耳机选购指南",
                snippet: "通勤场景推荐主动降噪深度高于 40dB 的头戴式耳机。",
                keywords: ["降噪", "耳机", "选购"],
              },
            ],
          },
        }),
      });
      expect(srcRes.status).toBe(201);
      const source = ((await srcRes.json()) as { item: { id: string } }).item;

      // Test source
      const testRes = await api.app.request(
        `/api/ai-answer/projects/${project.id}/sources/${source.id}/test`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ query: "降噪耳机怎么选" }),
        },
      );
      expect(testRes.status).toBe(200);
      expect(((await testRes.json()) as { sample_chunks: unknown[] }).sample_chunks.length).toBe(
        1,
      );

      // Create profile
      const profRes = await api.app.request(`/api/ai-answer/projects/${project.id}/profiles`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: "Main Answer",
          slug: "main-answer",
          mode: "builtin_rag",
        }),
      });
      expect(profRes.status).toBe(201);

      // Delivery ETag + 304
      const deliv1 = await api.app.request(
        `/v1/rules/delivery/ai-answer?project_id=${project.id}`,
        { headers },
      );
      expect(deliv1.status).toBe(200);
      const etag = deliv1.headers.get("etag");
      expect(etag).toBeTruthy();
      const delivBody = (await deliv1.json()) as { config: { enabled: boolean } };
      expect(delivBody.config.enabled).toBe(true);

      const deliv304 = await api.app.request(
        `/v1/rules/delivery/ai-answer?project_id=${project.id}`,
        { headers: { ...headers, "if-none-match": etag! } },
      );
      expect(deliv304.status).toBe(304);

      // Preview JSON
      const prevRes = await api.app.request(`/api/ai-answer/projects/${project.id}/preview`, {
        method: "POST",
        headers,
        body: JSON.stringify({ query: "降噪耳机怎么选" }),
      });
      expect(prevRes.status).toBe(200);
      const prevBody = (await prevRes.json()) as {
        eligible: boolean;
        abstained: boolean;
        answer_text: string;
        citations: Array<{ source_id: string }>;
      };
      expect(prevBody.eligible).toBe(true);
      expect(prevBody.abstained).toBe(false);
      expect(prevBody.citations[0]?.source_id).toBe("faq_1");

      // Stream SSE
      const streamRes = await api.app.request(`/api/ai-answer/projects/${project.id}/stream`, {
        method: "POST",
        headers,
        body: JSON.stringify({ query: "降噪耳机怎么选" }),
      });
      expect(streamRes.status).toBe(200);
      const sse = await streamRes.text();
      expect(sse).toContain("event: meta");
      expect(sse).toContain("event: done");
    } finally {
      await api.close();
    }
  });
});
