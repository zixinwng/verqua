import type { PlatformDatabase } from "@verqua/platform";
import { sha256Hex } from "@verqua/shared";

export const MAX_SCORING_GUIDELINES_CHARS = 4000;
export const MAX_LLM_PROMPT_CHARS = 8000;

export interface EvalLockedPrompt {
  calibration_run_id: string;
  llm_config_id: string | null;
  model: string;
  prompt_version: string;
  prompt_sha256: string;
  kappa: number;
  kappa_threshold: number;
  locked_at: string;
}

export interface EvalJudgeConfig {
  scoring_guidelines: string;
  llm_prompt: string;
  locked_prompt: EvalLockedPrompt | null;
}

export interface JudgePromptSourceConfig {
  grading_levels: number;
  scoring_guidelines?: string | null;
  llm_prompt?: string | null;
  symptom_tags_config?: { tags?: Array<{ key?: unknown }> } | null;
}

export interface ResolvedJudgePrompt {
  systemPrompt: string;
  promptVersion: string;
  promptSha256: string;
  systemPromptSha256: string;
  source: "locked" | "config";
  scoringGuidelines: string;
  llmPrompt: string;
}

export const DEFAULT_JUDGE_CONFIG: EvalJudgeConfig = {
  scoring_guidelines: "",
  llm_prompt: "",
  locked_prompt: null,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function lockedFromRaw(raw: unknown): EvalLockedPrompt | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.calibration_run_id !== "string" ||
    raw.calibration_run_id.trim() === "" ||
    typeof raw.model !== "string" ||
    typeof raw.prompt_version !== "string" ||
    raw.prompt_version.trim() === "" ||
    typeof raw.prompt_sha256 !== "string" ||
    raw.prompt_sha256.trim() === "" ||
    typeof raw.kappa !== "number" ||
    !Number.isFinite(raw.kappa) ||
    typeof raw.kappa_threshold !== "number" ||
    !Number.isFinite(raw.kappa_threshold) ||
    typeof raw.locked_at !== "string" ||
    raw.locked_at.trim() === ""
  ) {
    return null;
  }
  return {
    calibration_run_id: raw.calibration_run_id.trim(),
    llm_config_id:
      typeof raw.llm_config_id === "string" && raw.llm_config_id.trim() !== ""
        ? raw.llm_config_id.trim()
        : null,
    model: raw.model,
    prompt_version: raw.prompt_version.trim(),
    prompt_sha256: raw.prompt_sha256.trim(),
    kappa: raw.kappa,
    kappa_threshold: raw.kappa_threshold,
    locked_at: raw.locked_at,
  };
}

export function parseJudgeConfig(raw: string | unknown | null | undefined): EvalJudgeConfig {
  let obj: Record<string, unknown> = {};
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (isRecord(parsed)) obj = parsed;
    } catch {
      obj = {};
    }
  } else if (isRecord(raw)) {
    obj = raw;
  }
  return {
    scoring_guidelines:
      typeof obj.scoring_guidelines === "string"
        ? obj.scoring_guidelines.slice(0, MAX_SCORING_GUIDELINES_CHARS)
        : "",
    llm_prompt:
      typeof obj.llm_prompt === "string"
        ? obj.llm_prompt.slice(0, MAX_LLM_PROMPT_CHARS)
        : "",
    locked_prompt: lockedFromRaw(obj.locked_prompt),
  };
}

export function buildDefaultJudgePrompt(levels: number): string {
  return [
    "You are an offline search relevance judge.",
    `Assign an integer relevance grade from 0 to ${levels - 1}.`,
    "Return strict JSON with fields: grade, reason, confidence (0..1), symptom_tags (string array).",
    "Low grades (0 or 1) must include a concrete reason.",
  ].join(" ");
}

export function buildEffectiveSystemPrompt(
  config: JudgePromptSourceConfig,
  overrides: { scoring_guidelines?: string | null; llm_prompt?: string | null } = {},
): { systemPrompt: string; scoringGuidelines: string; llmPrompt: string } {
  const levels =
    typeof config.grading_levels === "number" && Number.isInteger(config.grading_levels) && config.grading_levels >= 2
      ? config.grading_levels
      : 4;
  const llmPrompt =
    typeof overrides.llm_prompt === "string"
      ? overrides.llm_prompt.trim()
      : typeof config.llm_prompt === "string"
        ? config.llm_prompt.trim()
        : "";
  const scoringGuidelines =
    typeof overrides.scoring_guidelines === "string"
      ? overrides.scoring_guidelines.trim()
      : typeof config.scoring_guidelines === "string"
        ? config.scoring_guidelines.trim()
        : "";
  const base = llmPrompt !== "" ? llmPrompt : buildDefaultJudgePrompt(levels);
  const systemPrompt =
    scoringGuidelines !== ""
      ? `${base}\n\nScoring guidelines:\n${scoringGuidelines}`
      : base;
  return { systemPrompt, scoringGuidelines, llmPrompt };
}

export function promptFingerprint(config: JudgePromptSourceConfig): {
  promptVersion: string;
  promptSha256: string;
} {
  const levels =
    typeof config.grading_levels === "number" && Number.isInteger(config.grading_levels) && config.grading_levels >= 2
      ? config.grading_levels
      : 4;
  const llmPrompt = typeof config.llm_prompt === "string" ? config.llm_prompt.trim() : "";
  const scoringGuidelines =
    typeof config.scoring_guidelines === "string" ? config.scoring_guidelines.trim() : "";
  const tagKeys = Array.isArray(config.symptom_tags_config?.tags)
    ? config.symptom_tags_config!.tags
        .map((tag) => (typeof tag?.key === "string" ? tag.key.trim() : ""))
        .filter(Boolean)
        .sort()
    : [];
  const basePrompt = llmPrompt !== "" ? llmPrompt : buildDefaultJudgePrompt(levels);
  const canonical = JSON.stringify({
    base_prompt: basePrompt,
    scoring_guidelines: scoringGuidelines,
    grading_levels: levels,
    symptom_tag_keys: tagKeys,
  });
  const promptSha256 = sha256Hex(canonical);
  return { promptVersion: `prm-${promptSha256.slice(0, 12)}`, promptSha256 };
}

export function effectiveJudgePromptForConfig(
  config: JudgePromptSourceConfig & {
    scoring_guidelines?: string | null;
    llm_prompt?: string | null;
  },
): ResolvedJudgePrompt {
  const built = buildEffectiveSystemPrompt(config);
  const fp = promptFingerprint(config);
  return {
    systemPrompt: built.systemPrompt,
    promptVersion: fp.promptVersion,
    promptSha256: fp.promptSha256,
    systemPromptSha256: sha256Hex(built.systemPrompt),
    source: "config",
    scoringGuidelines: built.scoringGuidelines,
    llmPrompt: built.llmPrompt,
  };
}

export async function resolveJudgePrompt(
  db: PlatformDatabase,
  project: JudgePromptSourceConfig & {
    id: string;
    tenant_id: string;
    scoring_guidelines?: string | null;
    llm_prompt?: string | null;
    locked_prompt?: EvalLockedPrompt | null;
  },
  options: { preferLocked?: boolean } = {},
): Promise<ResolvedJudgePrompt> {
  const locked = project.locked_prompt ?? null;
  if (options.preferLocked !== false && locked) {
    try {
      const row = await db.get<{ metadata: string }>(
        `SELECT metadata FROM eval_calibration_runs
         WHERE id = ? AND tenant_id = ? AND project_id = ?`,
        [locked.calibration_run_id, project.tenant_id, project.id],
      );
      if (row?.metadata) {
        const parsed = JSON.parse(row.metadata) as unknown;
        if (isRecord(parsed) && typeof parsed.system_prompt === "string") {
          const expectedSha =
            typeof parsed.system_prompt_sha256 === "string"
              ? parsed.system_prompt_sha256
              : sha256Hex(parsed.system_prompt);
          const matchesLock =
            parsed.prompt_sha256 === locked.prompt_sha256 &&
            parsed.prompt_version === locked.prompt_version &&
            expectedSha === sha256Hex(parsed.system_prompt);
          if (matchesLock) {
            return {
              systemPrompt: parsed.system_prompt,
              promptVersion: locked.prompt_version,
              promptSha256: locked.prompt_sha256,
              systemPromptSha256: expectedSha,
              source: "locked",
              scoringGuidelines:
                typeof parsed.scoring_guidelines === "string" ? parsed.scoring_guidelines : "",
              llmPrompt: typeof parsed.llm_prompt === "string" ? parsed.llm_prompt : "",
            };
          }
        }
      }
    } catch {
      // Corrupt/missing lock snapshot falls back to current config below.
    }
  }
  return effectiveJudgePromptForConfig(project);
}
