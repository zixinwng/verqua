import { beforeEach, describe, expect, it } from "vitest";
import { queryHash } from "@verqua/shared";
import type { PlatformDatabase } from "@verqua/platform";
import {
  createProject,
  createRound,
  findLowScoreQueries,
  submitJudgment,
  validateHumanSymptomTags,
  parseSymptomTagsConfig,
  filterLlmSymptomTags,
} from "../src/index.js";
import { createEvalTestDb, seedEvalTenant, TENANT_ID } from "./helpers.js";

describe("symptom tags configuration", () => {
  it("validates human tags strictly and filters LLM tags leniently", () => {
    const config = {
      enabled: true,
      require_below_grade: 2,
      tags: [
        { key: "category_mismatch", label: "类目不符" },
        { key: "brand_model_mismatch", label: "品牌或型号不符" },
      ],
    };
    expect(parseSymptomTagsConfig(JSON.stringify(config))).toEqual(config);
    expect(validateHumanSymptomTags(config, ["category_mismatch"], 1)).toEqual({
      ok: true,
      tags: ["category_mismatch"],
    });
    expect(validateHumanSymptomTags(config, [], 1)).toEqual({
      ok: false,
      error: "symptom_tag_required",
    });
    expect(validateHumanSymptomTags(config, ["bogus"], 3)).toEqual({
      ok: false,
      error: "invalid_symptom_tag",
    });
    expect(validateHumanSymptomTags({ ...config, enabled: false }, ["category_mismatch"], 3)).toEqual({
      ok: false,
      error: "symptom_tags_disabled",
    });
    expect(
      filterLlmSymptomTags(config, ["category_mismatch", "hallucinated", 4]),
    ).toEqual({
      tags: ["category_mismatch"],
      dropped: ["hallucinated", "4"],
      malformed: false,
    });
  });
});

describe("low-score query export", () => {
  let db: PlatformDatabase;
  let projectId: string;
  let roundId: string;

  beforeEach(async () => {
    db = await createEvalTestDb();
    await seedEvalTenant(db);
    await db.run(
      `INSERT INTO projects
        (id, tenant_id, slug, name, description, primary_connector_id, staging_connector_id,
         field_mapping_json, status, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ["proj_low_score", TENANT_ID, "low-score", "Search Eval", null, null, null, "{}", "active", true, "2026-12-15T00:00:00.000Z", "2026-12-15T00:00:00.000Z"],
    );
    const project = await createProject(db, {
      tenantId: TENANT_ID,
      projectId: "proj_low_score",
      gradingLevels: 4,
      qcRatio: 0.1,
      symptomTagsConfig: {
        enabled: true,
        require_below_grade: 1,
        tags: [
          { key: "category_mismatch", label: "类目不符" },
          { key: "brand_model_mismatch", label: "品牌或型号不符" },
        ],
      },
    });
    projectId = project.id;

    const detail = await createRound(db, TENANT_ID, projectId, {
      name: "Round 1",
      queries: [
        {
          query: "苹果16",
          daily_pv: 120,
          category: "3C数码",
          items: [
            { item_id: "sku_1", title: "手机壳", rank: 1 },
            { item_id: "sku_2", title: "Apple iPhone 16", rank: 2 },
          ],
        },
        {
          query: "零结果词",
          daily_pv: 30,
          items: [],
        },
        {
          query: "高分词",
          daily_pv: 5,
          items: [{ item_id: "sku_3", title: "好商品", rank: 1 }],
        },
      ],
    });
    roundId = detail.round.id;

    const itemsByQuery = new Map<string, Map<string, string>>();
    for (const query of detail.queries) {
      itemsByQuery.set(
        query.text,
        new Map(query.items.map((item) => [item.item_id, item.id])),
      );
    }

    const appleItems = itemsByQuery.get("苹果16")!;
    await submitJudgment(db, {
      tenantId: TENANT_ID,
      roundId,
      itemRowId: appleItems.get("sku_1")!,
      grade: 0,
      reason: "首位返回手机壳配件",
      symptomTags: ["category_mismatch"],
      annotatorId: "rater_1",
    });
    await submitJudgment(db, {
      tenantId: TENANT_ID,
      roundId,
      itemRowId: appleItems.get("sku_2")!,
      grade: 3,
      reason: "型号正确",
      annotatorId: "rater_1",
    });

    const highItems = itemsByQuery.get("高分词")!;
    await submitJudgment(db, {
      tenantId: TENANT_ID,
      roundId,
      itemRowId: highItems.get("sku_3")!,
      grade: 3,
      annotatorId: "rater_1",
    });
  });

  it("paginates low-score queries with cursors and exports symptom tags/top-k items", async () => {
    const page1 = await findLowScoreQueries(db, roundId, {
      maxScore: 1.5,
      limit: 1,
      topK: 2,
      relevanceThreshold: 2,
    });
    expect(page1.total).toBe(2);
    expect(page1.queries).toHaveLength(1);
    expect(page1.next_cursor).not.toBeNull();
    expect(page1.queries[0]).toMatchObject({
      query: "零结果词",
      query_hash: queryHash("零结果词"),
      avg_score: 0,
      zero_result: true,
      error_tags: ["zero_result"],
      daily_pv: 30,
      top_k_items: [],
      symptom_tags: [],
    });

    const page2 = await findLowScoreQueries(db, roundId, {
      maxScore: 1.5,
      limit: 1,
      cursor: page1.next_cursor,
      topK: 2,
      relevanceThreshold: 2,
    });
    expect(page2.queries).toHaveLength(1);
    expect(page2.next_cursor).toBeNull();
    const low = page2.queries[0]!;
    expect(low.query).toBe("苹果16");
    expect(low.query_hash).toBe(queryHash("苹果16"));
    expect(low.avg_score).toBe(1.5);
    expect(low.zero_result).toBe(false);
    expect(low.error_tags).toEqual(["low_relevance"]);
    expect(low.reasons).toEqual(["首位返回手机壳配件", "型号正确"]);
    expect(low.symptom_tags).toEqual(["category_mismatch"]);
    expect(low.top_k_items).toHaveLength(2);
    expect(low.top_k_items[0]).toMatchObject({
      rank: 1,
      product_id: "sku_1",
      title: "手机壳",
      grade: 0,
      symptom_tags: ["category_mismatch"],
    });
    expect(low.top_k_items[1]).toMatchObject({
      rank: 2,
      product_id: "sku_2",
      title: "Apple iPhone 16",
      grade: 3,
      symptom_tags: [],
    });
  });

  it("filters by symptom tag and honors top_k truncation", async () => {
    const tagged = await findLowScoreQueries(db, roundId, {
      maxScore: 1.5,
      symptomTag: "category_mismatch",
      topK: 1,
    });
    expect(tagged.total).toBe(1);
    expect(tagged.queries[0]!.query).toBe("苹果16");
    expect(tagged.queries[0]!.top_k_items).toHaveLength(1);

    const none = await findLowScoreQueries(db, roundId, {
      maxScore: 1.5,
      symptomTag: "brand_model_mismatch",
    });
    expect(none.total).toBe(0);
    expect(none.queries).toEqual([]);
  });
});
