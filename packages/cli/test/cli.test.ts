import { describe, expect, it } from "vitest";
import { runCli } from "../src/index.js";

function capture() {
  let out = "";
  let err = "";
  return {
    stdout: (text: string) => {
      out += text;
    },
    stderr: (text: string) => {
      err += text;
    },
    get out() {
      return out;
    },
    get err() {
      return err;
    },
  };
}

function jsonFetch(handler: (url: string, init?: RequestInit) => unknown) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method: init?.method ?? "GET", body });
    const result = handler(url, init);
    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

describe("verqua CLI", () => {
  it("prints usage and version", async () => {
    const io = capture();
    expect(await runCli(["--help"], { stdout: io.stdout, stderr: io.stderr })).toBe(0);
    expect(io.out).toContain("verqua — unified Verqua CLI");
    expect(io.out).toContain("gate create");

    const versionIo = capture();
    expect(await runCli(["--version"], { stdout: versionIo.stdout, stderr: versionIo.stderr })).toBe(0);
    expect(versionIo.out.trim()).toBe("0.1.0");
  });

  it("runs gate create/get/list with JSON output and base-url/token env", async () => {
    const { fetchImpl, calls } = jsonFetch((url) => {
      if (url.endsWith("/gates")) return { gate_run_id: "gate_1", status: "completed", verdict: "pass" };
      return { gate_run_id: "gate_1" };
    });
    const io = capture();
    const code = await runCli(
      [
        "gate",
        "create",
        "--project",
        "evp_1",
        "--idempotency-key",
        "k1",
        "--source-ref",
        JSON.stringify({ system: "rulepilot", ruleset_id: "rs_1", ruleset_version: "rp-main-v1" }),
        "--queries",
        JSON.stringify([{ query: "q", role: "target", baseline_items: [], candidate_items: [] }]),
        "--json",
      ],
      {
        stdout: io.stdout,
        stderr: io.stderr,
        fetchImpl,
        env: { VERQUA_BASE_URL: "https://api.example.com", VERQUA_TOKEN: "tok" },
      },
    );
    expect(code).toBe(0);
    expect(JSON.parse(io.out)).toEqual({
      gate_run_id: "gate_1",
      status: "completed",
      verdict: "pass",
    });
    expect(calls[0]).toMatchObject({
      url: "https://api.example.com/v1/eval/projects/evp_1/gates",
      method: "POST",
    });
    expect(calls[0]!.body).toMatchObject({
      idempotency_key: "k1",
      mode: "fast_llm",
      source_ref: { system: "rulepilot", ruleset_version: "rp-main-v1" },
    });

    const getIo = capture();
    expect(
      await runCli(["gate", "get", "gate_1", "--json"], {
        stdout: getIo.stdout,
        stderr: getIo.stderr,
        fetchImpl,
        env: { VERQUA_BASE_URL: "https://api.example.com" },
      }),
    ).toBe(0);
    expect(calls[1]).toMatchObject({
      url: "https://api.example.com/v1/eval/gates/gate_1",
      method: "GET",
    });
  });

  it("supports cluster, rule and exp subcommands", async () => {
    const { fetchImpl, calls } = jsonFetch((url) => ({ url }));
    const env = { VERQUA_BASE_URL: "https://api.example.com", VERQUA_TOKEN: "tok" };

    for (const args of [
      ["cluster", "list", "--status", "open", "--attention", "--limit", "10", "--json"],
      ["cluster", "attribute", "clu_1", "--force-rule", "--json"],
      ["cluster", "handoff", "clu_1", "--json"],
      ["rule", "list", "--json"],
      ["rule", "suggest", "--query", "iphone", "--cluster", "clu_1", "--json"],
      ["rule", "accept", "sug_1", "--json"],
      ["rule", "preview", "--query", "iphone", "--ruleset", "rs_1", "--json"],
      ["exp", "list", "--layer", "lyr_1", "--json"],
      [
        "exp",
        "conclude",
        "exp_1",
        "--decision",
        "rollout",
        "--reason",
        "metrics up",
        "--variant",
        "treatment",
        "--human-confirmed",
        "--json",
      ],
    ]) {
      const io = capture();
      expect(await runCli(args, { stdout: io.stdout, stderr: io.stderr, fetchImpl, env })).toBe(0);
      expect(() => JSON.parse(io.out)).not.toThrow();
      expect(io.err).toBe("");
    }

    expect(calls.some((call) => call.url === "https://api.example.com/v1/cases/clusters?status=open&attention=true&limit=10")).toBe(true);
    expect(calls.find((call) => call.url.endsWith("/clusters/clu_1/attribute"))?.body).toEqual({
      force_rule: true,
    });
    expect(calls.find((call) => call.url.endsWith("/ai/suggestions/sug_1/accept"))).toBeDefined();
    expect(calls.find((call) => call.url.endsWith("/sandbox/preview"))?.body).toMatchObject({
      query: "iphone",
      ruleset_id: "rs_1",
    });
    expect(calls.find((call) => call.url.endsWith("/experiments/exp_1/conclusions"))?.body).toMatchObject({
      decision: "rollout",
      reason: "metrics up",
      variant_key: "treatment",
      human_confirmed: true,
    });
  });

  it("renders a deterministic local demo without network access", async () => {
    const io = capture();
    const code = await runCli(["demo", "--query", "iphone16pro", "--top-k", "2", "--json"], {
      stdout: io.stdout,
      stderr: io.stderr,
    });
    expect(code).toBe(0);
    const body = JSON.parse(io.out) as {
      command: string;
      query_hash: string;
      result: { items: unknown[] };
    };
    expect(body.command).toBe("demo");
    expect(body.query_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(body.result.items).toHaveLength(2);
  });

  it("returns usage error codes for invalid invocations", async () => {
    const io = capture();
    expect(await runCli(["gate"], { stdout: io.stdout, stderr: io.stderr })).toBe(2);
    expect(io.err).toContain("Usage: verqua gate");

    const unknownIo = capture();
    expect(await runCli(["nope"], { stdout: unknownIo.stdout, stderr: unknownIo.stderr })).toBe(2);
    expect(unknownIo.err).toContain("Unknown command");

    const badFlagIo = capture();
    expect(await runCli(["--base-url"], { stdout: badFlagIo.stdout, stderr: badFlagIo.stderr })).toBe(2);
  });
});
