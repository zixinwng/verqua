import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createTestApp,
  defaultMockHandler,
  installFetchMock,
  mountAt,
} from "./test/helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

const diagnosis = {
  project_id: "proj_demo_main",
  query: "蓝牙耳机",
  query_hash: "hash1",
  env: "primary",
  engine: {
    connector: { id: "con_1", name: "Demo Search", type: "demo" },
    ruleset_version: "rp-main-v1",
    blocklist_version: "gb-v1",
    matched_rules: [
      {
        id: "rul_1",
        type: "synonym",
        match_mode: "contains",
        match_pattern: "耳机",
        priority: 10,
      },
    ],
    blocklist_blocked: false,
    blocked_item_ids: [],
    before_items: [
      { item_id: "sku_1", title: "蓝牙耳机 Pro", score: 9, rank: 1, category: "耳机", price: 199 },
    ],
    after_items: [
      { item_id: "sku_2", title: "降噪耳机", score: 9, rank: 1, category: "耳机", price: 299 },
    ],
    effective_query: "蓝牙耳机 耳麦",
    expanded_queries: ["耳麦"],
    warnings: [],
  },
  cases: {
    enabled: true,
    items: [
      {
        id: "case_1",
        query: "蓝牙耳机",
        status: "new",
        affected_pv: 120,
        cluster_id: "cluster_1",
      },
    ],
    clusters: [{ cluster_id: "cluster_1", title: "品牌词召回不足" }],
  },
  experiments: {
    enabled: true,
    items: [
      {
        id: "exp_1",
        name: "同义词排序实验",
        status: "running",
        variants: [{ variant_key: "control" }, { variant_key: "treatment" }],
      },
    ],
  },
  eval: {
    enabled: true,
    queries: [{ id: "evq_1", text: "蓝牙耳机" }],
    judgments: [
      {
        id: "jud_1",
        round_id: "round_1",
        query_id: "evq_1",
        item_row_id: "item_1",
        source: "human",
        grade: 1,
        reason: "召回偏差",
        created_at: "2026-12-16T08:00:00.000Z",
      },
    ],
  },
};

describe("query workbench page", () => {
  it("renders diagnosis sections and supports archive and sandbox actions", async () => {
    let badcaseBody: Record<string, unknown> | null = null;
    const fetchMock = installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/workbench/query")) {
        return { body: diagnosis };
      }
      if (url === "/api/cases/ingest/badcases" && method === "POST" && init.body) {
        badcaseBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return {
          body: { ingested: 1, deduplicated: 0, cluster_ids: ["cluster_2"], batch_id: "ing_1" },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/workbench");
    expect(wrapper.find('[data-test="workbench-page"]').exists()).toBe(true);
    expect(wrapper.find("h1").text()).toBe("Query 诊断工作台");

    await wrapper.find('[data-test="workbench-query"]').setValue("蓝牙耳机");
    await wrapper.find('[data-test="workbench-run"]').trigger("click");
    await flushPromises();

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/api/platform/workbench/query"),
      expect.objectContaining({ method: "GET" }),
    );
    const text = wrapper.text();
    expect(text).toContain("Demo Search");
    expect(text).toContain("蓝牙耳机 Pro");
    expect(text).toContain("降噪耳机");
    expect(text).toContain("synonym · contains · 耳机");
    expect(text).toContain("同义词排序实验");
    expect(text).toContain("召回偏差");
    expect(wrapper.find('[data-test="workbench-case-item"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="workbench-eval-judgment"]').exists()).toBe(true);

    await wrapper.find('[data-test="workbench-archive-badcase"]').trigger("click");
    await flushPromises();
    expect(badcaseBody).toMatchObject({
      project_id: "proj_demo_main",
      items: [expect.objectContaining({ query: "蓝牙耳机" })],
    });
    expect(wrapper.find('[data-test="workbench-go-sandbox"]').attributes("href")).toContain(
      "/rules/sandbox?query=",
    );
  });

  it("shows validation error when diagnosis is run without a query", async () => {
    installFetchMock((url) => defaultMockHandler(url));
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview/workbench");
    await wrapper.find('[data-test="workbench-run"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="workbench-error"]').text()).toContain("请输入");
  });
});

describe("query sets page", () => {
  it("creates a query set and imports batch queries into items", async () => {
    let createdBody: Record<string, unknown> | null = null;
    let importBody: Record<string, unknown> | null = null;
    const sets: Array<Record<string, unknown>> = [];
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/query-sets?") || url === "/api/platform/query-sets") {
        if (method === "POST" && init.body) {
          createdBody = JSON.parse(String(init.body)) as Record<string, unknown>;
          const item = {
            id: "qset_1",
            project_id: "proj_demo_main",
            name: createdBody.name,
            slug: "qset-1",
            kind: createdBody.kind,
            version: 1,
            description: null,
            item_count: 0,
            created_at: "2026-12-16T08:00:00.000Z",
            updated_at: "2026-12-16T08:00:00.000Z",
          };
          sets.push(item);
          return { body: { item, items: [] } };
        }
        return { body: { items: sets } };
      }
      if (url === "/api/platform/query-sets/qset_1" && method === "GET") {
        return { body: { item: sets[0], items: [] } };
      }
      if (url === "/api/platform/query-sets/qset_1/items" && method === "POST" && init.body) {
        importBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        const items = [
          {
            id: "qsi_1",
            query_set_id: "qset_1",
            query: "蓝牙耳机",
            query_hash: "h1",
            category: null,
            daily_pv: null,
            tags: [],
            created_at: "2026-12-16T08:00:00.000Z",
          },
        ];
        sets[0] = { ...sets[0], version: 2, item_count: 1 };
        return {
          body: { item: sets[0], items, added: 1, updated: 0, version: 2 },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/eval/query-sets");
    expect(wrapper.find("h1").text()).toBe("查询集");
    expect(wrapper.find('[data-test="query-set-name"]').exists()).toBe(false);

    await wrapper.find('[data-test="open-manual-create"]').trigger("click");
    await flushPromises();

    const nameInput =
      wrapper.find('[data-test="query-set-name"]').element as HTMLElement;
    const realNameInput =
      nameInput.tagName === "INPUT"
        ? wrapper.find('[data-test="query-set-name"]')
        : wrapper.find('[data-test="query-set-name"] input');
    await realNameInput.setValue("核心回归集");

    const kindComponent = wrapper.findComponent('[data-test="query-set-kind"]');
    if (kindComponent.exists()) {
      kindComponent.vm.$emit("update:modelValue", "regression");
      await flushPromises();
    } else {
      await wrapper.find('[data-test="query-set-kind"]').setValue("regression");
    }

    await wrapper.find('[data-test="query-set-create"]').trigger("click");
    await flushPromises();
    expect(createdBody).toMatchObject({
      name: "核心回归集",
      kind: "regression",
    });
    expect(wrapper.text()).toContain("核心回归集");

    const itemsInput = wrapper.find('[data-test="query-set-items-input"]');
    const realItemsInput =
      itemsInput.element.tagName === "TEXTAREA"
        ? itemsInput
        : itemsInput.find("textarea");
    await realItemsInput.setValue("蓝牙耳机\n降噪耳机,数码,120");
    await wrapper.find('[data-test="query-set-items-submit"]').trigger("click");
    await flushPromises();
    expect(importBody).toMatchObject({
      queries: [
        "蓝牙耳机",
        { query: "降噪耳机", category: "数码", daily_pv: 120 },
      ],
    });
  });
});
