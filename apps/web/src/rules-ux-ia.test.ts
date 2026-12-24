import { flushPromises, type DOMWrapper, type VueWrapper } from "@vue/test-utils";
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

const SCOPE_OPTIONS = {
  shops: [
    { id: "shop_vip", name: "德龙官方旗舰店", type: "official_flagship" },
    { id: "shop_other", name: "其他专营店", type: "third_party" },
  ],
  categories: [
    { name: "配件", sub_categories: ["保护膜", "支架"] },
    { name: "家电", sub_categories: ["咖啡机"] },
  ],
};

function findRoot(wrapper: VueWrapper, testId: string): DOMWrapper<Element> {
  const inWrapper = wrapper.find(`[data-test="${testId}"]`);
  if (inWrapper.exists()) return inWrapper;
  const teleported = document.body.querySelector(`[data-test="${testId}"]`);
  expect(teleported, `missing element ${testId}`).not.toBeNull();
  return new DOMWrapper(teleported as Element);
}

function field(wrapper: VueWrapper, testId: string): DOMWrapper<Element> {
  const root = findRoot(wrapper, testId);
  const tag = root.element.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return root;
  const inner = root.find("input, textarea, select");
  return inner.exists() ? inner : root;
}

async function click(wrapper: VueWrapper, testId: string) {
  await findRoot(wrapper, testId).trigger("click");
}

async function openElSelect(wrapper: VueWrapper, testId: string) {
  const root = findRoot(wrapper, testId);
  const trigger = root.find(".el-select__wrapper");
  await (trigger.exists() ? trigger : root).trigger("click");
  await flushPromises();
}

async function chooseDropdownOption(label: string) {
  const options = Array.from(
    document.body.querySelectorAll(".el-select-dropdown__item"),
  ) as HTMLElement[];
  const target = [...options].reverse().find((option) => option.textContent?.includes(label));
  expect(target, `dropdown option ${label} not found`).toBeTruthy();
  target!.click();
  await flushPromises();
}

async function selectElOption(wrapper: VueWrapper, testId: string, label: string) {
  await openElSelect(wrapper, testId);
  await chooseDropdownOption(label);
}

function mountRulesetDetail(
  options: {
    rules?: Array<Record<string, unknown>>;
    scopeOptions?: typeof SCOPE_OPTIONS | { shops: []; categories: [] };
  } = {},
) {
  const addedBodies: Array<Record<string, unknown>> = [];
  const patchedBodies: Array<{ id: string; body: Record<string, unknown> }> = [];
  installFetchMock((url, init) => {
    const method = init.method ?? "GET";
    if (url.startsWith("/api/cases/clusters") && method === "GET") {
      return { body: { items: [] } };
    }
    if (url.startsWith("/api/rules/scope-options") && method === "GET") {
      return { body: options.scopeOptions ?? SCOPE_OPTIONS };
    }
    if (url === "/api/rules/rulesets/rs-1" && method === "GET") {
      return {
        body: {
          id: "rs-1",
          slug: "main",
          name: "主搜规则集",
          active_ruleset_version: null,
          referencing_pipelines: [],
        },
      };
    }
    if (url === "/api/rules/rulesets/rs-1/rules" && method === "GET") {
      return { body: { items: options.rules ?? [] } };
    }
    if (url === "/api/rules/rulesets/rs-1/rules" && method === "POST" && init.body) {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      addedBodies.push(body);
      return {
        status: 201,
        body: {
          id: `rul-new-${addedBodies.length}`,
          ruleset_id: "rs-1",
          ...body,
          group_name: body.group_name ?? null,
          conditions: body.conditions ?? {},
          created_at: "2026-12-24T00:00:00.000Z",
          updated_at: "2026-12-24T00:00:00.000Z",
        },
      };
    }
    if (
      url.startsWith("/api/rules/rulesets/rs-1/rules/") &&
      method === "PATCH" &&
      init.body
    ) {
      const id = url.split("/").pop() ?? "";
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      patchedBodies.push({ id, body });
      return { body: { id, ...body } };
    }
    return defaultMockHandler(url);
  });
  return { addedBodies, patchedBodies };
}

async function openAddDialog(wrapper: VueWrapper) {
  await click(wrapper, "ruleset-add-rule");
  await flushPromises();
}

function mountDetail(options: Parameters<typeof mountRulesetDetail>[0] = {}) {
  const mock = mountRulesetDetail(options);
  const ctx = createTestApp();
  return mountAt(ctx, "/rules/rulesets/rs-1").then((wrapper) => ({ wrapper, mock }));
}

describe("Ruleset rule editor UX-RU-01 information architecture", () => {
  it("groups rules by business intent, collapses advanced settings and updates the live preview", async () => {
    const { wrapper } = await mountDetail();
    await flushPromises();
    await openAddDialog(wrapper);

    for (const group of [
      "semantic_recall",
      "traffic_control",
      "position_fallback",
      "block_filter",
    ]) {
      expect(findRoot(wrapper, `rule-intent-${group}`).exists()).toBe(true);
    }
    const advanced = findRoot(wrapper, "rule-form-section-advanced");
    expect(advanced.element.tagName).toBe("DETAILS");
    expect(advanced.element.hasAttribute("open")).toBe(false);
    expect(advanced.classes()).toContain("sl-form-section--collapsible");
    expect(advanced.find('[data-test="rule-form-priority"]').exists()).toBe(true);
    expect(advanced.find('[data-test="rule-conditions-editor"]').exists()).toBe(true);
    expect(advanced.find('[data-test="rule-form-starts-at"]').exists()).toBe(true);
    expect(advanced.find('[data-test="rule-form-source-cluster"]').exists()).toBe(true);
    expect(advanced.find('[data-test="rule-payload-json-preview"]').exists()).toBe(true);

    const typeSelect = field(wrapper, "rule-form-type");
    expect(typeSelect.element.querySelectorAll("optgroup")).toHaveLength(4);
    expect(typeSelect.element.querySelectorAll("option")).toHaveLength(8);

    await click(wrapper, "rule-intent-traffic_control");
    expect((field(wrapper, "rule-form-type").element as HTMLSelectElement).value).toBe("boost");
    await click(wrapper, "rule-intent-block_filter");
    expect((field(wrapper, "rule-form-type").element as HTMLSelectElement).value).toBe("block");
    await click(wrapper, "rule-intent-position_fallback");
    expect((field(wrapper, "rule-form-type").element as HTMLSelectElement).value).toBe("pin");
    await click(wrapper, "rule-intent-semantic_recall");
    expect((field(wrapper, "rule-form-type").element as HTMLSelectElement).value).toBe("synonym");

    expect(findRoot(wrapper, "rule-form-preview").text()).toContain("待完善动作参数");
    await field(wrapper, "rule-form-pattern").setValue("耳机");
    await field(wrapper, "rule-payload-terms").setValue("耳机,耳麦");
    await flushPromises();
    const preview = findRoot(wrapper, "rule-form-preview").text();
    expect(preview).toContain("当用户搜索包含「耳机」时");
    expect(preview).toContain("扩展同义词");
    expect(preview).toContain("耳机、耳麦");
  });

  it("creates a shop-scope boost from the searchable catalog selector with live preview", async () => {
    const { wrapper, mock } = await mountDetail();
    await flushPromises();
    await openAddDialog(wrapper);

    await click(wrapper, "rule-intent-traffic_control");
    await flushPromises();
    await field(wrapper, "rule-form-pattern").setValue("咖啡机");
    await field(wrapper, "rule-payload-scope").setValue("shops");
    await flushPromises();

    expect(findRoot(wrapper, "rule-payload-shops").exists()).toBe(true);
    expect(document.body.querySelector('[data-test="rule-payload-values"]')).toBeNull();

    await selectElOption(wrapper, "rule-payload-shops", "德龙官方旗舰店");
    await field(wrapper, "rule-payload-weight").setValue("1.5");
    await flushPromises();

    const preview = findRoot(wrapper, "rule-form-preview").text();
    expect(preview).toContain("商家「德龙官方旗舰店」");
    expect(preview).toContain("排序加权 ×1.5");

    await click(wrapper, "rule-form-submit");
    await flushPromises();
    expect(mock.addedBodies).toHaveLength(1);
    expect(mock.addedBodies[0]).toMatchObject({
      type: "boost",
      match: { mode: "contains", pattern: "咖啡机" },
      payload: {
        scope: "shops",
        values: ["shop_vip"],
        mode: "multiply",
        weight: 1.5,
      },
    });
  });

  it("cascades parent/sub categories, serializes the hierarchy and preserves legacy flat categories", async () => {
    const { wrapper, mock } = await mountDetail();
    await flushPromises();
    await openAddDialog(wrapper);

    await click(wrapper, "rule-intent-traffic_control");
    await flushPromises();
    expect(findRoot(wrapper, "rule-payload-category-parent").exists()).toBe(true);
    expect(findRoot(wrapper, "rule-payload-category-subs").exists()).toBe(true);
    const flatDisclosure = findRoot(wrapper, "rule-payload-category-flat");
    expect(flatDisclosure.element.tagName).toBe("DETAILS");
    expect(flatDisclosure.element.hasAttribute("open")).toBe(false);
    expect(flatDisclosure.find('[data-test="rule-payload-values"]').exists()).toBe(true);

    await field(wrapper, "rule-form-pattern").setValue("手机膜");
    await selectElOption(wrapper, "rule-payload-category-parent", "配件");
    await openElSelect(wrapper, "rule-payload-category-subs");
    await chooseDropdownOption("保护膜");
    await chooseDropdownOption("支架");
    await field(wrapper, "rule-payload-weight").setValue("2");
    await flushPromises();

    const preview = findRoot(wrapper, "rule-form-preview").text();
    expect(preview).toContain("类目「配件」下的子类目「保护膜、支架」");
    expect(preview).toContain("排序加权 ×2");

    await click(wrapper, "rule-form-submit");
    await flushPromises();
    expect(mock.addedBodies).toHaveLength(1);
    expect(mock.addedBodies[0]).toMatchObject({
      type: "boost",
      payload: {
        scope: "categories",
        parent_category: "配件",
        sub_categories: ["保护膜", "支架"],
        mode: "multiply",
        weight: 2,
      },
    });
    expect(
      (mock.addedBodies[0]!.payload as Record<string, unknown>).values,
    ).toBeUndefined();

    // Partial hierarchy is rejected with localized guidance.
    await openAddDialog(wrapper);
    await click(wrapper, "rule-intent-traffic_control");
    await flushPromises();
    await field(wrapper, "rule-form-pattern").setValue("咖啡机");
    await selectElOption(wrapper, "rule-payload-category-parent", "家电");
    await click(wrapper, "rule-form-submit");
    await flushPromises();
    expect(mock.addedBodies).toHaveLength(1);
    expect(findRoot(wrapper, "rule-form-error").text()).toContain(
      "请选择该大类目下至少一个子类目",
    );

    // Legacy flat category values still serialize without hierarchy fields.
    (document.body.querySelector(".el-dialog__headerbtn") as HTMLButtonElement | null)?.click();
    await flushPromises();
    await openAddDialog(wrapper);
    await click(wrapper, "rule-intent-traffic_control");
    await flushPromises();
    await field(wrapper, "rule-form-pattern").setValue("手机膜");
    await field(wrapper, "rule-payload-values").setValue("家电");
    await flushPromises();
    await click(wrapper, "rule-form-submit");
    await flushPromises();
    expect(mock.addedBodies).toHaveLength(2);
    expect(mock.addedBodies[1]).toMatchObject({
      type: "boost",
      payload: {
        scope: "categories",
        values: ["家电"],
        mode: "multiply",
        weight: 1.5,
      },
    });
    expect(
      (mock.addedBodies[1]!.payload as Record<string, unknown>).parent_category,
    ).toBeUndefined();
  });

  it("falls back to manual shop ID entry when no catalog options are available", async () => {
    const { wrapper, mock } = await mountDetail({
      scopeOptions: { shops: [], categories: [] },
    });
    await flushPromises();
    await openAddDialog(wrapper);
    await click(wrapper, "rule-intent-traffic_control");
    await flushPromises();
    await field(wrapper, "rule-form-pattern").setValue("咖啡机");
    await field(wrapper, "rule-payload-scope").setValue("shops");
    await flushPromises();
    expect(document.body.querySelector('[data-test="rule-payload-shops"]')).toBeNull();
    const manual = findRoot(wrapper, "rule-payload-values");
    expect(manual.exists()).toBe(true);
    await manual.setValue("shop_manual, shop_two");
    await field(wrapper, "rule-payload-weight").setValue("1.5");
    await flushPromises();
    expect(findRoot(wrapper, "rule-form-preview").text()).toContain(
      "商家「shop_manual、shop_two」",
    );
    await click(wrapper, "rule-form-submit");
    await flushPromises();
    expect(mock.addedBodies[0]).toMatchObject({
      type: "boost",
      payload: {
        scope: "shops",
        values: ["shop_manual", "shop_two"],
        mode: "multiply",
        weight: 1.5,
      },
    });
  });

  it("hydrates hierarchical category and shop rules for editing and preserves payloads", async () => {
    const rules = [
      {
        id: "rul_cat",
        ruleset_id: "rs-1",
        type: "bury",
        match: { mode: "contains", pattern: "手机膜" },
        priority: 100,
        payload: {
          scope: "categories",
          parent_category: "配件",
          sub_categories: ["保护膜", "支架"],
          mode: "multiply",
          weight: 0.5,
        },
        group_name: null,
        conditions: {},
        starts_at: null,
        expires_at: null,
        enabled: true,
        source_cluster_id: null,
        source_case_id: null,
        created_at: "2026-12-24T00:00:00.000Z",
        updated_at: "2026-12-24T00:00:00.000Z",
      },
      {
        id: "rul_shop",
        ruleset_id: "rs-1",
        type: "boost",
        match: { mode: "contains", pattern: "咖啡机" },
        priority: 100,
        payload: {
          scope: "shops",
          values: ["shop_vip"],
          mode: "multiply",
          weight: 1.5,
        },
        group_name: null,
        conditions: {},
        starts_at: null,
        expires_at: null,
        enabled: true,
        source_cluster_id: null,
        source_case_id: null,
        created_at: "2026-12-24T00:00:00.000Z",
        updated_at: "2026-12-24T00:00:00.000Z",
      },
    ];
    const { wrapper, mock } = await mountDetail({ rules });
    await flushPromises();

    await click(wrapper, "rule-edit-rul_cat");
    await flushPromises();
    expect(findRoot(wrapper, "rule-form-preview").text()).toContain(
      "类目「配件」下的子类目「保护膜、支架」",
    );
    expect(findRoot(wrapper, "rule-form-preview").text()).toContain("排序降权 ×0.5");
    await click(wrapper, "rule-form-submit");
    await flushPromises();
    expect(mock.patchedBodies[0]).toMatchObject({
      id: "rul_cat",
      body: {
        type: "bury",
        payload: {
          scope: "categories",
          parent_category: "配件",
          sub_categories: ["保护膜", "支架"],
          mode: "multiply",
          weight: 0.5,
        },
      },
    });

    await click(wrapper, "rule-edit-rul_shop");
    await flushPromises();
    expect(findRoot(wrapper, "rule-form-preview").text()).toContain(
      "商家「德龙官方旗舰店」",
    );
    expect(findRoot(wrapper, "rule-form-preview").text()).toContain("排序加权 ×1.5");
    await click(wrapper, "rule-form-submit");
    await flushPromises();
    expect(mock.patchedBodies[1]).toMatchObject({
      id: "rul_shop",
      body: {
        type: "boost",
        payload: {
          scope: "shops",
          values: ["shop_vip"],
          mode: "multiply",
          weight: 1.5,
        },
      },
    });
  });

  it("filters the rules table by business intent and shows intent badges", async () => {
    const rules = [
      {
        id: "r_syn",
        ruleset_id: "rs-1",
        type: "synonym",
        match: { mode: "contains", pattern: "耳机" },
        priority: 100,
        payload: { direction: "two_way", terms: ["耳机", "耳麦"] },
        group_name: null,
        conditions: {},
        starts_at: null,
        expires_at: null,
        enabled: true,
        source_cluster_id: null,
        source_case_id: null,
        created_at: "2026-12-24T00:00:00.000Z",
        updated_at: "2026-12-24T00:00:00.000Z",
      },
      {
        id: "r_boost",
        ruleset_id: "rs-1",
        type: "boost",
        match: { mode: "contains", pattern: "手机" },
        priority: 100,
        payload: { scope: "categories", values: ["手机"], mode: "multiply", weight: 2 },
        group_name: null,
        conditions: {},
        starts_at: null,
        expires_at: null,
        enabled: true,
        source_cluster_id: null,
        source_case_id: null,
        created_at: "2026-12-24T00:00:00.000Z",
        updated_at: "2026-12-24T00:00:00.000Z",
      },
      {
        id: "r_block",
        ruleset_id: "rs-1",
        type: "block",
        match: { mode: "any", pattern: "" },
        priority: 100,
        payload: { scope: "items", values: ["sku_bad"] },
        group_name: null,
        conditions: {},
        starts_at: null,
        expires_at: null,
        enabled: true,
        source_cluster_id: null,
        source_case_id: null,
        created_at: "2026-12-24T00:00:00.000Z",
        updated_at: "2026-12-24T00:00:00.000Z",
      },
    ];
    const { wrapper } = await mountDetail({ rules });
    await flushPromises();
    expect(findRoot(wrapper, "rule-intent-r_boost").text()).toContain("流量扶持与打压");
    expect(findRoot(wrapper, "rule-intent-r_block").text()).toContain("屏蔽与过滤");
    expect(findRoot(wrapper, "rule-intent-r_syn").text()).toContain("词义与召回");

    await wrapper.find("#tab-traffic_control").trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="rule-edit-r_boost"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="rule-edit-r_syn"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="rule-edit-r_block"]').exists()).toBe(false);

    await click(wrapper, "ruleset-add-rule");
    await flushPromises();
    expect((field(wrapper, "rule-form-type").element as HTMLSelectElement).value).toBe("boost");
    (document.body.querySelector(".el-dialog__headerbtn") as HTMLButtonElement | null)?.click();
    await flushPromises();

    await wrapper.find("#tab-block_filter").trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="rule-edit-r_block"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="rule-edit-r_boost"]').exists()).toBe(false);

    await wrapper.find("#tab-all").trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="rule-edit-r_boost"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="rule-edit-r_syn"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="rule-edit-r_block"]').exists()).toBe(true);
  });

  it("creates one rule per trigger term from the word-pack quick input", async () => {
    const { wrapper, mock } = await mountDetail();
    await flushPromises();
    await openAddDialog(wrapper);

    await field(wrapper, "rule-form-pattern").setValue("咖啡机");
    await field(wrapper, "rule-payload-terms").setValue("咖啡机,咖啡壶");
    await field(wrapper, "rule-form-pattern-pack").setValue("咖啡壶, 咖啡豆");
    await click(wrapper, "rule-form-pattern-pack-add");
    await flushPromises();
    expect(findRoot(wrapper, "rule-form-pattern-chip-0").exists()).toBe(true);
    expect(findRoot(wrapper, "rule-form-pattern-chip-1").exists()).toBe(true);
    const preview = findRoot(wrapper, "rule-form-preview").text();
    expect(preview).toContain("「咖啡机」");
    expect(preview).toContain("「咖啡壶」");
    expect(preview).toContain("「咖啡豆」");

    await click(wrapper, "rule-form-submit");
    await flushPromises();
    expect(mock.addedBodies).toHaveLength(3);
    expect(
      mock.addedBodies.map((body) => (body.match as { pattern: string }).pattern),
    ).toEqual(["咖啡机", "咖啡壶", "咖啡豆"]);
    for (const body of mock.addedBodies) {
      expect(body).toMatchObject({
        type: "synonym",
        payload: { direction: "two_way", terms: ["咖啡机", "咖啡壶"] },
      });
    }
  });
});

describe("Sandbox preview surfaces new scope rule hits", () => {
  it("renders shop-scope rule labels and score deltas in the structured SERP diff", async () => {
    const hitPayload = {
      scope: "shops",
      values: ["shop_vip"],
      mode: "multiply",
      weight: 1.5,
    };
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url === "/api/rules/sandbox/preview" && method === "POST") {
        return {
          body: {
            ruleset: {},
            applied_rulesets: [
              {
                ruleset_id: "rs-1",
                ruleset_slug: "main",
                ruleset_version: "rp-main-v1",
                binding_order: 0,
              },
            ],
            applied_rules: [
              {
                rule_id: "rul_shop",
                type: "boost",
                match: { mode: "contains", pattern: "咖啡机" },
                priority: 100,
                group_name: "商家扶持",
                ruleset_slug: "main",
                ruleset_version: "rp-main-v1",
                payload: hitPayload,
              },
            ],
            blocklist: {
              schema_version: "2.0",
              blocklist_version: "gb-v1",
              compiled_at: "",
              blocked_queries: [],
              blocked_items: [],
              blocked_categories: [],
              blocked_shops: [],
            },
            conflicts: { blocking: [], warnings: [], conflicts: [] },
            before_items: [
              {
                item_id: "sku_1",
                title: "德龙咖啡机",
                rank: 2,
                score: 10,
                category: "家电",
                brand: "De'Longhi",
                shop_id: "shop_vip",
                price: 3299,
                attributes: { 子类: "咖啡机" },
                raw: {},
              },
              {
                item_id: "sku_2",
                title: "其他咖啡机",
                rank: 1,
                score: 10,
                category: "家电",
                brand: "Other",
                shop_id: "shop_other",
                price: 999,
                attributes: {},
                raw: {},
              },
            ],
            result: {
              items: [
                {
                  item_id: "sku_1",
                  title: "德龙咖啡机",
                  rank: 1,
                  score: 15,
                  category: "家电",
                  brand: "De'Longhi",
                  shop_id: "shop_vip",
                  price: 3299,
                  attributes: { 子类: "咖啡机" },
                  raw: {},
                },
                {
                  item_id: "sku_2",
                  title: "其他咖啡机",
                  rank: 2,
                  score: 10,
                  category: "家电",
                  brand: "Other",
                  shop_id: "shop_other",
                  price: 999,
                  attributes: {},
                  raw: {},
                },
              ],
              effective_query: "咖啡机",
              expanded_queries: [],
              blocked_item_ids: [],
              warnings: [],
              pipeline_id: "default",
              pipeline_version: "pl-default-v1",
              stage_traces: [],
            },
            serp_diff: {
              query: "咖啡机",
              effective_query: "咖啡机",
              expanded_queries: [],
              items: [
                {
                  item_id: "sku_1",
                  title: "德龙咖啡机",
                  category: "家电",
                  brand: "De'Longhi",
                  shop_id: "shop_vip",
                  price: 3299,
                  image_url: "",
                  before_rank: 2,
                  after_rank: 1,
                  movement: "up",
                  rank_delta: 1,
                  before_score: 10,
                  after_score: 15,
                  score_delta: 5,
                  matched_rules: [
                    {
                      rule_id: "rul_shop",
                      type: "boost",
                      match_mode: "contains",
                      match_pattern: "咖啡机",
                      priority: 100,
                      scope: "item",
                      payload: hitPayload,
                    },
                  ],
                },
                {
                  item_id: "sku_2",
                  title: "其他咖啡机",
                  category: "家电",
                  brand: "Other",
                  shop_id: "shop_other",
                  price: 999,
                  image_url: "",
                  before_rank: 1,
                  after_rank: 2,
                  movement: "down",
                  rank_delta: -1,
                  before_score: 10,
                  after_score: 10,
                  score_delta: 0,
                  matched_rules: [],
                },
              ],
              blocked_items: [],
              matched_rules: [
                {
                  rule_id: "rul_shop",
                  type: "boost",
                  match_mode: "contains",
                  match_pattern: "咖啡机",
                  priority: 100,
                  scope: "item",
                  payload: hitPayload,
                },
              ],
              conflicts: { blocking: [], warnings: [], conflicts: [] },
              warnings: [],
              policy_blocked: false,
            },
          },
        };
      }
      return defaultMockHandler(url);
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/sandbox");
    await flushPromises();
    await field(wrapper, "sandbox-query").setValue("咖啡机");
    await click(wrapper, "sandbox-run");
    await flushPromises();
    const result = wrapper.find('[data-test="sandbox-result"]');
    expect(result.exists()).toBe(true);
    expect(result.text()).toContain("德龙咖啡机");
    expect(result.text()).toContain("商家「shop_vip」×1.5");
    expect(result.text()).toContain("↑1");
  });
});
