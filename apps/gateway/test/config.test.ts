import { describe, expect, it } from "vitest";
import {
  ConfigError,
  loadConfig,
  loadWorkerConfig,
  redactConfig,
  type GatewayConfig,
} from "../src/config.js";

const baseYaml = `
adapter:
  type: demo
  mode: in-process
trafficlab:
  baseUrl: https://trafficlab.example.com
  token: yaml-trafficlab-token
rulepilot:
  baseUrl: https://rulepilot.example.com
  deliveryToken: yaml-rulepilot-token
server:
  port: 8787
  host: 127.0.0.1
  internalToken: yaml-internal-token
`;

describe("gateway configuration", () => {
  it("parses YAML, applies defaults and records the winning sources", () => {
    const loaded = loadConfig({ yaml: baseYaml, env: {} });

    expect(loaded.config.adapter).toMatchObject({ type: "demo", mode: "in-process" });
    expect(loaded.config.trafficlab?.baseUrl).toBe("https://trafficlab.example.com");
    expect(loaded.config.rulepilot?.baseUrl).toBe("https://rulepilot.example.com");
    expect(loaded.config.server).toMatchObject({
      port: 8787,
      host: "127.0.0.1",
      internalToken: "yaml-internal-token",
      allowOverrideRulesetVersion: false,
    });
    expect(loaded.config.caseloop).toBeUndefined();
    expect(loaded.sources).toMatchObject({
      adapter: "yaml",
      trafficlab: "yaml",
      rulepilot: "yaml",
      server: "yaml",
    });
  });

  it("lets environment variables override YAML values", () => {
    const loaded = loadConfig({
      yaml: baseYaml,
      env: {
        GATEWAY_PORT: "9999",
        GATEWAY_HOST: "0.0.0.0",
        GATEWAY_INTERNAL_TOKEN: "env-internal-token",
        TRAFFICLAB_TOKEN: "env-trafficlab-token",
        RULEPILOT_DELIVERY_TOKEN: "env-rulepilot-token",
      },
    });

    expect(loaded.config.server.port).toBe(9999);
    expect(loaded.config.server.host).toBe("0.0.0.0");
    expect(loaded.config.server.internalToken).toBe("env-internal-token");
    expect(loaded.config.trafficlab?.token).toBe("env-trafficlab-token");
    expect(loaded.config.rulepilot?.deliveryToken).toBe("env-rulepilot-token");
    expect(loaded.sources.server).toBe("env");
    expect(loaded.sources.trafficlab).toBe("env");
    expect(loaded.sources.rulepilot).toBe("env");
  });

  it("accepts custom apiBasePath prefixes for the unified Verqua API", () => {
    const loaded = loadConfig({
      yaml: `
adapter:
  type: demo
trafficlab:
  baseUrl: https://api.verqua.test
  token: tl-token
  apiBasePath: /v1/experiments
rulepilot:
  baseUrl: https://api.verqua.test
  deliveryToken: rp-token
  apiBasePath: /v1/rules/delivery
server:
  internalToken: internal
`,
      env: {},
    });
    expect(loaded.config.trafficlab?.apiBasePath).toBe("/v1/experiments");
    expect(loaded.config.rulepilot?.apiBasePath).toBe("/v1/rules/delivery");

    const withCaseLoop = loadConfig({
      yaml: `
adapter:
  type: demo
caseloop:
  baseUrl: https://api.verqua.test
  ingestToken: cl-token
  apiBasePath: /v1/cases
server:
  internalToken: internal
`,
      env: {},
    });
    expect(withCaseLoop.config.caseloop?.apiBasePath).toBe("/v1/cases");
  });

  it("supports every subset of the three optional upstream blocks", () => {
    const rulepilotOnly = loadConfig({
      yaml: `
adapter:
  type: demo
rulepilot:
  baseUrl: https://rulepilot.example.com
  deliveryToken: rp-token
server:
  internalToken: internal
`,
      env: {},
    });
    expect(rulepilotOnly.config.rulepilot).toBeDefined();
    expect(rulepilotOnly.config.trafficlab).toBeUndefined();
    expect(rulepilotOnly.config.caseloop).toBeUndefined();

    const trafficlabOnly = loadConfig({
      yaml: `
adapter:
  type: demo
trafficlab:
  baseUrl: https://trafficlab.example.com
  token: tl-token
server:
  internalToken: internal
`,
      env: {},
    });
    expect(trafficlabOnly.config.trafficlab).toBeDefined();
    expect(trafficlabOnly.config.rulepilot).toBeUndefined();

    const full = loadConfig({ yaml: baseYaml, env: { CASELOOP_BASE_URL: "https://caseloop.example.com", CASELOOP_INGEST_TOKEN: "cl-token" } });
    expect(full.config.caseloop).toMatchObject({
      baseUrl: "https://caseloop.example.com",
      ingestToken: "cl-token",
    });
  });

  it("builds a Workers-friendly config from env bindings", () => {
    const env = {
      GATEWAY_CONFIG_JSON: JSON.stringify({
        adapter: { type: "demo", mode: "http", baseUrl: "https://demo-search.internal" },
        rulepilot: {
          baseUrl: "https://rulepilot.example.com",
          deliveryToken: "json-token",
        },
        server: { internalToken: "json-internal-token" },
      }),
      TRAFFICLAB_BASE_URL: "https://trafficlab.example.com",
      TRAFFICLAB_TOKEN: "binding-token",
    };

    const loaded = loadWorkerConfig(env);
    expect(loaded.config.adapter).toMatchObject({ type: "demo", mode: "http" });
    expect(loaded.config.rulepilot?.deliveryToken).toBe("json-token");
    expect(loaded.config.trafficlab?.token).toBe("binding-token");
    expect(loaded.config.server.port).toBe(8787);
    expect(loaded.sources.trafficlab).toBe("env");
  });

  it("uses DEMO_SEARCH_URL to switch the demo adapter into HTTP mode", () => {
    const loaded = loadConfig({
      yaml: baseYaml,
      env: { DEMO_SEARCH_URL: "http://127.0.0.1:7801" },
    });
    expect(loaded.config.adapter).toMatchObject({
      type: "demo",
      mode: "http",
      baseUrl: "http://127.0.0.1:7801",
    });
    expect(loaded.sources.adapter).toBe("env");
  });

  it("expands ${ENV_VAR} placeholders in YAML", () => {
    const loaded = loadConfig({
      yaml: `
adapter:
  type: demo
rulepilot:
  baseUrl: https://rulepilot.example.com
  deliveryToken: \${RULEPILOT_DELIVERY_TOKEN}
server:
  internalToken: \${GATEWAY_INTERNAL_TOKEN}
`,
      env: {
        RULEPILOT_DELIVERY_TOKEN: "expanded-rp-token",
        GATEWAY_INTERNAL_TOKEN: "expanded-internal-token",
      },
    });
    expect(loaded.config.rulepilot?.deliveryToken).toBe("expanded-rp-token");
    expect(loaded.config.server.internalToken).toBe("expanded-internal-token");
  });

  it("fails fast with field-level issues for an invalid config", () => {
    let error: unknown;
    try {
      loadConfig({
        yaml: `
adapter:
  type: unknown
server:
  port: 70000
`,
        env: {},
      });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(ConfigError);
    const issues = (error as ConfigError).issues;
    expect(issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining(["adapter.type", "server.internalToken", "server.port"]),
    );
  });

  it("redacts every secret before it is logged", () => {
    const loaded = loadConfig({
      yaml: `
adapter:
  type: rest_json
  request:
    url: https://search.example.com/v1/search
    headers:
      Authorization: Bearer super-secret
  response:
    items_path: data.items
    fields:
      item_id: id
trafficlab:
  baseUrl: https://trafficlab.example.com
  token: traffic-secret
rulepilot:
  baseUrl: https://rulepilot.example.com
  deliveryToken: delivery-secret
caseloop:
  baseUrl: https://caseloop.example.com
  ingestToken: ingest-secret
server:
  internalToken: internal-secret
`,
      env: {},
    });

    const serialized = JSON.stringify(redactConfig(loaded.config));
    for (const secret of [
      "super-secret",
      "traffic-secret",
      "delivery-secret",
      "ingest-secret",
      "internal-secret",
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect(serialized).toContain("redacted");
  });

  it("keeps the parsed config immutable from later env mutations", () => {
    const env: Record<string, string | undefined> = { GATEWAY_PORT: "9000" };
    const loaded = loadConfig({ yaml: baseYaml, env });
    env.GATEWAY_PORT = "9001";
    expect(loaded.config.server.port).toBe(9000);
  });

  it("supports an explicit YAML config with no upstreams", () => {
    const loaded = loadConfig({
      yaml: `
adapter:
  type: demo
server:
  internalToken: only-internal
`,
      env: {},
    });
    const config: GatewayConfig = loaded.config;
    expect(config.trafficlab).toBeUndefined();
    expect(config.rulepilot).toBeUndefined();
    expect(config.caseloop).toBeUndefined();
  });

  it("parses gateway pipeline profiles/providers and resolves env placeholders", () => {
    const loaded = loadConfig({
      yaml: `
adapter:
  type: demo
server:
  internalToken: internal-secret
pipeline:
  default: default
  providers:
    rank:
      ltr:
        type: rest_json
        endpoint: https://rank.example.test/rank
        token: \${RANK_TOKEN}
    rerank:
      ce:
        type: rest_json
        endpoint: https://rerank.example.test/rerank
        timeoutMs: 120
    ad_mix:
      ads:
        type: rest_json
        endpoint: https://ads.example.test/ads
        token: \${ADS_TOKEN}
  profiles:
    default:
      schema_version: "1.0"
      pipeline_id: default
      pipeline_version: pl-default-v1
      stages:
        - { stage_id: q, kind: rule_hook, hook: pre_recall }
        - { stage_id: recall, kind: recall, provider: adapter }
        - { stage_id: rank, kind: rank, provider: ltr }
        - { stage_id: finalize, kind: rule_hook, hook: finalize }
`,
      env: { RANK_TOKEN: "rank-secret-token", ADS_TOKEN: "ads-secret-token" },
    });

    expect(loaded.sources.pipeline).toBe("yaml");
    expect(loaded.config.pipeline?.default).toBe("default");
    expect(loaded.config.pipeline?.providers?.rank?.ltr).toMatchObject({
      type: "rest_json",
      endpoint: "https://rank.example.test/rank",
      token: "rank-secret-token",
    });
    const masked = JSON.stringify(redactConfig(loaded.config));
    expect(masked).not.toContain("rank-secret-token");
    expect(masked).not.toContain("ads-secret-token");
    expect(masked).toContain("[redacted]");
  });

  it("validates optional rulepilot projectId for pipeline delivery", () => {
    const loaded = loadConfig({
      yaml: `
adapter:
  type: demo
server:
  internalToken: internal-secret
rulepilot:
  baseUrl: https://rulepilot.example.com
  deliveryToken: token
  projectId: proj_main
`,
      env: {},
    });
    expect(loaded.config.rulepilot?.projectId).toBe("proj_main");
    try {
      loadConfig({
        yaml: `
adapter:
  type: demo
server:
  internalToken: internal-secret
rulepilot:
  baseUrl: https://rulepilot.example.com
  deliveryToken: token
  projectId: ""
`,
        env: {},
      });
      throw new Error("expected config error");
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).issues.map((issue) => issue.path)).toContain(
        "rulepilot.projectId",
      );
    }
  });

  it("rejects unknown pipeline providers, invalid definitions and unknown default profiles", () => {
    try {
      loadConfig({
        yaml: `
adapter:
  type: demo
server:
  internalToken: internal-secret
pipeline:
  default: nope
  profiles:
    default:
      schema_version: "1.0"
      pipeline_id: default
      pipeline_version: pl-default-v1
      stages:
        - stage_id: recall
          kind: recall
          provider: missing_recall
`,
        env: {},
      });
      throw new Error("expected config error");
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      const issues = (error as ConfigError).issues.map((issue) => issue.path);
      expect(issues).toEqual(
        expect.arrayContaining(["pipeline.profiles.default.stages.recall", "pipeline.default"]),
      );
    }

    try {
      loadConfig({
        yaml: `
adapter:
  type: demo
server:
  internalToken: internal-secret
pipeline:
  default: default
  profiles:
    default:
      schema_version: "1.0"
      pipeline_id: default
      pipeline_version: bad-version
      stages:
        - stage_id: recall
          kind: recall
          provider: adapter
`,
        env: {},
      });
      throw new Error("expected config error");
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).issues.some((issue) => issue.path === "pipeline.profiles.default")).toBe(true);
    }
  });
});
