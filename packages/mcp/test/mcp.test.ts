import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  MCP_TOOLS,
  createMcpServer,
  serveStdio,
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
});
