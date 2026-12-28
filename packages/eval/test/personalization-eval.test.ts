import { beforeEach, describe, expect, it } from "vitest";
import type { LlmClient, PlatformDatabase } from "@verqua/platform";
import {
  createEvalPersona,
  createRound,
  getRound,
  insertRoundItems,
  listRoundJudgments,
  submitJudgment,
} from "../src/index.js";
import { computePersonalizationMetrics } from "../src/personalization-metrics.js";
import { annotateItem } from "../src/llm.js";
import { evaluateGateVerdict } from "../src/gates/engine.js";
import { DEFAULT_GATE_THRESHOLDS } from "../src/gates/types.js";
import {
  TENANT_ID,
  createEvalTestDb,
  seedEvalPlatformProject,
  seedEvalTenant,
} from "./helpers.js";

const PROJECT_ID = "proj_pers_eval";

function baseProjectConfig(projectId: string, tenantId: string) {
  const at = "2026-12-20T00:00:00.000Z";
  return {
    id: projectId,
    tenant_id: tenantId,
    name: "Eval P",
    grading_levels: 4,
    fingerprint_fields: ["title", "category", "image_url", "price"],
    qc_ratio: 0.1,
    qc_config: {},
    symptom_tags_config: { enabled: false, require_below_grade: null, tags: [] },
    judge_config: {},
    created_at: at,
    updated_at: at,
  };
}

describe("Query × Persona eval and dual scoring", () => {
  let db: PlatformDatabase;

  beforeEach(async () => {
    db = await createEvalTestDb();
    await seedEvalTenant(db);
    await seedEvalPlatformProject(db, { projectId: PROJECT_ID });
  });

  it("insertRoundItems isolates persona rows while keeping identical fingerprint", async () => {
    const round = await createRound(db, TENANT_ID, PROJECT_ID, {
      name: "base",
      source_mode: "manual",
      queries: [
        {
          query: "跑鞋",
          items: [{ item_id: "sku_1", title: "Shoe 1", rank: 1, category: "shoes", price: 500 }],
        },
      ],
    });
    const normalItem = round.queries[0]!.items[0]!;
    expect(normalItem.persona_id).toBe("");

    const forPersona = await insertRoundItems(db, {
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      roundId: round.round.id,
      queryId: round.queries[0]!.id,
      project: { ...baseProjectConfig(PROJECT_ID, TENANT_ID), symptom_tags_config: baseProjectConfig(PROJECT_ID, TENANT_ID).symptom_tags_config } as never,
      items: [{ item_id: "sku_1", title: "Shoe 1", rank: 1, category: "shoes", price: 500, personalization_meta: { base_rank: 3 } }],
      personaId: "ep_persona_1",
    });
    expect(forPersona[0]?.persona_id).toBe("ep_persona_1");
    expect(forPersona[0]?.fingerprint).toBe(normalItem.fingerprint);
    expect(String(forPersona[0]?.attrs)).toContain("_personalization");

    // Duplicate same persona + item in same round must violate new unique index
    await expect(
      insertRoundItems(db, {
        tenantId: TENANT_ID,
        projectId: PROJECT_ID,
        roundId: round.round.id,
        queryId: round.queries[0]!.id,
        project: baseProjectConfig(PROJECT_ID, TENANT_ID) as never,
        items: [{ item_id: "sku_1", title: "Shoe 1", rank: 1, category: "shoes", price: 500 }],
        personaId: "ep_persona_1",
      }),
    ).rejects.toThrow();
  });

  it("createRound in persona mode builds Query × Persona pairs via injected executor and exposes metrics on detail", async () => {
    const p1 = await createEvalPersona(db, TENANT_ID, PROJECT_ID, {
      name: "Asics 跑者",
      cohort: "active",
      profile: { preferred_brands: [{ key: "Asics", weight: 1 }], preferred_categories: [] },
    });
    const p2 = await createEvalPersona(db, TENANT_ID, PROJECT_ID, {
      name: "Nike 跑者",
      cohort: "warm",
      profile: { preferred_brands: [{ key: "Nike", weight: 1 }], preferred_categories: [] },
    });

    const calls: Array<{ query: string; personaName: string }> = [];
    const detail = await createRound(
      db,
      TENANT_ID,
      PROJECT_ID,
      {
        name: "persona round",
        source_mode: "manual",
        eval_mode: "persona",
        persona_ids: [p1.id, p2.id],
        queries: ["跑鞋", "运动鞋"],
        top_k: 5,
      },
      {
        personaSerpExecutor: async (input) => {
          calls.push({ query: input.query, personaName: input.persona.name });
          const brand = input.persona.profile.preferred_brands[0]?.key ?? "Other";
          return {
            items: [
              {
                item_id: `${brand}_1`,
                title: `${brand} 1`,
                rank: 1,
                brand: brand,
                personalization_meta: { base_rank: 2, reasons: [`brand_affinity:${brand}`] },
              } as never,
              {
                item_id: `other_${input.persona.id}_${input.query}`,
                title: "Other shoe",
                rank: 2,
                personalization_meta: { base_rank: 1 },
              } as never,
            ],
          };
        },
      },
    );

    expect(calls.length).toBe(4);
    expect(detail.eval_mode).toBe("persona");
    expect(detail.personas?.length).toBe(2);
    const totalItems = detail.queries.reduce((sum, q) => sum + q.items.length, 0);
    expect(totalItems).toBe(8);
    expect(detail.round.config).toContain('"eval_mode":"persona"');

    // Same SKU shared by both personas is persisted as two distinct rows
    const rows = await db.all<{ id: string; persona_id: string }>(
      "SELECT id, persona_id FROM eval_items WHERE round_id = ?",
      [detail.round.id],
    );
    expect(rows.length).toBe(8);

    const fetched = await getRound(db, TENANT_ID, detail.round.id);
    expect(fetched?.eval_mode).toBe("persona");
    expect(fetched?.personas?.length).toBe(2);
    expect(fetched?.personalization_metrics).toBeDefined();

    // Cross-project persona is rejected
    await seedEvalTenant(db, { tenantId: "ten_other_pe", ownerId: "u_other_pe" });
    await seedEvalPlatformProject(db, { tenantId: "ten_other_pe", projectId: "proj_other_pe" });
    const alien = await createEvalPersona(db, "ten_other_pe", "proj_other_pe", { name: "Alien" });
    await expect(
      createRound(
        db,
        TENANT_ID,
        PROJECT_ID,
        { name: "bad", source_mode: "manual", eval_mode: "persona", persona_ids: [alien.id], queries: ["q"] },
        { personaSerpExecutor: async () => ({ items: [] }) },
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("submitJudgment and listRoundJudgments persist personalization_fit and reject invalid values", async () => {
    const round = await createRound(db, TENANT_ID, PROJECT_ID, {
      name: "r",
      source_mode: "manual",
      queries: [{ query: "q", items: [{ item_id: "i1", title: "I1", rank: 1 }] }],
    });
    const item = round.queries[0]!.items[0]!;
    const j = await submitJudgment(db, {
      tenantId: TENANT_ID,
      roundId: round.round.id,
      itemRowId: item.id,
      grade: 3,
      personalizationFit: 2,
      source: "human",
    });
    expect(j.personalization_fit).toBe(2);
    const listed = await listRoundJudgments(db, TENANT_ID, round.round.id);
    expect(listed.find((x) => x.id === j.id)?.personalization_fit).toBe(2);

    await expect(
      submitJudgment(db, {
        tenantId: TENANT_ID,
        roundId: round.round.id,
        itemRowId: item.id,
        grade: 3,
        personalizationFit: 5,
        source: "human",
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("annotateItem adds persona card and fit instruction only when persona present", async () => {
    const captured: Array<{ system: string; user: string }> = [];
    const client = {
      provider: "openai_compatible",
      model: "m",
      async generateStructured(input: { system: string; user: string }) {
        captured.push({ system: input.system, user: input.user });
        return { data: { grade: 2, personalization_fit: 2, reason: "fits", confidence: 0.9, symptom_tags: [] } };
      },
    } as unknown as LlmClient;

    const res = await annotateItem(client, {
      query: "跑鞋",
      item: { title: "Asics Shoe" },
      levels: 4,
      persona: {
        name: "跑者A",
        cohort: "active",
        profile: { source: "request_inline", preferred_brands: [{ key: "Asics", weight: 1 }], preferred_categories: [], tags: [] },
      },
    });
    expect(res.personalization_fit).toBe(2);
    expect(captured[0]?.system).toContain("personalization_fit");
    expect(JSON.parse(captured[0]!.user).persona?.name).toBe("跑者A");

    const normalRes = await annotateItem(client, { query: "跑鞋", item: { title: "Shoe" }, levels: 4 });
    expect("personalization_fit" in (normalRes as Record<string, unknown>)).toBe(false);
    expect(captured[1]?.system).not.toContain("personalization_fit between 0 and 2");
  });

  it("computePersonalizationMetrics returns exact metrics and null for insufficient inputs", () => {
    const personas = [
      { id: "pa", cohort: "active" },
      { id: "pb", cohort: "cold_start" },
    ] as never[];
    const items = [
      // pa: two relevant items in top 5 (ranks 1,2)
      { id: "i1", query_id: "q1", item_id: "x1", persona_id: "pa", rank: 1, attrs: JSON.stringify({ _personalization: { base_rank: 2 } }) },
      { id: "i2", query_id: "q1", item_id: "x2", persona_id: "pa", rank: 2, attrs: JSON.stringify({ _personalization: { base_rank: 1 } }) },
      // pb: disjoint item ids so diversity = 1, plus a low relevance item in Top 5
      { id: "i3", query_id: "q1", item_id: "y1", persona_id: "pb", rank: 1, attrs: JSON.stringify({ _personalization: { base_rank: 2 } }) },
      { id: "i4", query_id: "q1", item_id: "y2", persona_id: "pb", rank: 2, attrs: JSON.stringify({ _personalization: { base_rank: 1 } }) },
      { id: "i5", query_id: "q1", item_id: "y3", persona_id: "pb", rank: 3, attrs: null },
    ] as never[];
    const judgments = [
      { item_row_id: "i1", grade: 3, personalization_fit: 2, source: "human" },
      { item_row_id: "i2", grade: 3, personalization_fit: 1, source: "human" },
      { item_row_id: "i3", grade: 3, personalization_fit: 1, source: "human" },
      { item_row_id: "i4", grade: 0, personalization_fit: 2, source: "human" },
      { item_row_id: "i5", grade: 2, personalization_fit: 1, source: "human" },
    ] as never[];

    const m = computePersonalizationMetrics({ items, judgments, personas });
    expect(m.known).toBe(true);
    expect(m.ndcg_personalized_at_10).toBeGreaterThan(0);
    expect(m.relevance_floor_violation_rate).toBeCloseTo(1 / 5, 5);
    expect(m.inter_persona_diversity).toBe(1);
    expect(typeof m.cold_start_parity).toBe("number");

    const singlePersona = computePersonalizationMetrics({ items, judgments, personas: personas.slice(0, 1) });
    expect(singlePersona.inter_persona_diversity).toBeNull();

    const empty = computePersonalizationMetrics({ items, judgments: [], personas });
    expect(empty.known).toBe(false);
    expect(empty.ndcg_personalized_at_10).toBeNull();
    expect(empty.relevance_floor_violation_rate).toBeNull();
  });

  it("evaluateGateVerdict hard-blocks on personalization thresholds even when base ndcg passes", () => {
    const queries = [{ query_id: "q1", query: "q1", role: "target" as const }];
    const side = { overallNdcg: 0.8, perQuery: new Map([["q1", 0.8]]), pairCountByQuery: new Map([["q1", 3]]) };
    const passRes = evaluateGateVerdict({
      queries,
      baseline: side,
      candidate: side,
      thresholds: { ...DEFAULT_GATE_THRESHOLDS },
    });
    expect(passRes.verdict).toBe("pass");

    const failRes = evaluateGateVerdict({
      queries,
      baseline: side,
      candidate: side,
      thresholds: {
        ...DEFAULT_GATE_THRESHOLDS,
        max_relevance_floor_violation_rate: 0.1,
        max_cold_start_parity_drop: 0.05,
        min_inter_persona_diversity: 0.2,
      },
      personalization: {
        relevance_floor_violation_rate: 0.4,
        cold_start_parity: -0.3,
        inter_persona_diversity: 0.05,
      },
    });
    expect(failRes.verdict).toBe("fail");
    expect(failRes.failedChecks).toEqual(
      expect.arrayContaining([
        "max_relevance_floor_violation_rate",
        "max_cold_start_parity_drop",
        "min_inter_persona_diversity",
      ]),
    );
    expect(failRes.metrics.relevance_floor_violation_rate).toBe(0.4);
  });

  it("preannotateRound and submitRatingTask persist personalization_fit on persona items", async () => {
    const { preannotateRound, submitRatingTask } = await import("../src/index.js");
    const persona = await createEvalPersona(db, TENANT_ID, PROJECT_ID, {
      name: "LLM 画像",
      cohort: "active",
      profile: { preferred_brands: [{ key: "Sony", weight: 1 }], preferred_categories: [] },
    });
    const seenUsers: string[] = [];
    const client = {
      provider: "openai_compatible",
      model: "m",
      confidence: 0.95,
      async generateStructured(input: { system: string; user: string }) {
        seenUsers.push(input.user);
        return { data: { grade: 3, personalization_fit: 2, reason: "品牌契合", confidence: 0.95, symptom_tags: [] } };
      },
    } as unknown as LlmClient;

    const detail = await createRound(
      db,
      TENANT_ID,
      PROJECT_ID,
      { name: "llm pers", source_mode: "manual", eval_mode: "persona", persona_ids: [persona.id], queries: ["耳机"] },
      {
        personaSerpExecutor: async () => ({
          items: [{ item_id: "sony_xm5", title: "Sony WH-1000XM5", rank: 1 }],
        }),
      },
    );
    const res = await preannotateRound(db, { tenantId: TENANT_ID, roundId: detail.round.id, llmClient: client });
    expect(res.annotated).toBe(1);
    expect(res.judgments[0]?.personalization_fit).toBe(2);
    expect(JSON.parse(seenUsers[0]!).persona?.name).toBe("LLM 画像");

    // Human rating via submitRatingTask Case 3 with personalizationFit
    const itemId = detail.queries[0]!.items[0]!.id;
    await submitRatingTask(db, TENANT_ID, "usr_rater_p", `item:${detail.round.id}:${itemId}`, {
      grade: 3,
      reason: "人工确认",
      personalizationFit: 1,
    });
    const listed = await listRoundJudgments(db, TENANT_ID, detail.round.id);
    const human = listed.filter((j) => j.item_row_id === itemId && j.source === "human").pop();
    expect(human?.personalization_fit).toBe(1);
  });

});
