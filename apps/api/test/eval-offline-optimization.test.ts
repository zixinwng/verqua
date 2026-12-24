import { describe, expect, it } from "vitest";
import { createApi } from "../src/index.js";
import { seedDemoData } from "../src/seed.js";
import { TEST_ENCRYPTION_KEY, TEST_SESSION_SECRET } from "./helpers.js";

async function login(
  app: Awaited<ReturnType<typeof createApi>>["app"],
  email: string,
  password: string,
) {
  const res = await app.request("/api/platform/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password, tenant_slug: "demo" }),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { token: string };
  return { authorization: `Bearer ${body.token}`, "content-type": "application/json" };
}

function createFakeSearchFetch(): typeof fetch {
  return async (input) => {
    const url = String(input);
    if (url.includes("/search")) {
      return new Response(
        JSON.stringify({
          total: 2,
          took_ms: 5,
          items: [
            {
              item_id: "sku_live_001",
              title: "主动降噪无线耳机 Live",
              category: "数码/耳机",
              price: 299,
              score: 9.8,
            },
            {
              item_id: "sku_live_002",
              title: "轻便蓝牙耳机 Standard",
              category: "数码/耳机",
              price: 159,
              score: 7.4,
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ items: [], total: 0 }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
}

describe("Offline eval optimization API integration", () => {
  it("supports query library, sampling, standard bank, exam gate, workbenches, and arbitration", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      fetchImpl: createFakeSearchFetch(),
      llmClient: {
        provider: "openai_compatible",
        model: "mock-judge-v1",
        async generateStructured<T>(req: { system: string; user: string; parse?: (v: unknown) => T }) {
          const text = `${req.system}\n${req.user}`;
          let grade = 3;
          if (text.includes("清洁软胶刷")) grade = 0;
          else if (text.includes("帐篷支架配件")) grade = 1;
          else if (text.includes("防晒皮肤衣")) grade = 2;
          else if (text.includes("旗舰无线主动降噪头戴耳机") || text.includes("意式浓缩咖啡机")) grade = 3;
          const payload = { grade, reason: "测试评分", confidence: 0.92, symptom_tags: [] };
          const data = (req.parse ? req.parse(payload) : payload) as T;
          return {
            data,
            raw: JSON.stringify(payload),
            provider: "openai_compatible" as const,
            model: "mock-judge-v1",
            latencyMs: 1,
          };
        },
      },
    });
    try {
      await seedDemoData(api.db, { now: () => new Date("2026-12-20T08:00:00.000Z") });
      const adminHeaders = await login(api.app, "admin@verqua.dev", "verqua123");
      const reviewerHeaders = await login(api.app, "reviewer@verqua.dev", "verqua123");

      // 1. Query library list + import + delete
      const listRes = await api.app.request("/api/eval/projects/proj_demo_main/queries", {
        headers: adminHeaders,
      });
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as { items: unknown[]; total: number };
      expect(listBody.total).toBe(24);

      const importRes = await api.app.request("/api/eval/projects/proj_demo_main/queries/import", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          queries: [
            { text: "折叠电动滑板车", category: "出行/滑板车", query_type: "tail", daily_pv: 180 },
            { text: "蓝牙音箱", category: "数码/音频", query_type: "head", daily_pv: 4100 }, // dup
          ],
        }),
      });
      expect(importRes.status).toBe(201);
      const importBody = (await importRes.json()) as { imported: number; duplicates: number };
      expect(importBody.imported).toBe(1);
      expect(importBody.duplicates).toBe(1);

      // 2. Stratified sampling preview & create
      const previewRes = await api.app.request(
        "/api/eval/projects/proj_demo_main/query-sets/preview",
        {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({
            spec: {
              method: "stratified",
              seed: 42,
              strata: { mode: "auto_quantile", quota: { head: 2, mid: 2, tail: 2 } },
            },
          }),
        },
      );
      expect(previewRes.status).toBe(200);
      const previewBody = (await previewRes.json()) as { estimated_size: number; preview_items: unknown[] };
      expect(previewBody.estimated_size).toBe(6);
      expect(previewBody.preview_items.length).toBeGreaterThan(0);

      const sampleRes = await api.app.request(
        "/api/eval/projects/proj_demo_main/query-sets/sample",
        {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({
            name: "分层抽样验证集",
            spec: {
              method: "stratified",
              seed: 42,
              strata: { mode: "auto_quantile", quota: { head: 2, mid: 2, tail: 2 } },
            },
          }),
        },
      );
      expect(sampleRes.status).toBe(201);
      const sampleBody = (await sampleRes.json()) as {
        item: { id: string; method: string };
        items: unknown[];
      };
      expect(sampleBody.item.method).toBe("stratified");
      expect(sampleBody.items).toHaveLength(6);

      // 3. Scheme A standard bank vs reuse scope
      const stdRes = await api.app.request(
        "/api/eval/projects/proj_demo_main/gold-labels?scope=standard",
        { headers: adminHeaders },
      );
      expect(stdRes.status).toBe(200);
      const stdBody = (await stdRes.json()) as { items: Array<{ is_standard: boolean; rationale: string }> };
      expect(stdBody.items).toHaveLength(10);
      expect(stdBody.items.every((row) => row.is_standard)).toBe(true);

      const reuseRes = await api.app.request(
        "/api/eval/projects/proj_demo_main/gold-labels?scope=reuse",
        { headers: adminHeaders },
      );
      expect(reuseRes.status).toBe(200);
      const reuseBody = (await reuseRes.json()) as { items: Array<{ is_standard: boolean }> };
      expect(reuseBody.items).toHaveLength(40);
      expect(reuseBody.items.every((row) => !row.is_standard)).toBe(true);

      // 4. Reviewer is unqualified → tasks/next returns required → starts & answers exam
      const blockedRes = await api.app.request("/api/eval/projects/proj_demo_main/tasks/next", {
        headers: reviewerHeaders,
      });
      expect(blockedRes.status).toBe(200);
      const blockedBody = (await blockedRes.json()) as {
        task: unknown;
        qualification: string;
        pending_count: number;
      };
      expect(blockedBody.task).toBeNull();
      expect(blockedBody.qualification).toBe("required");
      expect(blockedBody.pending_count).toBeGreaterThan(0);

      const startExamRes = await api.app.request("/api/eval/projects/proj_demo_main/exam/start", {
        method: "POST",
        headers: reviewerHeaders,
        body: JSON.stringify({}),
      });
      expect(startExamRes.status).toBe(201);

      const nextExamRes = await api.app.request("/api/eval/projects/proj_demo_main/exam/next", {
        headers: reviewerHeaders,
      });
      expect(nextExamRes.status).toBe(200);
      const nextExamBody = (await nextExamRes.json()) as {
        question: { assignment_id: string } | null;
        progress: { total: number; answered: number } | null;
      };
      expect(nextExamBody.question?.assignment_id).toBeTruthy();

      const submitExamRes = await api.app.request(
        `/api/eval/exam/${nextExamBody.question!.assignment_id}/submit`,
        {
          method: "POST",
          headers: reviewerHeaders,
          body: JSON.stringify({ grade: 3, reason: "测试答题" }),
        },
      );
      expect(submitExamRes.status).toBe(200);

      // 5. Qualified admin gets a live rating task and submits it
      const taskRes = await api.app.request("/api/eval/projects/proj_demo_main/tasks/next", {
        headers: adminHeaders,
      });
      expect(taskRes.status).toBe(200);
      const taskBody = (await taskRes.json()) as {
        qualification: string;
        task: { assignment_id: string } | null;
      };
      expect(taskBody.qualification).toBe("qualified");
      expect(taskBody.task?.assignment_id).toBeTruthy();

      const submitTaskRes = await api.app.request(`/api/eval/tasks/${taskBody.task!.assignment_id}/submit`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ grade: 2, reason: "相关但描述一般", symptom_tags: [] }),
      });
      expect(submitTaskRes.status).toBe(200);

      // 6. Arbitration workbench serves seeded disagreement & accepts symptom_tags
      const arbRes = await api.app.request("/api/eval/projects/proj_demo_main/arbitration/next", {
        headers: adminHeaders,
      });
      expect(arbRes.status).toBe(200);
      const arbBody = (await arbRes.json()) as {
        case: { round_id: string; item_row_id: string; disagreement_type: string } | null;
        pending_count: number;
      };
      expect(arbBody.case).toBeTruthy();
      expect(arbBody.case!.round_id).toBe("evr_demo_active");

      const arbitrateRes = await api.app.request(`/api/eval/rounds/${arbBody.case!.round_id}/arbitrate`, {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          item_row_id: arbBody.case!.item_row_id,
          grade: 1,
          reason: "参数缺失明显，定为弱相关",
          symptom_tags: ["intent_mismatch"],
        }),
      });
      expect(arbitrateRes.status).toBe(201);

      // 6.5 Run LLM calibration against standard bank (proves real titles are sent to LLM)
      const calRes = await api.app.request("/api/eval/projects/proj_demo_main/calibrations", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ scope: "standard", kappa_threshold: 0.6 }),
      });
      expect(calRes.status).toBe(201);
      const calBody = (await calRes.json()) as {
        passed: boolean;
        kappa: number;
        items?: Array<{ expected_grade: number; predicted_grade: number; item_title?: string }>;
      };
      expect(calBody.passed).toBe(true);
      expect(calBody.kappa).toBeGreaterThanOrEqual(0.99);
      expect(calBody.items).toHaveLength(10);

      // 7. Regression gate auto-replays query_set_id via demo connector + ruleset release
      const gateRes = await api.app.request("/api/eval/projects/proj_demo_main/gates", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          idempotency_key: "auto-replay-gate-1",
          mode: "fast_llm",
          query_set_id: "qs_demo_main",
          env: "primary",
          top_k: 5,
          source_ref: {
            system: "rulepilot",
            ruleset_id: "rs_demo_main",
            ruleset_version: "rp-main-search-main-v1",
          },
        }),
      });
      expect([200, 201, 202]).toContain(gateRes.status);
      const gateBody = (await gateRes.json()) as {
        gate_run_id: string;
        status: string;
        verdict: string | null;
        baseline_round_id: string | null;
        candidate_round_id: string | null;
      };
      expect(gateBody.gate_run_id).toBeTruthy();
      expect(gateBody.baseline_round_id).toBeTruthy();
      expect(gateBody.candidate_round_id).toBeTruthy();
      expect(gateBody.status).toBe("completed");
      expect(gateBody.verdict).toBe("pass");
    } finally {
      await api.close();
    }
  });
});
