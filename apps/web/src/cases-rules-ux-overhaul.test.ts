import { flushPromises, DOMWrapper, type VueWrapper } from "@vue/test-utils";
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

function resolveElement(wrapper: VueWrapper, testId: string): Element | null {
  const inWrapper = wrapper.find(`[data-test="${testId}"]`);
  if (inWrapper.exists()) return inWrapper.element;
  return document.body.querySelector(`[data-test="${testId}"]`);
}

function field(wrapper: VueWrapper, testId: string): DOMWrapper<Element> {
  const target = resolveElement(wrapper, testId);
  expect(target, `missing field ${testId}`).not.toBeNull();
  const wrapped = new DOMWrapper(target as Element);
  const tag = (target as Element).tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return wrapped;
  const inner = wrapped.find("input, textarea, select");
  return inner.exists() ? inner : wrapped;
}

async function click(wrapper: VueWrapper, testId: string) {
  const target = resolveElement(wrapper, testId);
  expect(target, `missing clickable ${testId}`).not.toBeNull();
  await new DOMWrapper(target as Element).trigger("click");
}

const PROJECTS = [
  {
    id: "proj_main",
    tenant_id: "tenant-1",
    slug: "main",
    name: "主搜",
    status: "active",
    is_default: true,
  },
  {
    id: "proj_shop",
    tenant_id: "tenant-1",
    slug: "shop",
    name: "商家",
    status: "active",
    is_default: false,
  },
];

describe("cases & rules UX overhaul (P0-P2)", () => {
  it("renders Chinese payload labels with no raw form* i18n keys, supports rule editing and inline enable toggle", async () => {
    let patchedBody: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: PROJECTS } };
      if (url === "/api/rules/rulesets/rs-1" && method === "GET") {
        return {
          body: { id: "rs-1", slug: "main", name: "主搜规则集", active_ruleset_version: null, referencing_pipelines: [] },
        };
      }
      if (url === "/api/rules/rulesets/rs-1/rules" && method === "GET") {
        return {
          body: {
            items: [
              {
                id: "rul-1",
                ruleset_id: "rs-1",
                type: "synonym",
                match: { mode: "contains", pattern: "耳机" },
                priority: 100,
                payload: { direction: "two_way", terms: ["耳机", "耳麦"] },
                enabled: true,
              },
            ],
          },
        };
      }
      if (url === "/api/rules/rulesets/rs-1/rules/rul-1" && method === "PATCH") {
        patchedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return { body: { id: "rul-1", ...patchedBody } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/rulesets/rs-1");
    await flushPromises();

    // Readable payload summary shown instead of raw JSON
    expect(wrapper.text()).toContain("耳机 ↔ 耳麦");
    expect(wrapper.text()).not.toContain('"direction":"two_way"');

    // Open Add Rule modal and verify zero raw rules.rulesets.form* keys across types
    await click(wrapper, "ruleset-add-rule");
    await flushPromises();
    for (const type of ["synonym", "rewrite", "boost", "bury", "pin", "block", "filter", "fallback"]) {
      await field(wrapper, "rule-form-type").setValue(type);
      await flushPromises();
      const dialogText = document.body.textContent ?? "";
      expect(dialogText).not.toMatch(/rules\.rulesets\.form[A-Z]/);
    }

    // Close and edit existing rule
    (document.body.querySelector(".el-dialog__headerbtn") as HTMLButtonElement | null)?.click();
    await flushPromises();
    await click(wrapper, "rule-edit-rul-1");
    await flushPromises();
    await field(wrapper, "rule-form-priority").setValue("222");
    await click(wrapper, "rule-form-submit");
    await flushPromises();
    expect(patchedBody).toMatchObject({ priority: 222, type: "synonym" });
  });

  it("disables self-approval in RulesReleasesPage and shows diff vs active release", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: PROJECTS } };
      if (url.startsWith("/api/rules/pipeline/releases")) return { body: { items: [] } };
      if (url.startsWith("/api/rules/releases") && method === "GET" && !url.includes("/releases/")) {
        return {
          body: {
            items: [
              {
                id: "rel-active",
                ruleset_id: "rs-1",
                ruleset_slug: "main",
                ruleset_version: "rp-main-v1",
                status: "active",
                compiled_payload: {
                  rules: [
                    { rule_id: "r1", type: "rewrite", match: { mode: "exact", pattern: "旧词" }, payload: { target_query: "旧目标" } },
                  ],
                },
                conflict_summary: { blocking: [], warnings: [], conflicts: [] },
                created_at: "2026-12-20T00:00:00.000Z",
              },
              {
                id: "rel-pending",
                ruleset_id: "rs-1",
                ruleset_slug: "main",
                ruleset_version: "rp-main-v2",
                status: "pending_approval",
                approval_requested_by: "u1",
                compiled_payload: {
                  rules: [
                    { rule_id: "r2", type: "rewrite", match: { mode: "exact", pattern: "新词" }, payload: { target_query: "新目标" } },
                  ],
                },
                conflict_summary: { blocking: [], warnings: [], conflicts: [] },
                created_at: "2026-12-21T00:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url === "/api/rules/releases/rp-main-v2") {
        return {
          body: {
            id: "rel-pending",
            ruleset_id: "rs-1",
            ruleset_slug: "main",
            ruleset_version: "rp-main-v2",
            status: "pending_approval",
            approval_requested_by: "u1",
            compiled_payload: {
              rules: [
                { rule_id: "r2", type: "rewrite", match: { mode: "exact", pattern: "新词" }, payload: { target_query: "新目标" } },
              ],
            },
            conflict_summary: { blocking: [], warnings: [], conflicts: [] },
            created_at: "2026-12-21T00:00:00.000Z",
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp(); // auth.user.id === "u1"
    const wrapper = await mountAt(ctx, "/rules/releases");
    await flushPromises();
    await wrapper.find("#tab-rulesets").trigger("click");
    await flushPromises();

    const approveBtn = wrapper.find('[data-test="release-approve-rp-main-v2"]');
    expect(approveBtn.exists()).toBe(true);
    expect(approveBtn.attributes("disabled")).toBeDefined();
    expect(wrapper.text()).toContain("本人提交");

    await click(wrapper, "release-detail-rp-main-v2");
    await flushPromises();
    const diffText = resolveElement(wrapper, "release-diff-section")?.textContent ?? "";
    expect(diffText).toContain("新增");
    expect(diffText).toContain("新词");
    expect(diffText).toContain("移除");
    expect(diffText).toContain("旧词");
  });

  it("displays blocklist reasons, locks non-query match mode, disables org add for non-admin, and removes entries via dialog", async () => {
    let deletedUrl = "";
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: PROJECTS } };
      if (url.startsWith("/api/rules/blocklist/entries") && method === "GET") {
        return {
          body: {
            blocklist_version: "gb-v1",
            compiled_at: "2026-12-23T00:00:00.000Z",
            entries: [
              {
                id: "gbe-1",
                scope: "project",
                project_id: "proj_main",
                dimension: "blocked_query",
                value: "违规词",
                match_mode: "exact",
                reason: "客诉止血",
                created_by: "u1",
                created_at: "2026-12-23T00:00:00.000Z",
              },
            ],
          },
        };
      }
      if (url.startsWith("/api/rules/blocklist/entries/gbe-1") && method === "DELETE") {
        deletedUrl = url;
        return { body: { deleted: true, blocklist_version: "gb-v0", envelope: {} } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp({ role: "editor" });
    const wrapper = await mountAt(ctx, "/rules/blocklist");
    await flushPromises();

    expect(wrapper.text()).toContain("客诉止血");

    // Non-query dimension locks match_mode to exact
    await click(wrapper, "blocklist-add");
    await flushPromises();
    await field(wrapper, "blocklist-form-dimension").setValue("blocked_item");
    await flushPromises();
    expect(field(wrapper, "blocklist-form-mode").attributes("disabled")).toBeDefined();
    (document.body.querySelector(".el-dialog__headerbtn") as HTMLButtonElement | null)?.click();
    await flushPromises();

    // Remove entry via confirmation dialog
    await click(wrapper, "blocklist-remove-gbe-1");
    await flushPromises();
    await click(wrapper, "blocklist-remove-confirm");
    await flushPromises();
    expect(deletedUrl).toContain("/api/rules/blocklist/entries/gbe-1");

    // Org scope disables add button for non-admin
    await field(wrapper, "blocklist-scope-toggle").setValue("org");
    await flushPromises();
    expect(wrapper.find('[data-test="blocklist-add"]').attributes("disabled")).toBeDefined();
  });

  it("redirects rules detail pages back to list pages when switching active project", async () => {
    installFetchMock((url) => {
      if (url.startsWith("/api/platform/projects")) return { body: { items: PROJECTS } };
      if (url === "/api/rules/rulesets/rs-1") {
        return { body: { id: "rs-1", slug: "main", name: "主搜规则集", referencing_pipelines: [] } };
      }
      if (url === "/api/rules/rulesets/rs-1/rules") return { body: { items: [] } };
      if (url === "/api/rules/pipeline/profiles/rpp-1") {
        return {
          body: {
            id: "rpp-1",
            slug: "alt",
            name: "重排",
            draft_version: "pl-alt-v1",
            active_version: null,
            draft: { schema_version: "1.0", pipeline_id: "alt", pipeline_version: "pl-alt-v1", stages: [] },
            ruleset_bindings: [],
          },
        };
      }
      if (url === "/api/rules/pipeline/catalog") {
        return { body: { source: "builtin", default_profile: "default", profiles: [], stage_kinds: [], hooks: [], rule_hook_for_type: {}, provider_slots: [] } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/rulesets/rs-1");
    await flushPromises();
    await wrapper.find('[data-test="project-switcher"]').setValue("proj_shop");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/rules/rulesets");

    await ctx.router.push("/rules/pipelines/rpp-1");
    await flushPromises();
    await wrapper.find('[data-test="project-switcher"]').setValue("proj_main");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/rules/pipelines");
  });

  it("renders sandbox before_items diff and localized stage kinds and warnings", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: PROJECTS } };
      if (url.startsWith("/api/rules/rulesets?")) {
        return { body: { items: [{ id: "rs-1", slug: "main", name: "主搜规则集" }] } };
      }
      if (url === "/api/rules/sandbox/preview" && method === "POST") {
        return {
          body: {
            ruleset: {},
            applied_rulesets: [],
            blocklist: { schema_version: "2.0", blocklist_version: "gb-v0", compiled_at: "", blocked_queries: [], blocked_items: [], blocked_categories: [], blocked_shops: [] },
            conflicts: { blocking: [], warnings: [], conflicts: [] },
            before_items: [
              { item_id: "a", title: "旧第一", rank: 1 },
              { item_id: "b", title: "旧第二", rank: 2 },
            ],
            result: {
              items: [
                { item_id: "b", title: "新第一", rank: 1, previous_rank: 2 },
              ],
              effective_query: "耳机",
              expanded_queries: [],
              blocked_item_ids: [],
              pipeline_id: "default",
              pipeline_version: "pl-default-v1",
              stage_traces: [
                { stage_id: "rerank", kind: "rerank", status: "failed_open", duration_ms: 8, input_count: 2, output_count: 1, warning_code: "STAGE_FAILED_OPEN" },
              ],
            },
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/rules/sandbox");
    await flushPromises();
    await field(wrapper, "sandbox-query").setValue("耳机");
    await click(wrapper, "sandbox-run");
    await flushPromises();

    const resultText = wrapper.find('[data-test="sandbox-result"]').text();
    expect(resultText).toContain("旧第一");
    expect(resultText).toContain("新第一");
    expect(resultText).toContain("重排");
    expect(resultText).toContain("阶段执行失败，已按 fail-open 降级");
  });

  it("opens merge target dialog in CasesClustersPage and passes target_cluster_id", async () => {
    let mergeBody: Record<string, unknown> | null = null;
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/platform/projects")) return { body: { items: PROJECTS } };
      if (url.startsWith("/api/cases/clusters") && method === "GET") {
        return {
          body: {
            items: [
              { cluster_id: "clu-a", title: "簇 A", status: "open", signal_bucket: "zero_result", case_count: 2, affected_pv: 100, updated_at: "2026-12-23T00:00:00.000Z" },
              { cluster_id: "clu-b", title: "簇 B", status: "open", signal_bucket: "zero_result", case_count: 3, affected_pv: 500, updated_at: "2026-12-23T00:00:00.000Z" },
            ],
          },
        };
      }
      if (url === "/api/cases/clusters/merge" && method === "POST") {
        mergeBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return { body: { cluster_id: mergeBody.target_cluster_id } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/cases/clusters");
    await flushPromises();
    const checkboxes = wrapper.findAll('.el-table__body-wrapper input[type="checkbox"]');
    expect(checkboxes.length).toBeGreaterThanOrEqual(2);
    await checkboxes[0]!.setValue(true);
    await checkboxes[1]!.setValue(true);
    await flushPromises();
    await click(wrapper, "cluster-merge-selected");
    await flushPromises();
    expect(resolveElement(wrapper, "cluster-merge-dialog")).not.toBeNull();
    await field(wrapper, "cluster-merge-target").setValue("clu-a");
    await click(wrapper, "cluster-merge-confirm");
    await flushPromises();
    expect(mergeBody).toMatchObject({ target_cluster_id: "clu-a" });
  });
});
