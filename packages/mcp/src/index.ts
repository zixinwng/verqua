import { createVerquaClient } from "@verqua/sdk";

export const MCP_SERVER_NAME = "verqua-mcp";
export const MCP_SERVER_VERSION = "0.1.0";
export const MCP_PROTOCOL_VERSION = "2024-11-05";

export const MCP_TOOLS = [
  "create_regression_gate",
  "get_regression_gate",
  "ingest_badcases",
  "list_clusters",
  "handoff_cluster",
  "suggest_rules",
  "preview_sandbox",
  "create_experiment",
  "conclude_experiment",
  "list_projects",
  "auto_diagnose_query",
  "get_query_metrics",
  "get_eligible_options",
  "start_autopilot_run",
  "get_autopilot_run",
  "list_change_requests",
  "get_overview_summary",
  "list_approval_inbox",
  "list_eval_rounds",
  "get_eval_round",
  "create_eval_round",
  "list_query_sets",
  "list_rulesets",
  "list_experiments",
  "list_experiment_metrics",
  "list_ranking_models",
  "list_ranking_endpoints",
  "export_ranking_dataset",
  "start_ranking_training",
  "get_ai_answer_resolution_metrics",
  "list_ai_answer_versions",
  "compare_ai_answer_sandbox",
  "run_ai_answer_eval_round",
  "get_personalization_status",
  "list_eval_personas",
  "generate_eval_personas",
  "preview_personalized_serp",
] as const;

export type McpToolName = (typeof MCP_TOOLS)[number];

export type McpToolRiskLevel = "read" | "write_confirm" | "restricted";

export interface McpToolDefinition {
  name: McpToolName;
  description: string;
  riskLevel: McpToolRiskLevel;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export interface VerquaMcpOptions {
  baseUrl: string;
  token?: string;
  apiPrefix?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class McpToolError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "McpToolError";
    this.code = code;
  }
}

export const TOOL_DEFINITIONS: McpToolDefinition[] = [
  {
    name: "create_regression_gate",
    riskLevel: "write_confirm",
    description:
      "Create an offline regression gate under an eval project (POST /v1/eval/projects/:id/gates).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string" },
        idempotency_key: { type: "string" },
        mode: { type: "string", enum: ["fast_llm", "hybrid_async"] },
        source_ref: { type: "object" },
        queries: { type: "array" },
        thresholds: { type: "object" },
        baseline_round_id: { type: "string" },
        callback_url: { type: "string" },
        request: { type: "object" },
      },
      required: ["project_id"],
    },
  },
  {
    name: "get_regression_gate",
    riskLevel: "read",
    description: "Fetch a regression gate run by id (GET /v1/eval/gates/:id).",
    inputSchema: {
      type: "object",
      properties: { gate_run_id: { type: "string" } },
      required: ["gate_run_id"],
    },
  },
  {
    name: "ingest_badcases",
    riskLevel: "write_confirm",
    description:
      "Ingest badcase observations into the cases pool (POST /v1/cases/ingest/badcases).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: {
          type: "string",
          description: "Optional project id/slug scope; defaults to the tenant default project.",
        },
        source: { type: "string" },
        batch_id: { type: "string" },
        items: { type: "array" },
      },
      required: ["items"],
    },
  },
  {
    name: "list_clusters",
    riskLevel: "read",
    description:
      "List badcase clusters with optional project/status/attention filters (GET /v1/cases/clusters).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: {
          type: "string",
          description: "Optional project id/slug filter, sent as the project_id query parameter.",
        },
        status: { type: "string" },
        attention: { type: "boolean" },
        sort: { type: "string" },
        limit: { type: "number" },
        offset: { type: "number" },
      },
    },
  },
  {
    name: "handoff_cluster",
    riskLevel: "write_confirm",
    description:
      "Hand a cluster off to RulePilot (POST /v1/cases/clusters/:id/handoff).",
    inputSchema: {
      type: "object",
      properties: { cluster_id: { type: "string" } },
      required: ["cluster_id"],
    },
  },
  {
    name: "suggest_rules",
    riskLevel: "write_confirm",
    description:
      "Generate rule suggestions from a query/cluster (POST /v1/rules/ai/suggestions).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: {
          type: "string",
          description: "Optional project id/slug scope; forwarded in the request body.",
        },
        source_cluster_id: { type: "string" },
        source_case_id: { type: "string" },
        query: { type: "string" },
        ruleset_id: { type: "string" },
        cluster_context: { type: "object" },
        anomalies: { type: "array" },
      },
    },
  },
  {
    name: "preview_sandbox",
    riskLevel: "read",
    description:
      "Run a deterministic sandbox preview using explicit rules, a ruleset, a pipeline version or a pipeline profile (POST /v1/rules/sandbox/preview).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        rules: { type: "array" },
        ruleset_id: { type: "string" },
        ruleset_ids: { type: "array", items: { type: "string" } },
        project_id: {
          type: "string",
          description: "Optional project id/slug scope; forwarded in the request body.",
        },
        pipeline_id: {
          type: "string",
          description:
            "Pipeline profile id to preview (accepted as alias of pipeline_profile_id by the rules preview API).",
        },
        pipeline_profile_id: {
          type: "string",
          description: "Pipeline profile id to preview (draft or active based on pipeline_mode).",
        },
        pipeline_version: {
          type: "string",
          description: "Published pipeline version to preview (e.g. pl-default-v1).",
        },
        pipeline_mode: { type: "string", enum: ["draft", "active"] },
        env: { type: "string", enum: ["primary", "staging"] },
        top_k: { type: "number" },
      },
      required: ["query"],
    },
  },
  {
    name: "create_experiment",
    riskLevel: "write_confirm",
    description:
      "Create an online experiment (POST /v1/experiments/experiments). Supports experiment_profile, primary_metric_id, secondary_metric_ids, structured guardrail_configs (all metric keys from list_experiment_metrics), legacy guardrail_zero_result_max, plus variants bound to approved ruleset versions and pipeline overrides.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: {
          type: "string",
          description: "Optional project id/slug scope; forwarded as body.project_id.",
        },
        layer_id: {
          type: "string",
          description: "Experiment layer id (GET /v1/experiments/layers).",
        },
        name: { type: "string", description: "Experiment name." },
        description: { type: "string", description: "Optional experiment description." },
        experiment_profile: {
          type: "string",
          enum: ["pure_search", "ai_answer", "hybrid"],
          description:
            "Experiment scenario profile. auto-inferred to ai_answer when a variant binds algorithm_params.ai_answer_version. Requires search_ai_answer capability when ai_answer.",
        },
        primary_metric_id: {
          type: "string",
          description:
            "Primary metric_key from list_experiment_metrics (e.g. ctr, conversion_rate, session_resolution_rate). Defaults by profile when omitted.",
        },
        secondary_metric_ids: {
          type: "array",
          items: { type: "string" },
          description: "Secondary observation metric_keys from list_experiment_metrics.",
        },
        guardrail_configs: {
          type: "array",
          description:
            "Structured guardrail rules: { metric_key, operator: max|min|relative_drop_max|relative_rise_max|anti_siphoning, threshold, severity: critical|warning, min_sample_per_arm }.",
          items: {
            type: "object",
            properties: {
              metric_key: { type: "string" },
              operator: {
                type: "string",
                enum: ["max", "min", "relative_drop_max", "relative_rise_max", "anti_siphoning"],
              },
              threshold: { type: ["number", "null"] },
              severity: { type: "string", enum: ["critical", "warning"] },
              min_sample_per_arm: { type: "integer", minimum: 0 },
            },
            required: ["metric_key", "operator", "severity", "min_sample_per_arm"],
          },
        },
        status: {
          type: "string",
          enum: ["draft", "running", "paused", "concluded", "archived"],
          description: "Initial experiment status (defaults to running).",
        },
        assignment_unit: {
          type: "string",
          enum: ["user", "session", "query", "request"],
          description: "Traffic assignment unit.",
        },
        range_start: {
          type: "integer",
          minimum: 0,
          maximum: 10000,
          description: "Traffic range start in basis points (0-10000).",
        },
        range_end: {
          type: "integer",
          minimum: 0,
          maximum: 10000,
          description: "Traffic range end in basis points (0-10000).",
        },
        guardrail_zero_result_max: {
          type: ["number", "null"],
          description: "Maximum allowed zero-result rate (0-1) for the guardrail, or null to disable.",
        },
        ruleset_version: {
          type: "string",
          description:
            "Optional default approved ruleset version (from get_eligible_options.rulesets[].ruleset_version) for the experiment; per-variant overrides use variant.ruleset_version.",
        },
        query_set: {
          type: "object",
          description: "Optional query set selector object describing the experiment query pool.",
        },
        variants: {
          type: "array",
          description: "Non-empty variant list with exactly one control variant.",
          items: {
            type: "object",
            properties: {
              variant_key: {
                type: "string",
                description: "Unique variant key (e.g. control, treatment).",
              },
              name: { type: "string", description: "Display name of the variant." },
              weight: {
                type: "number",
                description: "Relative traffic weight within the experiment range.",
              },
              is_control: {
                type: "boolean",
                description: "Exactly one variant must be the control.",
              },
              ruleset_version: {
                type: "string",
                description:
                  "Approved/published ruleset version (from get_eligible_options.rulesets[].ruleset_version) applied to this variant; replaces same-name pipeline bindings or appends an unbound ruleset.",
              },
              algorithm_params: {
                type: "object",
                description:
                  "Algorithm overrides for this variant, including pipeline binding.",
                properties: {
                  pipeline: {
                    type: "object",
                    description:
                      "Pipeline override selecting an approved pipeline profile/version and optional stage tunables.",
                    properties: {
                      profile: {
                        type: "string",
                        description:
                          "Pipeline profile slug or id (from get_eligible_options.pipelines[].slug / profile_id, or system preset default).",
                      },
                      version: {
                        type: "string",
                        description:
                          "Approved pipeline version (from get_eligible_options.pipelines[].version); omit to use the active/profile default.",
                      },
                      tunables: {
                        type: "object",
                        description:
                          "Stage tunables keyed by stage_id, e.g. { rank: { top_n: 20 } }.",
                        additionalProperties: { type: "object" },
                      },
                    },
                    required: ["profile"],
                  },
                },
              },
              payload: { type: "object", description: "Optional variant payload." },
            },
            required: ["variant_key"],
          },
        },
      },
      required: ["layer_id", "name", "variants"],
    },
  },
  {
    name: "conclude_experiment",
    riskLevel: "restricted",
    description:
      "Confirm an experiment conclusion (POST /v1/experiments/experiments/:id/conclusions).",
    inputSchema: {
      type: "object",
      properties: {
        experiment_id: { type: "string" },
        decision: { type: "string" },
        reason: { type: "string" },
        variant_key: { type: "string" },
        human_confirmed: { type: "boolean" },
        decided_by: { type: "string" },
      },
      required: ["experiment_id", "decision", "reason"],
    },
  },
  {
    name: "list_projects",
    riskLevel: "read",
    description:
      "List search projects in the tenant with optional status filter (GET /v1/platform/projects).",
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["active", "archived"],
          description: "Optional project status filter.",
        },
      },
    },
  },
  {
    name: "auto_diagnose_query",
    riskLevel: "write_confirm",
    description:
      "Diagnose a query using the live connector/rules snapshot and telemetry metrics, then create a badcase from the analysis (POST /v1/cases/auto-diagnose).",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Search query text to diagnose.",
        },
        project_id: {
          type: "string",
          description: "Optional project id/slug scope; forwarded as body.project_id.",
        },
        env: {
          type: "string",
          enum: ["primary", "staging"],
          description: "Optional target search environment.",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "get_query_metrics",
    riskLevel: "read",
    description:
      "Read provenance-aware query metrics (PV, CTR, CVR, zero-result rate) for a project and time window (GET /v1/telemetry/metrics/queries).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: {
          type: "string",
          description: "Project id/slug scope required by the metrics API.",
        },
        from: {
          type: "string",
          description: "Window start ISO-8601 timestamp.",
        },
        to: {
          type: "string",
          description: "Window end ISO-8601 timestamp.",
        },
        granularity: {
          type: "string",
          enum: ["hour", "day"],
          description: "Bucket granularity (API defaults to day).",
        },
        query: {
          type: "string",
          description: "Optional query text filter.",
        },
        query_hash: {
          type: "string",
          description: "Optional 64-character hex query hash filter.",
        },
        env: {
          type: "string",
          description: "Optional environment filter (e.g. primary, staging).",
        },
        source: {
          type: "string",
          description: "Optional metrics source filter (e.g. embedded, pull:<source_id>).",
        },
      },
      required: ["project_id", "from", "to"],
    },
  },
  {
    name: "get_eligible_options",
    riskLevel: "read",
    description:
      "List approved/active ruleset versions and pipeline profile versions eligible for experiments (GET /v1/rules/eligible-options).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: {
          type: "string",
          description: "Optional project id/slug scope, sent as the project_id query parameter.",
        },
      },
    },
  },
  {
    name: "start_autopilot_run",
    riskLevel: "write_confirm",
    description:
      "Start an Autopilot run that generates/accepts a suggestion, sandbox-verifies and optionally requests a release gate (POST /v1/rules/autopilot/runs). Production activation still requires human approval.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Optional project id/slug scope." },
        ruleset_id: { type: "string", description: "Target ruleset id." },
        suggestion_id: {
          type: "string",
          description: "Existing AI rule suggestion id to drive the run.",
        },
        source_cluster_id: { type: "string", description: "Source badcase cluster id." },
        source_case_id: { type: "string", description: "Source badcase id." },
        query: { type: "string", description: "Query text to optimize." },
        cluster_context: { type: "object", description: "Optional cluster context payload." },
        anomalies: {
          type: "array",
          items: { type: "string" },
          description: "Optional anomaly identifiers or notes.",
        },
        idempotency_key: { type: "string", description: "Optional idempotency key." },
        request_gate: {
          type: "boolean",
          description:
            "Whether to create a release gate request after sandbox validation; the release still needs human approval.",
        },
      },
    },
  },
  {
    name: "get_autopilot_run",
    riskLevel: "read",
    description:
      "Fetch an Autopilot run by id including its step timeline and linked suggestions (GET /v1/rules/autopilot/runs/:id).",
    inputSchema: {
      type: "object",
      properties: {
        run_id: { type: "string", description: "Autopilot run id." },
      },
      required: ["run_id"],
    },
  },
  {
    name: "list_change_requests",
    riskLevel: "read",
    description:
      "List production change requests with optional project/status/kind filters (GET /v1/platform/change-requests). Read-only; approvals require a human owner/admin or project admin.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: {
          type: "string",
          description: "Optional project id/slug filter.",
        },
        status: {
          type: "string",
          description:
            "Optional status filter (e.g. pending, approved, rejected, applied, failed, expired; comma-separated supported).",
        },
        kind: { type: "string", description: "Optional change request kind filter." },
        limit: { type: "number", description: "Optional page size." },
        offset: { type: "number", description: "Optional page offset." },
      },
    },
  },
  {
    name: "get_overview_summary",
    riskLevel: "read",
    description:
      "Read the overview command center summary for a project or all projects (GET /v1/overview).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: {
          type: "string",
          description: "Optional project id/slug scope.",
        },
        scope: {
          type: "string",
          enum: ["project", "all"],
          description: "Overview scope (defaults to project).",
        },
        days: {
          type: "integer",
          minimum: 1,
          maximum: 90,
          description: "Lookback window in days (1-90, defaults to 7).",
        },
      },
    },
  },
  {
    name: "list_approval_inbox",
    riskLevel: "read",
    description:
      "List unified approval inbox items across guardrails, releases, change requests, and autopilot runs (GET /v1/inbox/items).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: {
          type: "string",
          description: "Optional project id/slug scope.",
        },
        scope: {
          type: "string",
          enum: ["project", "all"],
          description: "Inbox scope (defaults to project).",
        },
        category: {
          type: "string",
          enum: ["all", "guardrail", "release", "change_request", "autopilot"],
          description: "Optional inbox category filter.",
        },
        state: {
          type: "string",
          enum: ["pending", "handled"],
          description: "Optional inbox item state filter.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "Optional page size (1-100).",
        },
        offset: {
          type: "integer",
          minimum: 0,
          description: "Optional page offset.",
        },
      },
    },
  },
  {
    name: "list_eval_rounds",
    riskLevel: "read",
    description:
      "List visible offline evaluation rounds under a project (GET /v1/eval/projects/:id/rounds).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: {
          type: "string",
          description: "Project id/slug scope.",
        },
      },
      required: ["project_id"],
    },
  },
  {
    name: "get_eval_round",
    riskLevel: "read",
    description:
      "Fetch an offline evaluation round detail by id (GET /v1/eval/rounds/:id).",
    inputSchema: {
      type: "object",
      properties: {
        round_id: {
          type: "string",
          description: "Evaluation round id.",
        },
      },
      required: ["round_id"],
    },
  },
  {
    name: "create_eval_round",
    riskLevel: "write_confirm",
    description:
      "Create an offline evaluation round under a project (POST /v1/eval/projects/:id/rounds).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: {
          type: "string",
          description: "Project id/slug scope.",
        },
        name: {
          type: "string",
          description: "Evaluation round name.",
        },
        mode: {
          type: "string",
          enum: ["human", "fast_llm", "hybrid_async"],
          description: "Evaluation mode.",
        },
        source_mode: {
          type: "string",
          enum: ["connector", "manual"],
          description: "Query/item source mode.",
        },
        query_set_id: {
          type: "string",
          description: "Optional platform query set id.",
        },
        queries: {
          type: "array",
          description: "Optional inline query list for the round.",
        },
        env: {
          type: "string",
          enum: ["primary", "staging"],
          description: "Optional target search environment.",
        },
        top_k: {
          type: "integer",
          description: "Optional top-K depth.",
        },
        reuse_gold_labels: {
          type: "boolean",
          description: "Whether to reuse gold standard labels.",
        },
        config: {
          type: "object",
          description: "Optional round configuration object.",
        },
      },
      required: ["project_id", "name"],
    },
  },
  {
    name: "list_query_sets",
    riskLevel: "read",
    description:
      "List platform query sets with optional project, kind, and search filters (GET /v1/platform/query-sets).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: {
          type: "string",
          description: "Optional project id/slug filter.",
        },
        kind: {
          type: "string",
          enum: ["head", "torso", "tail", "zero_result", "regression", "custom"],
          description: "Optional query set kind filter.",
        },
        search: {
          type: "string",
          description: "Optional search keyword filter.",
        },
      },
    },
  },
  {
    name: "list_rulesets",
    riskLevel: "read",
    description:
      "List rulesets with optional project and status filters (GET /v1/rules/rulesets).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: {
          type: "string",
          description: "Optional project id/slug filter.",
        },
        status: {
          type: "string",
          description: "Optional ruleset status filter.",
        },
      },
    },
  },
  {
    name: "list_experiments",
    riskLevel: "read",
    description:
      "List online experiments with optional project and status filters (GET /v1/experiments/experiments).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: {
          type: "string",
          description: "Optional project id/slug filter.",
        },
        status: {
          type: "string",
          description: "Optional experiment status filter.",
        },
      },
    },
  },
  {
    name: "list_experiment_metrics",
    riskLevel: "read",
    description:
      "List the project experiment metric catalog and default guardrail configurations (GET /v1/experiments/metrics). Automatically hides the L2 AI Answer metric package unless search_ai_answer is enabled.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: {
          type: "string",
          description: "Optional project id/slug scope.",
        },
      },
    },
  },
  {
    name: "list_ranking_models",
    riskLevel: "read",
    description:
      "List registered ranking models and latest offline metrics (GET /v1/platform/projects/:id/ranking/models).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: {
          type: "string",
          description: "Optional project id/slug filter.",
        },
      },
    },
  },
  {
    name: "list_ranking_endpoints",
    riskLevel: "read",
    description:
      "List registered ranking inference endpoints, health status, latency, and fail_open policy (GET /v1/platform/projects/:id/ranking/endpoints).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: {
          type: "string",
          description: "Optional project id/slug filter.",
        },
      },
    },
  },
  {
    name: "export_ranking_dataset",
    riskLevel: "read",
    description:
      "Build and summarize a position-debiased ranking training dataset export (Parquet/JSONL) for a project (POST /v1/platform/projects/:id/ranking/datasets/export).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: {
          type: "string",
          description: "Project id/slug scope.",
        },
        days: {
          type: "integer",
          minimum: 1,
          maximum: 180,
          description: "Lookback window in days (default 30).",
        },
        format: {
          type: "string",
          enum: ["parquet", "jsonl"],
          description: "Export file format (default parquet).",
        },
        objective_preset: {
          type: "string",
          enum: ["ctr", "cvr", "gmv", "aov", "custom_multi_objective"],
          description: "Target objective preset.",
        },
        position_debiasing: {
          type: "boolean",
          description: "Apply IPW position debiasing (default true).",
        },
        include_gold_labels: {
          type: "boolean",
          description: "Mix in eval gold relevance annotations (default true).",
        },
        cluster_id: {
          type: "string",
          description: "Optional badcase cluster id to restrict exported queries.",
        },
      },
      required: ["project_id"],
    },
  },
  {
    name: "start_ranking_training",
    riskLevel: "write_confirm",
    description:
      "Start an Auto-LTR training job (LightGBM / CatBoost / XGBoost) after dataset health check (POST /v1/platform/projects/:id/ranking/training-jobs). Requires user confirmation.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: {
          type: "string",
          description: "Project id/slug scope.",
        },
        model_id: {
          type: "string",
          description: "Optional existing ranking model id to iterate on.",
        },
        model_name: {
          type: "string",
          description: "Optional name when creating a new Auto-LTR model.",
        },
        days: {
          type: "integer",
          minimum: 1,
          maximum: 180,
          description: "Training window in days (default 30).",
        },
        framework: {
          type: "string",
          enum: ["lightgbm", "catboost", "xgboost"],
          description: "Auto-LTR framework (default lightgbm).",
        },
        objective_preset: {
          type: "string",
          enum: ["ctr", "cvr", "gmv", "aov", "custom_multi_objective"],
          description: "Multi-objective preset (default ctr).",
        },
        position_debiasing: {
          type: "boolean",
          description: "Apply IPW position debiasing (default true).",
        },
        include_gold_labels: {
          type: "boolean",
          description: "Mix in eval gold labels (default true).",
        },
        cluster_id: {
          type: "string",
          description: "Optional badcase cluster id to focus on.",
        },
      },
      required: ["project_id"],
    },
  },
  {
    name: "get_ai_answer_resolution_metrics",
    riskLevel: "read",
    description:
      "Read Search AI Answer session resolution rate, reformulation rate, citation CTR, explicit positive rate and TTFT/cost metrics (GET /v1/telemetry/metrics/ai-answer).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Project id or slug." },
        days: { type: "integer", minimum: 1, maximum: 90, description: "Lookback window in days (default 7)." },
      },
      required: ["project_id"],
    },
  },
  {
    name: "list_ai_answer_versions",
    riskLevel: "read",
    description:
      "List Search AI Answer profiles and their immutable Prompt versions (GET /v1/ai-answer/projects/:id/profiles).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Project id or slug." },
      },
      required: ["project_id"],
    },
  },
  {
    name: "compare_ai_answer_sandbox",
    riskLevel: "read",
    description:
      "Run batch A/B sandbox comparison between two AI Answer prompt versions or models (POST /v1/ai-answer/projects/:id/sandbox/compare).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string" },
        queries: { type: "array", items: { type: "string" } },
        query_set_id: { type: "string" },
        cluster_id: { type: "string" },
        left: { type: "object" },
        right: { type: "object" },
      },
      required: ["project_id"],
    },
  },
  {
    name: "run_ai_answer_eval_round",
    riskLevel: "write_confirm",
    description:
      "Trigger a 5-dimension AI Answer offline evaluation round (POST /v1/ai-answer/projects/:id/eval/rounds). Requires user confirmation.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string" },
        name: { type: "string" },
        profile_id: { type: "string" },
        version_id: { type: "string" },
        queries: { type: "array" },
        query_set_id: { type: "string" },
      },
      required: ["project_id"],
    },
  },
  {
    name: "get_personalization_status",
    riskLevel: "read",
    description:
      "Read search personalization mode, guardrail thresholds, profile provider counts and de-identified profile coverage stats (GET /v1/personalization/projects/:id/status).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string", description: "Project id or slug." },
      },
      required: ["project_id"],
    },
  },
  {
    name: "list_eval_personas",
    riskLevel: "read",
    description:
      "List project test Personas for personalized offline evaluation (GET /v1/eval/projects/:id/personas). Read-only query.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string" },
        source: {
          type: "string",
          enum: ["manual", "ai_generated", "telemetry_sampled"],
          description: "Optional Persona source filter.",
        },
        cohort: { type: "string", description: "Optional cohort filter (cold_start/warm/active)." },
      },
      required: ["project_id"],
    },
  },
  {
    name: "generate_eval_personas",
    riskLevel: "write_confirm",
    description:
      "Generate and persist 5-10 typical test Personas (via LLM when configured, otherwise archetype templates). Requires user confirmation (POST /v1/eval/projects/:id/personas/generate).",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string" },
        count: { type: "number", minimum: 5, maximum: 10, description: "Number of Personas to generate (5-10)." },
      },
      required: ["project_id"],
    },
  },
  {
    name: "preview_personalized_serp",
    riskLevel: "read",
    description:
      "Preview baseline vs built-in personalized SERP for a query and Persona profile/hash, returning compact Top-10 items with rank deltas and reasons.",
    inputSchema: {
      type: "object",
      properties: {
        project_id: { type: "string" },
        query: { type: "string" },
        persona_id: { type: "string", description: "Optional eval Persona id from list_eval_personas." },
        profile: { type: "object", description: "Optional inline UserProfileV1 (preferred_brands/preferred_categories/price_band)." },
        user_id_hash: { type: "string", description: "Optional hashed user id for builtin profile lookup." },
        cohort: { type: "string", description: "Optional user cohort (cold_start/warm/active)." },
        blend_weight: { type: "number", minimum: 0, maximum: 1, description: "Personalization blend weight (default 0.65)." },
        top_k: { type: "number", minimum: 1, maximum: 20, description: "Number of top items to return (default 10)." },
      },
      required: ["project_id", "query"],
    },
  },
];

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function requiredString(args: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  throw new McpToolError("invalid_request", `${keys[0]} is required`);
}

function optionalString(args: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return undefined;
}

function omit(args: Record<string, unknown>, ...keys: string[]): Record<string, unknown> {
  const out = { ...args };
  for (const key of keys) delete out[key];
  return out;
}

export interface McpServer {
  tools: readonly string[];
  toolDefinitions: McpToolDefinition[];
  callTool(name: string, args?: unknown): Promise<unknown>;
  handleRpc(request: unknown): Promise<unknown>;
}

export function createMcpServer(options: VerquaMcpOptions): McpServer {
  const client = createVerquaClient({
    baseUrl: options.baseUrl,
    ...(options.token !== undefined ? { token: options.token } : {}),
    ...(options.apiPrefix !== undefined ? { apiPrefix: options.apiPrefix } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });

  async function callTool(name: string, rawArgs?: unknown): Promise<unknown> {
    if (!(MCP_TOOLS as readonly string[]).includes(name)) {
      throw new McpToolError("unknown_tool", `Unknown tool: ${name}`);
    }
    const args = asRecord(rawArgs);
    switch (name as McpToolName) {
      case "create_regression_gate": {
        const projectId = requiredString(args, "project_id", "projectId");
        const body =
          args.request !== undefined
            ? asRecord(args.request)
            : omit(args, "project_id", "projectId");
        return client.request(
          "POST",
          `/eval/projects/${encodeURIComponent(projectId)}/gates`,
          { body },
        );
      }
      case "get_regression_gate": {
        const gateId = requiredString(args, "gate_run_id", "gateRunId", "id");
        return client.request("GET", `/eval/gates/${encodeURIComponent(gateId)}`);
      }
      case "ingest_badcases": {
        return client.request("POST", "/cases/ingest/badcases", { body: args });
      }
      case "list_clusters": {
        return client.request("GET", "/cases/clusters", {
          query: {
            project_id: optionalString(args, "project_id", "projectId"),
            status: typeof args.status === "string" ? args.status : undefined,
            attention:
              typeof args.attention === "boolean"
                ? args.attention
                  ? "true"
                  : "false"
                : typeof args.attention === "string"
                  ? args.attention
                  : undefined,
            sort: typeof args.sort === "string" ? args.sort : undefined,
            limit: typeof args.limit === "number" ? args.limit : undefined,
            offset: typeof args.offset === "number" ? args.offset : undefined,
          },
        });
      }
      case "handoff_cluster": {
        const clusterId = requiredString(args, "cluster_id", "clusterId", "id");
        return client.request(
          "POST",
          `/cases/clusters/${encodeURIComponent(clusterId)}/handoff`,
          { body: {} },
        );
      }
      case "suggest_rules": {
        return client.request("POST", "/rules/ai/suggestions", { body: args });
      }
      case "preview_sandbox": {
        return client.request("POST", "/rules/sandbox/preview", { body: args });
      }
      case "create_experiment": {
        return client.request("POST", "/experiments/experiments", { body: args });
      }
      case "conclude_experiment": {
        const experimentId = requiredString(
          args,
          "experiment_id",
          "experimentId",
          "id",
        );
        const body = omit(args, "experiment_id", "experimentId", "id");
        return client.request(
          "POST",
          `/experiments/experiments/${encodeURIComponent(experimentId)}/conclusions`,
          { body },
        );
      }
      case "list_projects": {
        return client.request("GET", "/platform/projects", {
          query: {
            status: optionalString(args, "status"),
          },
        });
      }
      case "auto_diagnose_query": {
        requiredString(args, "query");
        return client.request("POST", "/cases/auto-diagnose", { body: args });
      }
      case "get_query_metrics": {
        const projectId = requiredString(args, "project_id", "projectId");
        const from = requiredString(args, "from");
        const to = requiredString(args, "to");
        return client.request("GET", "/telemetry/metrics/queries", {
          query: {
            project_id: projectId,
            from,
            to,
            granularity: optionalString(args, "granularity"),
            query: optionalString(args, "query"),
            query_hash: optionalString(args, "query_hash", "queryHash"),
            env: optionalString(args, "env"),
            source: optionalString(args, "source"),
          },
        });
      }
      case "get_eligible_options": {
        return client.request("GET", "/rules/eligible-options", {
          query: {
            project_id: optionalString(args, "project_id", "projectId"),
          },
        });
      }
      case "start_autopilot_run": {
        return client.request("POST", "/rules/autopilot/runs", { body: args });
      }
      case "get_autopilot_run": {
        const runId = requiredString(args, "run_id", "runId", "id");
        return client.request("GET", `/rules/autopilot/runs/${encodeURIComponent(runId)}`);
      }
      case "list_change_requests": {
        return client.request("GET", "/platform/change-requests", {
          query: {
            project_id: optionalString(args, "project_id", "projectId"),
            status: optionalString(args, "status"),
            kind: optionalString(args, "kind"),
            limit: typeof args.limit === "number" ? args.limit : undefined,
            offset: typeof args.offset === "number" ? args.offset : undefined,
          },
        });
      }
      case "get_overview_summary": {
        return client.request("GET", "/overview", {
          query: {
            project_id: optionalString(args, "project_id", "projectId"),
            scope: optionalString(args, "scope"),
            days: typeof args.days === "number" ? args.days : undefined,
          },
        });
      }
      case "list_approval_inbox": {
        return client.request("GET", "/inbox/items", {
          query: {
            project_id: optionalString(args, "project_id", "projectId"),
            scope: optionalString(args, "scope"),
            category: optionalString(args, "category"),
            state: optionalString(args, "state"),
            limit: typeof args.limit === "number" ? args.limit : undefined,
            offset: typeof args.offset === "number" ? args.offset : undefined,
          },
        });
      }
      case "list_eval_rounds": {
        const projectId = requiredString(args, "project_id", "projectId");
        return client.request(
          "GET",
          `/eval/projects/${encodeURIComponent(projectId)}/rounds`,
        );
      }
      case "get_eval_round": {
        const roundId = requiredString(args, "round_id", "roundId", "id");
        return client.request("GET", `/eval/rounds/${encodeURIComponent(roundId)}`);
      }
      case "create_eval_round": {
        const projectId = requiredString(args, "project_id", "projectId");
        requiredString(args, "name");
        const body = omit(args, "project_id", "projectId");
        return client.request(
          "POST",
          `/eval/projects/${encodeURIComponent(projectId)}/rounds`,
          { body },
        );
      }
      case "list_query_sets": {
        return client.request("GET", "/platform/query-sets", {
          query: {
            project_id: optionalString(args, "project_id", "projectId"),
            kind: optionalString(args, "kind"),
            search: optionalString(args, "search"),
          },
        });
      }
      case "list_rulesets": {
        return client.request("GET", "/rules/rulesets", {
          query: {
            project_id: optionalString(args, "project_id", "projectId"),
            status: optionalString(args, "status"),
          },
        });
      }
      case "list_experiments": {
        return client.request("GET", "/experiments/experiments", {
          query: {
            project_id: optionalString(args, "project_id", "projectId"),
            status: optionalString(args, "status"),
          },
        });
      }
      case "list_experiment_metrics": {
        return client.request("GET", "/experiments/metrics", {
          query: {
            project_id: optionalString(args, "project_id", "projectId"),
            include_archived:
              typeof args.include_archived === "boolean"
                ? args.include_archived
                  ? "true"
                  : "false"
                : optionalString(args, "include_archived", "includeArchived"),
          },
        });
      }
      case "list_ranking_models": {
        const projectId = optionalString(args, "project_id", "projectId");
        if (projectId) {
          return client.request(
            "GET",
            `/platform/projects/${encodeURIComponent(projectId)}/ranking/models`,
          );
        }
        return client.request("GET", "/platform/ranking/models");
      }
      case "list_ranking_endpoints": {
        const projectId = optionalString(args, "project_id", "projectId");
        if (projectId) {
          return client.request(
            "GET",
            `/platform/projects/${encodeURIComponent(projectId)}/ranking/endpoints`,
          );
        }
        return client.request("GET", "/platform/ranking/endpoints");
      }
      case "export_ranking_dataset": {
        const projectId = requiredString(args, "project_id", "projectId");
        const body = { ...omit(args, "project_id", "projectId"), mode: "summary" };
        return client.request(
          "POST",
          `/platform/projects/${encodeURIComponent(projectId)}/ranking/datasets/export`,
          { body },
        );
      }
      case "start_ranking_training": {
        const projectId = requiredString(args, "project_id", "projectId");
        const body = omit(args, "project_id", "projectId");
        return client.request(
          "POST",
          `/platform/projects/${encodeURIComponent(projectId)}/ranking/training-jobs`,
          { body },
        );
      }
      case "get_ai_answer_resolution_metrics": {
        const projectId = requiredString(args, "project_id", "projectId");
        const days = typeof args.days === "number" ? args.days : 7;
        return client.request(
          "GET",
          `/telemetry/metrics/ai-answer?project_id=${encodeURIComponent(projectId)}&days=${encodeURIComponent(String(days))}`,
        );
      }
      case "list_ai_answer_versions": {
        const projectId = requiredString(args, "project_id", "projectId");
        const profiles = (await client.request(
          "GET",
          `/ai-answer/projects/${encodeURIComponent(projectId)}/profiles`,
        )) as { items?: Array<{ id: string; slug: string; name: string; active_version: string | null }> };
        const items = [];
        for (const p of profiles.items ?? []) {
          const vers = (await client.request(
            "GET",
            `/ai-answer/projects/${encodeURIComponent(projectId)}/profiles/${encodeURIComponent(p.id)}/versions`,
          )) as { items?: unknown[] };
          items.push({ ...p, versions: vers.items ?? [] });
        }
        return { items };
      }
      case "compare_ai_answer_sandbox": {
        const projectId = requiredString(args, "project_id", "projectId");
        const body = omit(args, "project_id", "projectId");
        return client.request(
          "POST",
          `/ai-answer/projects/${encodeURIComponent(projectId)}/sandbox/compare`,
          { body },
        );
      }
      case "run_ai_answer_eval_round": {
        const projectId = requiredString(args, "project_id", "projectId");
        const body = omit(args, "project_id", "projectId");
        return client.request(
          "POST",
          `/ai-answer/projects/${encodeURIComponent(projectId)}/eval/rounds`,
          { body },
        );
      }
      case "get_personalization_status": {
        const projectId = requiredString(args, "project_id", "projectId");
        return client.request(
          "GET",
          `/personalization/projects/${encodeURIComponent(projectId)}/status`,
        );
      }
      case "list_eval_personas": {
        const projectId = requiredString(args, "project_id", "projectId");
        const params = new URLSearchParams();
        const source = optionalString(args, "source");
        const cohort = optionalString(args, "cohort");
        if (source) params.set("source", source);
        if (cohort) params.set("cohort", cohort);
        const qs = params.toString();
        return client.request(
          "GET",
          `/eval/projects/${encodeURIComponent(projectId)}/personas${qs ? `?${qs}` : ""}`,
        );
      }
      case "generate_eval_personas": {
        const projectId = requiredString(args, "project_id", "projectId");
        const body: Record<string, unknown> = {};
        if (typeof args.count === "number" && Number.isFinite(args.count)) {
          body.count = Math.max(5, Math.min(10, Math.round(args.count)));
        }
        return client.request(
          "POST",
          `/eval/projects/${encodeURIComponent(projectId)}/personas/generate`,
          { body },
        );
      }
      case "preview_personalized_serp": {
        const projectId = requiredString(args, "project_id", "projectId");
        const query = requiredString(args, "query");
        const personaId = optionalString(args, "persona_id", "personaId");
        const inlineProfile = asRecord(args.profile);
        let profile: Record<string, unknown> | null = Object.keys(inlineProfile).length > 0 ? inlineProfile : null;
        let cohort = optionalString(args, "cohort") ?? null;
        let realtimeEvents = Array.isArray(args.realtime_events) ? args.realtime_events : null;
        const userIdHash = optionalString(args, "user_id_hash", "userIdHash");

        if (personaId && !profile) {
          const listRes = (await client.request(
            "GET",
            `/eval/projects/${encodeURIComponent(projectId)}/personas`,
          )) as { items?: Array<Record<string, unknown>> };
          const found = (listRes.items ?? []).find((item) => item.id === personaId);
          if (!found) {
            throw new McpToolError("persona_not_found", `Persona not found: ${personaId}`);
          }
          if (!profile && found.profile && typeof found.profile === "object") {
            profile = found.profile as Record<string, unknown>;
          }
          if (!cohort && typeof found.cohort === "string") cohort = found.cohort;
          if (!realtimeEvents && Array.isArray(found.realtime_events)) {
            realtimeEvents = found.realtime_events;
          }
        }

        const userContext: Record<string, unknown> = {
          ...(cohort ? { cohort } : {}),
          ...(userIdHash ? { user_id_hash: userIdHash } : {}),
          ...(profile ? { profile } : {}),
          ...(realtimeEvents ? { realtime_events: realtimeEvents } : {}),
        };
        const topK =
          typeof args.top_k === "number" && Number.isFinite(args.top_k)
            ? Math.max(1, Math.min(20, Math.round(args.top_k)))
            : 10;
        const blendWeight =
          typeof args.blend_weight === "number" && Number.isFinite(args.blend_weight)
            ? Math.max(0, Math.min(1, args.blend_weight))
            : 0.65;

        const compare = (await client.request("POST", "/rules/sandbox/personalization-compare", {
          body: {
            project_id: projectId,
            query,
            mode: "strategy",
            top_k: topK,
            user_context: Object.keys(userContext).length > 0 ? userContext : { device: "desktop" },
            personalization: {
              personalization_mode: "builtin_lightweight",
              blend_weight: blendWeight,
            },
          },
        })) as {
          columns?: Array<{
            key?: string;
            items?: Array<{ item_id: string; title?: string; rank?: number; score?: number }>;
            personalization_items?: Array<Record<string, unknown>>;
            profile_status?: string;
          }>;
        };

        const columns = compare.columns ?? [];
        const baselineCol = columns.find((c) => c.key === "baseline") ?? columns[0];
        const candidateCol = columns.find((c) => c.key === "candidate") ?? columns[1] ?? columns[0];
        const baselineItems = baselineCol?.items ?? [];
        const baseRankById = new Map<string, number>();
        baselineItems.forEach((item, idx) => {
          baseRankById.set(item.item_id, typeof item.rank === "number" ? item.rank : idx + 1);
        });
        const pTraceById = new Map<string, Record<string, unknown>>();
        for (const entry of candidateCol?.personalization_items ?? []) {
          if (entry && typeof entry.item_id === "string") pTraceById.set(entry.item_id, entry);
        }

        const baseline = baselineItems.slice(0, topK).map((item) => ({
          item_id: item.item_id,
          title: item.title ?? "",
          rank: item.rank ?? baseRankById.get(item.item_id) ?? 0,
        }));
        let movedCount = 0;
        const personalized = (candidateCol?.items ?? []).slice(0, topK).map((item) => {
          const trace = pTraceById.get(item.item_id);
          const finalRank = typeof item.rank === "number" ? item.rank : 0;
          const baseRank =
            trace && typeof trace.base_rank === "number"
              ? trace.base_rank
              : (baseRankById.get(item.item_id) ?? finalRank);
          const rankDelta =
            trace && typeof trace.rank_delta === "number"
              ? trace.rank_delta
              : baseRank - finalRank;
          if (rankDelta !== 0) movedCount += 1;
          const reasons = Array.isArray(trace?.personalization_reasons)
            ? (trace!.personalization_reasons as unknown[]).filter((r): r is string => typeof r === "string").slice(0, 3)
            : [];
          return {
            item_id: item.item_id,
            title: item.title ?? "",
            rank: finalRank,
            base_rank: baseRank,
            rank_delta: rankDelta,
            personalization_delta:
              trace && typeof trace.personalization_delta === "number" ? trace.personalization_delta : null,
            reasons,
          };
        });

        return {
          query,
          profile_status: candidateCol?.profile_status ?? null,
          baseline,
          personalized,
          moved_count: movedCount,
        };
      }
    }
    throw new McpToolError("unknown_tool", `Unknown tool: ${name}`);
  }

  async function handleRpc(request: unknown): Promise<unknown> {
    if (!request || typeof request !== "object" || Array.isArray(request)) {
      return {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid Request" },
      };
    }
    const message = request as { id?: unknown; method?: unknown; params?: unknown };
    const hasId = message.id !== undefined;
    const id = hasId ? message.id : null;
    const method = message.method;
    if (typeof method !== "string") {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32600, message: "Invalid Request" },
      };
    }
    if (!hasId && method.startsWith("notifications/")) {
      return undefined;
    }
    if (method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          serverInfo: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
          capabilities: { tools: {} },
        },
      };
    }
    if (method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id,
        result: { tools: TOOL_DEFINITIONS },
      };
    }
    if (method === "tools/call") {
      const params = asRecord(message.params);
      const name = typeof params.name === "string" ? params.name : "";
      try {
        const result = await callTool(name, params.arguments);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(result) }],
            isError: false,
          },
        };
      } catch (error) {
        const record = error as { code?: unknown; message?: unknown } | undefined;
        const code =
          typeof record?.code === "string"
            ? record.code
            : error instanceof McpToolError
              ? error.code
              : "internal_error";
        const text = error instanceof Error ? error.message : "Tool call failed";
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify({ code, message: text }) }],
            isError: true,
          },
        };
      }
    }
    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  }

  return {
    tools: MCP_TOOLS,
    toolDefinitions: TOOL_DEFINITIONS,
    callTool,
    handleRpc,
  };
}

export interface StdioInput {
  setEncoding?(encoding: "utf8"): unknown;
  on(
    event: "data",
    listener: (chunk: string | { toString(encoding: "utf8"): string }) => void,
  ): unknown;
}

export interface StdioOutput {
  write(chunk: string): unknown;
}

/** Minimal stdio transport: newline-delimited JSON-RPC 2.0. */
export function serveStdio(
  server: McpServer,
  input: StdioInput,
  output: StdioOutput,
): void {
  let buffer = "";
  let chain: Promise<void> = Promise.resolve();
  input.setEncoding?.("utf8");
  input.on("data", (chunk) => {
    buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) {
        chain = chain.then(async () => {
          let response: unknown;
          try {
            response = await server.handleRpc(JSON.parse(line));
          } catch {
            response = {
              jsonrpc: "2.0",
              id: null,
              error: { code: -32700, message: "Parse error" },
            };
          }
          if (response !== undefined) {
            output.write(`${JSON.stringify(response)}\n`);
          }
        });
      }
      newline = buffer.indexOf("\n");
    }
  });
}
