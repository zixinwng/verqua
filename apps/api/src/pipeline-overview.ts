import { listExperiments, listLayers } from "@verqua/experiments";
import {
  DEFAULT_PIPELINE,
  RULE_HOOK_FOR_TYPE,
  resolvePipelineForAssignment,
  type PipelineDefinition,
} from "@verqua/runtime";
import {
  listPipelineProfiles,
  listPipelineVersions,
  resolveRulesProject,
  type PipelineOverviewBranch,
  type PipelineOverviewLayer,
  type PipelineOverviewPipeline,
  type PipelineOverviewResponse,
  type PipelineOverviewRuleSummary,
  type PipelineOverviewStage,
  type PipelineOverviewStageRules,
  type PipelineProfileView,
  type PipelineVersionView,
  type RulesService,
} from "@verqua/rules";
import type { PlatformDatabase } from "@verqua/platform";

export interface PipelineOverviewInput {
  db: PlatformDatabase;
  tenantId: string;
  projectId?: string | null;
  rulesService: RulesService;
  now?: Date;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function clampBucket(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(10_000, Math.max(0, value));
}

function requestedProfileOf(algorithmParams: unknown): string | null {
  if (!isRecord(algorithmParams) || !isRecord(algorithmParams.pipeline)) return null;
  const profile = algorithmParams.pipeline.profile;
  return typeof profile === "string" && profile.trim() !== "" ? profile.trim() : null;
}

function normalizeRuleSummary(raw: unknown): PipelineOverviewRuleSummary | null {
  if (!isRecord(raw)) return null;
  const ruleId =
    typeof raw.rule_id === "string"
      ? raw.rule_id
      : typeof raw.id === "string"
        ? raw.id
        : "";
  const type = typeof raw.type === "string" ? raw.type : "";
  if (!ruleId || !type) return null;
  const match = isRecord(raw.match) ? raw.match : {};
  const matchMode =
    typeof match.mode === "string"
      ? match.mode
      : typeof raw.match_mode === "string"
        ? raw.match_mode
        : "any";
  const matchPattern =
    typeof match.pattern === "string"
      ? match.pattern
      : typeof raw.match_pattern === "string"
        ? raw.match_pattern
        : "";
  return {
    rule_id: ruleId,
    type,
    match_mode: matchMode,
    match_pattern: matchPattern,
    priority: typeof raw.priority === "number" ? raw.priority : 0,
    group_name: typeof raw.group_name === "string" ? raw.group_name : null,
  };
}

function unionCoveredPct(intervals: Array<[number, number]>): number {
  const sorted = intervals
    .filter(([start, end]) => end > start)
    .sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  let covered = 0;
  let cursorStart: number | null = null;
  let cursorEnd = 0;
  for (const [start, end] of sorted) {
    if (cursorStart === null) {
      cursorStart = start;
      cursorEnd = end;
      continue;
    }
    if (start <= cursorEnd) {
      cursorEnd = Math.max(cursorEnd, end);
    } else {
      covered += cursorEnd - cursorStart;
      cursorStart = start;
      cursorEnd = end;
    }
  }
  if (cursorStart !== null) covered += cursorEnd - cursorStart;
  return covered / 100;
}

export async function buildPipelineOverview(
  input: PipelineOverviewInput,
): Promise<PipelineOverviewResponse> {
  const { db, tenantId, rulesService } = input;
  const project = await resolveRulesProject(db, tenantId, input.projectId ?? null);
  const runtime = rulesService.runtime;

  const rulesets = await rulesService.listRulesets(tenantId, { project_id: project.id });
  const activeRuleset =
    rulesets.find((ruleset) => typeof ruleset.active_ruleset_version === "string" && ruleset.active_ruleset_version !== "") ??
    null;
  const activeRulesetVersion = activeRuleset?.active_ruleset_version ?? null;

  const profiles = await listPipelineProfiles(runtime, tenantId, { project_id: project.id });
  const versionsByProfile = new Map<string, PipelineVersionView[]>();
  await Promise.all(
    profiles.map(async (profile) => {
      versionsByProfile.set(
        profile.id,
        await listPipelineVersions(runtime, tenantId, profile.id),
      );
    }),
  );
  const profileBySlug = new Map<string, PipelineProfileView>(
    profiles.map((profile) => [profile.slug, profile]),
  );
  const delivered: Record<string, PipelineDefinition> = {};
  const experimentVersions: Record<string, PipelineDefinition> = {};
  const pendingCountByProfile = new Map<string, number>();
  for (const profile of profiles) {
    const versions = versionsByProfile.get(profile.id) ?? [];
    pendingCountByProfile.set(
      profile.id,
      versions.filter((v) => v.status === "pending_approval" || v.status === "draft").length,
    );
    for (const version of versions) {
      if (version.status === "published_experiment") {
        experimentVersions[version.pipeline_version] = version.definition;
      }
    }
    if (!profile.active_version) continue;
    const active = versions.find(
      (version) => version.pipeline_version === profile.active_version,
    );
    if (active) delivered[profile.slug] = active.definition;
  }
  const baseProfiles: Record<string, PipelineDefinition> = {
    default: DEFAULT_PIPELINE,
    ...delivered,
  };
  const rulesetById = new Map(rulesets.map((rs) => [rs.id, rs]));
  const rulesetByVersion = new Map<string, { id: string; name: string }>();
  for (const rs of rulesets) {
    if (rs.active_ruleset_version) {
      rulesetByVersion.set(rs.active_ruleset_version, { id: rs.id, name: rs.name });
    }
  }

  const rulesByVersion = new Map<string, PipelineOverviewRuleSummary[]>();
  async function loadRulesForVersion(version: string): Promise<PipelineOverviewRuleSummary[]> {
    const cached = rulesByVersion.get(version);
    if (cached) return cached;
    let rules: PipelineOverviewRuleSummary[] = [];
    try {
      const release = await rulesService.getRelease(tenantId, version);
      rulesetByVersion.set(version, { id: release.ruleset_id, name: rulesetById.get(release.ruleset_id)?.name ?? release.ruleset_slug });
      const payload = release.compiled_payload;
      if (isRecord(payload) && Array.isArray(payload.rules)) {
        rules = payload.rules
          .map(normalizeRuleSummary)
          .filter((rule): rule is PipelineOverviewRuleSummary => rule !== null);
      }
    } catch {
      rules = [];
    }
    if (rules.length === 0) {
      const ruleset = rulesets.find(
        (entry) => entry.active_ruleset_version === version,
      );
      if (ruleset) {
        try {
          const items = await rulesService.listRules(tenantId, ruleset.id);
          rules = items
            .filter((item) => item.enabled)
            .map((item) => ({
              rule_id: item.id,
              type: item.type,
              match_mode: item.match.mode,
              match_pattern: item.match.pattern ?? "",
              priority: item.priority,
              group_name: item.group_name ?? null,
            }));
        } catch {
          rules = [];
        }
      }
    }
    rulesByVersion.set(version, rules);
    return rules;
  }

  function branchPipeline(
    algorithmParams: unknown,
  ): {
    pipeline_profile_id: string | null;
    pipeline_profile: string;
    pipeline_version: string;
    pipeline_name: string;
    pipeline_origin: "system_preset" | "control_plane";
    requested_profile: string | null;
    fallback_reason: string | null;
    bound_versions: string[];
  } {
    const resolution = resolvePipelineForAssignment(
      baseProfiles,
      "default",
      algorithmParams,
      experimentVersions,
    );
    const requested = requestedProfileOf(algorithmParams);
    const profile = profileBySlug.get(resolution.profile_id);
    const isControlDefault =
      resolution.profile_id === "default" &&
      !Object.prototype.hasOwnProperty.call(delivered, "default") &&
      !Object.prototype.hasOwnProperty.call(experimentVersions, resolution.effective_version);
    const fallbackReason =
      requested && requested !== resolution.profile_id
        ? `requested profile "${requested}" is not active; runtime falls back to "${resolution.profile_id}"`
        : null;
    const boundVersions = (resolution.definition.ruleset_bindings ?? [])
      .map((rsId) => rulesetById.get(rsId)?.active_ruleset_version ?? null)
      .filter((v): v is string => Boolean(v));
    return {
      pipeline_profile_id: profile?.id ?? null,
      pipeline_profile: resolution.profile_id,
      pipeline_version: resolution.effective_version,
      pipeline_name:
        profile?.name ??
        (resolution.profile_id === "default" ? "Default pipeline" : resolution.profile_id),
      pipeline_origin: isControlDefault ? "system_preset" : "control_plane",
      requested_profile: requested,
      fallback_reason: fallbackReason,
      bound_versions: boundVersions,
    };
  }

  const layers = await listLayers(db, tenantId, project.id);
  const experiments = await listExperiments(db, tenantId, undefined, project.id);
  const running = experiments.filter((experiment) => experiment.status === "running");
  const runningByLayer = new Map<string, typeof running>();
  for (const experiment of running) {
    const list = runningByLayer.get(experiment.layer_id) ?? [];
    list.push(experiment);
    runningByLayer.set(experiment.layer_id, list);
  }
  const activeLayers = layers.filter((layer) => runningByLayer.has(layer.id));
  const layersToShow =
    activeLayers.length > 0
      ? activeLayers
      : layers.length > 0
        ? [layers[0]!]
        : [{ id: "default", name: "Default traffic layer" }];

  const overviewLayers: PipelineOverviewLayer[] = [];
  for (const layer of layersToShow) {
    const layerExperiments = [...(runningByLayer.get(layer.id) ?? [])].sort(
      (left, right) =>
        left.range_start - right.range_start || left.id.localeCompare(right.id),
    );
    const branches: PipelineOverviewBranch[] = [];
    const intervals: Array<[number, number]> = [];

    for (const experiment of layerExperiments) {
      intervals.push([
        clampBucket(experiment.range_start),
        clampBucket(experiment.range_end),
      ]);
      for (const variant of experiment.variants) {
        const start = clampBucket(variant.sub_start);
        const end = clampBucket(variant.sub_end);
        if (end <= start) continue;
        const sharePct = round2((end - start) / 100);
        const { bound_versions, ...pipelineInfo } = branchPipeline(variant.algorithm_params);
        const variantRuleset =
          typeof variant.ruleset_version === "string" &&
          variant.ruleset_version.trim() !== ""
            ? variant.ruleset_version
            : null;
        const rulesetVersions = variantRuleset
          ? [...new Set([variantRuleset, ...bound_versions])]
          : bound_versions.length > 0
            ? bound_versions
            : activeRulesetVersion
              ? [activeRulesetVersion]
              : [];
        const rulesetVersion = variantRuleset ?? (bound_versions[0] ?? activeRulesetVersion);
        branches.push({
          branch_id: `exp:${experiment.id}:${variant.variant_key}`,
          layer_id: layer.id,
          layer_name: layer.name,
          source: "experiment",
          experiment_id: experiment.id,
          experiment_name: experiment.name,
          experiment_status: experiment.status,
          variant_key: variant.variant_key,
          variant_name: variant.name,
          is_control: Boolean(variant.is_control),
          share_pct: sharePct,
          ...pipelineInfo,
          ruleset_id: null,
          ruleset_version: rulesetVersion,
          ruleset_versions: rulesetVersions,
          ruleset_source: variantRuleset
            ? "variant"
            : bound_versions.length > 0
              ? "bound_rulesets"
              : activeRulesetVersion
                ? "active_ruleset"
                : "none",
          ruleset_rule_count: 0,
        });
      }
    }

    const residualPct = round2(Math.max(0, 100 - unionCoveredPct(intervals)));
    if (residualPct > 0.0001 || branches.length === 0) {
      const { bound_versions, ...pipelineInfo } = branchPipeline(null);
      const rulesetVersions =
        bound_versions.length > 0
          ? bound_versions
          : activeRulesetVersion
            ? [activeRulesetVersion]
            : [];
      branches.push({
        branch_id: `default:${layer.id}`,
        layer_id: layer.id,
        layer_name: layer.name,
        source: "default",
        experiment_id: null,
        experiment_name: null,
        experiment_status: null,
        variant_key: null,
        variant_name: null,
        is_control: null,
        share_pct: branches.length === 0 ? 100 : residualPct,
        ...pipelineInfo,
        ruleset_id: null,
        ruleset_version: bound_versions[0] ?? activeRulesetVersion,
        ruleset_versions: rulesetVersions,
        ruleset_source:
          bound_versions.length > 0
            ? "bound_rulesets"
            : activeRulesetVersion
              ? "active_ruleset"
              : "none",
        ruleset_rule_count: 0,
      });
    }
    overviewLayers.push({
      layer_id: layer.id,
      layer_name: layer.name,
      branches,
    });
  }

  const branches = overviewLayers.flatMap((layer) => layer.branches);
  const usedVersions = new Set<string>();
  for (const branch of branches) {
    for (const v of branch.ruleset_versions ?? []) {
      usedVersions.add(v);
    }
    if (branch.ruleset_version) usedVersions.add(branch.ruleset_version);
  }
  await Promise.all([...usedVersions].map((version) => loadRulesForVersion(version)));
  for (const branch of branches) {
    if (branch.ruleset_version) {
      branch.ruleset_id = rulesetByVersion.get(branch.ruleset_version)?.id ?? null;
    }
    const versions =
      branch.ruleset_versions && branch.ruleset_versions.length > 0
        ? branch.ruleset_versions
        : branch.ruleset_version
          ? [branch.ruleset_version]
          : [];
    branch.ruleset_rule_count = versions.reduce(
      (sum, v) => sum + (rulesByVersion.get(v)?.length ?? 0),
      0,
    );
  }

  const hookForType = RULE_HOOK_FOR_TYPE as Record<string, string>;
  const pipelineEntries = new Map<
    string,
    {
      definition: PipelineDefinition;
      meta: Omit<
        PipelineOverviewPipeline,
        "stages" | "skipped_hooks" | "referenced_branches" | "referenced_share_pct"
      >;
    }
  >();

  const defaultProfile = profileBySlug.get("default") ?? null;
  const defaultDefinition = delivered.default ?? DEFAULT_PIPELINE;
  pipelineEntries.set("default", {
    definition: defaultDefinition,
    meta: {
      profile_id: defaultProfile?.id ?? null,
      slug: "default",
      name: defaultProfile?.name ?? "Default pipeline",
      origin: delivered.default ? "control_plane" : "system_preset",
      is_system_preset: !delivered.default,
      overrides_system_default: Boolean(delivered.default),
      pipeline_version: defaultDefinition.pipeline_version,
      active_version: defaultProfile?.active_version ?? null,
      draft_version: defaultProfile?.draft_version ?? null,
      bound_rulesets: (defaultProfile?.ruleset_bindings ?? []).map((b) => ({
        ruleset_id: b.ruleset_id,
        ruleset_slug: b.ruleset_slug,
        ruleset_name: b.ruleset_name,
        active_ruleset_version: b.active_ruleset_version,
        priority_order: b.priority_order,
      })),
      pending_versions_count: defaultProfile ? (pendingCountByProfile.get(defaultProfile.id) ?? 0) : 0,
    },
  });
  for (const profile of profiles) {
    if (profile.slug === "default") continue;
    const active = delivered[profile.slug];
    const definition = active ?? profile.draft;
    pipelineEntries.set(profile.slug, {
      definition,
      meta: {
        profile_id: profile.id,
        slug: profile.slug,
        name: profile.name,
        origin: active ? "control_plane" : "draft_only",
        is_system_preset: false,
        overrides_system_default: false,
        pipeline_version: definition.pipeline_version,
        active_version: profile.active_version,
        draft_version: profile.draft_version,
        bound_rulesets: profile.ruleset_bindings.map((b) => ({
          ruleset_id: b.ruleset_id,
          ruleset_slug: b.ruleset_slug,
          ruleset_name: b.ruleset_name,
          active_ruleset_version: b.active_ruleset_version,
          priority_order: b.priority_order,
        })),
        pending_versions_count: pendingCountByProfile.get(profile.id) ?? 0,
      },
    });
  }

  const versionsByPipeline = new Map<string, Set<string>>();
  const referencesByPipeline = new Map<string, { count: number; share: number }>();
  for (const branch of branches) {
    const slug = branch.pipeline_profile;
    const refs = referencesByPipeline.get(slug) ?? { count: 0, share: 0 };
    refs.count += 1;
    refs.share += branch.share_pct;
    referencesByPipeline.set(slug, refs);
    for (const v of branch.ruleset_versions ?? (branch.ruleset_version ? [branch.ruleset_version] : [])) {
      const set = versionsByPipeline.get(slug) ?? new Set<string>();
      set.add(v);
      versionsByPipeline.set(slug, set);
    }
  }

  const pipelines: PipelineOverviewPipeline[] = [];
  for (const [slug, entry] of pipelineEntries) {
    const versions = [...(versionsByPipeline.get(slug) ?? new Set<string>())].sort();
    const presentHooks = new Set(
      entry.definition.stages
        .filter((stage) => stage.kind === "rule_hook" && stage.hook)
        .map((stage) => stage.hook as string),
    );
    const skippedMap = new Map<
      string,
      { hook: string; ruleset_version: string; rules: PipelineOverviewRuleSummary[] }
    >();
    const stages: PipelineOverviewStage[] = entry.definition.stages.map((stage) => {
      const rules: PipelineOverviewStageRules[] = [];
      if (stage.kind === "rule_hook" && stage.hook) {
        for (const version of versions) {
          const matched = (rulesByVersion.get(version) ?? []).filter(
            (rule) => hookForType[rule.type] === stage.hook,
          );
          if (matched.length > 0) {
            const rsMeta = rulesetByVersion.get(version);
            rules.push({
              ruleset_id: rsMeta?.id ?? null,
              ruleset_name: rsMeta?.name ?? null,
              ruleset_version: version,
              rules: matched,
            });
          }
        }
      }
      return {
        stage_id: stage.stage_id,
        kind: stage.kind,
        ...(stage.provider ? { provider: stage.provider } : {}),
        ...(stage.hook ? { hook: stage.hook } : {}),
        ...(stage.failure_policy ? { failure_policy: stage.failure_policy } : {}),
        ...(stage.timeout_ms !== undefined ? { timeout_ms: stage.timeout_ms } : {}),
        ...(stage.max_candidates !== undefined
          ? { max_candidates: stage.max_candidates }
          : {}),
        ...(stage.tunables
          ? {
              tunables: Object.fromEntries(
                Object.entries(stage.tunables).map(([key, spec]) => [
                  key,
                  spec.default,
                ]),
              ),
            }
          : {}),
        rules,
      };
    });
    for (const version of versions) {
      for (const rule of rulesByVersion.get(version) ?? []) {
        const hook = hookForType[rule.type];
        if (!hook || presentHooks.has(hook)) continue;
        const key = `${hook}:${version}`;
        const group = skippedMap.get(key) ?? {
          hook,
          ruleset_version: version,
          rules: [],
        };
        group.rules.push(rule);
        skippedMap.set(key, group);
      }
    }
    const refs = referencesByPipeline.get(slug) ?? { count: 0, share: 0 };
    pipelines.push({
      ...entry.meta,
      stages,
      skipped_hooks: [...skippedMap.values()],
      referenced_branches: refs.count,
      referenced_share_pct: round2(refs.share),
    });
  }
  pipelines.sort((left, right) => {
    if (left.slug === "default") return -1;
    if (right.slug === "default") return 1;
    return left.slug.localeCompare(right.slug);
  });

  return {
    project_id: project.id,
    generated_at: (input.now ?? new Date()).toISOString(),
    active_ruleset_version: activeRulesetVersion,
    layers: overviewLayers,
    branches,
    pipelines,
  };
}
