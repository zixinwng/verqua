import { afterEach, describe, expect, it } from "vitest";
import { createEvalTestEnv } from "./helpers.js";
import { deleteProjectQuery, importProjectQueries, listProjectQueries } from "../src/queries.js";
import { createRound } from "../src/rounds.js";

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
  if (cleanup) {
    await cleanup();
    cleanup = null;
  }
});

describe("project query library", () => {
  it("imports CSV/JSONL with hash dedup, filters, and guards deletion when used in a round", async () => {
    const env = await createEvalTestEnv();
    cleanup = env.close;

    const csvRes = await importProjectQueries(env.db, env.tenantId, env.projectId, {
      format: "csv",
      content: "text,category,query_type,daily_pv\n蓝牙耳机,数码,product,1200\n降噪耳机,数码,brand,800\n蓝牙耳机,数码,product,1500",
    });
    expect(csvRes.imported).toBe(2);
    expect(csvRes.duplicates).toBe(1);

    const jsonlRes = await importProjectQueries(env.db, env.tenantId, env.projectId, {
      format: "jsonl",
      content: JSON.stringify({ query: "机械键盘", category: "外设", frequency: 600 }),
    });
    expect(jsonlRes.imported).toBe(1);

    const filtered = await listProjectQueries(env.db, env.tenantId, env.projectId, {
      category: "数码",
      q: "降噪",
    });
    expect(filtered.total).toBe(1);
    expect(filtered.items[0]!.text).toBe("降噪耳机");
    expect(filtered.categories).toContain("数码");
    expect(filtered.query_types).toContain("brand");

    // Used query cannot be deleted
    await createRound(env.db, env.tenantId, env.projectId, {
      name: "r1",
      queries: [
        {
          query: "降噪耳机",
          items: [{ item_id: "s1", title: "耳机A", rank: 1 }],
        },
      ],
    });
    await expect(
      deleteProjectQuery(env.db, env.tenantId, env.projectId, filtered.items[0]!.id),
    ).rejects.toMatchObject({ code: "query_in_use" });

    // Unused query can be deleted
    const unused = (
      await listProjectQueries(env.db, env.tenantId, env.projectId, { q: "机械键盘" })
    ).items[0]!;
    expect(await deleteProjectQuery(env.db, env.tenantId, env.projectId, unused.id)).toBe(true);
  });
});
