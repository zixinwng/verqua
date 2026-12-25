export default {
  projectSwitcher: {
    allProjects: "All projects (organization view)",
  },
  priority: {
    p0: "P0 Online urgent",
    p1: "P1 Needs approval",
    p2: "P2 AI decision pending",
    p3: "P3 Attribution or arbitration",
  },
  health: {
    healthTitle: "Online Search Health",
    comparisonWindow: "vs previous {days} days (period-over-period)",
    deltaTooltip: "Previous period {range} · previous value {value}",
    evalBaselineDelta: "vs gate baseline Δ {delta}",
    experimentSummary: "{count} online experiments running (covering {pct}% of total traffic)",
    affectedByAlerts: "Affected by {count} experiment alert(s)",
    alertTooltip: "Related experiments: {experiments}",
    onboarding: {
      description:
        "Once connected, this strip shows PV, CTR, CVR, zero-result rate, P95 latency and period-over-period deltas for the selected window. Missing telemetry is never zero-filled.",
    },
  },
  funnel: {
    stages: {
      pending_governance: "Clusters awaiting attribution",
      attributed_pending: "Awaiting fix plan",
      gate_or_approval: "Awaiting gate & approval",
      experiments_running: "Online experiments",
      closed_recent: "Closed in last {days} days",
    },
    tracks: "Rule track {rule} / Model track {model}",
    gateBreakdown: "In gate {gate} / Awaiting approval {approval}",
    recoveredPv: "Recovered PV {pv}",
    actionHints: {
      pending_governance: "Click to confirm root cause",
      attributed_pending: "Click to advance rules or open an algorithm ticket",
      gate_or_approval: "Click to handle gate and approvals",
      experiments_running: "View running experiments",
      closed_recent: "View verified closures",
    },
    bottleneck: "Bottleneck",
  },
  actionCenter: {
    eyebrow: "Act now",
    title: "Single action center",
    description: "Your recommended next step and all pending to-dos merged into one prioritized view; zero-count items are hidden.",
    totalLabel: "Total pending",
    restClear: "All other items are clear",
  },
  experiments: {
    coverage: "Covers {pct}% of total traffic",
  },
} as const;
