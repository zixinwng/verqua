export interface NextActionSummary {
  kind: "alerts" | "suggestions" | "attributions" | "recentRuns" | "clear";
  priority: number;
  title: string;
  description: string;
  ctaLabel: string;
  to: string;
  tone: "danger" | "warn" | "accent" | "neutral";
  count: number;
}

export interface NextActionInput {
  alertsCount: number;
  suggestionsCount: number;
  attributionsCount: number;
  recentRunsCount: number;
  firstAlertExperimentId?: string;
  firstClusterId?: string;
}

/**
 * Computes the single highest-priority recommended next action for the Overview
 * console in deterministic order:
 * alerts -> suggestions -> attributions -> recentRuns -> clear.
 */
export function recommendNextAction(input: NextActionInput): NextActionSummary {
  if (input.alertsCount > 0) {
    return {
      kind: "alerts",
      priority: 1,
      title: `处理 ${input.alertsCount} 条线上护栏告警`,
      description: "实验指标触发护栏或异常告警，建议优先查看实验报告并确认是否回滚或调整分流。",
      ctaLabel: "查看护栏告警",
      to: input.firstAlertExperimentId
        ? `/experiments/${input.firstAlertExperimentId}`
        : "/experiments/guardrails",
      tone: "danger",
      count: input.alertsCount,
    };
  }

  if (input.suggestionsCount > 0) {
    return {
      kind: "suggestions",
      priority: 2,
      title: `审核 ${input.suggestionsCount} 条待采纳规则建议`,
      description: "AI 已生成候选规则，建议在规则沙箱中预览 Diff 并验证命中效果。",
      ctaLabel: "前往规则沙箱",
      to: "/rules/sandbox",
      tone: "warn",
      count: input.suggestionsCount,
    };
  }

  if (input.attributionsCount > 0) {
    return {
      kind: "attributions",
      priority: 3,
      title: `确认 ${input.attributionsCount} 个待归因问题簇`,
      description: "问题簇已完成聚类，需人工或 AI 归因后转交规则修复。",
      ctaLabel: "去问题簇治理",
      to: input.firstClusterId ? `/cases/clusters/${input.firstClusterId}` : "/cases/clusters",
      tone: "accent",
      count: input.attributionsCount,
    };
  }

  if (input.recentRunsCount > 0) {
    return {
      kind: "recentRuns",
      priority: 4,
      title: `跟进 ${input.recentRunsCount} 条自动修复任务`,
      description: "Autopilot 流水线正在推进或待人工门禁，建议检查步骤状态与发布进度。",
      ctaLabel: "查看 Autopilot",
      to: "/overview/autopilot",
      tone: "neutral",
      count: input.recentRunsCount,
    };
  }

  return {
    kind: "clear",
    priority: 5,
    title: "当前无阻塞待办，质量闭环运行平稳",
    description: "可以发起新一轮离线评测或检查线上实验表现，持续发现潜在改进点。",
    ctaLabel: "新建评测轮次",
    to: "/eval/rounds",
    tone: "neutral",
    count: 0,
  };
}
