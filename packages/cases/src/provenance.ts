import {
  isRecord,
  safeJson,
  type CaseAttributionRow,
  type CaseClusterRow,
  type CaseItemRow,
  type CasesRuntime,
} from "./model.js";

export type ProvenanceLinkKind =
  | "ruleset"
  | "gate_run"
  | "ticket"
  | "experiment"
  | "eval_round"
  | "cluster"
  | "pipeline";

export interface ProvenanceLink {
  kind: ProvenanceLinkKind;
  target_id: string;
  label: string | null;
  to: string;
}

export interface AttributionMeta {
  source: "llm" | "heuristic" | "human" | "none";
  model: string | null;
  provider: string | null;
  attributed_at: string | null;
  confidence: number | null;
}

export interface ProvenanceExperiment {
  experiment_id: string;
  name: string | null;
  status: string | null;
  variant_key?: string | null;
  arm?: "treatment" | "control" | "unknown" | null;
  href: string;
}

export interface ProvenanceRound {
  round_id: string;
  name: string | null;
  status: string | null;
  href: string;
}

export interface ProvenancePipeline {
  profile_id: string | null;
  slug: string | null;
  name: string | null;
  version: string | null;
  href: string;
}

export interface ProvenanceRuleset {
  ruleset_id: string | null;
  slug: string | null;
  version: string;
  name: string | null;
  status: string | null;
  href: string;
}

export interface CaseProvenance {
  source_type: string;
  round: ProvenanceRound | null;
  experiment: ProvenanceExperiment | null;
  pipeline: ProvenancePipeline;
  ruleset: ProvenanceRuleset | null;
  disposition_links: ProvenanceLink[];
  attribution: AttributionMeta | null;
}

export interface ClusterProvenance {
  source_type: string;
  round: ProvenanceRound | null;
  experiment: ProvenanceExperiment | null;
  pipeline: ProvenancePipeline;
  ruleset: ProvenanceRuleset | null;
  disposition_links: ProvenanceLink[];
}

export interface ReleaseInfo {
  ruleset_version: string;
  ruleset_id: string | null;
  ruleset_slug: string | null;
  ruleset_name: string | null;
  status: string;
  gate_run_id: string | null;
  linked_experiment_id: string | null;
  approval_requested_by: string | null;
  created_at: string | null;
}

export interface ExperimentInfo {
  id: string;
  name: string | null;
  status: string | null;
}

export interface RoundInfo {
  id: string;
  name: string | null;
  status: string | null;
}

export interface GateInfo {
  id: string;
  status: string | null;
  verdict: string | null;
  candidate_round_id: string | null;
  baseline_round_id: string | null;
}

export const DEFAULT_PIPELINE_DESCRIPTOR: ProvenancePipeline = {
  profile_id: null,
  slug: "default",
  name: "default",
  version: "pl-default-v1",
  href: "/rules/pipeline",
};

export function rulesetLink(version: string, label?: string | null): ProvenanceLink {
  return {
    kind: "ruleset",
    target_id: version,
    label: label ?? version,
    to: `/rules/releases?ruleset_version=${encodeURIComponent(version)}`,
  };
}

export function gateLink(gateRunId: string, label?: string | null): ProvenanceLink {
  return {
    kind: "gate_run",
    target_id: gateRunId,
    label: label ?? gateRunId,
    to: `/eval/gates/${encodeURIComponent(gateRunId)}`,
  };
}

export function experimentLink(experimentId: string, label?: string | null): ProvenanceLink {
  return {
    kind: "experiment",
    target_id: experimentId,
    label: label ?? experimentId,
    to: `/experiments/${encodeURIComponent(experimentId)}`,
  };
}

export function roundLink(roundId: string, label?: string | null): ProvenanceLink {
  return {
    kind: "eval_round",
    target_id: roundId,
    label: label ?? roundId,
    to: `/eval/rounds/${encodeURIComponent(roundId)}`,
  };
}

export function clusterLink(clusterId: string, label?: string | null): ProvenanceLink {
  return {
    kind: "cluster",
    target_id: clusterId,
    label: label ?? clusterId,
    to: `/cases/clusters/${encodeURIComponent(clusterId)}`,
  };
}

export function ticketLink(clusterId: string, ticketId: string, label?: string | null): ProvenanceLink {
  return {
    kind: "ticket",
    target_id: ticketId,
    label: label ?? ticketId,
    to: `/cases/clusters/${encodeURIComponent(clusterId)}#cluster-tickets`,
  };
}

export function dedupeLinks(links: Array<ProvenanceLink | null | undefined>): ProvenanceLink[] {
  const seen = new Set<string>();
  const out: ProvenanceLink[] = [];
  for (const link of links) {
    if (!link) continue;
    const key = `${link.kind}:${link.target_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(link);
  }
  return out;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export class ProvenanceLoader {
  private readonly experiments = new Map<string, ExperimentInfo | null>();
  private readonly rounds = new Map<string, RoundInfo | null>();
  private readonly releases = new Map<string, ReleaseInfo | null>();
  private readonly gates = new Map<string, GateInfo | null>();
  private readonly arms = new Map<string, "treatment" | "control" | "unknown">();
  private pipelineCache: ProvenancePipeline | null | undefined;
  private llmCache: { model: string | null; provider: string | null } | undefined;

  constructor(
    private readonly runtime: CasesRuntime,
    private readonly tenantId: string,
    private readonly projectId: string,
  ) {}

  private async safeAll<T>(sql: string, params: unknown[]): Promise<T[]> {
    try {
      return await this.runtime.db.all<T>(sql, params);
    } catch {
      return [];
    }
  }

  private async safeGet<T>(sql: string, params: unknown[]): Promise<T | null> {
    const rows = await this.safeAll<T>(sql, params);
    return rows[0] ?? null;
  }

  async resolveExperiment(id: string): Promise<ExperimentInfo | null> {
    if (this.experiments.has(id)) return this.experiments.get(id) ?? null;
    const row = await this.safeGet<ExperimentInfo>(
      `SELECT id, name, status FROM exp_experiments
       WHERE id = ? AND tenant_id = ? AND project_id = ? LIMIT 1`,
      [id, this.tenantId, this.projectId],
    );
    this.experiments.set(id, row);
    return row;
  }

  async resolveVariantArm(
    experimentId: string,
    variantKey: string | null | undefined,
  ): Promise<"treatment" | "control" | "unknown"> {
    if (!variantKey) return "unknown";
    const key = `${experimentId}:${variantKey}`;
    if (this.arms.has(key)) return this.arms.get(key) ?? "unknown";
    const row = await this.safeGet<{ is_control: number | boolean | null }>(
      `SELECT is_control FROM exp_variants
       WHERE experiment_id = ? AND variant_key = ? LIMIT 1`,
      [experimentId, variantKey],
    );
    const arm: "treatment" | "control" | "unknown" =
      row === null
        ? "unknown"
        : row.is_control === true || Number(row.is_control) === 1
          ? "control"
          : "treatment";
    this.arms.set(key, arm);
    return arm;
  }

  async resolveRound(id: string): Promise<RoundInfo | null> {
    if (this.rounds.has(id)) return this.rounds.get(id) ?? null;
    const row = await this.safeGet<RoundInfo>(
      `SELECT id, name, status FROM eval_rounds
       WHERE id = ? AND tenant_id = ? LIMIT 1`,
      [id, this.tenantId],
    );
    this.rounds.set(id, row);
    return row;
  }

  async resolveRelease(version: string): Promise<ReleaseInfo | null> {
    if (this.releases.has(version)) return this.releases.get(version) ?? null;
    const row = await this.safeGet<{
      ruleset_version: string;
      ruleset_id: string | null;
      ruleset_slug: string | null;
      ruleset_name: string | null;
      status: string;
      gate_run_id: string | null;
      linked_experiment_id: string | null;
      approval_requested_by: string | null;
      created_at: string | null;
    }>(
      `SELECT rr.ruleset_version, rr.ruleset_id, rr.ruleset_slug, rr.status,
              rr.gate_run_id, rr.linked_experiment_id, rr.approval_requested_by,
              rr.created_at, rs.name AS ruleset_name
       FROM rule_releases rr
       LEFT JOIN rule_sets rs ON rs.id = rr.ruleset_id AND rs.tenant_id = rr.tenant_id
       WHERE rr.tenant_id = ? AND rr.project_id = ? AND rr.ruleset_version = ?
       LIMIT 1`,
      [this.tenantId, this.projectId, version],
    );
    const info: ReleaseInfo | null = row
      ? {
          ruleset_version: row.ruleset_version,
          ruleset_id: row.ruleset_id ?? null,
          ruleset_slug: row.ruleset_slug ?? null,
          ruleset_name: row.ruleset_name ?? null,
          status: row.status,
          gate_run_id: row.gate_run_id ?? null,
          linked_experiment_id: row.linked_experiment_id ?? null,
          approval_requested_by: row.approval_requested_by ?? null,
          created_at: row.created_at ?? null,
        }
      : null;
    this.releases.set(version, info);
    return info;
  }

  async resolveGate(id: string): Promise<GateInfo | null> {
    if (this.gates.has(id)) return this.gates.get(id) ?? null;
    const row = await this.safeGet<GateInfo>(
      `SELECT id, status, verdict, candidate_round_id, baseline_round_id
       FROM eval_gate_runs
       WHERE id = ? AND tenant_id = ? AND project_id = ? LIMIT 1`,
      [id, this.tenantId, this.projectId],
    );
    this.gates.set(id, row);
    return row;
  }

  async findGateForRound(roundId: string): Promise<GateInfo | null> {
    const row = await this.safeGet<GateInfo>(
      `SELECT id, status, verdict, candidate_round_id, baseline_round_id
       FROM eval_gate_runs
       WHERE tenant_id = ? AND project_id = ?
         AND (candidate_round_id = ? OR baseline_round_id = ?)
       ORDER BY created_at DESC LIMIT 1`,
      [this.tenantId, this.projectId, roundId, roundId],
    );
    return row;
  }

  async activePipeline(): Promise<ProvenancePipeline> {
    if (this.pipelineCache !== undefined && this.pipelineCache !== null) {
      return this.pipelineCache;
    }
    if (this.pipelineCache === null) return DEFAULT_PIPELINE_DESCRIPTOR;
    const row = await this.safeGet<{
      id: string;
      slug: string;
      name: string;
      active_version: string | null;
    }>(
      `SELECT id, slug, name, active_version FROM rule_pipeline_profiles
       WHERE tenant_id = ? AND project_id = ? AND active_version IS NOT NULL
       ORDER BY updated_at DESC LIMIT 1`,
      [this.tenantId, this.projectId],
    );
    if (!row) {
      this.pipelineCache = null;
      return DEFAULT_PIPELINE_DESCRIPTOR;
    }
    const pipeline: ProvenancePipeline = {
      profile_id: row.id,
      slug: row.slug,
      name: row.name,
      version: row.active_version,
      href: `/rules/pipelines/${row.id}`,
    };
    this.pipelineCache = pipeline;
    return pipeline;
  }

  async defaultLlm(): Promise<{ model: string | null; provider: string | null }> {
    if (this.llmCache !== undefined) return this.llmCache;
    const row = await this.safeGet<{ name: string; model: string; kind: string }>(
      `SELECT name, model, kind FROM llm_providers
       WHERE tenant_id = ? AND is_default = TRUE LIMIT 1`,
      [this.tenantId],
    );
    this.llmCache = row
      ? { model: row.model, provider: row.name || row.kind || "llm" }
      : { model: null, provider: null };
    return this.llmCache;
  }

  buildExperimentInfo(
    experimentId: string,
    info: ExperimentInfo | null,
    options: { variantKey?: string | null; arm?: "treatment" | "control" | "unknown" | null } = {},
  ): ProvenanceExperiment {
    return {
      experiment_id: experimentId,
      name: info?.name ?? null,
      status: info?.status ?? null,
      ...(options.variantKey !== undefined ? { variant_key: options.variantKey } : {}),
      ...(options.arm !== undefined ? { arm: options.arm } : {}),
      href: `/experiments/${encodeURIComponent(experimentId)}`,
    };
  }

  buildRoundInfo(roundId: string, info: RoundInfo | null): ProvenanceRound {
    return {
      round_id: roundId,
      name: info?.name ?? null,
      status: info?.status ?? null,
      href: `/eval/rounds/${encodeURIComponent(roundId)}`,
    };
  }

  buildRulesetInfo(version: string, release: ReleaseInfo | null): ProvenanceRuleset {
    return {
      ruleset_id: release?.ruleset_id ?? null,
      slug: release?.ruleset_slug ?? null,
      version,
      name: release?.ruleset_name ?? null,
      status: release?.status ?? null,
      href: `/rules/releases?ruleset_version=${encodeURIComponent(version)}`,
    };
  }

  async buildCaseProvenance(
    row: CaseItemRow,
    options: {
      clusterId?: string | null;
      clusterAttribution?: AttributionMeta | null;
      extraLinks?: Array<ProvenanceLink | null | undefined>;
    } = {},
  ): Promise<CaseProvenance> {
    const metadata = safeJson<Record<string, unknown> | null>(row.metadata_json, null);
    const meta = isRecord(metadata) ? metadata : {};
    const context = isRecord(meta.diagnosis_context) ? meta.diagnosis_context : {};

    const experimentId =
      asString(row.experiment_id) ??
      asString(row.linked_experiment_id) ??
      asString(meta.experiment_id);
    const variantKey =
      asString(row.variant_key) ?? asString(meta.variant_key) ?? null;
    let experiment: ProvenanceExperiment | null = null;
    if (experimentId) {
      const info = await this.resolveExperiment(experimentId);
      const arm = await this.resolveVariantArm(experimentId, variantKey);
      experiment = this.buildExperimentInfo(experimentId, info, {
        variantKey,
        arm,
      });
    }

    const roundId =
      asString(row.source_round_id) ??
      asString(meta.round_id) ??
      asString(meta.eval_round_id) ??
      null;
    const roundInfo = roundId ? await this.resolveRound(roundId) : null;
    const round = roundId ? this.buildRoundInfo(roundId, roundInfo) : null;

    let pipeline: ProvenancePipeline;
    const pipelineMeta = isRecord(context.pipeline) ? context.pipeline : null;
    if (pipelineMeta) {
      const slug = asString(pipelineMeta.slug);
      const version = asString(pipelineMeta.version);
      const profileId = asString(pipelineMeta.profile_id) ?? asString(pipelineMeta.id);
      pipeline = {
        profile_id: profileId,
        slug,
        name: asString(pipelineMeta.name) ?? slug,
        version,
        href: profileId ? `/rules/pipelines/${profileId}` : "/rules/pipeline",
      };
    } else {
      pipeline = await this.activePipeline();
    }

    const rulesetVersion =
      asString(row.linked_ruleset_version) ??
      asString(meta.linked_ruleset_version) ??
      asString(context.ruleset_version) ??
      asString(meta.ruleset_version);
    const release = rulesetVersion ? await this.resolveRelease(rulesetVersion) : null;
    const ruleset = rulesetVersion ? this.buildRulesetInfo(rulesetVersion, release) : null;

    const gateRunId =
      asString(meta.gate_run_id) ?? release?.gate_run_id ?? null;

    let attribution: AttributionMeta | null = null;
    const analysisSource = asString(meta.analysis_source);
    if (analysisSource === "llm") {
      const fallback = await this.defaultLlm();
      attribution = {
        source: "llm",
        model: asString(meta.analysis_model) ?? fallback.model,
        provider: asString(meta.analysis_provider) ?? fallback.provider ?? "llm",
        attributed_at: asString(meta.analyzed_at) ?? row.updated_at,
        confidence: null,
      };
    } else if (analysisSource === "heuristic") {
      attribution = {
        source: "heuristic",
        model: "heuristic-rules",
        provider: "heuristic",
        attributed_at: asString(meta.analyzed_at) ?? row.updated_at,
        confidence: null,
      };
    } else if (options.clusterAttribution && options.clusterAttribution.source !== "none") {
      attribution = options.clusterAttribution;
    }

    const dispositionLinks = dedupeLinks([
      options.clusterId ? clusterLink(options.clusterId) : null,
      experiment ? experimentLink(experiment.experiment_id, experiment.name) : null,
      round ? roundLink(round.round_id, round.name) : null,
      ruleset ? rulesetLink(ruleset.version, ruleset.name ?? ruleset.version) : null,
      gateRunId ? gateLink(gateRunId) : null,
      ...(options.extraLinks ?? []),
    ]);

    return {
      source_type: row.source,
      round,
      experiment,
      pipeline,
      ruleset,
      disposition_links: dispositionLinks,
      attribution,
    };
  }
}

export function attributionMetaFromCluster(
  cluster: CaseClusterRow,
  attributionRows: CaseAttributionRow[],
  defaultLlm: { model: string | null; provider: string | null } | null,
): AttributionMeta {
  const human = attributionRows.find((entry) => entry.proposed_by === "human");
  const ai = attributionRows.find((entry) => entry.proposed_by !== "human");
  const parseEvidence = (row: CaseAttributionRow | undefined): Record<string, unknown> => {
    if (!row?.evidence_json) return {};
    const parsed = safeJson<unknown>(row.evidence_json, null);
    return isRecord(parsed) ? parsed : {};
  };
  if (human) {
    const evidence = parseEvidence(human);
    const aiEvidence = parseEvidence(ai);
    return {
      source: "human",
      model: asString(aiEvidence.attribution_model) ?? defaultLlm?.model ?? null,
      provider:
        asString(aiEvidence.attribution_provider) ?? defaultLlm?.provider ?? null,
      attributed_at: human.created_at,
      confidence: human.confidence ?? cluster.confidence ?? null,
    };
  }
  if (ai) {
    const evidence = parseEvidence(ai);
    if (ai.proposed_by === "rule") {
      return {
        source: "heuristic",
        model: "heuristic-rules",
        provider: "heuristic",
        attributed_at: ai.created_at,
        confidence: ai.confidence ?? cluster.confidence ?? null,
      };
    }
    return {
      source: "llm",
      model:
        asString(evidence.attribution_model) ?? defaultLlm?.model ?? null,
      provider:
        asString(evidence.attribution_provider) ?? defaultLlm?.provider ?? "llm",
      attributed_at: ai.created_at,
      confidence: ai.confidence ?? cluster.confidence ?? null,
    };
  }
  return {
    source: "none",
    model: null,
    provider: null,
    attributed_at: null,
    confidence: cluster.confidence ?? null,
  };
}

export function createProvenanceLoader(
  runtime: CasesRuntime,
  tenantId: string,
  projectId: string,
): ProvenanceLoader {
  return new ProvenanceLoader(runtime, tenantId, projectId);
}

export function emptyAttributionMeta(): AttributionMeta {
  return {
    source: "none",
    model: null,
    provider: null,
    attributed_at: null,
    confidence: null,
  };
}

export function buildFallbackPipeline(): ProvenancePipeline {
  return { ...DEFAULT_PIPELINE_DESCRIPTOR };
}

export function extractMemberPipeline(members: CaseItemRow[]): ProvenancePipeline | null {
  for (const member of members) {
    const meta = safeJson<Record<string, unknown> | null>(member.metadata_json, null);
    if (!isRecord(meta)) continue;
    const context = isRecord(meta.diagnosis_context) ? meta.diagnosis_context : null;
    const pipeline = context && isRecord(context.pipeline) ? context.pipeline : null;
    if (!pipeline) continue;
    const slug = asString(pipeline.slug);
    const version = asString(pipeline.version);
    if (!slug && !version) continue;
    const profileId = asString(pipeline.profile_id) ?? asString(pipeline.id);
    return {
      profile_id: profileId,
      slug,
      name: asString(pipeline.name) ?? slug,
      version,
      href: profileId ? `/rules/pipelines/${profileId}` : "/rules/pipeline",
    };
  }
  return null;
}

export function extractMemberRulesetVersion(members: CaseItemRow[]): string | null {
  for (const member of members) {
    const meta = safeJson<Record<string, unknown> | null>(member.metadata_json, null);
    if (!isRecord(meta)) continue;
    const context = isRecord(meta.diagnosis_context) ? meta.diagnosis_context : {};
    const version =
      asString(member.linked_ruleset_version) ??
      asString(context.ruleset_version) ??
      asString(meta.ruleset_version);
    if (version) return version;
  }
  return null;
}

export function extractMemberRoundId(members: CaseItemRow[]): string | null {
  for (const member of members) {
    const meta = safeJson<Record<string, unknown> | null>(member.metadata_json, null);
    if (!isRecord(meta)) continue;
    const roundId =
      asString(member.source_round_id) ??
      asString(meta.round_id) ??
      asString(meta.eval_round_id);
    if (roundId) return roundId;
  }
  return null;
}

export function extractMemberExperimentId(members: CaseItemRow[]): string | null {
  for (const member of members) {
    const id =
      asString(member.experiment_id) ?? asString(member.linked_experiment_id);
    if (id) return id;
  }
  return null;
}
