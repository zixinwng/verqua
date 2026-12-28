import { flushPromises, DOMWrapper, type VueWrapper } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatTime } from "./utils/format";
import { createTestApp, defaultMockHandler, installFetchMock, mountAt, setControlValue } from "./test/helpers";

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
  const root = wrapper.find(`[data-test="${testId}"]`);
  const target = root.exists() ? root.element : resolveElement(wrapper, testId);
  expect(target, `missing field ${testId}`).not.toBeNull();
  const wrapped = root.exists() ? root : new DOMWrapper(target as Element);
  const tag = (target as Element).tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return wrapped;
  const inner = wrapped.find("input, textarea, select");
  if (inner.exists()) return inner;
  return wrapped;
}

async function setField(wrapper: VueWrapper, testId: string, value: string | boolean) {
  await setControlValue(wrapper, testId, value);
}

async function click(wrapper: VueWrapper, testId: string) {
  const root = wrapper.find(`[data-test="${testId}"]`);
  if (root.exists()) {
    await root.trigger("click");
    return;
  }
  const element = resolveElement(wrapper, testId);
  expect(element, `missing clickable ${testId}`).not.toBeNull();
  await new DOMWrapper(element as Element).trigger("click");
}

function globalText(wrapper: VueWrapper): string {
  return `${wrapper.text()} ${document.body.textContent ?? ""}`;
}

async function switchTab(wrapper: VueWrapper, index: number) {
  const tabs = wrapper.findAll(".el-tabs__item");
  expect(tabs.length).toBeGreaterThanOrEqual(3);
  await tabs[index]!.trigger("click");
  await flushPromises();
}

const ingestKeyFixture = {
  id: "tik_1",
  tenant_id: "tenant-1",
  project_id: "proj_demo_main",
  name: "Web 埋点",
  key_prefix: "vtk_abcdef12",
  created_by: "u1",
  created_at: "2026-12-20T08:00:00.000Z",
  revoked_at: null,
};

function sourceFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: "tms_1",
    tenant_id: "tenant-1",
    project_id: "proj_demo_main",
    name: "仓库拉数（草稿）",
    kind: "http_pull",
    config: { url: "https://pull.example.com/metrics", method: "GET" },
    has_secret: false,
    status: "draft",
    watermark: null,
    last_sync_at: null,
    created_by: "u1",
    created_at: "2026-12-20T08:00:00.000Z",
    updated_at: "2026-12-20T08:00:00.000Z",
    ...overrides,
  };
}

describe("Admin telemetry management page", () => {
  it("lists ingest keys and creates a key with one-time plaintext, copy and SDK snippet", async () => {
    const keys: Array<Record<string, unknown>> = [ingestKeyFixture];
    const listRequests: string[] = [];
    const createdBodies: Array<Record<string, unknown>> = [];
    const revokedIds: string[] = [];
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/telemetry/ingest-keys") && method === "GET") {
        listRequests.push(url);
        return { body: { items: keys } };
      }
      if (url === "/api/telemetry/ingest-keys" && method === "POST" && init.body) {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        createdBodies.push(body);
        const item = {
          ...ingestKeyFixture,
          id: "tik_2",
          name: String(body.name),
          key_prefix: "vtk_oncekey",
          created_at: "2026-12-23T08:00:00.000Z",
        };
        keys.unshift(item);
        return {
          status: 201,
          body: { key: "vtk_once_secret_1234567890", item },
        };
      }
      if (url.startsWith("/api/telemetry/ingest-keys/tik_1") && method === "DELETE") {
        revokedIds.push("tik_1");
        keys[keys.length - 1] = { ...ingestKeyFixture, revoked_at: "2026-12-23T09:00:00.000Z" };
        return { body: { ...ingestKeyFixture, revoked_at: "2026-12-23T09:00:00.000Z" } };
      }
      if (url.startsWith("/api/telemetry/sources") && method === "GET") {
        return { body: { items: [] } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/telemetry");
    await flushPromises();

    expect(wrapper.find("h1").text()).toBe("遥测与埋点");
    expect(wrapper.find('[data-test="admin-telemetry-page"]').exists()).toBe(true);
    expect(listRequests[0]).toContain("project_id=proj_demo_main");
    const keysTab = wrapper.find('[data-test="telemetry-keys-tab"]');
    expect(keysTab.text()).toContain("Web 埋点");
    expect(keysTab.text()).toContain("vtk_abcdef12");
    expect(keysTab.text()).not.toContain("vtk_once_secret_1234567890");

    await click(wrapper, "telemetry-key-create");
    await flushPromises();
    await setField(wrapper, "telemetry-key-name", "新埋点");
    await click(wrapper, "telemetry-key-submit");
    await flushPromises();

    expect(createdBodies).toEqual([{ project_id: "proj_demo_main", name: "新埋点" }]);
    const oneTime = resolveElement(wrapper, "telemetry-key-one-time-dialog");
    expect(oneTime).not.toBeNull();
    const oneTimeText = oneTime?.textContent ?? "";
    expect(oneTimeText).toContain("vtk_once_secret_1234567890");
    expect(oneTimeText).toContain("@verqua/sdk");
    expect(oneTimeText).toContain("createTelemetryClient");
    expect(oneTimeText).toContain("event_name: \"search\"");

    await click(wrapper, "telemetry-key-copy");
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith("vtk_once_secret_1234567890");

    await click(wrapper, "telemetry-key-one-time-close");
    await flushPromises();
    expect(keysTab.text()).toContain("新埋点");

    await click(wrapper, "telemetry-key-revoke-tik_1");
    await flushPromises();
    await click(wrapper, "telemetry-key-revoke-confirm");
    await flushPromises();
    expect(revokedIds).toEqual(["tik_1"]);
  });

  it("renders the in-console tracking integration guide with viewable impression snippet", async () => {
    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/telemetry/ingest-keys") && method === "GET") {
        return { body: { items: [] } };
      }
      if (url.startsWith("/api/telemetry/sources") && method === "GET") {
        return { body: { items: [] } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/telemetry");
    await flushPromises();
    await switchTab(wrapper, 3);

    const guide = wrapper.find('[data-test="telemetry-guide-tab"]');
    expect(guide.exists()).toBe(true);
    expect(guide.text()).toContain("埋点接入指南");
    const basicSnippet = wrapper.find('[data-test="telemetry-guide-basic-snippet"]').text();
    expect(basicSnippet).toContain("createTelemetryClient");
    expect(basicSnippet).toContain('event_name: "search"');
    const viewabilitySnippet = wrapper
      .find('[data-test="telemetry-guide-viewability-snippet"]')
      .text();
    expect(viewabilitySnippet).toContain("createViewableImpressionTracker");
    expect(viewabilitySnippet).toContain("traceId: serp.trace_id");
    expect(viewabilitySnippet).toContain("itemId: item.item_id");
    expect(viewabilitySnippet).toContain("rank: index + 1");
    expect(viewabilitySnippet).toContain("dwellMs: 300");
    const metricsSnippet = wrapper.find('[data-test="telemetry-guide-metrics-snippet"]').text();
    expect(metricsSnippet).toContain("/v1/telemetry/metrics/items");
  });

  it("creates, edits, activates and deletes draft sources", async () => {
    const sources = [sourceFixture()];
    const sourceListRequests: string[] = [];
    const createdBodies: Array<Record<string, unknown>> = [];
    const patchBodies: Array<Record<string, unknown>> = [];
    const deletedIds: string[] = [];
    const activatedIds: string[] = [];

    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/telemetry/ingest-keys") && method === "GET") {
        return { body: { items: [] } };
      }
      if (url.startsWith("/api/telemetry/sources?") && method === "GET") {
        sourceListRequests.push(url);
        return { body: { items: sources } };
      }
      if (url === "/api/telemetry/sources" && method === "POST" && init.body) {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        createdBodies.push(body);
        const created = sourceFixture({
          id: "tms_new",
          name: String(body.name),
          config: body.config,
        });
        sources.push(created);
        return { status: 201, body: created };
      }
      if (url === "/api/telemetry/sources/tms_1" && method === "PATCH" && init.body) {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        patchBodies.push(body);
        return { body: { ...sources[0], name: body.name, config: body.config } };
      }
      if (url === "/api/telemetry/sources/tms_1" && method === "DELETE") {
        deletedIds.push("tms_1");
        return { body: { id: "tms_1", deleted: true } };
      }
      if (url === "/api/telemetry/sources/tms_1/activate" && method === "POST") {
        activatedIds.push("tms_1");
        return {
          status: 201,
          body: {
            change_request: {
              id: "chr_act_1",
              title: "Activate telemetry source 仓库拉数（草稿）",
              status: "pending",
            },
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/telemetry");
    await flushPromises();
    await switchTab(wrapper, 1);

    expect(wrapper.find(".el-tabs__item.is-active").text()).toBe("外部拉数源");
    expect(sourceListRequests[0]).toContain("project_id=proj_demo_main");
    expect(wrapper.find('[data-test="telemetry-sources-tab"]').text()).toContain(
      "仓库拉数（草稿）",
    );

    await click(wrapper, "telemetry-source-create");
    await flushPromises();
    await setField(wrapper, "telemetry-source-name", "新拉数源");
    await setField(wrapper, "telemetry-source-url", "https://pull.example.com/new");
    await click(wrapper, "telemetry-source-submit");
    await flushPromises();
    expect(createdBodies[0]).toMatchObject({
      project_id: "proj_demo_main",
      name: "新拉数源",
      kind: "http_pull",
      config: { url: "https://pull.example.com/new", method: "GET" },
    });

    await click(wrapper, "telemetry-source-edit-tms_1");
    await flushPromises();
    await setField(wrapper, "telemetry-source-url", "https://pull.example.com/v2");
    await click(wrapper, "telemetry-source-submit");
    await flushPromises();
    expect(patchBodies).toHaveLength(1);
    expect(patchBodies[0]).toMatchObject({
      name: "仓库拉数（草稿）",
      config: { url: "https://pull.example.com/v2", method: "GET" },
    });

    await click(wrapper, "telemetry-source-activate-tms_1");
    await flushPromises();
    expect(activatedIds).toEqual(["tms_1"]);
    const notice = wrapper.find('[data-test="telemetry-approval-notice"]');
    expect(notice.exists()).toBe(true);
    expect(notice.text()).toContain("生产变更审批");
    expect(
      wrapper.find('[data-test="telemetry-approval-link"]').attributes("href"),
    ).toBe("/inbox?category=change_request");

    await click(wrapper, "telemetry-source-more-tms_1");
    await flushPromises();
    await click(wrapper, "telemetry-source-delete-tms_1");
    await flushPromises();
    await click(wrapper, "telemetry-source-delete-confirm");
    await flushPromises();
    expect(deletedIds).toEqual(["tms_1"]);
  });

  it("submits update, disable and sync change requests for active sources and views sync runs", async () => {
    const activeSource = sourceFixture({
      id: "tms_2",
      name: "线上拉数源",
      status: "active",
      config: { url: "https://pull.example.com/active", method: "GET" },
      has_secret: true,
      watermark: "2026-12-21T00:00:00.000Z",
    });
    const updateBodies: Array<Record<string, unknown>> = [];
    const disabledIds: string[] = [];
    const syncBodies: Array<Record<string, unknown>> = [];
    const syncRunRequests: string[] = [];

    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/telemetry/ingest-keys") && method === "GET") {
        return { body: { items: [] } };
      }
      if (url.startsWith("/api/telemetry/sources?") && method === "GET") {
        return { body: { items: [activeSource] } };
      }
      if (url === "/api/telemetry/sources/tms_2/update" && method === "POST" && init.body) {
        updateBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return {
          status: 201,
          body: { change_request: { id: "chr_update_1", title: "Update telemetry source", status: "pending" } },
        };
      }
      if (url === "/api/telemetry/sources/tms_2/disable" && method === "POST") {
        disabledIds.push("tms_2");
        return {
          status: 201,
          body: { change_request: { id: "chr_disable_1", title: "Disable telemetry source", status: "pending" } },
        };
      }
      if (url === "/api/telemetry/sources/tms_2/sync" && method === "POST" && init.body) {
        syncBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return {
          status: 201,
          body: { change_request: { id: "chr_sync_1", title: "Sync telemetry source", status: "pending" } },
        };
      }
      if (url === "/api/telemetry/sources/tms_2/sync-runs" && method === "GET") {
        syncRunRequests.push(url);
        return {
          body: {
            items: [
              {
                id: "tsr_1",
                tenant_id: "tenant-1",
                project_id: "proj_demo_main",
                source_id: "tms_2",
                change_request_id: "chr_9",
                status: "success",
                window_from: "2026-12-20T00:00:00.000Z",
                window_to: "2026-12-21T00:00:00.000Z",
                granularity: "day",
                rows_upserted: 42,
                watermark: "2026-12-21T00:00:00.000Z",
                error: null,
                started_at: "2026-12-21T00:01:00.000Z",
                finished_at: "2026-12-21T00:01:05.000Z",
              },
              {
                id: "tsr_2",
                tenant_id: "tenant-1",
                project_id: "proj_demo_main",
                source_id: "tms_2",
                change_request_id: "chr_10",
                status: "failed",
                window_from: "2026-12-21T00:00:00.000Z",
                window_to: "2026-12-22T00:00:00.000Z",
                granularity: "day",
                rows_upserted: 0,
                watermark: null,
                error: "pull timeout",
                started_at: "2026-12-22T00:01:00.000Z",
                finished_at: "2026-12-22T00:01:10.000Z",
              },
            ],
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/telemetry");
    await flushPromises();
    await switchTab(wrapper, 1);
    const sourcesTab = wrapper.find('[data-test="telemetry-sources-tab"]');
    expect(sourcesTab.text()).toContain("线上拉数源");

    await click(wrapper, "telemetry-source-edit-tms_2");
    await flushPromises();
    await setField(wrapper, "telemetry-source-url", "https://pull.example.com/active-v2");
    await click(wrapper, "telemetry-source-submit");
    await flushPromises();
    expect(updateBodies).toHaveLength(1);
    expect(updateBodies[0]).toMatchObject({
      config: { url: "https://pull.example.com/active-v2", method: "GET" },
    });
    expect(wrapper.find('[data-test="telemetry-approval-notice"]').text()).toContain(
      "生产变更审批",
    );

    await click(wrapper, "telemetry-source-disable-tms_2");
    await flushPromises();
    expect(disabledIds).toEqual(["tms_2"]);

    await click(wrapper, "telemetry-source-more-tms_2");
    await flushPromises();
    await click(wrapper, "telemetry-source-sync-tms_2");
    await flushPromises();
    await setField(wrapper, "telemetry-sync-from", "2026-12-20T00:00:00.000Z");
    await setField(wrapper, "telemetry-sync-to", "2026-12-21T00:00:00.000Z");
    await setField(wrapper, "telemetry-sync-granularity", "hour");
    await click(wrapper, "telemetry-sync-submit");
    await flushPromises();
    expect(syncBodies).toEqual([
      {
        from: "2026-12-20T00:00:00.000Z",
        to: "2026-12-21T00:00:00.000Z",
        granularity: "hour",
      },
    ]);

    await click(wrapper, "telemetry-source-more-tms_2");
    await flushPromises();
    await click(wrapper, "telemetry-source-runs-tms_2");
    await flushPromises();
    expect(syncRunRequests).toEqual(["/api/telemetry/sources/tms_2/sync-runs"]);
    const runsText = globalText(wrapper);
    expect(runsText).toContain("成功");
    expect(runsText).toContain("失败");
    expect(runsText).toContain("42");
    expect(runsText).toContain("2026-12-21T00:00:00.000Z");
    expect(runsText).toContain("pull timeout");
  });

  it("explores query metrics with provenance and renders known=false as no data", async () => {
    const metricRequests: string[] = [];
    const updatedAt = "2026-12-21T06:00:00.000Z";
    const hash = "a".repeat(64);

    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/telemetry/ingest-keys") && method === "GET") {
        return { body: { items: [] } };
      }
      if (url.startsWith("/api/telemetry/sources") && method === "GET") {
        return { body: { items: [] } };
      }
      if (url.startsWith("/api/telemetry/metrics/queries") && method === "GET") {
        metricRequests.push(url);
        return {
          body: {
            items: [
              {
                query_hash: "b".repeat(64),
                query: "降噪耳机",
                granularity: "hour",
                known: true,
                buckets: [
                  {
                    bucket_start: "2026-12-20T08:00:00.000Z",
                    pv: 1000,
                    zero_result_count: 50,
                    clicks: 120,
                    conversions: 30,
                    ctr: 0.12,
                    cvr: 0.03,
                    zero_result_rate: 0.05,
                    source: "embedded",
                    updated_at: updatedAt,
                  },
                ],
                provenance: { sources: ["embedded"], updated_at: updatedAt },
              },
              {
                query_hash: hash,
                query: "未知查询",
                granularity: "hour",
                known: false,
                buckets: [],
                provenance: { sources: [], updated_at: null },
              },
            ],
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/admin/telemetry");
    await flushPromises();
    await switchTab(wrapper, 2);
    expect(wrapper.find(".el-tabs__item.is-active").text()).toBe("查询指标探查");

    await setField(wrapper, "telemetry-metrics-query", "降噪耳机");
    await setField(wrapper, "telemetry-metrics-from", "2026-12-20T00:00:00.000Z");
    await setField(wrapper, "telemetry-metrics-to", "2026-12-21T00:00:00.000Z");
    await setField(wrapper, "telemetry-metrics-granularity", "hour");
    await click(wrapper, "telemetry-metrics-submit");
    await flushPromises();

    expect(metricRequests).toHaveLength(1);
    const parsed = new URL(metricRequests[0]!, "http://localhost");
    expect(parsed.searchParams.get("project_id")).toBe("proj_demo_main");
    expect(parsed.searchParams.get("query")).toBe("降噪耳机");
    expect(parsed.searchParams.get("from")).toBe("2026-12-20T00:00:00.000Z");
    expect(parsed.searchParams.get("to")).toBe("2026-12-21T00:00:00.000Z");
    expect(parsed.searchParams.get("granularity")).toBe("hour");

    const results = wrapper.find('[data-test="telemetry-metrics-results"]');
    expect(results.exists()).toBe(true);
    const items = results.findAll('[data-test="telemetry-metric-item"]');
    expect(items).toHaveLength(2);
    const knownText = items[0]!.text();
    expect(knownText).toContain("1000");
    expect(knownText).toContain("12.00%");
    expect(knownText).toContain("3.00%");
    expect(knownText).toContain("5.00%");
    expect(knownText).toContain("embedded");
    expect(knownText).toContain(formatTime(updatedAt));
    expect(knownText).toContain("source");
    expect(knownText).toContain("known");
    expect(knownText).toContain("updated_at");

    const unknownItem = items[1]!;
    expect(unknownItem.find('[data-test="telemetry-metrics-unknown"]').text()).toContain(
      "无数据",
    );
    expect(unknownItem.text()).toContain("known: false");
    expect(unknownItem.text()).not.toContain("0.00%");
  });
});
