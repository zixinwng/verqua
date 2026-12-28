import {
  DEFAULT_PIPELINE,
  clonePipelineDefinition,
  type PipelineDefinition,
  type PipelineStageDefinition,
} from "@verqua/runtime";

export function isManagedPersonalizationStage(stage: PipelineStageDefinition): boolean {
  if (stage.kind !== "rerank") return false;
  return (
    stage.provider === "builtin_lightweight" ||
    stage.stage_id === "personalize" ||
    stage.config?.personalization_managed === true
  );
}

/**
 * Returns a cloned pipeline with the personalization rerank stage configured.
 * Placement: after rank stages and before the `finalize` rule_hook (so manual
 * pins and blocklist hooks remain authoritative).
 */
export function applyPersonalizationToPipeline(
  base: PipelineDefinition | undefined,
  config: Record<string, unknown>,
): PipelineDefinition {
  const pipeline = clonePipelineDefinition(base ?? DEFAULT_PIPELINE);
  const rawMode = config.personalization_mode ?? config.mode;
  const mode = typeof rawMode === "string" && rawMode ? rawMode : "builtin_lightweight";
  const existingIdx = pipeline.stages.findIndex(isManagedPersonalizationStage);

  if (mode === "off") {
    if (existingIdx >= 0) {
      const existing = pipeline.stages[existingIdx]!;
      pipeline.stages[existingIdx] = {
        ...existing,
        config: { ...(existing.config ?? {}), personalization_mode: "off" },
      };
    }
    return pipeline;
  }

  const externalSlug =
    typeof config.external_endpoint_slug === "string" && config.external_endpoint_slug.trim()
      ? config.external_endpoint_slug.trim()
      : null;
  const useExternalProvider =
    (mode === "external_model" || mode === "hybrid") && externalSlug !== null;

  const existingStage = existingIdx >= 0 ? pipeline.stages[existingIdx] : undefined;
  const provider = useExternalProvider
    ? externalSlug!
    : mode === "builtin_lightweight"
      ? "builtin_lightweight"
      : (existingStage?.provider && existingStage.provider !== "builtin_lightweight"
          ? existingStage.provider
          : "builtin_lightweight");

  const nextStage: PipelineStageDefinition = {
    ...(existingStage ? { tunables: existingStage.tunables ? { ...existingStage.tunables } : undefined } : {}),
    stage_id: existingStage?.stage_id ?? "personalize",
    kind: "rerank",
    provider,
    failure_policy: existingStage?.failure_policy ?? "fail_open",
    timeout_ms:
      existingStage?.timeout_ms ??
      (provider === "builtin_lightweight" ? 20 : 350),
    config: {
      ...(existingStage?.config ?? {}),
      ...config,
      personalization_mode: mode,
      personalization_managed: true,
    },
  };
  if (!nextStage.tunables) delete (nextStage as { tunables?: unknown }).tunables;

  if (existingIdx >= 0) {
    pipeline.stages[existingIdx] = nextStage;
    return pipeline;
  }

  const finalizeIdx = pipeline.stages.findIndex(
    (s) => s.kind === "rule_hook" && s.hook === "finalize",
  );
  if (finalizeIdx >= 0) {
    pipeline.stages.splice(finalizeIdx, 0, nextStage);
    return pipeline;
  }
  let lastRankIdx = -1;
  pipeline.stages.forEach((s, idx) => {
    if (s.kind === "rank") lastRankIdx = idx;
  });
  pipeline.stages.splice(lastRankIdx + 1, 0, nextStage);
  return pipeline;
}

export function disablePersonalizationInPipeline(
  base: PipelineDefinition | undefined,
): PipelineDefinition {
  const pipeline = clonePipelineDefinition(base ?? DEFAULT_PIPELINE);
  pipeline.stages = pipeline.stages
    .filter((s) => s.provider !== "builtin_lightweight" && s.stage_id !== "personalize")
    .map((s) =>
      s.kind === "rerank" && typeof s.config?.personalization_mode === "string"
        ? { ...s, config: { ...s.config, personalization_mode: "off" } }
        : s,
    );
  return pipeline;
}

export function personaToUserContext(
  persona: Record<string, unknown>,
): Record<string, unknown> {
  const baseCtx =
    persona.user_context && typeof persona.user_context === "object" && !Array.isArray(persona.user_context)
      ? { ...(persona.user_context as Record<string, unknown>) }
      : {};
  const profile = persona.profile ?? baseCtx.profile;
  if (profile !== undefined) baseCtx.profile = profile;
  const cohort = persona.cohort ?? baseCtx.cohort;
  if (typeof cohort === "string" && cohort) baseCtx.cohort = cohort;
  const realtime = persona.realtime_events ?? baseCtx.realtime_events;
  if (Array.isArray(realtime)) baseCtx.realtime_events = realtime;
  const userIdHash = persona.user_id_hash ?? baseCtx.user_id_hash;
  if (typeof userIdHash === "string" && userIdHash) baseCtx.user_id_hash = userIdHash;
  return baseCtx;
}
