#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { isAbsolute, resolve as resolvePath } from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { pathToFileURL } from "node:url";
import { createDemoSearchEngine } from "@verqua/demo-search";
import {
  bucketFor,
  createVerquaClient,
  queryHash,
  VerquaSdkError,
} from "@verqua/sdk";

export const CLI_VERSION = "0.1.0";
export const DEFAULT_BASE_URL = "http://127.0.0.1:8790";

export const USAGE = `verqua — unified Verqua CLI

Usage:
  verqua [global options] <command> [subcommand] [options]

Global options:
  --base-url <url>   API base URL (env VERQUA_BASE_URL / VERQUA_API_URL, default ${DEFAULT_BASE_URL})
  --token <token>    Session or API token (env VERQUA_TOKEN)
  --project <id>     Default project id/slug for project-scoped commands (env VERQUA_PROJECT_ID)
  --json             Compact JSON output (default is pretty JSON)
  -h, --help         Show this help
  --version          Show the CLI version

Commands:
  project list [--status active|archived]
  case diagnose <query> [--project <id>] [--env primary|staging]
  metrics queries --project <id> --from <iso> --to <iso>
              [--granularity hour|day] [--query <text>] [--query-hash <hash>] [--env <env>] [--source <source>]
  gate create --project <id> --idempotency-key <key> --source-ref <json> --queries <json>
              [--mode fast_llm|hybrid_async] [--thresholds <json>] [--file <json>]
  gate get <gate_run_id>
  gate list --project <id>
  cluster list [--project <id>] [--status <csv>] [--attention] [--limit <n>] [--offset <n>]
  cluster ingest --file <json> | --query <text> [--project <id>] [--affected-pv <n>] [--signal-type <type>] [--severity <level>]
  cluster attribute <cluster_id> [--force-rule]
  cluster handoff <cluster_id>
  rule list [--project <id>]
  rule suggest [--project <id>] [--query <text>] [--cluster <id>] [--source-case <id>] [--ruleset <id>] [--cluster-context <json>]
  rule accept <suggestion_id> [--ruleset <id>]
  rule preview --query <text> [--project <id>] [--ruleset <id>] | [--rules <json>] [--top-k <n>]
  rule gate <ruleset_version> [--project <id>] [--request <json>] [--file <json>]
  exp list [--project <id>] [--layer <id>]
  exp create --layer <id> --name <name> --variants <json> [--project <id>] [--status running] [--file <json>]
  exp report <experiment_id>
  exp conclude <experiment_id> --decision <decision> --reason <text> [--variant <key>] [--human-confirmed]
  demo [--query <text>] [--top-k <n>]

Environment:
  VERQUA_BASE_URL     API base URL
  VERQUA_API_URL      Alias of VERQUA_BASE_URL
  VERQUA_TOKEN        Bearer session/API token
  VERQUA_PROJECT_ID   Default project id/slug for project-scoped commands
`;

const OPTIONS = {
  "base-url": { type: "string" },
  token: { type: "string" },
  json: { type: "boolean", short: "j" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean" },
  project: { type: "string" },
  id: { type: "string" },
  mode: { type: "string" },
  "idempotency-key": { type: "string" },
  "source-ref": { type: "string" },
  queries: { type: "string" },
  thresholds: { type: "string" },
  "baseline-round-id": { type: "string" },
  "callback-url": { type: "string" },
  status: { type: "string" },
  attention: { type: "boolean" },
  sort: { type: "string" },
  limit: { type: "string" },
  offset: { type: "string" },
  "force-rule": { type: "boolean" },
  file: { type: "string" },
  query: { type: "string" },
  cluster: { type: "string" },
  "source-case": { type: "string" },
  ruleset: { type: "string" },
  "cluster-context": { type: "string" },
  anomalies: { type: "string" },
  rules: { type: "string" },
  "top-k": { type: "string" },
  request: { type: "string" },
  layer: { type: "string" },
  name: { type: "string" },
  variants: { type: "string" },
  decision: { type: "string" },
  reason: { type: "string" },
  variant: { type: "string" },
  "human-confirmed": { type: "boolean" },
  "decided-by": { type: "string" },
  "affected-pv": { type: "string" },
  "signal-type": { type: "string" },
  severity: { type: "string" },
  source: { type: "string" },
  from: { type: "string" },
  to: { type: "string" },
  granularity: { type: "string" },
  "query-hash": { type: "string" },
  env: { type: "string" },
} satisfies NonNullable<ParseArgsConfig["options"]>;

type ParsedValues = ReturnType<typeof parseArgs<{ options: typeof OPTIONS; allowPositionals: true }>>["values"];

export interface RunCliOptions {
  env?: Record<string, string | undefined>;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  fetchImpl?: typeof fetch;
  cwd?: string;
}

class CliUsageError extends Error {}

function parseCliArgs(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      options: OPTIONS,
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    throw new CliUsageError(error instanceof Error ? error.message : String(error));
  }
}

function stringFlag(
  values: ParsedValues,
  name: keyof ParsedValues,
  required = false,
): string | undefined {
  const value = values[name];
  if (value === undefined) {
    if (required) throw new CliUsageError(`Missing required option --${String(name)}`);
    return undefined;
  }
  if (typeof value !== "string") {
    throw new CliUsageError(`Option --${String(name)} requires a value`);
  }
  if (required && value.trim() === "") {
    throw new CliUsageError(`Option --${String(name)} must not be empty`);
  }
  return value;
}

function numberFlag(values: ParsedValues, name: keyof ParsedValues): number | undefined {
  const raw = stringFlag(values, name);
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) {
    throw new CliUsageError(`Option --${String(name)} must be a number`);
  }
  return parsed;
}

function jsonFlag<T>(values: ParsedValues, name: keyof ParsedValues): T | undefined {
  const raw = stringFlag(values, name);
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new CliUsageError(`Option --${String(name)} must be valid JSON`);
  }
}

function readJsonFile(values: ParsedValues, cwd: string): unknown {
  const file = stringFlag(values, "file", true)!;
  const target = isAbsolute(file) ? file : resolvePath(cwd, file);
  let raw: string;
  try {
    raw = readFileSync(target, "utf8");
  } catch {
    throw new CliUsageError(`Cannot read file: ${file}`);
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new CliUsageError(`File is not valid JSON: ${file}`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function resolveProjectId(
  values: ParsedValues,
  env: Record<string, string | undefined>,
): string | undefined {
  const explicit = stringFlag(values, "project");
  if (explicit !== undefined) {
    const trimmed = explicit.trim();
    return trimmed === "" ? undefined : trimmed;
  }
  const fromEnv = env.VERQUA_PROJECT_ID;
  if (typeof fromEnv === "string" && fromEnv.trim() !== "") return fromEnv.trim();
  return undefined;
}

function requireResolvedProject(projectId: string | undefined): string {
  if (!projectId) {
    throw new CliUsageError(
      "Missing required project: pass --project <id> or set VERQUA_PROJECT_ID",
    );
  }
  return projectId;
}

function withProjectId(
  body: Record<string, unknown>,
  projectId: string | undefined,
): Record<string, unknown> {
  if (!projectId || body.project_id !== undefined) return body;
  return { ...body, project_id: projectId };
}

function requiredPositional(positionals: string[], index: number, label: string): string {
  const value = positionals[index];
  if (!value || value.trim() === "") {
    throw new CliUsageError(`${label} is required`);
  }
  return value;
}

function writeJson(
  value: unknown,
  values: ParsedValues,
  stdout: (text: string) => void,
): void {
  const compact = values.json === true;
  stdout(`${JSON.stringify(value, null, compact ? 0 : 2)}\n`);
}

async function runDemo(
  values: ParsedValues,
  stdout: (text: string) => void,
): Promise<number> {
  const query = stringFlag(values, "query") ?? "iphone16pro";
  const topK = numberFlag(values, "top-k") ?? 3;
  const engine = createDemoSearchEngine();
  const result = await engine.search({ query, top_k: topK });
  const layerId = "demo-layer";
  const salt = "demo-salt";
  const unitId = "demo-user-1";
  writeJson(
    {
      command: "demo",
      catalog_version: engine.catalog_version,
      query,
      query_hash: queryHash(query),
      bucket: {
        unit_id: unitId,
        layer_id: layerId,
        salt,
        value: bucketFor(unitId, layerId, salt),
      },
      result: {
        total: result.total,
        took_ms: result.took_ms,
        items: result.items.slice(0, topK).map((item) => ({
          item_id: item.item_id,
          title: item.title,
          rank: item.rank,
          score: item.score,
          category: item.category ?? null,
        })),
      },
    },
    values,
    stdout,
  );
  return 0;
}

export async function runCli(
  argv: string[],
  options: RunCliOptions = {},
): Promise<number> {
  const stdout = options.stdout ?? ((text: string) => process.stdout.write(text));
  const stderr = options.stderr ?? ((text: string) => process.stderr.write(text));
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();

  let parsed: ReturnType<typeof parseCliArgs>;
  try {
    parsed = parseCliArgs(argv);
  } catch (error) {
    if (error instanceof CliUsageError) {
      stderr(`${error.message}\n`);
      return 2;
    }
    throw error;
  }
  const { values, positionals } = parsed;
  const command = positionals[0];

  if (values.version === true) {
    stdout(`${CLI_VERSION}\n`);
    return 0;
  }
  if (!command || command === "help" || values.help === true) {
    stdout(USAGE);
    return 0;
  }

  const subcommand = positionals[1];
  const baseUrl =
    stringFlag(values, "base-url") ??
    env.VERQUA_BASE_URL ??
    env.VERQUA_API_URL ??
    DEFAULT_BASE_URL;
  const token = stringFlag(values, "token") ?? env.VERQUA_TOKEN ?? env.VERQUA_API_TOKEN;
  const projectId = resolveProjectId(values, env);

  const client = createVerquaClient({
    baseUrl,
    ...(token !== undefined ? { token } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });

  try {
    if (command === "demo") {
      return await runDemo(values, stdout);
    }

    if (command === "project") {
      if (subcommand === "list") {
        const status = stringFlag(values, "status");
        if (status !== undefined && status !== "active" && status !== "archived") {
          throw new CliUsageError("Option --status must be active or archived");
        }
        const result = await client.request("GET", "/platform/projects", {
          query: { status },
        });
        writeJson(result, values, stdout);
        return 0;
      }
      throw new CliUsageError("Usage: verqua project list [--status active|archived]");
    }

    if (command === "case") {
      if (subcommand === "diagnose") {
        const query = requiredPositional(positionals, 2, "query");
        const searchEnv = stringFlag(values, "env");
        if (searchEnv !== undefined && searchEnv !== "primary" && searchEnv !== "staging") {
          throw new CliUsageError("Option --env must be primary or staging");
        }
        const result = await client.request("POST", "/cases/auto-diagnose", {
          body: {
            query,
            ...(projectId ? { project_id: projectId } : {}),
            ...(searchEnv ? { env: searchEnv } : {}),
          },
        });
        writeJson(result, values, stdout);
        return 0;
      }
      throw new CliUsageError(
        "Usage: verqua case diagnose <query> [--project <id>] [--env primary|staging]",
      );
    }

    if (command === "metrics") {
      if (subcommand === "queries") {
        const project = requireResolvedProject(projectId);
        const from = stringFlag(values, "from", true)!;
        const to = stringFlag(values, "to", true)!;
        const granularity = stringFlag(values, "granularity");
        if (granularity !== undefined && granularity !== "hour" && granularity !== "day") {
          throw new CliUsageError("Option --granularity must be hour or day");
        }
        const result = await client.request("GET", "/telemetry/metrics/queries", {
          query: {
            project_id: project,
            from,
            to,
            granularity,
            query: stringFlag(values, "query"),
            query_hash: stringFlag(values, "query-hash"),
            env: stringFlag(values, "env"),
            source: stringFlag(values, "source"),
          },
        });
        writeJson(result, values, stdout);
        return 0;
      }
      throw new CliUsageError(
        "Usage: verqua metrics queries --project <id> --from <iso> --to <iso> [--granularity hour|day]",
      );
    }

    if (command === "gate") {
      if (subcommand === "create") {
        const project = projectId ?? requiredPositional(positionals, 2, "project id");
        let body: Record<string, unknown>;
        if (stringFlag(values, "file") !== undefined) {
          const fileBody = readJsonFile(values, cwd);
          if (!isRecord(fileBody)) throw new CliUsageError("--file must contain a JSON object");
          body = fileBody;
        } else {
          const sourceRef = jsonFlag<unknown>(values, "source-ref");
          const queries = jsonFlag<unknown>(values, "queries");
          if (sourceRef === undefined) throw new CliUsageError("Missing required option --source-ref");
          if (queries === undefined) throw new CliUsageError("Missing required option --queries");
          const thresholds = jsonFlag<unknown>(values, "thresholds");
          const baselineRoundId = stringFlag(values, "baseline-round-id");
          const callbackUrl = stringFlag(values, "callback-url");
          body = {
            idempotency_key: stringFlag(values, "idempotency-key", true),
            mode: stringFlag(values, "mode") ?? "fast_llm",
            source_ref: sourceRef,
            queries,
            ...(thresholds !== undefined ? { thresholds } : {}),
            ...(baselineRoundId ? { baseline_round_id: baselineRoundId } : {}),
            ...(callbackUrl ? { callback_url: callbackUrl } : {}),
          };
        }
        const result = await client.request("POST", `/eval/projects/${encodeURIComponent(project)}/gates`, { body });
        writeJson(result, values, stdout);
        return 0;
      }
      if (subcommand === "get") {
        const gateId =
          stringFlag(values, "id") ?? requiredPositional(positionals, 2, "gate_run_id");
        const result = await client.request("GET", `/eval/gates/${encodeURIComponent(gateId)}`);
        writeJson(result, values, stdout);
        return 0;
      }
      if (subcommand === "list") {
        const project = projectId ?? requiredPositional(positionals, 2, "project id");
        const result = await client.request(
          "GET",
          `/eval/projects/${encodeURIComponent(project)}/gates`,
        );
        writeJson(result, values, stdout);
        return 0;
      }
      throw new CliUsageError("Usage: verqua gate create|get|list ...");
    }

    if (command === "cluster") {
      if (subcommand === "list") {
        const limit = numberFlag(values, "limit");
        const offset = numberFlag(values, "offset");
        const result = await client.request("GET", "/cases/clusters", {
          query: {
            project_id: projectId,
            status: stringFlag(values, "status"),
            attention: values.attention === true ? "true" : undefined,
            sort: stringFlag(values, "sort"),
            limit,
            offset,
          },
        });
        writeJson(result, values, stdout);
        return 0;
      }
      if (subcommand === "ingest") {
        let body: Record<string, unknown>;
        if (stringFlag(values, "file") !== undefined) {
          const fileBody = readJsonFile(values, cwd);
          if (!isRecord(fileBody)) throw new CliUsageError("--file must contain a JSON object");
          body = fileBody;
        } else {
          const query = stringFlag(values, "query", true)!;
          const affectedPv = numberFlag(values, "affected-pv");
          const signalType = stringFlag(values, "signal-type");
          const severity = stringFlag(values, "severity");
          body = {
            source: stringFlag(values, "source") ?? "manual",
            items: [
              {
                query,
                ...(affectedPv !== undefined ? { affected_pv: affectedPv } : {}),
                ...(signalType ? { signal_type: signalType } : {}),
                ...(severity ? { severity } : {}),
              },
            ],
          };
        }
        body = withProjectId(body, projectId);
        const result = await client.request("POST", "/cases/ingest/badcases", { body });
        writeJson(result, values, stdout);
        return 0;
      }
      if (subcommand === "attribute") {
        const clusterId = requiredPositional(positionals, 2, "cluster_id");
        const result = await client.request(
          "POST",
          `/cases/clusters/${encodeURIComponent(clusterId)}/attribute`,
          { body: { force_rule: values["force-rule"] === true } },
        );
        writeJson(result, values, stdout);
        return 0;
      }
      if (subcommand === "handoff") {
        const clusterId = requiredPositional(positionals, 2, "cluster_id");
        const result = await client.request(
          "POST",
          `/cases/clusters/${encodeURIComponent(clusterId)}/handoff`,
          { body: {} },
        );
        writeJson(result, values, stdout);
        return 0;
      }
      throw new CliUsageError("Usage: verqua cluster list|ingest|attribute|handoff ...");
    }

    if (command === "rule") {
      if (subcommand === "list") {
        const result = await client.request("GET", "/rules/rulesets", {
          query: { project_id: projectId },
        });
        writeJson(result, values, stdout);
        return 0;
      }
      if (subcommand === "suggest") {
        const clusterContext = jsonFlag<Record<string, unknown>>(values, "cluster-context");
        const anomaliesRaw = stringFlag(values, "anomalies");
        const body = {
          ...(projectId ? { project_id: projectId } : {}),
          ...(stringFlag(values, "query") ? { query: stringFlag(values, "query") } : {}),
          ...(stringFlag(values, "cluster")
            ? { source_cluster_id: stringFlag(values, "cluster") }
            : {}),
          ...(stringFlag(values, "source-case")
            ? { source_case_id: stringFlag(values, "source-case") }
            : {}),
          ...(stringFlag(values, "ruleset") ? { ruleset_id: stringFlag(values, "ruleset") } : {}),
          ...(clusterContext ? { cluster_context: clusterContext } : {}),
          ...(anomaliesRaw
            ? { anomalies: anomaliesRaw.split(",").map((entry) => entry.trim()).filter(Boolean) }
            : {}),
        };
        const result = await client.request("POST", "/rules/ai/suggestions", { body });
        writeJson(result, values, stdout);
        return 0;
      }
      if (subcommand === "accept") {
        const suggestionId = requiredPositional(positionals, 2, "suggestion_id");
        const rulesetId = stringFlag(values, "ruleset");
        const result = await client.request(
          "POST",
          `/rules/ai/suggestions/${encodeURIComponent(suggestionId)}/accept`,
          { body: { ...(rulesetId ? { ruleset_id: rulesetId } : {}) } },
        );
        writeJson(result, values, stdout);
        return 0;
      }
      if (subcommand === "preview") {
        const query = stringFlag(values, "query", true)!;
        const rules = jsonFlag<unknown>(values, "rules");
        const rulesetId = stringFlag(values, "ruleset");
        if (rules === undefined && !rulesetId) {
          throw new CliUsageError("rule preview requires --rules or --ruleset");
        }
        const topK = numberFlag(values, "top-k");
        const result = await client.request("POST", "/rules/sandbox/preview", {
          body: {
            query,
            ...(projectId ? { project_id: projectId } : {}),
            ...(rules !== undefined ? { rules } : {}),
            ...(rulesetId ? { ruleset_id: rulesetId } : {}),
            ...(topK !== undefined ? { top_k: topK } : {}),
          },
        });
        writeJson(result, values, stdout);
        return 0;
      }
      if (subcommand === "gate") {
        const version = requiredPositional(positionals, 2, "ruleset_version");
        let body: Record<string, unknown> = {};
        if (stringFlag(values, "file") !== undefined) {
          const fileBody = readJsonFile(values, cwd);
          if (!isRecord(fileBody)) throw new CliUsageError("--file must contain a JSON object");
          body = fileBody;
        } else {
          const request = jsonFlag<Record<string, unknown>>(values, "request");
          body = {
            ...(projectId ? { project_id: projectId } : {}),
            ...(request ? { request } : {}),
          };
        }
        body = withProjectId(body, projectId);
        const result = await client.request(
          "POST",
          `/rules/releases/${encodeURIComponent(version)}/gate/request`,
          { body },
        );
        writeJson(result, values, stdout);
        return 0;
      }
      throw new CliUsageError("Usage: verqua rule list|suggest|accept|preview|gate ...");
    }

    if (command === "exp") {
      if (subcommand === "list") {
        const result = await client.request("GET", "/experiments/experiments", {
          query: {
            project_id: projectId,
            layer_id: stringFlag(values, "layer"),
          },
        });
        writeJson(result, values, stdout);
        return 0;
      }
      if (subcommand === "create") {
        let body: Record<string, unknown>;
        if (stringFlag(values, "file") !== undefined) {
          const fileBody = readJsonFile(values, cwd);
          if (!isRecord(fileBody)) throw new CliUsageError("--file must contain a JSON object");
          body = fileBody;
        } else {
          const variants = jsonFlag<unknown>(values, "variants");
          if (variants === undefined) throw new CliUsageError("Missing required option --variants");
          body = {
            layer_id: stringFlag(values, "layer", true),
            name: stringFlag(values, "name", true),
            status: stringFlag(values, "status") ?? "running",
            variants,
          };
        }
        body = withProjectId(body, projectId);
        const result = await client.request("POST", "/experiments/experiments", { body });
        writeJson(result, values, stdout);
        return 0;
      }
      if (subcommand === "report") {
        const experimentId = requiredPositional(positionals, 2, "experiment_id");
        const result = await client.request(
          "GET",
          `/experiments/experiments/${encodeURIComponent(experimentId)}/report`,
        );
        writeJson(result, values, stdout);
        return 0;
      }
      if (subcommand === "conclude") {
        const experimentId = requiredPositional(positionals, 2, "experiment_id");
        const variantKey = stringFlag(values, "variant");
        const decidedBy = stringFlag(values, "decided-by");
        const result = await client.request(
          "POST",
          `/experiments/experiments/${encodeURIComponent(experimentId)}/conclusions`,
          {
            body: {
              decision: stringFlag(values, "decision", true),
              reason: stringFlag(values, "reason", true),
              ...(variantKey ? { variant_key: variantKey } : {}),
              human_confirmed: values["human-confirmed"] === true,
              ...(decidedBy ? { decided_by: decidedBy } : {}),
            },
          },
        );
        writeJson(result, values, stdout);
        return 0;
      }
      throw new CliUsageError("Usage: verqua exp list|create|report|conclude ...");
    }

    stderr(`Unknown command: ${command}\n\n${USAGE}`);
    return 2;
  } catch (error) {
    if (error instanceof CliUsageError) {
      stderr(`${error.message}\n`);
      return 2;
    }
    if (error instanceof VerquaSdkError) {
      if (values.json === true) {
        stderr(`${JSON.stringify({ error: error.code, message: error.message, status: error.status ?? null })}\n`);
      } else {
        stderr(`${error.code}: ${error.message}\n`);
      }
      return 1;
    }
    stderr(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
