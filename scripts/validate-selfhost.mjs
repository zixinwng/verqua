#!/usr/bin/env node
/**
 * Static validation for self-hosted container assets (no Docker daemon needed).
 *
 * Usage: node scripts/validate-selfhost.mjs [repo-root]
 */
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const targetRoot = resolve(process.argv[2] ?? scriptRoot);
const requireFromGateway = createRequire(join(scriptRoot, "apps/gateway/package.json"));
const { parse: parseYaml } = requireFromGateway("yaml");

const errors = [];

function check(condition, message) {
  if (!condition) errors.push(message);
}

function read(relativePath) {
  const fullPath = join(targetRoot, relativePath);
  if (!existsSync(fullPath)) {
    errors.push(`missing required file: ${relativePath}`);
    return null;
  }
  return readFileSync(fullPath, "utf8");
}

function includesCheck(text, needle, message) {
  check(text.includes(needle), message);
}

function dependsOnService(dependsOn, name) {
  if (Array.isArray(dependsOn)) return dependsOn.includes(name);
  if (dependsOn && typeof dependsOn === "object") return Object.hasOwn(dependsOn, name);
  return false;
}

/* ----------------------------- Dockerfile ----------------------------- */

const dockerfileText = read("Dockerfile");
let stageNames = new Set();

if (dockerfileText !== null) {
  const allowedInstructions = new Set([
    "FROM",
    "RUN",
    "COPY",
    "ENV",
    "WORKDIR",
    "USER",
    "EXPOSE",
    "CMD",
    "ENTRYPOINT",
    "VOLUME",
    "ARG",
    "LABEL",
    "HEALTHCHECK",
    "ADD",
    "SHELL",
    "STOPSIGNAL",
  ]);
  const stages = [];
  const lines = dockerfileText.split(/\r?\n/u);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line || line.startsWith("#")) continue;
    const instruction = line.split(/\s+/u)[0].toUpperCase();
    if (!allowedInstructions.has(instruction)) {
      errors.push(`Dockerfile:${index + 1} unknown instruction: ${instruction}`);
    }
    if (instruction === "FROM") {
      const match = line.match(/^FROM\s+(\S+)(?:\s+AS\s+([A-Za-z0-9_.-]+))?/iu);
      if (!match) {
        errors.push(`Dockerfile:${index + 1} invalid FROM instruction`);
        continue;
      }
      stages.push({
        image: match[1],
        alias: match[2] ?? null,
        lines: [],
      });
    } else if (stages.length === 0) {
      errors.push(`Dockerfile:${index + 1} instruction before FROM`);
    } else {
      stages[stages.length - 1].lines.push(line);
    }
  }

  stageNames = new Set(stages.map((stage) => stage.alias).filter(Boolean));
  for (const required of ["api", "web", "gateway", "demo-search", "build", "web-build"]) {
    check(stageNames.has(required), `Dockerfile must define a stage named ${required}`);
  }
  check(
    stages.length > 0 && stages[stages.length - 1].alias === "gateway",
    "Dockerfile default (final) stage must be gateway",
  );

  for (let index = 0; index < stages.length; index += 1) {
    const stage = stages[index];
    const label = stage.alias ?? `stage#${index}`;
    for (const line of stage.lines) {
      if (/^COPY\s+--from=/iu.test(line)) {
        const reference = line.match(/^COPY\s+--from=([^\s]+)/iu)?.[1];
        const referenceIndex = stages.findIndex((candidate) => candidate.alias === reference);
        check(
          referenceIndex >= 0,
          `Dockerfile stage ${label} COPY --from references unknown stage ${reference}`,
        );
        if (referenceIndex >= 0) {
          check(
            referenceIndex < index,
            `Dockerfile stage ${label} must COPY --from an earlier stage (${reference})`,
          );
        }
      } else if (/^COPY\s+/iu.test(line)) {
        const remainder = line.replace(/^COPY\s+/iu, "");
        const tokens = remainder.split(/\s+/u);
        const sources = tokens.slice(0, -1).filter((token) => !token.startsWith("--"));
        for (const source of sources) {
          check(
            existsSync(join(targetRoot, source)),
            `Dockerfile stage ${label} COPY source missing: ${source}`,
          );
        }
      }
    }
  }

  const byAlias = new Map(
    stages.filter((stage) => stage.alias).map((stage) => [stage.alias, stage]),
  );
  const stageText = (alias) =>
    (byAlias.get(alias)?.lines ?? []).join("\n");

  const gateway = stageText("gateway");
  includesCheck(gateway, "apps/gateway/dist/cli.js", "gateway stage must run the gateway CLI");
  includesCheck(gateway, "EXPOSE 8787", "gateway stage must expose port 8787");
  includesCheck(gateway, "USER node", "gateway stage must run as the non-root node user");

  const api = stageText("api");
  includesCheck(api, "apps/api/dist/node.js", "api stage must run the API entrypoint");
  includesCheck(api, "EXPOSE 8790", "api stage must expose port 8790");
  includesCheck(api, "VERQUA_HOST=0.0.0.0", "api stage must bind 0.0.0.0");
  includesCheck(
    api,
    "VERQUA_SQLITE_PATH=/app/data/verqua.sqlite",
    "api stage must default VERQUA_SQLITE_PATH to /app/data/verqua.sqlite",
  );
  includesCheck(api, "/app/data", "api stage must create the /app/data data directory");
  includesCheck(api, "USER node", "api stage must run as the non-root node user");

  const web = stageText("web");
  check(
    byAlias.get("web")?.image.includes("nginx"),
    "web stage must be based on an nginx image",
  );
  includesCheck(
    web,
    "/etc/nginx/templates/default.conf.template",
    "web stage must install the nginx reverse-proxy template",
  );
  includesCheck(web, "/usr/share/nginx/html", "web stage must copy the built web assets");
  includesCheck(web, "EXPOSE 80", "web stage must expose port 80");

  const demoSearch = stageText("demo-search");
  includesCheck(
    demoSearch,
    "packages/demo-search/dist/cli.js",
    "demo-search stage must run the demo search CLI",
  );
  includesCheck(demoSearch, "EXPOSE 7801", "demo-search stage must expose port 7801");
}

/* --------------------------- docker-compose --------------------------- */

const composeText = read("docker-compose.yml");
let compose = null;
if (composeText !== null) {
  try {
    compose = parseYaml(composeText);
  } catch (error) {
    errors.push(
      `docker-compose.yml is not valid YAML: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

if (compose && typeof compose === "object") {
  const services = compose.services ?? {};
  for (const name of ["api", "web", "gateway", "demo-search"]) {
    check(
      Boolean(services[name]) && typeof services[name] === "object",
      `docker-compose.yml must define service ${name}`,
    );
  }

  for (const [name, service] of Object.entries(services)) {
    const target = service?.build?.target;
    check(
      typeof target === "string" && stageNames.has(target),
      `docker-compose.yml service ${name} build target must exist in Dockerfile: ${String(target)}`,
    );
  }

  const api = services.api ?? {};
  const apiVolumes = Array.isArray(api.volumes) ? api.volumes : [];
  const apiDataMount = apiVolumes.find((entry) => String(entry).endsWith(":/app/data"));
  check(
    Boolean(apiDataMount),
    "docker-compose.yml service api must mount a named volume at /app/data",
  );
  const apiVolumeName = apiDataMount ? String(apiDataMount).split(":")[0] : "";
  check(
    Boolean(apiVolumeName) &&
      compose.volumes &&
      typeof compose.volumes === "object" &&
      Object.hasOwn(compose.volumes, apiVolumeName),
    `docker-compose.yml must declare named volume ${apiVolumeName || "(missing)"} under volumes`,
  );
  const apiEnv = api.environment ?? {};
  check(
    apiEnv.VERQUA_HOST === "0.0.0.0",
    "docker-compose.yml service api must set VERQUA_HOST=0.0.0.0",
  );
  check(
    String(apiEnv.VERQUA_SQLITE_PATH ?? "").includes("/app/data/verqua.sqlite"),
    "docker-compose.yml service api must configure VERQUA_SQLITE_PATH in /app/data",
  );
  check(
    Object.hasOwn(apiEnv, "VERQUA_PG_URL"),
    "docker-compose.yml service api must allow VERQUA_PG_URL overrides",
  );
  check(
    Array.isArray(api.ports) && api.ports.length > 0,
    "docker-compose.yml service api must publish a host port",
  );

  const web = services.web ?? {};
  check(
    dependsOnService(web.depends_on, "api"),
    "docker-compose.yml service web must depend on api",
  );
  check(
    Boolean(web.environment?.API_UPSTREAM),
    "docker-compose.yml service web must set API_UPSTREAM",
  );
  check(
    Array.isArray(web.ports) && web.ports.length > 0,
    "docker-compose.yml service web must publish a host port",
  );

  const gateway = services.gateway ?? {};
  check(
    dependsOnService(gateway.depends_on, "api"),
    "docker-compose.yml service gateway must depend on api",
  );
  const gatewayEnv = gateway.environment ?? {};
  for (const key of [
    "RULEPILOT_BASE_URL",
    "RULEPILOT_DELIVERY_TOKEN",
    "TRAFFICLAB_BASE_URL",
    "TRAFFICLAB_TOKEN",
    "CASELOOP_BASE_URL",
    "CASELOOP_INGEST_TOKEN",
  ]) {
    check(Boolean(gatewayEnv[key]), `docker-compose.yml service gateway must set ${key}`);
  }
  check(
    String(gatewayEnv.DEMO_SEARCH_URL ?? "").includes("demo-search"),
    "docker-compose.yml service gateway must point DEMO_SEARCH_URL at demo-search",
  );
  check(
    String(gatewayEnv.SEARCH_ADAPTER ?? "").includes("demo"),
    "docker-compose.yml service gateway must default SEARCH_ADAPTER to demo",
  );
  check(
    Array.isArray(gateway.ports) && gateway.ports.length > 0,
    "docker-compose.yml service gateway must publish a host port",
  );

  const demoSearch = services["demo-search"] ?? {};
  check(
    Array.isArray(demoSearch.profiles) && demoSearch.profiles.includes("demo"),
    "docker-compose.yml service demo-search must be opt-in under profiles: [demo]",
  );
  check(
    Array.isArray(demoSearch.ports) && demoSearch.ports.length > 0,
    "docker-compose.yml service demo-search must publish a host port",
  );

  const referencedVariables = new Set();
  for (const match of composeText.matchAll(/\$\{([A-Z][A-Z0-9_]*)(?::-[^}]*)?\}/gu)) {
    referencedVariables.add(match[1]);
  }
  const envExample = read(".env.example");
  if (envExample !== null) {
    const documented = new Set();
    for (const line of envExample.split(/\r?\n/u)) {
      const match = line.match(/^\s*([A-Z][A-Z0-9_]*)=/u);
      if (match) documented.add(match[1]);
    }
    for (const variable of referencedVariables) {
      check(
        documented.has(variable),
        `.env.example must document compose variable ${variable}`,
      );
    }
  }
}

/* ---------------------------- nginx template --------------------------- */

const nginxTemplate = read("docker/nginx/default.conf.template");
if (nginxTemplate !== null) {
  for (const needle of [
    "location /api/",
    "location /v1/",
    "proxy_pass ${API_UPSTREAM};",
    "try_files $uri $uri/ /index.html;",
  ]) {
    includesCheck(
      nginxTemplate,
      needle,
      `docker/nginx/default.conf.template must contain: ${needle}`,
    );
  }
}

if (errors.length > 0) {
  process.stderr.write(`self-hosted asset validation failed (${errors.length} issue(s)):\n`);
  for (const error of errors) {
    process.stderr.write(`  - ${error}\n`);
  }
  process.exit(1);
}

process.stdout.write(
  "self-hosted assets valid: Dockerfile targets (gateway default, api, web, demo-search), docker-compose services/volume/profile/env, .env.example and nginx template\n",
);
