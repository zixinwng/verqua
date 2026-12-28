import { describe, expect, it } from "vitest";
import { createApi } from "../src/index.js";
import { seedDemoData } from "../src/seed.js";
import {
  DEMO_ADMIN_EMAIL,
  DEMO_PASSWORD,
  DEMO_PROJECT_ID,
} from "../src/seed/constants.js";
import { TEST_ENCRYPTION_KEY, TEST_SESSION_SECRET } from "./helpers.js";

const ANCHOR = "2026-12-24T12:00:00.000Z";

describe("demo seed experiment metric library", () => {
  it("seeds L1 metrics + custom Top3 CTR, binds demo experiment guardrails, and filters L2 by capability", async () => {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      now: () => new Date(ANCHOR),
    });
    try {
      await seedDemoData(api.db, { now: () => new Date(ANCHOR) });
      const loginRes = await api.app.request("/api/platform/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: DEMO_ADMIN_EMAIL, password: DEMO_PASSWORD }),
      });
      expect(loginRes.status).toBe(200);
      const login = (await loginRes.json()) as { token: string };
      const headers = {
        authorization: `Bearer ${login.token}`,
        "content-type": "application/json",
      };

      // Latest demo seed opts proj_demo_main into search_ai_answer, so L2 metrics are visible.
      const initialMetricsRes = await api.app.request(
        `/api/experiments/metrics?project_id=${DEMO_PROJECT_ID}`,
        { headers },
      );
      expect(initialMetricsRes.status).toBe(200);
      const initialMetrics = (await initialMetricsRes.json()) as {
        items: Array<{ metric_key: string }>;
      };
      expect(initialMetrics.items.map((item) => item.metric_key)).toEqual(
        expect.arrayContaining(["ctr", "top3_ctr", "session_resolution_rate"]),
      );

      const disableRes = await api.app.request(`/api/platform/projects/${DEMO_PROJECT_ID}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ ai_capabilities: { search_ai_answer: false } }),
      });
      expect(disableRes.status).toBe(200);

      const metricsRes = await api.app.request(
        `/api/experiments/metrics?project_id=${DEMO_PROJECT_ID}`,
        { headers },
      );
      expect(metricsRes.status).toBe(200);
      const metricsBody = (await metricsRes.json()) as {
        items: Array<{ metric_key: string; source_kind: string; capability_scope: string }>;
      };
      expect(metricsBody.items).toHaveLength(14);
      for (const key of [
        "profile_fallback_rate",
        "cold_start_ctr_drop",
        "cold_start_cvr_drop",
        "top20_exposure_concentration",
      ]) {
        expect(metricsBody.items.map((item) => item.metric_key)).toContain(key);
      }
      expect(metricsBody.items.map((item) => item.metric_key)).toContain("top3_ctr");
      expect(metricsBody.items.find((item) => item.metric_key === "top3_ctr")).toMatchObject({
        source_kind: "custom",
        capability_scope: "custom",
      });
      expect(metricsBody.items.map((item) => item.metric_key)).not.toContain(
        "session_resolution_rate",
      );

      const templatesRes = await api.app.request(
        `/api/experiments/metrics/templates?project_id=${DEMO_PROJECT_ID}`,
        { headers },
      );
      const templates = (await templatesRes.json()) as {
        items: Array<{ profile: string }>;
      };
      expect(templates.items.map((item) => item.profile)).toEqual(["pure_search"]);

      const aiExperiment = await api.db.get<{
        experiment_profile: string;
        primary_metric_id: string;
        secondary_metric_ids_json: string;
        guardrail_configs_json: string;
        guardrail_ctr_drop_max_rel: number | null;
      }>(
        `SELECT experiment_profile, primary_metric_id, secondary_metric_ids_json,
                guardrail_configs_json, guardrail_ctr_drop_max_rel
         FROM exp_experiments WHERE id = 'exp_demo_ai_answer_v2'`,
      );
      expect(aiExperiment).toMatchObject({
        experiment_profile: "ai_answer",
        primary_metric_id: "session_resolution_rate",
        guardrail_ctr_drop_max_rel: null,
      });
      const aiGuardrails = JSON.parse(aiExperiment!.guardrail_configs_json) as Array<{
        metric_key: string;
      }>;
      expect(aiGuardrails.map((rule) => rule.metric_key)).toEqual([
        "anti_siphoning_health",
        "ai_p95_ttft_ms",
        "ai_avg_cost_usd",
      ]);

      const searchExperiment = await api.db.get<{
        experiment_profile: string;
        primary_metric_id: string;
        secondary_metric_ids_json: string;
        guardrail_configs_json: string;
      }>(
        `SELECT experiment_profile, primary_metric_id, secondary_metric_ids_json, guardrail_configs_json
         FROM exp_experiments WHERE id = 'exp_demo_search_rank'`,
      );
      expect(searchExperiment).toMatchObject({
        experiment_profile: "pure_search",
        primary_metric_id: "ctr",
      });
      expect(JSON.parse(searchExperiment!.secondary_metric_ids_json)).toEqual([
        "conversion_rate",
        "first_click_mrr",
        "zero_result_rate",
      ]);
      const searchGuardrails = JSON.parse(searchExperiment!.guardrail_configs_json) as Array<{
        metric_key: string;
      }>;
      expect(searchGuardrails.map((rule) => rule.metric_key)).toEqual(
        expect.arrayContaining(["zero_result_rate", "p95_latency_ms", "ctr", "error_rate"]),
      );

      const enableRes = await api.app.request(`/api/platform/projects/${DEMO_PROJECT_ID}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ ai_capabilities: { search_ai_answer: true } }),
      });
      expect(enableRes.status).toBe(200);
      const aiMetricsRes = await api.app.request(
        `/api/experiments/metrics?project_id=${DEMO_PROJECT_ID}`,
        { headers },
      );
      const aiMetrics = (await aiMetricsRes.json()) as {
        items: Array<{ metric_key: string }>;
      };
      expect(aiMetrics.items.map((item) => item.metric_key)).toContain(
        "session_resolution_rate",
      );
      const aiTemplatesRes = await api.app.request(
        `/api/experiments/metrics/templates?project_id=${DEMO_PROJECT_ID}`,
        { headers },
      );
      const aiTemplates = (await aiTemplatesRes.json()) as {
        items: Array<{ profile: string; primary_metric_id: string; guardrail_configs: Array<{ metric_key: string }> }>;
      };
      const aiTemplate = aiTemplates.items.find((item) => item.profile === "ai_answer")!;
      expect(aiTemplate.primary_metric_id).toBe("session_resolution_rate");
      expect(aiTemplate.guardrail_configs.map((rule) => rule.metric_key)).not.toContain("ctr");
      expect(aiTemplate.guardrail_configs.map((rule) => rule.metric_key)).toEqual(
        expect.arrayContaining(["anti_siphoning_health", "ai_p95_ttft_ms", "ai_avg_cost_usd"]),
      );
    } finally {
      await api.close();
    }
  });
});
