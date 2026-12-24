export default {
  projectSwitcher: {
    allProjects: "全部项目（组织视角）",
  },
  priority: {
    p0: "P0 线上紧急",
    p1: "P1 需审批",
    p2: "P2 AI 待拍板",
    p3: "P3 待归因或仲裁",
  },
  health: {
    healthTitle: "线上搜索健康度",
    comparisonWindow: "较前 {days} 天（环比）",
    deltaTooltip: "上期区间 {range} · 上期值 {value}",
    evalBaselineDelta: "较门禁基线 Δ {delta}",
    experimentSummary: "当前有 {count} 个线上实验运行中（合计覆盖 {pct}% 流量）",
    affectedByAlerts: "受 {count} 个实验告警影响",
    alertTooltip: "关联实验：{experiments}",
    onboarding: {
      description:
        "接入后这里会展示所选时间窗口的 PV、CTR、CVR、零结果率、P95 延迟与环比变化；未接入时不会用 0 伪造数据。",
    },
  },
  funnel: {
    stages: {
      pending_governance: "待归因问题簇",
      attributed_pending: "待定方案",
      gate_or_approval: "待验收与审批",
      experiments_running: "线上实验中",
      closed_recent: "近 {days} 日已闭环",
    },
    tracks: "规则轨 {rule} / 模型轨 {model}",
    gateBreakdown: "门禁中 {gate} / 待审批 {approval}",
    recoveredPv: "挽回 PV {pv}",
    actionHints: {
      pending_governance: "点击确认根因",
      attributed_pending: "点击推进规则或建算法单",
      gate_or_approval: "点击处理门禁与审批",
      experiments_running: "查看运行中实验",
      closed_recent: "查看已验证闭环",
    },
    bottleneck: "瓶颈",
  },
  actionCenter: {
    eyebrow: "立即行动",
    title: "唯一行动中心",
    description: "推荐下一步与全部待办合并呈现，按优先级只展示仍需处理的事项。",
    totalLabel: "待处理合计",
    restClear: "其他事项已清空",
  },
  experiments: {
    coverage: "覆盖大盘流量 {pct}%",
  },
} as const;
