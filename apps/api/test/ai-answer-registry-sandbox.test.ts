import { describe, expect, it } from "vitest";
import { signSessionToken } from "@verqua/platform";
import { createApi } from "../src/index.js";
import { seedTenant, TEST_ENCRYPTION_KEY, TEST_SESSION_SECRET } from "./helpers.js";

describe("Search AI Answer prompt registry, approval policy, inbox & batch sandbox (AA-03)", () => {
  async function setup() {
    const api = await createApi({
      sqlite: ":memory:",
      sessionSecret: TEST_SESSION_SECRET,
      encryptionKey: TEST_ENCRYPTION_KEY,
    });
    const seeded = await seedTenant(api.db);
    const ownerHeaders = {
      authorization: `Bearer ${seeded.token}`,
      "content-type": "application/json",
    };

    // Second reviewer user inside same tenant
    await api.db.run(
      "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
      ["usr_reviewer_2", "rev2@test.dev", "Reviewer 2", "x", new Date().toISOString()],
    );
    await api.db.run(
      "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
      ["mem_rev_2", seeded.tenantId, "usr_reviewer_2", "admin", new Date().toISOString()],
    );
    const revToken = await signSessionToken(
      { userId: "usr_reviewer_2", tenantId: seeded.tenantId, role: "admin" },
      TEST_SESSION_SECRET,
    );
    const reviewerHeaders = {
      authorization: `Bearer ${revToken}`,
      "content-type": "application/json",
    };

    const projRes = await api.app.request("/api/platform/projects", {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({
        name: "Prompt Registry Project",
        slug: "prompt-reg",
        is_default: true,
        ai_capabilities: { search_ai_answer: true },
      }),
    });
    const project = ((await projRes.json()) as { item: { id: string } }).item;

    await api.app.request(`/api/ai-answer/projects/${project.id}/sources`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({
        name: "FAQ KB",
        slug: "faq-kb",
        source_type: "external_http_retriever",
        config: {
          entries: [
            {
              id: "kb_1",
              title: "耳机降噪指南",
              snippet: "主动降噪深度建议在 40dB 以上。",
              keywords: ["降噪", "耳机", "对比"],
            },
          ],
        },
      }),
    });

    const profRes = await api.app.request(`/api/ai-answer/projects/${project.id}/profiles`, {
      method: "POST",
      headers: ownerHeaders,
      body: JSON.stringify({ name: "Main", slug: "main" }),
    });
    const profile = ((await profRes.json()) as { item: { id: string } }).item;
    return { api, ownerHeaders, reviewerHeaders, project, profile };
  }

  it("enforces dual_review self-approval block, shows in inbox, publishes, rolls back, and diffs versions", async () => {
    const { api, ownerHeaders, reviewerHeaders, project, profile } = await setup();
    try {
      const v1Res = await api.app.request(
        `/api/ai-answer/projects/${project.id}/profiles/${profile.id}/versions`,
        {
          method: "POST",
          headers: ownerHeaders,
          body: JSON.stringify({ system_prompt: "Line 1\nLine 2" }),
        },
      );
      expect(v1Res.status).toBe(201);
      const v1 = ((await v1Res.json()) as { item: { id: string; version: string } }).item;
      expect(v1.version).toBe("ap-main-v1");

      // Submit v1 -> pending_approval
      const sub1 = await api.app.request(
        `/api/ai-answer/projects/${project.id}/profiles/${profile.id}/versions/${v1.id}/submit`,
        { method: "POST", headers: ownerHeaders },
      );
      expect(sub1.status).toBe(200);
      expect(await sub1.json()).toMatchObject({ auto_admitted: false, item: { status: "pending_approval" } });

      // Inbox shows it for reviewer (can_act: true) and blocks submitter (can_act: false)
      const ownerInbox = await api.app.request(`/api/inbox/items?project_id=${project.id}`, {
        headers: ownerHeaders,
      });
      const ownerInboxBody = (await ownerInbox.json()) as {
        items: Array<{ sub_type: string; can_act: boolean; cannot_act_reason?: string }>;
      };
      const aaInboxOwner = ownerInboxBody.items.find((i) => i.sub_type === "ai_answer_version");
      expect(aaInboxOwner?.can_act).toBe(false);
      expect(aaInboxOwner?.cannot_act_reason).toBe("dual_review_self_submitted");

      // dual_review blocks self-approval
      const selfApp = await api.app.request(
        `/api/ai-answer/projects/${project.id}/profiles/${profile.id}/versions/${v1.id}/approve`,
        { method: "POST", headers: ownerHeaders, body: JSON.stringify({}) },
      );
      expect(selfApp.status).toBe(403);
      expect(await selfApp.json()).toMatchObject({ error: "self_approval_forbidden" });

      // Second reviewer approves & activates v1
      const revApp = await api.app.request(
        `/api/ai-answer/projects/${project.id}/profiles/${profile.id}/versions/${v1.id}/approve`,
        { method: "POST", headers: reviewerHeaders, body: JSON.stringify({ review_note: "LGTM" }) },
      );
      expect(revApp.status).toBe(200);

      const pub1 = await api.app.request(
        `/api/ai-answer/projects/${project.id}/profiles/${profile.id}/versions/${v1.id}/publish`,
        { method: "POST", headers: reviewerHeaders, body: JSON.stringify({ target: "active" }) },
      );
      expect(pub1.status).toBe(200);
      expect(((await pub1.json()) as { item: { status: string } }).item.status).toBe("active");

      // Eligible options includes ai_answer_versions for opted-in project
      const eligRes = await api.app.request(
        `/api/rules/eligible-options?project_id=${project.id}`,
        { headers: ownerHeaders },
      );
      const eligBody = (await eligRes.json()) as {
        ai_answer_versions?: Array<{ version: string; status: string }>;
      };
      expect(eligBody.ai_answer_versions?.[0]).toMatchObject({
        version: "ap-main-v1",
        status: "active",
      });

      // Switch to self_review and create v2
      await api.app.request(`/api/platform/projects/${project.id}`, {
        method: "PATCH",
        headers: ownerHeaders,
        body: JSON.stringify({ approval_policy: { mode: "self_review" } }),
      });

      const v2Res = await api.app.request(
        `/api/ai-answer/projects/${project.id}/profiles/${profile.id}/versions`,
        {
          method: "POST",
          headers: ownerHeaders,
          body: JSON.stringify({ system_prompt: "Line 1\nLine 3" }),
        },
      );
      const v2 = ((await v2Res.json()) as { item: { id: string; version: string } }).item;
      expect(v2.version).toBe("ap-main-v2");

      // Diff against active (v1)
      const diffRes = await api.app.request(
        `/api/ai-answer/projects/${project.id}/profiles/${profile.id}/versions/${v2.id}/diff?against=active`,
        { headers: ownerHeaders },
      );
      const diffBody = (await diffRes.json()) as {
        base_version: string;
        target_version: string;
        changed_count: number;
      };
      expect(diffBody).toMatchObject({
        base_version: "ap-main-v1",
        target_version: "ap-main-v2",
      });
      expect(diffBody.changed_count).toBeGreaterThanOrEqual(1);

      // Submit, self-approve, publish v2, then rollback to v1
      await api.app.request(
        `/api/ai-answer/projects/${project.id}/profiles/${profile.id}/versions/${v2.id}/submit`,
        { method: "POST", headers: ownerHeaders },
      );
      const selfAppOk = await api.app.request(
        `/api/ai-answer/projects/${project.id}/profiles/${profile.id}/versions/${v2.id}/approve`,
        { method: "POST", headers: ownerHeaders, body: JSON.stringify({}) },
      );
      expect(selfAppOk.status).toBe(200);
      await api.app.request(
        `/api/ai-answer/projects/${project.id}/profiles/${profile.id}/versions/${v2.id}/publish`,
        { method: "POST", headers: ownerHeaders, body: JSON.stringify({ target: "active" }) },
      );
      const rb = await api.app.request(
        `/api/ai-answer/projects/${project.id}/profiles/${profile.id}/versions/${v1.id}/rollback`,
        { method: "POST", headers: ownerHeaders },
      );
      expect(rb.status).toBe(200);
      expect(((await rb.json()) as { item: { status: string; version: string } }).item).toMatchObject({
        status: "active",
        version: "ap-main-v1",
      });

      // Batch sandbox A/B compare
      const cmpRes = await api.app.request(
        `/api/ai-answer/projects/${project.id}/sandbox/compare`,
        {
          method: "POST",
          headers: ownerHeaders,
          body: JSON.stringify({
            queries: ["降噪耳机怎么选", "降噪耳机对比"],
            left: { version_id: v1.id, label: "v1" },
            right: { version_id: v2.id, label: "v2" },
          }),
        },
      );
      expect(cmpRes.status).toBe(200);
      const cmpBody = (await cmpRes.json()) as {
        summary: { total_queries: number };
        items: Array<{ left: { scorecard: { overall: number } }; right: { scorecard: { overall: number } } }>;
      };
      expect(cmpBody.summary.total_queries).toBe(2);
      expect(cmpBody.items[0]?.left.scorecard.overall).toBeGreaterThan(0);
    } finally {
      await api.close();
    }
  });
});
