/**
 * Maps backend enum codes (status, severity, decision, mode, alert_type, etc.)
 * into readable zh-CN labels while leaving unknown values and IDs untouched.
 */

const LABEL_MAP: Record<string, string> = {
  // General & Lifecycle Statuses
  draft: "草稿",
  active: "生效中",
  inactive: "未生效",
  archived: "已归档",
  open: "待处理",
  acknowledged: "已确认",
  resolved: "已处理",
  triaging: "分诊中",
  attributed: "已归因",
  fixing: "修复中",
  verifying: "验证中",
  verified: "已验证",
  closed: "已关闭",
  pending: "待处理",
  pending_attribution: "待归因",
  pending_gate: "等待门禁",
  waiting_gate: "等待门禁",
  pending_approval: "待审批",
  published_experiment: "实验可用",
  superseded: "已替代",
  approved: "已通过",
  rejected: "已拒绝",
  rolled_back: "已回滚",
  running: "运行中",
  paused: "已暂停",
  completed: "已完成",
  done: "已完成",
  failed: "失败",
  cancelled: "已取消",
  ready: "已就绪",
  dismissed: "已忽略",
  accepted: "已采纳",
  rating: "标注中",
  arbitrating: "仲裁中",
  collecting: "采集中",

  // Verdicts & Decisions
  pass: "通过",
  fail: "未通过",
  inconclusive: "结论未定",
  rollout: "全量上线",
  rollback: "回滚",
  extend: "继续观察",
  hold: "暂缓决策",

  // Severities
  critical: "严重",
  high: "高",
  medium: "中",
  low: "低",
  info: "提示",
  warning: "警告",
  warn: "警告",

  // Modes & Sources
  human: "人工标注",
  llm: "AI 标注",
  hybrid_async: "AI 预标 + 人工复核",
  fast_llm: "快速 AI 门禁",
  connector: "引擎自动拉取",
  manual: "手动录入",
  heuristic: "启发式规则",

  // Alert Types
  zero_result_guardrail: "零结果护栏告警",
  p95_latency_guardrail: "P95 延迟护栏告警",
  ctr_drop_guardrail: "CTR 跌幅护栏告警",
  error_rate_guardrail: "错误率护栏告警",
  guardrail_breached: "护栏指标超限",
  srm_breached: "流量分流异常 (SRM)",
  underpowered: "样本量不足",
};

/** Translates a known backend enum code to a zh-CN label; returns fallback for unknown values. */
export function formatEnumLabel(value: string | null | undefined, fallback = "—"): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  return LABEL_MAP[trimmed] ?? trimmed;
}

/** Alias for status formatting. */
export const formatStatusLabel = formatEnumLabel;

/** Alias for severity formatting. */
export const formatSeverityLabel = formatEnumLabel;

/** Alias for alert type formatting. */
export const formatAlertTypeLabel = formatEnumLabel;

/** Alias for decision/verdict formatting. */
export const formatDecisionLabel = formatEnumLabel;

/* ------------------------------------------------------------------ */
/* Rules business-intent information architecture (UX-RU-01)           */
/* ------------------------------------------------------------------ */

export type RuleIntentGroup =
  | "semantic_recall"
  | "traffic_control"
  | "position_fallback"
  | "block_filter";

export const RULE_INTENT_GROUPS: readonly RuleIntentGroup[] = [
  "semantic_recall",
  "traffic_control",
  "position_fallback",
  "block_filter",
] as const;

export const RULE_TYPES_BY_INTENT_GROUP: Record<RuleIntentGroup, readonly string[]> = {
  semantic_recall: ["synonym", "rewrite"],
  traffic_control: ["boost", "bury"],
  position_fallback: ["pin", "fallback"],
  block_filter: ["block", "filter"],
};

export const RULE_INTENT_GROUP_BY_TYPE: Record<string, RuleIntentGroup> = {
  synonym: "semantic_recall",
  rewrite: "semantic_recall",
  boost: "traffic_control",
  bury: "traffic_control",
  pin: "position_fallback",
  fallback: "position_fallback",
  block: "block_filter",
  filter: "block_filter",
};

export function ruleIntentGroupForType(type: string | null | undefined): RuleIntentGroup | null {
  if (typeof type !== "string") return null;
  return RULE_INTENT_GROUP_BY_TYPE[type.trim()] ?? null;
}

export function ruleTypesForIntentGroup(group: RuleIntentGroup): readonly string[] {
  return RULE_TYPES_BY_INTENT_GROUP[group];
}

export function defaultRuleTypeForIntentGroup(group: RuleIntentGroup): string {
  return RULE_TYPES_BY_INTENT_GROUP[group][0] ?? "synonym";
}
