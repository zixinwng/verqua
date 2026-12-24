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

  it("resolves global --project / VERQUA_PROJECT_ID and forwards it to project-scoped commands", async () => {
    const { fetchImpl, calls } = jsonFetch((url) => ({ url }));
    const env = {
      VERQUA_BASE_URL: "https://api.example.com",
      VERQUA_TOKEN: "tok",
      VERQUA_PROJECT_ID: "prj_env",
    };
    const variants = JSON.stringify([
      { variant_key: "control", is_control: true },
      { variant_key: "treatment", weight: 1 },
    ]);
    const commands = [
      ["cluster", "list", "--status", "open", "--json"],
      ["cluster", "ingest", "--query", "iphone", "--json"],
      ["rule", "list", "--json"],
      ["rule", "suggest", "--query", "iphone", "--json"],
      ["rule", "preview", "--query", "iphone", "--ruleset", "rs_1", "--json"],
      ["rule", "gate", "rp-proj-rs-v1", "--request", "{}", "--json"],
      ["exp", "list", "--layer", "lyr_1", "--json"],
      ["exp", "create", "--layer", "lyr_1", "--name", "Test", "--variants", variants, "--json"],
    ];
    for (const args of commands) {
      const io = capture();
      expect(await runCli(args, { stdout: io.stdout, stderr: io.stderr, fetchImpl, env })).toBe(0);
      expect(io.err).toBe("");
    }

    const parsedUrls = calls.map((call) => new URL(call.url));
    expect(parsedUrls[0]!.pathname).toBe("/v1/cases/clusters");
    expect(parsedUrls[0]!.searchParams.get("project_id")).toBe("prj_env");
    expect(parsedUrls[0]!.searchParams.get("status")).toBe("open");
    expect(calls[1]!.body).toMatchObject({
      project_id: "prj_env",
      source: "manual",
      items: [{ query: "iphone" }],
    });
    expect(parsedUrls[2]!.pathname).toBe("/v1/rules/rulesets");
    expect(parsedUrls[2]!.searchParams.get("project_id")).toBe("prj_env");
    expect(calls[3]!.body).toMatchObject({ project_id: "prj_env", query: "iphone" });
    expect(calls[4]!.body).toMatchObject({
      project_id: "prj_env",
      query: "iphone",
      ruleset_id: "rs_1",
    });
    expect(calls[5]!.body).toMatchObject({ project_id: "prj_env", request: {} });
    expect(parsedUrls[6]!.pathname).toBe("/v1/experiments/experiments");
    expect(parsedUrls[6]!.searchParams.get("project_id")).toBe("prj_env");
    expect(parsedUrls[6]!.searchParams.get("layer_id")).toBe("lyr_1");
    expect(calls[7]!.body).toMatchObject({
      project_id: "prj_env",
      layer_id: "lyr_1",
      name: "Test",
    });

    const flagIo = capture();
    expect(
      await runCli(["cluster", "list", "--project", "prj_flag", "--status", "open", "--json"], {
        stdout: flagIo.stdout,
        stderr: flagIo.stderr,
        fetchImpl,
        env,
      }),
    ).toBe(0);
    const flagUrl = new URL(calls[calls.length - 1]!.url);
    expect(flagUrl.searchParams.get("project_id")).toBe("prj_flag");
  });

  it("supports project list, case diagnose and metrics queries", async () => {
    const { fetchImpl, calls } = jsonFetch((url) => ({ url }));
    const env = {
      VERQUA_BASE_URL: "https://api.example.com",
      VERQUA_TOKEN: "tok",
      VERQUA_PROJECT_ID: "prj_env",
    };
    const queryHash = "b".repeat(64);

    const projectIo = capture();
    expect(
      await runCli(["project", "list", "--status", "active", "--json"], {
        stdout: projectIo.stdout,
        stderr: projectIo.stderr,
        fetchImpl,
        env,
      }),
    ).toBe(0);
    expect(calls[0]).toMatchObject({
      url: "https://api.example.com/v1/platform/projects?status=active",
      method: "GET",
    });

    const diagnoseIo = capture();
    expect(
      await runCli(
        ["case", "diagnose", "iphone16pro", "--project", "prj_1", "--env", "primary", "--json"],
        { stdout: diagnoseIo.stdout, stderr: diagnoseIo.stderr, fetchImpl, env },
      ),
    ).toBe(0);
    expect(calls[1]).toMatchObject({
      url: "https://api.example.com/v1/cases/auto-diagnose",
      method: "POST",
      body: { query: "iphone16pro", project_id: "prj_1", env: "primary" },
    });

    const diagnoseEnvIo = capture();
    expect(
      await runCli(["case", "diagnose", "耳机", "--json"], {
        stdout: diagnoseEnvIo.stdout,
        stderr: diagnoseEnvIo.stderr,
        fetchImpl,
        env,
      }),
    ).toBe(0);
    expect(calls[2]!.body).toEqual({ query: "耳机", project_id: "prj_env" });

    const metricsIo = capture();
    expect(
      await runCli(
        [
          "metrics",
          "queries",
          "--project",
          "prj_1",
          "--from",
          "2026-12-01T00:00:00Z",
          "--to",
          "2026-12-08T00:00:00Z",
          "--granularity",
          "day",
          "--query",
          "iphone",
          "--query-hash",
          queryHash,
          "--env",
          "primary",
          "--source",
          "embedded",
          "--json",
        ],
        { stdout: metricsIo.stdout, stderr: metricsIo.stderr, fetchImpl, env },
      ),
    ).toBe(0);
    const metricsCall = calls[3]!;
    expect(metricsCall.method).toBe("GET");
    const metricsUrl = new URL(metricsCall.url);
    expect(metricsUrl.pathname).toBe("/v1/telemetry/metrics/queries");
    expect(metricsUrl.searchParams.get("project_id")).toBe("prj_1");
    expect(metricsUrl.searchParams.get("from")).toBe("2026-12-01T00:00:00Z");
    expect(metricsUrl.searchParams.get("to")).toBe("2026-12-08T00:00:00Z");
    expect(metricsUrl.searchParams.get("granularity")).toBe("day");
    expect(metricsUrl.searchParams.get("query")).toBe("iphone");
    expect(metricsUrl.searchParams.get("query_hash")).toBe(queryHash);
    expect(metricsUrl.searchParams.get("env")).toBe("primary");
    expect(metricsUrl.searchParams.get("source")).toBe("embedded");

    const envMetricsIo = capture();
    expect(
      await runCli(
        ["metrics", "queries", "--from", "2026-12-01T00:00:00Z", "--to", "2026-12-02T00:00:00Z", "--json"],
        { stdout: envMetricsIo.stdout, stderr: envMetricsIo.stderr, fetchImpl, env },
      ),
    ).toBe(0);
    const envMetricsUrl = new URL(calls[4]!.url);
    expect(envMetricsUrl.searchParams.get("project_id")).toBe("prj_env");
    expect(envMetricsUrl.searchParams.has("granularity")).toBe(false);

    const usageIo = capture();
    expect(await runCli(["--help"], { stdout: usageIo.stdout, stderr: usageIo.stderr })).toBe(0);
    for (const expected of [
      "--project",
      "VERQUA_PROJECT_ID",
      "project list",
      "case diagnose",
      "metrics queries",
    ]) {
      expect(usageIo.out).toContain(expected);
    }
  });

  it("returns usage errors for new command validation", async () => {
    const { fetchImpl } = jsonFetch(() => ({}));
    const env = { VERQUA_BASE_URL: "https://api.example.com" };
    const run = async (args: string[]) => {
      const io = capture();
      const code = await runCli(args, {
        stdout: io.stdout,
        stderr: io.stderr,
        fetchImpl,
        env,
      });
      return { code, err: io.err };
    };

    const missingProject = await run(["metrics", "queries", "--from", "2026-12-01", "--to", "2026-12-02"]);
    expect(missingProject.code).toBe(2);
    expect(missingProject.err).toContain("VERQUA_PROJECT_ID");

    const missingTo = await run(["metrics", "queries", "--project", "prj_1", "--from", "2026-12-01"]);
    expect(missingTo.code).toBe(2);
    expect(missingTo.err).toContain("--to");

    const badGranularity = await run([
      "metrics",
      "queries",
      "--project",
      "prj_1",
      "--from",
      "2026-12-01",
      "--to",
      "2026-12-02",
      "--granularity",
      "week",
    ]);
    expect(badGranularity.code).toBe(2);
    expect(badGranularity.err).toContain("--granularity");

    const missingQuery = await run(["case", "diagnose"]);
    expect(missingQuery.code).toBe(2);

    const badEnv = await run(["case", "diagnose", "iphone", "--env", "prod"]);
    expect(badEnv.code).toBe(2);
    expect(badEnv.err).toContain("--env");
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
