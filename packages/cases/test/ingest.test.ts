import { beforeEach, describe, expect, it } from "vitest";
import { queryHash, normalizeQuery } from "@verqua/shared";
import type { PlatformDatabase } from "@verqua/platform";
import { CasesService } from "../src/index.js";
import { TENANT_ID, setupCasesDb } from "./helpers.js";

describe("cases L1 ingest and import", () => {
  let db: PlatformDatabase;
  let service: CasesService;

  beforeEach(async () => {
    db = await setupCasesDb();
    service = new CasesService({ db });
  });

  it("ingests a multi-source batch using the shared queryHash and groups duplicates", async () => {
    const result = await service.ingestBadcases(TENANT_ID, {
      source: "online_signal",
      batch_id: "ing_1",
      items: [
        {
          query: "iPhone16Pro",
          signal_type: "zero_result",
          severity: "high",
          affected_pv: 340,
          symptom_tags: ["zero_result"],
          reasons: ["未召回任何商品"],
        },
        {
          query: "  iphone16pro ",
          signal_type: "zero_result",
          severity: "critical",
          affected_pv: 120,
          symptom_tags: ["category_mismatch"],
        },
      ],
    });
    expect(result.ingested).toBe(1);
    expect(result.cluster_ids).toHaveLength(1);
    const cases = await service.listCases(TENANT_ID);
    expect(cases).toHaveLength(1);
    const item = cases[0]!;
    expect(item.query_hash).toBe(queryHash("iPhone16Pro"));
    expect(item.status).toBe("new");
    expect(item.affected_pv).toBe(340);
    expect(item.severity).toBe("critical");
    expect(item.symptom_tags).toEqual(["zero_result", "category_mismatch"]);
    expect(item.cluster_id).toBe(result.cluster_ids[0]);
  });

  it("merges into the open case and reopens the latest closed case on recurrence", async () => {
    const first = await service.ingestBadcases(TENANT_ID, {
      source: "manual",
      items: [{ query: "苹果16", affected_pv: 10 }],
    });
    const firstCase = (await service.listCases(TENANT_ID))[0]!;
    const merged = await service.ingestBadcases(TENANT_ID, {
      source: "feedback",
      items: [{ query: " 苹果16 ", affected_pv: 5, symptom_tags: ["反馈"] }],
    });
    expect(first.ingested).toBe(1);
    expect(merged.ingested).toBe(0);
    expect(merged.deduplicated).toBe(1);
    expect(merged.duplicate).toBe(true);
    const afterMerge = await service.getCase(TENANT_ID, firstCase.id);
    expect(afterMerge.affected_pv).toBe(15);
    expect(afterMerge.occurrence_count).toBe(2);
    expect(afterMerge.cluster_id).toBe(first.cluster_ids[0]);

    await db.run("UPDATE case_items SET status = 'closed' WHERE id = ?", [firstCase.id]);
    const reopened = await service.ingestBadcases(TENANT_ID, {
      source: "online_signal",
      items: [{ query: "苹果16", affected_pv: 7, signal_type: "low_ctr" }],
    });
    expect(reopened.ingested).toBe(0);
    expect(reopened.reopened).toBe(1);
    expect(reopened.deduplicated).toBe(1);
    const afterReopen = await service.getCase(TENANT_ID, firstCase.id);
    expect(afterReopen.status).toBe("reopened");
    expect(afterReopen.recurrence_count).toBe(1);
    expect(afterReopen.occurrence_count).toBe(3);
    expect(afterReopen.affected_pv).toBe(22);
    const events = await db.all<{ kind: string; from_status: string | null; to_status: string | null }>(
      "SELECT kind, from_status, to_status FROM case_history_events WHERE case_id = ? ORDER BY created_at",
      [firstCase.id],
    );
    expect(events.some((event) => event.from_status === "closed" && event.to_status === "reopened")).toBe(true);
  });

  it("rejects invalid/legacy input and enforces the 200 item batch limit", async () => {
    await expect(
      service.ingestBadcases(TENANT_ID, {
        source: "patrol",
        items: [{ query: "x" }],
      }),
    ).rejects.toMatchObject({ status: 422 });

    await expect(
      service.ingestBadcases(TENANT_ID, {
        source: "manual",
        items: [{ query: "x", ruleset_version: "12" }],
      }),
    ).rejects.toMatchObject({ status: 422 });

    const items = Array.from({ length: 201 }, (_, index) => ({ query: `q-${index}` }));
    await expect(
      service.ingestBadcases(TENANT_ID, { source: "manual", items }),
    ).rejects.toMatchObject({ status: 413 });
  });

  it("parses CSV and JSONL imports with dry-run and skip_invalid", async () => {
    const csv = [
      "query,signal_type,severity,affected_pv,symptom_tags,reasons",
      'iPhone 16 Pro,low_relevance,high,120,category_mismatch|attribute_mismatch,"配件排前,标题不对"',
      "洗衣机,low_ctr,medium,30,,缺货",
    ].join("\n");
    const dry = await service.importCases(TENANT_ID, {
      format: "csv",
      content: csv,
      dry_run: true,
    });
    expect(dry.dry_run).toBe(true);
    expect(dry.valid).toBe(2);
    expect(dry.created).toBe(0);
    expect(dry.preview).toHaveLength(2);

    const imported = await service.importCases(TENANT_ID, {
      format: "csv",
      content: csv,
      import_batch_id: "imp_csv_1",
    });
    expect(imported.created).toBe(2);
    expect(imported.cluster_ids.length).toBeGreaterThan(0);
    const cases = await service.listCases(TENANT_ID);
    expect(cases.map((item) => item.source)).toEqual(["csv_import", "csv_import"]);
    const first = cases.find((item) => item.query === "iPhone 16 Pro")!;
    expect(first.query_hash).toBe(queryHash("iPhone 16 Pro"));
    expect(first.symptom_tags).toEqual(["category_mismatch", "attribute_mismatch"]);
    expect(normalizeQuery("  iPhone   16 PRO ")).toBe("iphone 16 pro");

    const jsonl = [
      JSON.stringify({ query: "冰箱", affected_pv: 20 }),
      JSON.stringify({ query: "" }),
      JSON.stringify({ query: "空调", affected_pv: 10 }),
    ].join("\n");
    await expect(
      service.importCases(TENANT_ID, { format: "jsonl", content: jsonl }),
    ).rejects.toMatchObject({ status: 422 });
    const skipped = await service.importCases(TENANT_ID, {
      format: "jsonl",
      content: jsonl,
      skip_invalid: true,
    });
    expect(skipped.total).toBe(3);
    expect(skipped.valid).toBe(2);
    expect(skipped.invalid).toBe(1);
    expect(skipped.created).toBe(2);
    expect(skipped.issues).toHaveLength(1);
  });

  it("chunks large CSV imports beyond the 200-item batch limit", async () => {
    const lines = ["query,affected_pv"];
    for (let index = 0; index < 230; index += 1) lines.push(`query-${index},1`);
    const result = await service.importCases(TENANT_ID, {
      format: "csv",
      content: lines.join("\n"),
    });
    expect(result.total).toBe(230);
    expect(result.created).toBe(230);
  });
});
