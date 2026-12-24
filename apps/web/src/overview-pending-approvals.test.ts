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

function installOverviewMock() {
  const requestedUrls: string[] = [];
  const fetchMock = installFetchMock((url) => {
    requestedUrls.push(url);
    if (url.startsWith("/api/rules/pipeline/releases")) {
      return {
        body: {
          items: [
            { id: "plv_1", pipeline_version: "pl-main-v2", status: "pending_approval" },
            { id: "plv_2", pipeline_version: "pl-main-v3", status: "pending_approval" },
            { id: "plv_3", pipeline_version: "pl-main-v1", status: "active" },
          ],
        },
      };
    }
    if (url.startsWith("/api/rules/releases")) {
      return {
        body: {
          items: [
            { id: "rel_1", ruleset_version: "rp-main-v4", status: "pending_approval" },
            { id: "rel_2", ruleset_version: "rp-main-v3", status: "draft" },
          ],
        },
      };
    }
    if (url.startsWith("/api/platform/change-requests")) {
      return {
        body: {
          items: [
            { id: "chr_1", status: "pending", kind: "telemetry.source.activate" },
            { id: "chr_2", status: "pending", kind: "telemetry.source.sync" },
          ],
        },
      };
    }
    return defaultMockHandler(url);
  });
  return { fetchMock, requestedUrls };
}

describe("overview pending approvals aggregate", () => {
  it("combines pending rule releases and admin change requests with clear links", async () => {
    const { requestedUrls } = installOverviewMock();
    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");
    await flushPromises();

    const row = wrapper.find('[data-test="inbox-pending-approvals"]');
    expect(row.exists()).toBe(true);
    expect(row.text()).toContain("待审批发布与变更");
    expect(row.text()).toContain("5");
    expect(row.find('[data-test="inbox-approvals-total"]').text()).toContain("5");
    expect(row.find('[data-test="inbox-approvals-releases-link"]').attributes("href")).toBe(
      "/rules/releases",
    );
    expect(
      row.find('[data-test="inbox-approvals-change-requests-link"]').attributes("href"),
    ).toBe("/admin/approvals");
    expect(row.text()).toContain("规则发布 3");
    expect(row.text()).toContain("变更审批 2");
    expect(wrapper.find(".overview__pending").text()).toContain("5");

    expect(
      requestedUrls.some(
        (url) =>
          url.startsWith("/api/rules/pipeline/releases") &&
          url.includes("status=pending_approval"),
      ),
    ).toBe(true);
    expect(
      requestedUrls.some(
        (url) =>
          url.startsWith("/api/rules/releases") &&
          !url.startsWith("/api/rules/releases/") &&
          url.includes("status=pending_approval"),
      ),
    ).toBe(true);
    expect(
      requestedUrls.some(
        (url) =>
          url.startsWith("/api/platform/change-requests") && url.includes("status=pending"),
      ),
    ).toBe(true);
  });

  it("hides admin change requests and skips the API call for non-admin roles", async () => {
    const { fetchMock } = installOverviewMock();
    const ctx = createTestApp({ role: "editor" });
    const wrapper = await mountAt(ctx, "/overview");
    await flushPromises();

    const row = wrapper.find('[data-test="inbox-pending-approvals"]');
    expect(row.exists()).toBe(true);
    expect(row.text()).toContain("待审批发布与变更");
    expect(row.find('[data-test="inbox-approvals-total"]').text()).toContain("3");
    expect(row.text()).toContain("规则发布 3");
    expect(row.text()).not.toContain("变更审批");
    expect(row.find('[data-test="inbox-approvals-change-requests-link"]').exists()).toBe(false);
    expect(row.find('[data-test="inbox-approvals-releases-link"]').attributes("href")).toBe(
      "/rules/releases",
    );
    expect(wrapper.find(".overview__pending").text()).toContain("3");

    const calledChangeRequests = fetchMock.mock.calls.some(([url]) =>
      String(url).startsWith("/api/platform/change-requests"),
    );
    expect(calledChangeRequests).toBe(false);
  });
});
