import { DOMWrapper, flushPromises, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestApp, defaultMockHandler, installFetchMock, mountAt, setControlValue, controlValue } from "./test/helpers";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function field(wrapper: VueWrapper, testId: string): DOMWrapper<Element> {
  const root = wrapper.find(`[data-test="${testId}"]`);
  if (root.exists()) {
    const tag = root.element.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return root;
    const inner = root.find("input, textarea, select");
    return inner.exists() ? inner : root;
  }
  const teleported = document.body.querySelector(`[data-test="${testId}"]`);
  expect(teleported, `missing field ${testId}`).not.toBeNull();
  const wrapped = new DOMWrapper(teleported as Element);
  const tag = (teleported as Element).tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return wrapped;
  const inner = wrapped.find("input, textarea, select");
  return inner.exists() ? inner : wrapped;
}

async function click(wrapper: VueWrapper, testId: string) {
  const target = wrapper.find(`[data-test="${testId}"]`);
  const element = target.exists()
    ? target
    : new DOMWrapper(document.body.querySelector(`[data-test="${testId}"]`) as Element);
  await element.trigger("click");
}

function mountRulesetDetail(
  options: { rules?: Array<Record<string, unknown>> } = {},
) {
  let addedBody: Record<string, unknown> | null = null;
  let patchedBody: Record<string, unknown> | null = null;
  const clusterUrls: string[] = [];
  installFetchMock((url, init) => {
    const method = init.method ?? "GET";
    if (url.startsWith("/api/cases/clusters") && method === "GET") {
      clusterUrls.push(url);
      return {
        body: {
          items: [
            {
              cluster_id: "clu_1",
              title: "耳机簇",
              status: "open",
              signal_bucket: "zero_result",
              affected_pv: 100,
              case_count: 1,
              representative_queries: [],
              created_at: "2026-12-24T00:00:00.000Z",
              updated_at: "2026-12-24T00:00:00.000Z",
            },
          ],
        },
      };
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
      addedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      return {
        body: {
          id: "rul-new",
          ruleset_id: "rs-1",
          type: addedBody.type,
          match: addedBody.match,
          priority: addedBody.priority,
          payload: addedBody.payload,
          conditions: addedBody.conditions,
          starts_at: addedBody.starts_at,
          expires_at: addedBody.expires_at,
          enabled: true,
          created_at: "2026-12-24T00:00:00.000Z",
          updated_at: "2026-12-24T00:00:00.000Z",
        },
        status: 201,
      };
    }
    if (url === "/api/rules/rulesets/rs-1/rules/rul-1" && method === "PATCH" && init.body) {
      patchedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      return { body: { id: "rul-1", ...patchedBody } };
    }
    return defaultMockHandler(url);
  });
  return {
    getAddedBody: () => addedBody,
    getPatchedBody: () => patchedBody,
    clusterUrls,
  };
}

describe("RulesRulesetDetailPage de-JSON-ified rule form", () => {
  it("builds conditions from structured key/value rows and loads project clusters", async () => {
    const mock = mountRulesetDetail();
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/rulesets/rs-1");
    await flushPromises();
    expect(mock.clusterUrls.some((url) => url.startsWith("/api/cases/clusters"))).toBe(true);

    await click(wrapper, "ruleset-add-rule");
    await flushPromises();
    const dialogRoot = wrapper.find('[data-test="rule-add-dialog"]');
    const dialogElement = dialogRoot.exists()
      ? dialogRoot.element
      : document.body.querySelector('[data-test="rule-add-dialog"]');
    expect(dialogElement).not.toBeNull();
    const triggerSection = dialogElement?.querySelector('[data-test="rule-form-section-trigger"]');
    const actionSection = dialogElement?.querySelector('[data-test="rule-form-section-action"]');
    const advancedSection = dialogElement?.querySelector('[data-test="rule-form-section-advanced"]');
    expect(triggerSection).not.toBeNull();
    expect(actionSection).not.toBeNull();
    expect(advancedSection).not.toBeNull();
    expect(triggerSection?.querySelector('[data-test="rule-form-match-mode"]')).not.toBeNull();
    expect(triggerSection?.querySelector('[data-test="rule-form-pattern"]')).not.toBeNull();
    expect(actionSection?.querySelector('[data-test="rule-form-type"]')).not.toBeNull();
    expect(actionSection?.querySelector('[data-test="rule-payload-terms"]')).not.toBeNull();
    expect(advancedSection?.querySelector('[data-test="rule-form-priority"]')).not.toBeNull();
    expect(advancedSection?.querySelector('[data-test="rule-conditions-editor"]')).not.toBeNull();
    expect(advancedSection?.querySelector('[data-test="rule-form-starts-at"]')).not.toBeNull();
    expect(advancedSection?.querySelector('[data-test="rule-form-enabled"]')).not.toBeNull();
    const fallback = advancedSection?.querySelector('[data-test="rule-advanced-fallback"]');
    expect(fallback?.tagName).toBe("DETAILS");
    expect(fallback?.classList.contains("sl-advanced-json")).toBe(true);
    expect(fallback?.hasAttribute("open")).toBe(false);
    expect(fallback?.querySelector('[data-test="rule-form-conditions"]')).not.toBeNull();
    expect(fallback?.querySelector('[data-test="rule-payload-pins"]')).not.toBeNull();
    expect(actionSection?.querySelector('[data-test="rule-advanced-fallback"]')).toBeNull();
    expect(dialogElement?.querySelectorAll(".sl-card").length).toBe(0);
    await setControlValue(wrapper, "rule-form-type", "synonym");
    await field(wrapper, "rule-form-pattern").setValue("耳机");
    await field(wrapper, "rule-payload-terms").setValue("耳机,耳麦");
    await click(wrapper, "rule-condition-add");
    await flushPromises();
    await setControlValue(wrapper, "rule-condition-row-0-field", "category_l1");
    await setControlValue(wrapper, "rule-condition-row-0-value", "数码，家电");
    await click(wrapper, "rule-form-submit");
    await flushPromises();

    expect(mock.getAddedBody()).toMatchObject({
      type: "synonym",
      match: { mode: "contains", pattern: "耳机" },
      payload: { direction: "two_way", terms: ["耳机", "耳麦"] },
      conditions: { category_l1: ["数码", "家电"] },
      starts_at: null,
      expires_at: null,
    });
    expect(mock.getAddedBody()).not.toHaveProperty("conditionsText");
  });

  it("validates incomplete condition rows before submitting", async () => {
    const mock = mountRulesetDetail();
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/rulesets/rs-1");
    await flushPromises();
    await click(wrapper, "ruleset-add-rule");
    await flushPromises();
    await field(wrapper, "rule-form-pattern").setValue("耳机");
    await field(wrapper, "rule-payload-terms").setValue("耳机,耳麦");
    await click(wrapper, "rule-condition-add");
    await flushPromises();
    await click(wrapper, "rule-form-submit");
    await flushPromises();
    expect(mock.getAddedBody()).toBeNull();
    expect(wrapper.find('[data-test="rule-form-error"]').text()).toContain("条件值");
  });

  it("builds pins from structured rows and uses date pickers instead of raw ISO inputs", async () => {
    const mock = mountRulesetDetail();
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/rulesets/rs-1");
    await flushPromises();
    await click(wrapper, "ruleset-add-rule");
    await flushPromises();
    await setControlValue(wrapper, "rule-form-type", "pin");
    await setControlValue(wrapper, "rule-form-match-mode", "any");
    await flushPromises();
    await click(wrapper, "rule-pin-add");
    await flushPromises();
    await field(wrapper, "rule-pin-row-0-item").setValue("sku_1");
    await field(wrapper, "rule-pin-row-0-position").setValue("1");
    await click(wrapper, "rule-pin-add");
    await flushPromises();
    await field(wrapper, "rule-pin-row-1-item").setValue("sku_2");
    await field(wrapper, "rule-pin-row-1-position").setValue("3");

    const dialogHtml = wrapper.html();
    expect(wrapper.find('[data-test="rule-form-starts-at"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="rule-form-expires-at"]').exists()).toBe(true);
    expect(dialogHtml).not.toContain("2026-12-01T00:00:00Z");
    expect(dialogHtml).not.toContain("2027-01-01T00:00:00Z");

    await click(wrapper, "rule-form-submit");
    await flushPromises();
    expect(mock.getAddedBody()).toMatchObject({
      type: "pin",
      match: { mode: "any", pattern: "" },
      payload: {
        pins: [
          { item_id: "sku_1", position: 1 },
          { item_id: "sku_2", position: 3 },
        ],
      },
    });
  });

  it("hydrates existing structured rule fields and serializes them on edit", async () => {
    const mock = mountRulesetDetail({
      rules: [
        {
          id: "rul-1",
          ruleset_id: "rs-1",
          type: "pin",
          match: { mode: "any", pattern: "" },
          priority: 100,
          payload: { pins: [{ item_id: "sku_9", position: 2 }] },
          group_name: null,
          conditions: { device: ["mobile"] },
          starts_at: "2026-12-01T00:00:00.000Z",
          expires_at: "2027-01-01T00:00:00.000Z",
          enabled: true,
          source_cluster_id: "clu_1",
          created_at: "2026-12-24T00:00:00.000Z",
          updated_at: "2026-12-24T00:00:00.000Z",
        },
      ],
    });
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/rulesets/rs-1");
    await flushPromises();
    await click(wrapper, "rule-edit-rul-1");
    await flushPromises();

    expect(controlValue(wrapper, "rule-condition-row-0-value")).toBe("mobile");
    expect(field(wrapper, "rule-pin-row-0-item").element).toHaveProperty("value", "sku_9");
    expect(field(wrapper, "rule-pin-row-0-position").element).toHaveProperty("value", "2");

    await field(wrapper, "rule-form-priority").setValue("222");
    await click(wrapper, "rule-form-submit");
    await flushPromises();
    expect(mock.getPatchedBody()).toMatchObject({
      priority: 222,
      conditions: { device: ["mobile"] },
      payload: { pins: [{ item_id: "sku_9", position: 2 }] },
      source_cluster_id: "clu_1",
      starts_at: "2026-12-01T00:00:00.000Z",
      expires_at: "2027-01-01T00:00:00.000Z",
    });
  });
});
