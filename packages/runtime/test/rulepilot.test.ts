import { describe, expect, it } from "vitest";
import {
  createRulePilotClient,
  createSearchLabRuntime,
  isValidBlocklistVersion,
  isValidRulesetVersion,
  SearchError,
  type CompiledRuleset,
} from "../src/index.js";
import {
  compiledBlocklistOf,
  compiledRulesetOf,
  createFixtureAdapter,
  fixtureItem,
  jsonResponse,
  ruleOf,
} from "./helpers.js";

describe("RulePilot delivery client", () => {
  it("validates ruleset_version and blocklist_version formats", () => {
    expect(isValidRulesetVersion("rp-main-v12")).toBe(true);
    expect(isValidRulesetVersion("rp-search-v2")).toBe(true);
    expect(isValidRulesetVersion("12")).toBe(false);
    expect(isValidRulesetVersion("rp-main-12")).toBe(false);
    expect(isValidRulesetVersion("rp-main-v0")).toBe(false);
    expect(isValidBlocklistVersion("gb-v42")).toBe(true);
    expect(isValidBlocklistVersion("gb-42")).toBe(false);
  });

  it("rejects invalid versions without any network request", async () => {
    let requests = 0;
    const client = createRulePilotClient({
      baseUrl: "https://rulepilot.test",
      deliveryToken: "token",
      startPolling: false,
      fetch: (async () => {
        requests += 1;
        return jsonResponse({});
      }) as typeof fetch,
    });

    await expect(client.getRuleset("rp-main-12")).rejects.toMatchObject({
      name: "SearchError",
      code: "INVALID_RULESET_VERSION",
    });
    expect(requests).toBe(0);
    client.stop();
  });

  it("caches immutable rulesets by version and avoids a second network call", async () => {
    let requests = 0;
    const client = createRulePilotClient({
      baseUrl: "https://rulepilot.test",
      deliveryToken: "token",
      startPolling: false,
      fetch: (async () => {
        requests += 1;
        return jsonResponse(compiledRulesetOf([], "rp-main-v12"));
      }) as typeof fetch,
    });

    await client.getRuleset("rp-main-v12");
    await client.getRuleset("rp-main-v12");
    expect(requests).toBe(1);
    client.stop();
  });

  it("evicts the least recently used ruleset when the capacity is exceeded", async () => {
    const requested: string[] = [];
    const client = createRulePilotClient({
      baseUrl: "https://rulepilot.test",
      deliveryToken: "token",
      startPolling: false,
      rulesetCacheSize: 1,
      fetch: (async (input: RequestInfo | URL) => {
        const version = input.toString().split("/").at(-1) ?? "";
        requested.push(version);
        return jsonResponse(compiledRulesetOf([], version));
      }) as typeof fetch,
    });

    await client.getRuleset("rp-main-v1");
    await client.getRuleset("rp-main-v2");
    await client.getRuleset("rp-main-v1");
    expect(requested).toEqual(["rp-main-v1", "rp-main-v2", "rp-main-v1"]);
    client.stop();
  });

  it("honours a custom apiBasePath for unified Verqua API mounts", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = input.toString();
      urls.push(url);
      if (url.includes("/blocklist/active")) return jsonResponse(compiledBlocklistOf());
      if (url.includes("/rulesets/active")) {
        return jsonResponse({ ruleset_id: "rs_1", ruleset_version: "rp-main-v1" });
      }
      return jsonResponse(compiledRulesetOf([], "rp-main-v1"));
    }) as typeof fetch;

    const client = createRulePilotClient({
      baseUrl: "https://api.verqua.test",
      deliveryToken: "token",
      apiBasePath: "/v1/rules/delivery/",
      startPolling: false,
      fetch: fetchImpl,
    });
    await client.getBlocklist();
    await client.getActiveRulesetVersion();
    await client.getRuleset("rp-main-v1");

    expect(urls).toEqual([
      "https://api.verqua.test/v1/rules/delivery/blocklist/active",
      "https://api.verqua.test/v1/rules/delivery/rulesets/active?ruleset_id=rs_main",
      "https://api.verqua.test/v1/rules/delivery/rulesets/rp-main-v1",
    ]);
    client.stop();
  });

  it("passes defaultRulesetSlug as ruleset_slug when configured", async () => {
    const urls: string[] = [];
    const client = createRulePilotClient({
      baseUrl: "https://api.verqua.test",
      deliveryToken: "token",
      apiBasePath: "/v1/rules/delivery",
      defaultRulesetSlug: "main",
      startPolling: false,
      fetch: (async (input: RequestInfo | URL) => {
        urls.push(input.toString());
        return jsonResponse({ ruleset_id: "rs_1", ruleset_version: "rp-main-v1" });
      }) as typeof fetch,
    });
    expect(await client.getActiveRulesetVersion()).toBe("rp-main-v1");
    expect(urls[0]).toBe(
      "https://api.verqua.test/v1/rules/delivery/rulesets/active?ruleset_slug=main",
    );
    client.stop();
  });

  it("resolves the active pointer with ruleset_id and caches it briefly", async () => {
    const urls: string[] = [];
    let pointer = "rp-main-v12";
    const client = createRulePilotClient({
      baseUrl: "https://rulepilot.test",
      deliveryToken: "token",
      startPolling: false,
      activeTtlMs: 60_000,
      fetch: (async (input: RequestInfo | URL) => {
        urls.push(input.toString());
        return jsonResponse(compiledRulesetOf([], pointer));
      }) as typeof fetch,
    });

    expect(await client.getActiveRulesetVersion()).toBe("rp-main-v12");
    pointer = "rp-main-v13";
    expect(await client.getActiveRulesetVersion()).toBe("rp-main-v12");
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("ruleset_id=rs_main");
    client.stop();
  });

  it("lets override_ruleset_version win over the active pointer", async () => {
    const rulesets: Record<string, CompiledRuleset> = {
      "rp-main-v1": compiledRulesetOf(
        [
          ruleOf({
            rule_id: "rul_v1",
            type: "rewrite",
            match: { mode: "any" },
            payload: { target_query: "rewritten-by-v1" },
          }),
        ],
        "rp-main-v1",
      ),
      "rp-main-v2": compiledRulesetOf(
        [
          ruleOf({
            rule_id: "rul_v2",
            type: "rewrite",
            match: { mode: "any" },
            payload: { target_query: "rewritten-by-v2" },
          }),
        ],
        "rp-main-v2",
      ),
    };
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.includes("/blocklist/active")) return jsonResponse(compiledBlocklistOf());
      if (url.includes("/rulesets/active")) return jsonResponse(rulesets["rp-main-v1"]);
      const version = url.split("/").at(-1) ?? "";
      return jsonResponse(rulesets[version] ?? rulesets["rp-main-v1"]);
    }) as typeof fetch;

    const adapter = createFixtureAdapter({ candidates: [fixtureItem({ item_id: "a" })] });
    const runtime = createSearchLabRuntime({
      adapter,
      rulepilot: {
        baseUrl: "https://rulepilot.test",
        deliveryToken: "token",
        startPolling: false,
        fetch: fetchImpl,
      },
    });

    const response = await runtime.search({
      query: "phone",
      override_ruleset_version: "rp-main-v2",
    });
    expect(response.meta.ruleset_version).toBe("rp-main-v2");
    expect(adapter.searchCalls[0]?.query).toBe("rewritten-by-v2");
    runtime.close();
  });

  it("rejects an invalid JSON blocklist and keeps the last valid snapshot", async () => {
    let mode: "ok" | "invalid" = "ok";
    const client = createRulePilotClient({
      baseUrl: "https://rulepilot.test",
      deliveryToken: "token",
      startPolling: false,
      fetch: (async () => {
        if (mode === "ok") return jsonResponse(compiledBlocklistOf({}, "gb-v1"));
        return new Response("{broken", { status: 200 });
      }) as typeof fetch,
    });

    expect((await client.getBlocklist())?.blocklist_version).toBe("gb-v1");
    mode = "invalid";
    expect((await client.getBlocklist())?.blocklist_version).toBe("gb-v1");
    client.stop();
  });

  it("merges concurrent invalidations into a single upstream fetch", async () => {
    let blocklistRequests = 0;
    const client = createRulePilotClient({
      baseUrl: "https://rulepilot.test",
      deliveryToken: "token",
      startPolling: false,
      fetch: (async () => {
        blocklistRequests += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return jsonResponse(compiledBlocklistOf({}, "gb-v2"));
      }) as typeof fetch,
    });

    const [first, second] = await Promise.all([
      client.invalidateBlocklist(),
      client.invalidateBlocklist(),
    ]);
    expect(blocklistRequests).toBe(1);
    expect(first?.blocklist_version).toBe("gb-v2");
    expect(second?.blocklist_version).toBe("gb-v2");
    client.stop();
  });

  it("returns a structured error on 404 without cache and never throws for runtime search", async () => {
    const client = createRulePilotClient({
      baseUrl: "https://rulepilot.test",
      deliveryToken: "token",
      startPolling: false,
      fetch: (async () => new Response("missing", { status: 404 })) as typeof fetch,
    });
    await expect(client.getRuleset("rp-main-v9")).rejects.toBeInstanceOf(SearchError);

    const adapter = createFixtureAdapter({ candidates: [fixtureItem({ item_id: "a" })] });
    const runtime = createSearchLabRuntime({
      adapter,
      rulepilot: {
        baseUrl: "https://rulepilot.test",
        deliveryToken: "token",
        startPolling: false,
        fetch: (async () => new Response("missing", { status: 404 })) as typeof fetch,
      },
    });
    const response = await runtime.search({ query: "phone" });
    expect(response.items.map((item) => item.item_id)).toEqual(["a"]);
    expect(response.meta.ruleset_version).toBeNull();
    runtime.close();
    client.stop();
  });

  it("filters expired rules during validation without rejecting the ruleset", async () => {
    const client = createRulePilotClient({
      baseUrl: "https://rulepilot.test",
      deliveryToken: "token",
      startPolling: false,
      fetch: (async () =>
        jsonResponse(
          compiledRulesetOf([
            ruleOf({
              rule_id: "rul_expired",
              type: "rewrite",
              match: { mode: "any" },
              expires_at: "2020-01-01T00:00:00Z",
              payload: { target_query: "expired" },
            }),
          ]),
        )) as typeof fetch,
    });
    const ruleset = await client.getRuleset("rp-main-v1");
    expect(ruleset.rules).toHaveLength(0);
    client.stop();
  });
});
