import { describe, expect, it } from "vitest";
import {
  completeRound,
  createProject,
  createRound,
  recordCalibrationRun,
  submitJudgment,
} from "@verqua/eval";
import { createExperiment, createLayer } from "@verqua/experiments";
import { createApi } from "../src/index.js";
import {
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
  makeFakeLlmClient,
  seedTenant,
} from "./helpers.js";

const GATE_QUERIES = [
  {
    query: "iphone16pro",
    role: "target" as const,
    baseline_items: [
      {
        rank: 1,
        product_id: "sku_case",
        title: "手机壳",
        category: "配件",
        image_url: null,
        price: "29",
        attrs: null,
      },
      {
        rank: 2,
        product_id: "sku_old",
        title: "旧手机",
        category: "手机",
        image_url: null,
        price: "6999",
        attrs: null,
      },
    ],
    candidate_items: [
      {
        rank: 1,
        product_id: "sku_new",
        title: "新手机",
        category: "手机",
        image_url: null,
        price: "7999",
        attrs: null,
      },
      {
        rank: 2,
        product_id: "sku_case",
        title: "手机壳",
        category: "配件",
        image_url: null,
        price: "29",
        attrs: null,
      },
    ],
  },
  {
    query: "蓝牙耳机",
    role: "guardrail" as const,
    baseline_items: [
      {
        rank: 1,
        product_id: "sku_ear",
        title: "耳机",
        category: "耳机",
        image_url: null,
        price: "199",
        attrs: null,
      },
    ],
    candidate_items: [
      {
        rank: 1,
        product_id: "sku_ear",
        title: "耳机",
        category: "耳机",
        image_url: null,
        price: "199",
        attrs: null,
      },
    ],
  },
];

describe("apps/api in-process closed loop", () => {
  it("runs eval → cases → rules → gate → experiment → release/cases closure", async () => {
    const llm = makeFakeLlmClient();
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
      llmClient: llm,
    });
    try {
      const seeded = await seedTenant(api.db, { withApprover: true });
      const tenantId = seeded.tenantId;
      const ownerId = seeded.ownerId!;
      const approverId = seeded.approverId!;

      // 1. eval.round.completed carries low-score queries into cases.
      const at = "2026-12-15T00:00:00.000Z";
      await api.db.run(
        `INSERT INTO projects
          (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
           field_mapping_json, status, is_default, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ["proj_closed_loop", tenantId, "closed-loop", "Closed Loop Project", null, null, null, "{}", "active", true, at, at],
      );
      const project = await createProject(api.db, {
        tenantId,
        projectId: "proj_closed_loop",
      });
      await recordCalibrationRun(api.db, {
        projectId: project.id,
        model: "fake-judge",
        kappa: 0.85,
        ece: 0.05,
        sampleCount: 20,
      });
      const round = await createRound(api.db, tenantId, project.id, {
        name: "Baseline round",
        queries: [
          {
            query: "iphone16pro",
            daily_pv: 1820,
            items: [
              { item_id: "sku_case", title: "手机壳", rank: 1 },
              { item_id: "sku_phone", title: "手机", rank: 2 },
            ],
          },
        ],
      });
      const roundId = round.round.id;
      const [queryDetail] = round.queries;
      const items = queryDetail!.items;
      await submitJudgment(api.db, {
        tenantId,
        roundId,
        itemRowId: items[0]!.id,
        grade: 0,
        reason: "首位返回手机壳配件",
        annotatorId: "rater_1",
      });
      await submitJudgment(api.db, {
        tenantId,
        roundId,
        itemRowId: items[1]!.id,
        grade: 1,
        reason: "相关度不足",
        annotatorId: "rater_1",
      });

      const completed = await completeRound(api.db, { bus: api.bus }, tenantId, roundId);
      expect(completed.event?.skipped).toBe(false);

      const cases = await api.services.cases.listCases(tenantId);
      expect(cases).toHaveLength(1);
      expect(cases[0]).toMatchObject({
        query: "iphone16pro",
        source: "queryjudge",
        source_round_id: roundId,
        affected_pv: 1820,
        status: "new",
      });
      const caseId = cases[0]!.id;
      const clusterId = cases[0]!.cluster_id!;
      expect(clusterId).toBeTruthy();

      // 2. Attribute + handoff → rules generates a draft suggestion.
      await api.services.cases.attributeCluster(tenantId, clusterId, {
        forceRule: true,
      });
      const handoff = await api.services.cases.handoffCluster(tenantId, clusterId, {
        type: "user",
        id: ownerId,
      });
      expect(handoff.published).toBe(true);

      const suggestions = await api.services.rules.listSuggestions(tenantId, {
        source_cluster_id: clusterId,
      });
      expect(suggestions).toHaveLength(1);
      const suggestion = suggestions[0]!;
      expect(suggestion.source_case_id).toBe(caseId);
      expect(suggestion.rules.length).toBeGreaterThan(0);

      // 3. Accept draft → release draft → request gate → eval gate completes.
      const accepted = await api.services.rules.acceptSuggestion(
        tenantId,
        suggestion.suggestion_id,
        { actor_id: ownerId },
      );
      const releaseDraft = await api.services.rules.createReleaseDraft(
        tenantId,
        accepted.ruleset_id,
      );
      const version = releaseDraft.ruleset_version;
      const requested = await api.services.rules.requestGate(
        tenantId,
        version,
        ownerId,
        {
          projectId: project.id,
          gateRequest: {
            idempotency_key: `${version}-gate-1`,
            mode: "fast_llm",
            source_ref: {
              system: "rulepilot",
              ruleset_id: accepted.ruleset_id,
              ruleset_version: version,
            },
            queries: GATE_QUERIES,
          },
        },
      );
      expect(requested.event_id).toBeTruthy();

      let release = await api.services.rules.getRelease(tenantId, version);
      expect(release.status).toBe("pending_approval");
      expect(release.gate_verdict).toBe("pass");

      const gateRuns = await api.db.all<{ id: string; status: string; verdict: string }>(
        "SELECT id, status, verdict FROM eval_gate_runs WHERE project_id = ?",
        [project.id],
      );
      expect(gateRuns).toHaveLength(1);
      expect(gateRuns[0]).toMatchObject({ status: "completed", verdict: "pass" });

      // 4. Approve → published_experiment; cases enter fixing and link version.
      const approved = await api.services.rules.approveRelease(
        tenantId,
        version,
        approverId,
      );
      expect(approved.release.status).toBe("published_experiment");

      let cluster = await api.services.cases.getCluster(tenantId, clusterId);
      expect(cluster.linked_ruleset_version).toBe(version);
      expect(cluster.status).toBe("fixing");

      // 5. Experiment rollout conclusion → rules activates release, cases verified.
      const layer = await createLayer(api.db, {
        tenantId,
        name: "search-layer",
      });
      const experiment = await createExperiment(api.db, {
        tenantId,
        layerId: layer.id,
        name: "Rollout candidate",
        status: "running",
        variants: [
          {
            variantKey: "control",
            name: "Control",
            weight: 50,
            isControl: true,
            payload: { ranking: "baseline" },
          },
          {
            variantKey: "treatment",
            name: "Treatment",
            weight: 50,
            isControl: false,
            rulesetVersion: version,
            payload: { ranking: "new-rules" },
          },
        ],
      });

      const conclusion = await (await import("@verqua/experiments")).confirmConclusion(
        api.db,
        { bus: api.bus },
        {
          tenantId,
          experimentId: experiment.id,
          decision: "rollout",
          variantKey: "treatment",
          reason: "线上指标提升",
          humanConfirmed: true,
          decidedBy: approverId,
        },
      );
      expect(conclusion.event_published).toBe(true);

      release = await api.services.rules.getRelease(tenantId, version);
      expect(release.status).toBe("active");

      cluster = await api.services.cases.getCluster(tenantId, clusterId);
      expect(cluster.status).toBe("verified");
      const updatedCase = await api.services.cases.getCase(tenantId, caseId);
      expect(updatedCase.status).toBe("verified");
      expect(updatedCase.linked_ruleset_version).toBe(version);
    } finally {
      await api.close();
    }
  });
});
