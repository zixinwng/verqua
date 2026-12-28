import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  MCP_TOOLS,
  TOOL_DEFINITIONS,
  createMcpServer,
  serveStdio,
  type McpToolRiskLevel,
} from "../src/index.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeServer(
  handler: (url: string, init?: RequestInit) => unknown | { __status: number; body: unknown },
) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method: init?.method ?? "GET", body });
    const result = handler(url, init);
    if (result && typeof result === "object" && "__status" in (result as object)) {
      const wrapped = result as { __status: number; body: unknown };
      return jsonResponse(wrapped.body, wrapped.__status);
    }
    return jsonResponse(result);
  }) as unknown as typeof fetch;
  const server = createMcpServer({
    baseUrl: "https://api.verqua.test",
    token: "vqt_mcp_token",
    fetchImpl,
  });
  return { server, calls };
}

describe("verqua-mcp server", () => {
  it("lists the core Verqua tools over JSON-RPC", async () => {
    const { server } = makeServer(() => ({}));
    const init = (await server.handleRpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {},
    })) as { result: { serverInfo: { name: string }; capabilities: { tools: unknown } } };
    expect(init.result.serverInfo.name).toBe("verqua-mcp");
    expect(init.result.capabilities.tools).toBeDefined();

    const listed = (await server.handleRpc({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
    })) as { result: { tools: Array<{ name: string }> } };
    expect(listed.result.tools.map((tool) => tool.name)).toEqual([...MCP_TOOLS]);
    expect(listed.result.tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining([
        "create_regression_gate",
        "get_regression_gate",
        "ingest_badcases",
        "list_clusters",
        "handoff_cluster",
        "suggest_rules",
        "preview_sandbox",
        "create_experiment",
        "conclude_experiment",
      ]),
    );
  });

  it("routes each tool to the matching Verqua API endpoint", async () => {
    const { server, calls } = makeServer((url) => ({ ok: true, url }));

    await server.callTool("create_regression_gate", {
      project_id: "evp_1",
      idempotency_key: "gate-1",
      mode: "hybrid_async",
      source_ref: { system: "rulepilot", ruleset_id: "rs", ruleset_version: "rp-main-v1" },
      queries: [],
    });
    await server.callTool("get_regression_gate", { gate_run_id: "gate_1" });
    await server.callTool("ingest_badcases", {
      source: "manual",
      items: [{ query: "iphone16pro" }],
    });
    await server.callTool("list_clusters", {
      status: "open",
      attention: true,
      limit: 10,
    });
    await server.callTool("handoff_cluster", { cluster_id: "clu_1" });
    await server.callTool("suggest_rules", {
      source_cluster_id: "clu_1",
      query: "iphone16pro",
    });
    await server.callTool("preview_sandbox", {
      query: "iphone16pro",
      ruleset_id: "rs_1",
      top_k: 3,
    });
    await server.callTool("create_experiment", {
      layer_id: "lyr_1",
      name: "Ranking",
      variants: [{ variant_key: "control", is_control: true }],
    });
    await server.callTool("conclude_experiment", {
      experiment_id: "exp_1",
      decision: "rollout",
      reason: "指标提升",
      variant_key: "treatment",
      human_confirmed: true,
    });

    expect(calls).toEqual([
      expect.objectContaining({
        url: "https://api.verqua.test/v1/eval/projects/evp_1/gates",
        method: "POST",
      }),
      expect.objectContaining({
        url: "https://api.verqua.test/v1/eval/gates/gate_1",
        method: "GET",
      }),
      expect.objectContaining({
        url: "https://api.verqua.test/v1/cases/ingest/badcases",
        method: "POST",
        body: { source: "manual", items: [{ query: "iphone16pro" }] },
      }),
      expect.objectContaining({
        url: "https://api.verqua.test/v1/cases/clusters?status=open&attention=true&limit=10",
        method: "GET",
      }),
      expect.objectContaining({
        url: "https://api.verqua.test/v1/cases/clusters/clu_1/handoff",
        method: "POST",
      }),
      expect.objectContaining({
        url: "https://api.verqua.test/v1/rules/ai/suggestions",
        method: "POST",
      }),
      expect.objectContaining({
        url: "https://api.verqua.test/v1/rules/sandbox/preview",
        method: "POST",
      }),
      expect.objectContaining({
        url: "https://api.verqua.test/v1/experiments/experiments",
        method: "POST",
      }),
      expect.objectContaining({
        url: "https://api.verqua.test/v1/experiments/experiments/exp_1/conclusions",
        method: "POST",
        body: {
          decision: "rollout",
          reason: "指标提升",
          variant_key: "treatment",
          human_confirmed: true,
        },
      }),
    ]);
    expect(calls[0]!.body).toMatchObject({
      idempotency_key: "gate-1",
      mode: "hybrid_async",
    });
  });

  it("forwards project_id for project-scoped tools", async () => {
    const { server, calls } = makeServer(() => ({ ok: true }));

    await server.callTool("list_clusters", { project_id: "prj_1", status: "open" });
    await server.callTool("ingest_badcases", {
      project_id: "prj_1",
      items: [{ query: "iphone16pro" }],
    });
    await server.callTool("suggest_rules", {
      project_id: "prj_1",
      query: "iphone16pro",
    });
    await server.callTool("preview_sandbox", {
      project_id: "prj_1",
      query: "iphone16pro",
      rules: [],
    });
    await server.callTool("create_experiment", {
      project_id: "prj_1",
      layer_id: "lyr_1",
      name: "Ranking",
      variants: [{ variant_key: "control", is_control: true }],
    });

    expect(calls[0]).toMatchObject({
      url: "https://api.verqua.test/v1/cases/clusters?project_id=prj_1&status=open",
      method: "GET",
    });
    expect(calls[1]!.body).toMatchObject({
      project_id: "prj_1",
      items: [{ query: "iphone16pro" }],
    });
    expect(calls[2]!.body).toMatchObject({ project_id: "prj_1", query: "iphone16pro" });
    expect(calls[3]!.body).toMatchObject({ project_id: "prj_1", query: "iphone16pro" });
    expect(calls[4]!.body).toMatchObject({ project_id: "prj_1", layer_id: "lyr_1" });
  });

  it("exposes and dispatches the closed-loop agent tools", async () => {
    const { server, calls } = makeServer((url) => ({ ok: true, url }));

    expect(MCP_TOOLS).toEqual(
      expect.arrayContaining([
        "list_projects",
        "auto_diagnose_query",
        "get_query_metrics",
        "get_eligible_options",
        "start_autopilot_run",
        "get_autopilot_run",
        "list_change_requests",
      ]),
    );

    await server.callTool("list_projects", {});
    await server.callTool("list_projects", { status: "active" });
    await server.callTool("auto_diagnose_query", {
      query: "iphone16pro",
      project_id: "prj_1",
      env: "primary",
    });
    const queryHash = "a".repeat(64);
    await server.callTool("get_query_metrics", {
      project_id: "prj_1",
      from: "2026-12-01T00:00:00Z",
      to: "2026-12-08T00:00:00Z",
      granularity: "day",
      query: "iphone",
      query_hash: queryHash,
      env: "primary",
      source: "embedded",
    });
    await server.callTool("get_eligible_options", { project_id: "prj_1" });
    await server.callTool("start_autopilot_run", {
      project_id: "prj_1",
      query: "iphone16pro",
      request_gate: true,
      idempotency_key: "auto-1",
    });
    await server.callTool("get_autopilot_run", { run_id: "run_1" });
    await server.callTool("list_change_requests", {
      project_id: "prj_1",
      status: "pending",
      kind: "telemetry.source.activate",
      limit: 10,
      offset: 0,
    });

    expect(calls[0]).toMatchObject({
      url: "https://api.verqua.test/v1/platform/projects",
      method: "GET",
    });
    expect(calls[1]).toMatchObject({
      url: "https://api.verqua.test/v1/platform/projects?status=active",
      method: "GET",
    });
    expect(calls[2]).toMatchObject({
      url: "https://api.verqua.test/v1/cases/auto-diagnose",
      method: "POST",
      body: { query: "iphone16pro", project_id: "prj_1", env: "primary" },
    });
    expect(calls[3]).toMatchObject({
      url: expect.stringContaining("https://api.verqua.test/v1/telemetry/metrics/queries?"),
      method: "GET",
    });
    const metricsParams = new URL(calls[3]!.url).searchParams;
    expect(metricsParams.get("project_id")).toBe("prj_1");
    expect(metricsParams.get("from")).toBe("2026-12-01T00:00:00Z");
    expect(metricsParams.get("to")).toBe("2026-12-08T00:00:00Z");
    expect(metricsParams.get("granularity")).toBe("day");
    expect(metricsParams.get("query")).toBe("iphone");
    expect(metricsParams.get("query_hash")).toBe(queryHash);
    expect(metricsParams.get("env")).toBe("primary");
    expect(metricsParams.get("source")).toBe("embedded");
    expect(calls[4]).toMatchObject({
      url: "https://api.verqua.test/v1/rules/eligible-options?project_id=prj_1",
      method: "GET",
    });
    expect(calls[5]).toMatchObject({
      url: "https://api.verqua.test/v1/rules/autopilot/runs",
      method: "POST",
      body: {
        project_id: "prj_1",
        query: "iphone16pro",
        request_gate: true,
        idempotency_key: "auto-1",
      },
    });
    expect(calls[6]).toMatchObject({
      url: "https://api.verqua.test/v1/rules/autopilot/runs/run_1",
      method: "GET",
    });
    expect(calls[7]).toMatchObject({
      url: "https://api.verqua.test/v1/platform/change-requests?project_id=prj_1&status=pending&kind=telemetry.source.activate&limit=10&offset=0",
      method: "GET",
    });

    await expect(
      server.callTool("get_query_metrics", { from: "2026-12-01T00:00:00Z", to: "2026-12-02T00:00:00Z" }),
    ).rejects.toMatchObject({ code: "invalid_request" });
  });

  it("supports pipeline_id and pipeline_version in preview_sandbox", async () => {
    const { server, calls } = makeServer(() => ({ ok: true }));
    await server.callTool("preview_sandbox", {
      query: "iphone16pro",
      rules: [],
      pipeline_id: "rpp_1",
      pipeline_version: "pl-default-v1",
    });
    expect(calls[0]).toMatchObject({
      url: "https://api.verqua.test/v1/rules/sandbox/preview",
      method: "POST",
    });
    expect(calls[0]!.body).toEqual({
      query: "iphone16pro",
      rules: [],
      pipeline_id: "rpp_1",
      pipeline_version: "pl-default-v1",
    });
  });

  it("documents ruleset_version and algorithm_params.pipeline in create_experiment schema", async () => {
    const { server } = makeServer(() => ({}));
    const def = server.toolDefinitions.find((tool) => tool.name === "create_experiment");
    expect(def).toBeDefined();
    const props = def!.inputSchema.properties as Record<string, any>;
    expect(props.project_id).toBeDefined();
    expect(props.ruleset_version?.type).toBe("string");
    expect(props.ruleset_version?.description).toMatch(/ruleset/i);
    expect(props.guardrail_zero_result_max).toBeDefined();
    expect(props.experiment_profile).toBeDefined();
    expect(props.experiment_profile.enum).toEqual(["pure_search", "ai_answer", "hybrid"]);
    expect(props.primary_metric_id?.type).toBe("string");
    expect(props.secondary_metric_ids?.type).toBe("array");
    expect(props.guardrail_configs?.type).toBe("array");
    expect(props.guardrail_configs.items.properties.metric_key).toBeDefined();
    expect(props.guardrail_configs.items.properties.operator.enum).toEqual([
      "max",
      "min",
      "relative_drop_max",
      "relative_rise_max",
      "anti_siphoning",
    ]);
    expect(props.guardrail_configs.items.properties.min_sample_per_arm).toBeDefined();
    expect(props.query_set).toBeDefined();
    const variantProps = props.variants.items.properties as Record<string, any>;
    expect(variantProps.ruleset_version?.type).toBe("string");
    expect(variantProps.ruleset_version?.description).toBeTruthy();
    const pipeline = variantProps.algorithm_params.properties.pipeline;
    expect(pipeline.type).toBe("object");
    expect(pipeline.description).toMatch(/pipeline/i);
    expect(pipeline.properties.profile.type).toBe("string");
    expect(pipeline.properties.version.type).toBe("string");
    expect(pipeline.properties.tunables.type).toBe("object");
    expect(pipeline.required).toContain("profile");
    expect(def!.inputSchema.required).toEqual(
      expect.arrayContaining(["layer_id", "name", "variants"]),
    );
  });

  it("dispatches list_experiment_metrics to the project metric library", async () => {
    const { server, calls } = makeServer((url) => ({ ok: true, url }));
    await server.callTool("list_experiment_metrics", { project_id: "main-search" });
    expect(calls).toEqual([
      expect.objectContaining({
        url: "https://api.verqua.test/v1/experiments/metrics?project_id=main-search",
        method: "GET",
      }),
    ]);
  });

  it("maps tools/call success and failures to MCP content results", async () => {
    const { server } = makeServer((url) => {
      if (url.includes("missing")) {
        return { __status: 404, body: { error: "not_found" } };
      }
      return { gate_run_id: "gate_1", status: "completed" };
    });
    const ok = (await server.handleRpc({
      jsonrpc: "2.0",
      id: "a",
      method: "tools/call",
      params: {
        name: "get_regression_gate",
        arguments: { gate_run_id: "gate_1" },
      },
    })) as {
      result: { isError: boolean; content: Array<{ type: string; text: string }> };
    };
    expect(ok.result.isError).toBe(false);
    expect(JSON.parse(ok.result.content[0]!.text)).toMatchObject({
      gate_run_id: "gate_1",
    });

    const unknown = (await server.handleRpc({
      jsonrpc: "2.0",
      id: "b",
      method: "tools/call",
      params: { name: "nope", arguments: {} },
    })) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(unknown.result.isError).toBe(true);
    expect(JSON.parse(unknown.result.content[0]!.text)).toMatchObject({
      code: "unknown_tool",
    });

    const missing = (await server.handleRpc({
      jsonrpc: "2.0",
      id: "c",
      method: "tools/call",
      params: {
        name: "get_regression_gate",
        arguments: { gate_run_id: "missing" },
      },
    })) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(missing.result.isError).toBe(true);
  });

  it("serves newline-delimited JSON-RPC over stdio", async () => {
    const { server } = makeServer(() => ({ ok: true }));
    const input = new PassThrough();
    const output = new PassThrough();
    const lines: string[] = [];
    output.setEncoding("utf8");
    output.on("data", (chunk: string) => lines.push(chunk));
    serveStdio(server, input, output);

    input.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" })}\n`,
    );
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
    input.write("{not-json\n");
    input.end();

    await new Promise((resolve) => setTimeout(resolve, 30));
    const responses = lines
      .join("")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { id: unknown; result?: unknown; error?: { code: number } });
    expect(responses).toHaveLength(3);
    expect(responses[0]).toMatchObject({ id: 1 });
    expect(responses[1]).toMatchObject({ id: 2 });
    expect(responses[2]).toMatchObject({ error: { code: -32700 } });
  });

  it("assigns riskLevel metadata across all 37 tools (25 read, 11 write_confirm, 1 restricted)", () => {
    expect(MCP_TOOLS).toHaveLength(37);
    expect(TOOL_DEFINITIONS).toHaveLength(37);
    expect(TOOL_DEFINITIONS.map((tool) => tool.name)).toEqual([...MCP_TOOLS]);

    const expected: Record<McpToolRiskLevel, string[]> = {
      read: [
        "list_projects",
        "list_change_requests",
        "get_query_metrics",
        "list_clusters",
        "get_regression_gate",
        "get_eligible_options",
        "get_autopilot_run",
        "preview_sandbox",
        "get_overview_summary",
        "list_approval_inbox",
        "list_eval_rounds",
        "get_eval_round",
        "list_query_sets",
        "list_rulesets",
        "list_experiments",
        "list_experiment_metrics",
        "list_ranking_models",
        "list_ranking_endpoints",
        "export_ranking_dataset",
        "get_ai_answer_resolution_metrics",
        "list_ai_answer_versions",
        "compare_ai_answer_sandbox",
        "get_personalization_status",
        "list_eval_personas",
        "preview_personalized_serp",
      ],
      write_confirm: [
        "create_eval_round",
        "create_regression_gate",
        "ingest_badcases",
        "handoff_cluster",
        "suggest_rules",
        "auto_diagnose_query",
        "start_autopilot_run",
        "create_experiment",
        "start_ranking_training",
        "run_ai_answer_eval_round",
        "generate_eval_personas",
      ],
      restricted: ["conclude_experiment"],
    };

    const actual: Record<McpToolRiskLevel, string[]> = {
      read: [],
      write_confirm: [],
      restricted: [],
    };
    for (const def of TOOL_DEFINITIONS) {
      expect(["read", "write_confirm", "restricted"]).toContain(def.riskLevel);
      actual[def.riskLevel].push(def.name);
    }

    expect(actual.read).toHaveLength(25);
    expect(actual.write_confirm).toHaveLength(11);
    expect(actual.restricted).toHaveLength(1);
    expect(actual.read.sort()).toEqual(expected.read.sort());
    expect(actual.write_confirm.sort()).toEqual(expected.write_confirm.sort());
    expect(actual.restricted.sort()).toEqual(expected.restricted.sort());
  });

  it("exposes and dispatches the 8 new overview, inbox, eval, ruleset, and experiment tools", async () => {
    const { server, calls } = makeServer((url) => ({ ok: true, url }));

    await server.callTool("get_overview_summary", {
      project_id: "prj_1",
      scope: "all",
      days: 14,
    });
    await server.callTool("list_approval_inbox", {
      project_id: "prj_1",
      scope: "project",
      category: "release",
      state: "pending",
      limit: 20,
      offset: 5,
    });
    await server.callTool("list_eval_rounds", { project_id: "prj_1" });
    await server.callTool("get_eval_round", { round_id: "rnd_1" });
    await server.callTool("create_eval_round", {
      project_id: "prj_1",
      name: "Weekly Eval",
      mode: "hybrid_async",
      source_mode: "connector",
      query_set_id: "qset_1",
      queries: ["iphone"],
      env: "staging",
      top_k: 10,
      reuse_gold_labels: true,
      config: { note: "test" },
    });
    await server.callTool("list_query_sets", {
      project_id: "prj_1",
      kind: "regression",
      search: "iphone",
    });
    await server.callTool("list_rulesets", {
      project_id: "prj_1",
      status: "active",
    });
    await server.callTool("list_experiments", {
      project_id: "prj_1",
      status: "running",
    });

    expect(calls[0]).toMatchObject({
      url: "https://api.verqua.test/v1/overview?project_id=prj_1&scope=all&days=14",
      method: "GET",
    });
    expect(calls[1]).toMatchObject({
      url: "https://api.verqua.test/v1/inbox/items?project_id=prj_1&scope=project&category=release&state=pending&limit=20&offset=5",
      method: "GET",
    });
    expect(calls[2]).toMatchObject({
      url: "https://api.verqua.test/v1/eval/projects/prj_1/rounds",
      method: "GET",
    });
    expect(calls[3]).toMatchObject({
      url: "https://api.verqua.test/v1/eval/rounds/rnd_1",
      method: "GET",
    });
    expect(calls[4]).toMatchObject({
      url: "https://api.verqua.test/v1/eval/projects/prj_1/rounds",
      method: "POST",
      body: {
        name: "Weekly Eval",
        mode: "hybrid_async",
        source_mode: "connector",
        query_set_id: "qset_1",
        queries: ["iphone"],
        env: "staging",
        top_k: 10,
        reuse_gold_labels: true,
        config: { note: "test" },
      },
    });
    expect(calls[4]!.body).not.toHaveProperty("project_id");
    expect(calls[5]).toMatchObject({
      url: "https://api.verqua.test/v1/platform/query-sets?project_id=prj_1&kind=regression&search=iphone",
      method: "GET",
    });
    expect(calls[6]).toMatchObject({
      url: "https://api.verqua.test/v1/rules/rulesets?project_id=prj_1&status=active",
      method: "GET",
    });
    expect(calls[7]).toMatchObject({
      url: "https://api.verqua.test/v1/experiments/experiments?project_id=prj_1&status=running",
      method: "GET",
    });

    await expect(server.callTool("list_eval_rounds", {})).rejects.toMatchObject({
      code: "invalid_request",
    });
    await expect(server.callTool("get_eval_round", {})).rejects.toMatchObject({
      code: "invalid_request",
    });
    await expect(
      server.callTool("create_eval_round", { project_id: "prj_1" }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    await expect(
      server.callTool("create_eval_round", { name: "Weekly Eval" }),
    ).rejects.toMatchObject({ code: "invalid_request" });
  });

  it("routes ranking model, endpoint, dataset export and training tools", async () => {
    const { server, calls } = makeServer((url) => ({ ok: true, url }));

    await server.callTool("list_ranking_models", { project_id: "prj_1" });
    await server.callTool("list_ranking_endpoints", { project_id: "prj_1" });
    await server.callTool("export_ranking_dataset", {
      project_id: "prj_1",
      format: "parquet",
      days: 14,
      objective_preset: "gmv",
    });
    await server.callTool("start_ranking_training", {
      project_id: "prj_1",
      framework: "lightgbm",
      objective_preset: "gmv",
      days: 30,
    });

    expect(calls).toEqual([
      expect.objectContaining({
        url: "https://api.verqua.test/v1/platform/projects/prj_1/ranking/models",
        method: "GET",
      }),
      expect.objectContaining({
        url: "https://api.verqua.test/v1/platform/projects/prj_1/ranking/endpoints",
        method: "GET",
      }),
      expect.objectContaining({
        url: "https://api.verqua.test/v1/platform/projects/prj_1/ranking/datasets/export",
        method: "POST",
        body: { format: "parquet", days: 14, objective_preset: "gmv", mode: "summary" },
      }),
      expect.objectContaining({
        url: "https://api.verqua.test/v1/platform/projects/prj_1/ranking/training-jobs",
        method: "POST",
        body: { framework: "lightgbm", objective_preset: "gmv", days: 30 },
      }),
    ]);
  });

  it("keeps packages/mcp/src/index.ts free of node:* imports and process references", () => {
    const indexPath = fileURLToPath(new URL("../src/index.ts", import.meta.url));
    const source = readFileSync(indexPath, "utf8");
    expect(source).not.toMatch(/["']node:/);
    expect(source).not.toMatch(/\bprocess\./);
    expect(source).not.toMatch(/\bprocess\b/);
    expect(source).not.toMatch(/^#!/);
  });

  it("dispatches the 4 personalization tools and compacts preview_personalized_serp output", async () => {
    const { server, calls } = makeServer((url, init) => {
      if (url.includes("/personalization/projects/prj_1/status")) {
        return { project_id: "prj_1", mode: "builtin_lightweight", profile_stats: { known: false } };
      }
      if (url.includes("/eval/projects/prj_1/personas") && (!init?.method || init.method === "GET")) {
        return {
          items: [
            {
              id: "per_1",
              name: "Asics Runner",
              cohort: "active",
              profile: { source: "request_inline", preferred_brands: [{ key: "Asics", weight: 1 }] },
            },
          ],
        };
      }
      if (url.includes("/eval/projects/prj_1/personas/generate")) {
        return { items: [{ id: "per_new", name: "Generated" }] };
      }
      if (url.endsWith("/rules/sandbox/personalization-compare")) {
        return {
          mode: "strategy",
          columns: [
            {
              key: "baseline",
              items: [
                { item_id: "nike_1", title: "Nike", rank: 1, score: 9 },
                { item_id: "asics_1", title: "Asics", rank: 2, score: 8 },
              ],
              stage_traces: [{ huge: "trace".repeat(500) }],
            },
            {
              key: "candidate",
              profile_status: "hit",
              items: [
                { item_id: "asics_1", title: "Asics", rank: 1, score: 9 },
                { item_id: "nike_1", title: "Nike", rank: 2, score: 8 },
              ],
              personalization_items: [
                { item_id: "asics_1", base_rank: 2, rank_delta: 1, personalization_delta: 1.2, personalization_reasons: ["brand_match"] },
              ],
              stage_traces: [{ huge: "trace".repeat(500) }],
            },
          ],
        };
      }
      return {};
    });

    const status = await server.callTool("get_personalization_status", { project_id: "prj_1" });
    expect(status).toMatchObject({ mode: "builtin_lightweight" });
    expect(calls[0]).toMatchObject({
      url: "https://api.verqua.test/v1/personalization/projects/prj_1/status",
      method: "GET",
    });

    await server.callTool("list_eval_personas", { project_id: "prj_1", cohort: "active", source: "manual" });
    expect(calls[1]).toMatchObject({
      url: "https://api.verqua.test/v1/eval/projects/prj_1/personas?source=manual&cohort=active",
      method: "GET",
    });

    await server.callTool("generate_eval_personas", { project_id: "prj_1", count: 6 });
    expect(calls[2]).toMatchObject({
      url: "https://api.verqua.test/v1/eval/projects/prj_1/personas/generate",
      method: "POST",
      body: { count: 6 },
    });

    const preview = (await server.callTool("preview_personalized_serp", {
      project_id: "prj_1",
      query: "跑鞋",
      persona_id: "per_1",
      blend_weight: 0.8,
    })) as Record<string, unknown>;
    const compareCall = calls[calls.length - 1]!;
    expect(compareCall.url).toBe("https://api.verqua.test/v1/rules/sandbox/personalization-compare");
    expect(compareCall.method).toBe("POST");
    expect(compareCall.body).toMatchObject({
      project_id: "prj_1",
      query: "跑鞋",
      mode: "strategy",
      user_context: { cohort: "active", profile: { source: "request_inline", preferred_brands: [{ key: "Asics", weight: 1 }] } },
    });
    expect(preview).toEqual({
      query: "跑鞋",
      profile_status: "hit",
      baseline: [
        { item_id: "nike_1", title: "Nike", rank: 1 },
        { item_id: "asics_1", title: "Asics", rank: 2 },
      ],
      personalized: [
        { item_id: "asics_1", title: "Asics", rank: 1, base_rank: 2, rank_delta: 1, personalization_delta: 1.2, reasons: ["brand_match"] },
        { item_id: "nike_1", title: "Nike", rank: 2, base_rank: 1, rank_delta: -1, personalization_delta: null, reasons: [] },
      ],
      moved_count: 2,
    });
    expect(JSON.stringify(preview)).not.toContain("stage_traces");
  });

});
