import { beforeEach, describe, expect, it } from "vitest";
import { DomainEventBus, type PlatformDatabase } from "@verqua/platform";
import {
  CasesService,
  createCasesRoutes,
  trackForRootCause,
} from "../src/index.js";
import {
  PROJECT_ID,
  TENANT_ID,
  TEST_SESSION_SECRET,
  ownerToken,
  postJson,
  setupCasesDb,
} from "./helpers.js";

const owner = { type: "user" as const, id: "u1", userId: "u1" };

describe("root-cause disposition routing, tickets, QuerySet and exports", () => {
  let db: PlatformDatabase;
  let bus: DomainEventBus;
  let service: CasesService;

  beforeEach(async () => {
    db = await setupCasesDb();
    bus = new DomainEventBus({ db });
    service = new CasesService({ db, eventBus: bus });
  });

  async function seededCluster(category: "ranking" | "recall" | "data" | "frontend" | "synonym" | "tokenization" | "other", withSnapshot = true) {
    await service.ingestBadcases(TENANT_ID, {
      project_id: PROJECT_ID,
      items: [
        {
          query: "降噪耳机",
          affected_pv: 1200,
          severity: "high",
          signal_type: "low_relevance",
          ...(withSnapshot
            ? {
                snapshot_items: [
                  { item_id: "sku_pos", title: "主动降噪耳机", rank: 1, score: 0.92, category: "数码", price: 299, grade: 3 },
                  { item_id: "sku_neg", title: "耳机收纳盒", rank: 2, score: 0.31, category: "配件", price: 19, grade: 1 },
                ],
              }
            : {}),
        },
      ],
    });
    const cluster = (await service.listClusters(TENANT_ID, { project_id: PROJECT_ID }))[0]!;
    await service.confirmClusterAttribution(
      TENANT_ID,
      cluster.cluster_id,
      {
        root_cause_category: category,
        severity: "high",
        root_cause_summary: `人工确认 ${category}`,
        recommendation: "建议修复",
        assignee_id: "u_owner",
      },
      owner,
    );
    return cluster;
  }

  it("maps all root causes to the correct disposition track", () => {
    expect(trackForRootCause("synonym")).toBe("rules");
    expect(trackForRootCause("tokenization")).toBe("rules");
    expect(trackForRootCause("ranking")).toBe("model");
    expect(trackForRootCause("recall")).toBe("model");
    expect(trackForRootCause("data")).toBe("data_engineering");
    expect(trackForRootCause("frontend")).toBe("data_engineering");
    expect(trackForRootCause("other")).toBe("data_engineering");
    expect(trackForRootCause(null)).toBe("pending");
  });

  it("returns model briefs with samples, feature evidence and rule mitigation links", async () => {
    const cluster = await seededCluster("ranking");
    const routing = await service.getClusterRouting(TENANT_ID, cluster.cluster_id);
    expect(routing).toMatchObject({
      cluster_id: cluster.cluster_id,
      root_cause_category: "ranking",
      severity: "high",
      severity_source: "human",
      assignee_id: "u_owner",
      routing: { track: "model", ready: true },
      rules: { handoff_available: true },
      data_brief: null,
    });
    expect(routing.rules.sandbox_path).toBe(`/rules/sandbox?cluster_id=${cluster.cluster_id}`);
    expect(routing.rules.autopilot_path).toBe(`/overview/autopilot?cluster_id=${cluster.cluster_id}`);
    expect(routing.mitigation.sandbox_path).toBe(routing.rules.sandbox_path);
    const brief = routing.model_brief!;
    expect(brief.problem_pattern).toContain("ranking");
    expect(brief.expected_pv).toBe(1200);
    expect(brief.representative_queries[0]).toMatchObject({ query: "降噪耳机", affected_pv: 1200 });
    expect(brief.sample_pairs).toHaveLength(1);
    expect(brief.sample_pairs[0]!.positive[0]).toMatchObject({ item_id: "sku_pos", grade: 3 });
    expect(brief.sample_pairs[0]!.negative[0]).toMatchObject({ item_id: "sku_neg", grade: 1 });
    expect(brief.sample_pairs[0]!.label_source).toBe("grade");
    expect(brief.feature_evidence.map((entry) => entry.sample_kind)).toEqual([
      "positive",
      "negative",
    ]);
    expect(routing.tickets).toEqual([]);
  });

  it("returns data/engineering briefs and pending routing when unattributed", async () => {
    const cluster = await seededCluster("frontend");
    const routing = await service.getClusterRouting(TENANT_ID, cluster.cluster_id);
    expect(routing.routing).toEqual({ track: "data_engineering", ready: true });
    expect(routing.model_brief).toBeNull();
    const brief = routing.data_brief!;
    expect(brief.abnormal_items).toHaveLength(2);
    expect(brief.abnormal_items[0]).toMatchObject({ item_id: "sku_pos", title: "主动降噪耳机" });
    expect(brief.serp_snapshots[0]!.query).toBe("降噪耳机");
    expect(brief.repro_queries[0]).toMatchObject({ query: "降噪耳机", affected_pv: 1200 });
    expect(brief.expected_pv).toBe(1200);

    await service.ingestBadcases(TENANT_ID, {
      project_id: PROJECT_ID,
      items: [{ query: "未归因查询", affected_pv: 30 }],
    });
    const all = await service.listClusters(TENANT_ID, { project_id: PROJECT_ID });
    const pending = all.find((item) =>
      item.representative_queries.some((query) => query.query === "未归因查询"),
    )!;
    const pendingRouting = await service.getClusterRouting(TENANT_ID, pending.cluster_id);
    expect(pendingRouting.routing).toEqual({ track: "pending", ready: false });
    expect(pendingRouting.model_brief).toBeNull();
    expect(pendingRouting.data_brief).toBeNull();
  });

  it("creates model and data tickets with QuerySet persistence, audit history and webhook event", async () => {
    const events: Array<{ type: string; projectId?: string; payload: Record<string, unknown> }> = [];
    bus.subscribe("cases.routing.ticket_created", (event) => {
      events.push({
        type: event.type,
        projectId: event.projectId,
        payload: event.payload as Record<string, unknown>,
      });
    });
    const ranking = await seededCluster("ranking");
    const result = await service.createActionTicket(
      TENANT_ID,
      ranking.cluster_id,
      {
        project_id: PROJECT_ID,
        title: "排序模型优化任务单",
        assignee_id: "algo_owner",
        note: "优先处理",
        persist_query_set: true,
        query_set_name: "排序模型样本集",
      },
      owner,
    );
    expect(result.ticket).toMatchObject({
      cluster_id: ranking.cluster_id,
      project_id: PROJECT_ID,
      kind: "model_optimization",
      title: "排序模型优化任务单",
      status: "open",
      assignee_id: "algo_owner",
      query_set_id: expect.stringMatching(/^qset_/u),
    });
    expect(result.ticket.brief).toMatchObject({ track: "model", expected_pv: 1200 });
    expect(result.query_set).toMatchObject({ name: "排序模型样本集", item_count: 1 });
    expect(result.webhook.event_id).toBeTruthy();
    expect(result.routing.tickets).toHaveLength(1);

    const querySets = await db.all<{ id: string; name: string; method: string; project_id: string }>(
      "SELECT * FROM query_sets WHERE id = ?",
      [result.ticket.query_set_id],
    );
    expect(querySets[0]).toMatchObject({
      name: "排序模型样本集",
      method: "cases_cluster",
      project_id: PROJECT_ID,
    });
    const queryItems = await db.all<{ query: string; daily_pv: number }>(
      "SELECT query, daily_pv FROM query_set_items WHERE query_set_id = ?",
      [result.ticket.query_set_id],
    );
    expect(queryItems).toEqual([{ query: "降噪耳机", daily_pv: 1200 }]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "cases.routing.ticket_created",
      projectId: PROJECT_ID,
      payload: {
        ticket_id: result.ticket.id,
        cluster_id: ranking.cluster_id,
        kind: "model_optimization",
        query_set_id: result.ticket.query_set_id,
        assignee_id: "algo_owner",
      },
    });
    const history = await db.all<{ payload_json: string }>(
      "SELECT payload_json FROM case_history_events WHERE payload_json LIKE '%action_ticket_created%'",
    );
    expect(history).toHaveLength(1);
    expect(JSON.parse(history[0]!.payload_json)).toMatchObject({
      type: "action_ticket_created",
      ticket_id: result.ticket.id,
      event_id: result.webhook.event_id,
    });

    const updated = await service.updateActionTicket(
      TENANT_ID,
      result.ticket.id,
      { status: "in_progress", external_ref: "JIRA-42", assignee_id: "algo_owner_2" },
      owner,
    );
    expect(updated.ticket).toMatchObject({
      status: "in_progress",
      external_ref: "JIRA-42",
      assignee_id: "algo_owner_2",
    });
    const list = await service.listActionTickets(TENANT_ID, ranking.cluster_id);
    expect(list.items[0]).toMatchObject({ id: result.ticket.id, status: "in_progress" });
    await expect(
      service.updateActionTicket(TENANT_ID, result.ticket.id, { status: "bogus" }, owner),
    ).rejects.toMatchObject({ status: 422 });

    const data = await seededCluster("data");
    const dataTicket = await service.createActionTicket(
      TENANT_ID,
      data.cluster_id,
      { assignee_id: "eng_owner" },
      owner,
    );
    expect(dataTicket.ticket.kind).toBe("data_engineering");
    expect(dataTicket.ticket.brief).toMatchObject({ track: "data_engineering" });

    const synonym = await seededCluster("synonym");
    await expect(
      service.createActionTicket(TENANT_ID, synonym.cluster_id, {}, owner),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      service.createActionTicket(TENANT_ID, ranking.cluster_id, { kind: "data_engineering" }, owner),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      service.createActionTicket(
        TENANT_ID,
        ranking.cluster_id,
        { project_id: "missing-project" },
        owner,
      ),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      service.listActionTickets("other_tenant", ranking.cluster_id),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("saves QuerySets and exports samples and briefs as JSONL, CSV, Markdown and JSON", async () => {
    const ranking = await seededCluster("ranking");
    const querySet = await service.createClusterQuerySet(
      TENANT_ID,
      ranking.cluster_id,
      { project_id: PROJECT_ID, name: "Standalone samples" },
      owner,
    );
    expect(querySet).toMatchObject({ name: "Standalone samples", item_count: 1 });

    const jsonl = await service.exportClusterSamples(TENANT_ID, ranking.cluster_id, {
      format: "jsonl",
      projectKey: PROJECT_ID,
    });
    expect(jsonl.filename).toMatch(/samples\.jsonl$/u);
    expect(jsonl.row_count).toBe(2);
    const lines = jsonl.content.split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines[0]).toMatchObject({
      cluster_id: ranking.cluster_id,
      query: "降噪耳机",
      label: "positive",
      item_id: "sku_pos",
      label_source: "grade",
    });
    expect(lines[1]).toMatchObject({ label: "negative", item_id: "sku_neg" });

    const csv = await service.exportClusterSamples(TENANT_ID, ranking.cluster_id, {
      format: "csv",
      projectKey: PROJECT_ID,
    });
    expect(csv.filename).toMatch(/samples\.csv$/u);
    expect(csv.content.split("\n")[0]).toContain("cluster_id,root_cause_category");
    expect(csv.content.split("\n")).toHaveLength(3);
    expect(csv.content).toContain("主动降噪耳机");

    const markdown = await service.exportClusterBrief(TENANT_ID, ranking.cluster_id, {
      format: "markdown",
      projectKey: PROJECT_ID,
    });
    expect(markdown.filename).toMatch(/brief\.md$/u);
    expect(markdown.content).toContain("# ");
    expect(markdown.content).toContain("降噪耳机");
    expect(markdown.content).toContain("sku_pos");
    expect(markdown.content).toContain("Model Optimization Samples");

    const json = await service.exportClusterBrief(TENANT_ID, ranking.cluster_id, {
      format: "json",
      projectKey: PROJECT_ID,
    });
    const parsed = JSON.parse(json.content) as {
      cluster_id: string;
      track: string;
      brief: { track: string };
    };
    expect(parsed).toMatchObject({
      cluster_id: ranking.cluster_id,
      track: "model",
      brief: { track: "model" },
    });

    const ticketResult = await service.createActionTicket(TENANT_ID, ranking.cluster_id, {}, owner);
    const ticketBrief = await service.exportClusterBrief(TENANT_ID, ranking.cluster_id, {
      format: "markdown",
      ticketId: ticketResult.ticket.id,
    });
    expect(ticketBrief.content).toContain(`- Ticket: ${ticketResult.ticket.id}`);

    await expect(
      service.exportClusterSamples(TENANT_ID, ranking.cluster_id, { format: "xml" }),
    ).rejects.toMatchObject({ status: 422 });
    await expect(
      service.exportClusterBrief(TENANT_ID, ranking.cluster_id, { format: "pdf" }),
    ).rejects.toMatchObject({ status: 422 });
  });

  it("exposes routing, ticket, QuerySet and export routes", async () => {
    const ranking = await seededCluster("ranking");
    const app = createCasesRoutes({ db, sessionSecret: TEST_SESSION_SECRET, service });
    const auth = { headers: { authorization: `Bearer ${ownerToken()}` } };
    const token = ownerToken();

    const routing = await app.request(`/clusters/${ranking.cluster_id}/routing`, auth);
    expect(routing.status).toBe(200);
    expect(await routing.json()).toMatchObject({ routing: { track: "model" } });

    const created = await app.request(
      `/clusters/${ranking.cluster_id}/tickets`,
      postJson({ project_id: PROJECT_ID, assignee_id: "u2", persist_query_set: true }, token),
    );
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as { ticket: { id: string } };
    const tickets = await app.request(`/clusters/${ranking.cluster_id}/tickets`, auth);
    expect(tickets.status).toBe(200);
    expect(((await tickets.json()) as { items: unknown[] }).items).toHaveLength(1);
    const patched = await app.request(
      `/tickets/${createdBody.ticket.id}`,
      {
        method: "PATCH",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ status: "resolved", external_ref: "ENG-1" }),
      },
    );
    expect(patched.status).toBe(200);

    const querySet = await app.request(
      `/clusters/${ranking.cluster_id}/query-set`,
      postJson({ project_id: PROJECT_ID, name: "Route QuerySet" }, token),
    );
    expect(querySet.status).toBe(201);

    const samples = await app.request(
      `/clusters/${ranking.cluster_id}/exports/samples?format=csv&project_id=${PROJECT_ID}`,
      auth,
    );
    expect(samples.status).toBe(200);
    expect(await samples.json()).toMatchObject({ format: "csv", row_count: 2 });

    const brief = await app.request(
      `/clusters/${ranking.cluster_id}/exports/brief?format=markdown&ticket_id=${createdBody.ticket.id}`,
      auth,
    );
    expect(brief.status).toBe(200);
    expect(((await brief.json()) as { content: string }).content).toContain("降噪耳机");

    const invalidProject = await app.request(
      `/clusters/${ranking.cluster_id}/routing`,
      auth,
    );
    expect(invalidProject.status).toBe(200);
    const badTicket = await app.request(
      `/clusters/${ranking.cluster_id}/tickets`,
      postJson({ project_id: "missing-project" }, token),
    );
    expect(badTicket.status).toBe(404);
  });

  it("exportClusterSamples includes de-identified user context and cross features only when opted in", async () => {
    await service.ingestBadcases(TENANT_ID, {
      project_id: PROJECT_ID,
      items: [
        {
          query: "跑鞋",
          affected_pv: 800,
          severity: "high",
          signal_type: "low_relevance",
          snapshot_items: [
            { item_id: "shoe_pos", title: "Asics 跑鞋", rank: 1, score: 0.95, category: "running_shoes", price: 600, grade: 3 },
            { item_id: "shoe_neg", title: "无关商品", rank: 2, score: 0.2, category: "accessory", price: 20, grade: 0 },
          ],
          user_context: {
            user_id: "raw-user-999",
            phone: "13900002222",
            cohort: "active",
            profile: {
              source: "request_inline",
              preferred_brands: [{ key: "Asics", weight: 1 }],
              preferred_categories: [{ key: "running_shoes", weight: 0.8 }],
              price_band: { min: 400, max: 800, median: 600 },
              tags: [],
            },
            realtime_events: [{ event: "click", item_id: "shoe_pos", price: 600 }],
          },
          personalization_trace: [
            { item_id: "shoe_pos", base_score: 0.6, personalization_delta: 0.35, base_rank: 4, final_rank: 1 },
          ],
        } as never,
      ],
    });
    const cluster = (await service.listClusters(TENANT_ID, { project_id: PROJECT_ID }))[0]!;
    await service.confirmClusterAttribution(
      TENANT_ID,
      cluster.cluster_id,
      {
        root_cause_category: "ranking",
        severity: "high",
        root_cause_summary: "个性化过拟合导致基础分下降",
        recommendation: "调整护栏",
        assignee_id: "u_owner",
      },
      owner,
    );

    const defOut = await service.exportClusterSamples(TENANT_ID, cluster.cluster_id, { format: "jsonl" });
    expect(defOut.content).not.toContain("user_profile_json");

    const ctxOut = await service.exportClusterSamples(TENANT_ID, cluster.cluster_id, {
      format: "jsonl",
      include_user_context: true,
    });
    const lines = ctxOut.content.split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
    const posRow = lines.find((r) => r.item_id === "shoe_pos")!;
    expect(posRow.user_id_hash).toBeTruthy();
    expect(posRow.user_id_hash).not.toBe("raw-user-999");
    expect(posRow.cohort).toBe("active");
    expect(posRow.base_score).toBe(0.6);
    expect(posRow.personalization_delta).toBe(0.35);
    expect(posRow.category_match_score).toBe(0.8);
    expect(posRow.price_zscore_to_user).toBe(0);
    expect(posRow.user_profile_json).toContain("Asics");
    expect(ctxOut.content).not.toContain("raw-user-999");
    expect(ctxOut.content).not.toContain("13900002222");

    const csvOut = await service.exportClusterSamples(TENANT_ID, cluster.cluster_id, {
      format: "csv",
      include_user_context: true,
    });
    expect(csvOut.content.split("\n")[0]).toContain("user_profile_json,");
    expect(csvOut.content.split("\n")[0]).toContain("price_zscore_to_user");
  });

});
