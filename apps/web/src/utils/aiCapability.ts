import { ApiError, type ProjectAiCapabilityKey } from "../api/client";

export function aiCapabilityLabelKey(capability: ProjectAiCapabilityKey | string): string {
  switch (capability) {
    case "autopilot":
      return "admin.projects.form.aiAutopilot";
    case "diagnosis":
      return "admin.projects.form.aiDiagnosis";
    case "eval_assist":
      return "admin.projects.form.aiEvalAssist";
    case "experiment_assist":
      return "admin.projects.form.aiExperimentAssist";
    default:
      return "admin.projects.form.aiEnabled";
  }
}

export function formatAiCapabilityError(
  error: unknown,
  t: (key: string, params?: Record<string, unknown>) => string,
): string | null {
  if (!(error instanceof ApiError) || error.code !== "ai_capability_disabled") {
    return null;
  }
  if (error.master_disabled) {
    return t("aiCapability.disabledMasterNotice");
  }
  const capabilityName = error.capability
    ? t(aiCapabilityLabelKey(error.capability))
    : t("admin.projects.form.aiEnabled");
  return t("aiCapability.disabledNotice", { capability: capabilityName });
}
