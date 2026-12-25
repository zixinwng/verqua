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

function makeItems() {
  return [
    {
      id: "guardrail:al_1",
      category: "guardrail",
      sub_type: "guardrail_alert",
      priority: "P0",
      title: "排序实验 · zero_result_guardrail",
      summary: "零结果率突破阈值",
      project_id: "proj_demo_main",
      project_name: "主搜",
      submitted_by: "system",
      created_at: "2026-12-25T10:00:00.000Z",
      status: "open",
      can_act: true,
      target_route: "/experiments/exp_1",
      meta: {
        alert_id: "al_1",
        experiment_id: "exp_1",
        experiment_name: "排序实验",
        alert_type: "zero_result_guardrail",
        severity: "critical",
        variant_key: "treatment",
        suggested_conclusion: "rollback",
        details: { auto_paused: false },
      },
    },
    {
      id: "release:rp-main-v2",
      category: "release",
      sub_type: "ruleset_release",
      priority: "P1",
      title: "rp-main-v2",
      summary: "main (pending_approval)",
      project_id: "proj_demo_main",
      project_name: "主搜",
      submitted_by: "u_other",
      created_at: "2026-12-25T09:00:00.000Z",
      status: "pending_approval",
      can_act: true,
      target_route: "/rules/releases?tab=rulesets&ruleset_version=rp-main-v2",
      meta: {
        ruleset_id: "rs_1",
        ruleset_slug: "main",
        ruleset_version: "rp-main-v2",
        target: "trafficlab",
        gate_verdict: "pass",
        conflict_count: 0,
        approval_policy_mode: "dual_review",
      },
    },
    {
      id: "release:rp-self-v3",
      category: "release",
      sub_type: "ruleset_release",
      priority: "P1",
      title: "rp-self-v3",
      summary: "main (pending_approval)",
      project_id: "proj_demo_main",
      project_name: "主搜",
      submitted_by: "u1",
      created_at: "2026-12-25T08:00:00.000Z",
      status: "pending_approval",
      can_act: false,
      cannot_act_reason: "dual_review_self_submitted",
      target_route: "/rules/releases?tab=rulesets&ruleset_version=rp-self-v3",
      meta: {
        ruleset_id: "rs_1",
        ruleset_slug: "main",
        ruleset_version: "rp-self-v3",
        target: "trafficlab",
        approval_policy_mode: "dual_review",
      },
    },
    {
      id: "autopilot:apr_1",
      category: "autopilot",
      sub_type: "autopilot_run",
      priority: "P2",
      title: "高 PV 零结果簇",
      summary: "autopilot (awaiting_adoption)",
      project_id: "proj_demo_main",
      project_name: "主搜",
      submitted_by: "ai",
      created_at: "2026-12-25T07:00:00.000Z",
      status: "awaiting_adoption",
      can_act: true,
      target_route: "/overview/autopilot?cluster_id=clu_1",
      meta: {
        run_id: "apr_1",
        source_cluster_id: "clu_1",
        autopilot_status: "awaiting_adoption",
      },
    },
  ];
}

function makeSummary(items: ReturnType<typeof makeItems>) {
  const counts = {
    guardrail: items.filter((i) => i.category === "guardrail").length,
    release: items.filter((i) => i.category === "release").length,
    change_request: items.filter((i) => i.category === "change_request").length,
    autopilot: items.filter((i) => i.category === "autopilot").length,
  };
  return {
    total_pending: items.length,
    urgent_count: counts.guardrail,
    counts,
    degraded_categories: [],
    updated_at: "2026-12-25T10:05:00.000Z",
  };
}

describe("approval inbox bell and /inbox workspace", () => {
  it("renders danger badge for P0 alerts, accent badge for P1/P2 only, and hides badge at 0", async () => {
    let currentItems = makeItems();
    installFetchMock((url) => {
      if (url.startsWith("/api/inbox/summary")) {
        return { body: makeSummary(currentItems) };
      }
      if (url.startsWith("/api/inbox/items")) {
        return { body: { items: currentItems, total: currentItems.length, counts: makeSummary(currentItems).counts, degraded_categories: [] } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/overview");
    await flushPromises();

    const badge = wrapper.find('[data-test="topnav-inbox-badge"]');
    expect(badge.exists()).toBe(true);
    expect(badge.text()).toBe("4");
    expect(badge.classes()).toContain("sl-inbox-badge--danger");

    await wrapper.find('[data-test="topnav-inbox-trigger"]').trigger("click");
    await flushPromises();
    expect(ctx.router.currentRoute.value.path).toBe("/inbox");
    expect(wrapper.find('[data-test="topnav-inbox-trigger"]').classes()).toContain("is-active");
    expect(wrapper.find(".sl-aside").exists()).toBe(false);

    // P1/P2 only -> accent badge
    currentItems = currentItems.filter((i) => i.category !== "guardrail");
    await ctx.router.push("/overview");
    await flushPromises();
    expect(wrapper.find('[data-test="topnav-inbox-badge"]').classes()).toContain("sl-inbox-badge--accent");
    expect(wrapper.find('[data-test="topnav-inbox-badge"]').text()).toBe("3");

    // Zero pending -> badge hidden
    currentItems = [];
    await ctx.router.push("/inbox");
    await flushPromises();
    expect(wrapper.find('[data-test="topnav-inbox-badge"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="inbox-empty-main"]').exists()).toBe(true);
  });

  it("supports deep link, keyboard arrows, dual_review lock, in-place approve, pause dialog, and auto-advance", async () => {
    let items = makeItems();
    const calls: string[] = [];

    installFetchMock((url, init) => {
      const method = init.method ?? "GET";
      if (url.startsWith("/api/inbox/summary")) {
        return { body: makeSummary(items) };
      }
      if (url.startsWith("/api/inbox/items")) {
        const cat = new URL(url, "http://localhost").searchParams.get("category") ?? "all";
        const filtered = cat === "all" ? items : items.filter((i) => i.category === cat);
        return { body: { items: filtered, total: filtered.length, counts: makeSummary(items).counts, degraded_categories: [] } };
      }
      if (url.startsWith("/api/rules/releases/rp-main-v2/approve") && method === "POST") {
        calls.push("approve:rp-main-v2");
        items = items.filter((i) => i.id !== "release:rp-main-v2");
        return { body: {} };
      }
      if (url.startsWith("/api/rules/releases/")) {
        return { body: { ruleset_version: "rp-main-v2", status: "pending_approval", conflict_summary: { blocking: [], conflicts: [] } } };
      }
      if (url.startsWith("/api/experiments/alerts/al_1/pause-experiment") && method === "POST") {
        calls.push("pause:al_1");
        items = items.filter((i) => i.id !== "guardrail:al_1");
        return { body: {} };
      }
      if (url.startsWith("/api/rules/autopilot/runs/apr_1/adopt") && method === "POST") {
        calls.push("adopt:apr_1");
        items = items.filter((i) => i.id !== "autopilot:apr_1");
        return { body: {} };
      }
      if (url.startsWith("/api/rules/autopilot/runs/apr_1")) {
        return { body: { run_id: "apr_1", status: "awaiting_adoption", source: {}, cluster_context: { cluster_id: "clu_1", root_cause_summary: "零结果问题" }, preview_snapshot: null } };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp();
    const wrapper = await mountAt(ctx, "/inbox?category=release&item_id=release:rp-main-v2");
    await flushPromises();

    // Deep-linked release selected
    expect(wrapper.find('[data-test="inbox-release-panel"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="inbox-release-approve"]').attributes("disabled")).toBeUndefined();

    // Approve advances to self-submitted release which is locked under dual_review
    await wrapper.find('[data-test="inbox-release-approve"]').trigger("click");
    await flushPromises();
    expect(calls).toContain("approve:rp-main-v2");
    expect(wrapper.find('[data-test="topnav-inbox-badge"]').text()).toBe("3");
    expect(wrapper.find('[data-test="inbox-release-cannot-act"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="inbox-release-approve"]').attributes("disabled")).toBeDefined();

    // Switch to all tab and traverse with keyboard ArrowDown
    await wrapper.find('[data-test="inbox-tab-all"]').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="inbox-guardrail-panel"]').exists()).toBe(true);

    // Pause experiment requires reason in centered dialog
    await wrapper.find('[data-test="inbox-guardrail-pause"]').trigger("click");
    await flushPromises();
    const reasonEl = wrapper.find('[data-test="inbox-guardrail-pause-reason"]');
    const reasonInput = ["TEXTAREA", "INPUT"].includes(reasonEl.element.tagName)
      ? reasonEl
      : reasonEl.find("textarea, input");
    await reasonInput.setValue("零结果率越界止血");
    await wrapper.find('[data-test="inbox-guardrail-pause-confirm"]').trigger("click");
    await flushPromises();
    expect(calls).toContain("pause:al_1");
    expect(wrapper.find('[data-test="topnav-inbox-badge"]').text()).toBe("2");

    // Keyboard ArrowDown moves from self-submitted release to autopilot
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    await flushPromises();
    expect(wrapper.find('[data-test="inbox-autopilot-panel"]').exists()).toBe(true);

    await wrapper.find('[data-test="inbox-autopilot-primary"]').trigger("click");
    await flushPromises();
    expect(calls).toContain("adopt:apr_1");
    expect(wrapper.find('[data-test="topnav-inbox-badge"]').text()).toBe("1");
  });

  it("hides change_request tab for editors and stays silent with no 403", async () => {
    installFetchMock((url) => {
      if (url.startsWith("/api/inbox/summary")) {
        return {
          body: {
            total_pending: 0,
            urgent_count: 0,
            counts: { guardrail: 0, release: 0, change_request: 0, autopilot: 0 },
            degraded_categories: [],
            updated_at: "2026-12-25T10:05:00.000Z",
          },
        };
      }
      if (url.startsWith("/api/inbox/items")) {
        return {
          body: {
            items: [],
            total: 0,
            counts: { guardrail: 0, release: 0, change_request: 0, autopilot: 0 },
            degraded_categories: [],
          },
        };
      }
      return defaultMockHandler(url);
    });

    const ctx = createTestApp({ role: "editor" });
    const wrapper = await mountAt(ctx, "/inbox");
    await flushPromises();

    expect(wrapper.find('[data-test="inbox-tab-change_request"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="topnav-inbox-badge"]').exists()).toBe(false);
  });
});
