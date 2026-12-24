import type { ClusterStatus } from "./db/schema.shared.js";
import type { CaseAttributionRow, CaseClusterRow } from "./model.js";
import {
  dedupeLinks,
  experimentLink,
  gateLink,
  roundLink,
  rulesetLink,
  ticketLink,
  type ExperimentInfo,
  type GateInfo,
  type ProvenanceLink,
  type ReleaseInfo,
  type RoundInfo,
} from "./provenance.js";

export type ClusterStageTrack =
  | "rules"
  | "model"
  | "data_engineering"
  | "pending"
  | "convergence"
  | "verification";

export interface ClusterStageInfo {
  key: string;
  track: ClusterStageTrack;
  main_status: ClusterStatus | string;
  sub_stage: string | null;
  links: ProvenanceLink[];
  reason: string | null;
  target_cluster_id: string | null;
  target_cluster_title: string | null;
  ticket_status: string | null;
}

export interface StageTicket {
  id: string;
  status: string;
  title?: string | null;
  kind?: string | null;
  external_ref?: string | null;
  updated_at?: string | null;
}

export interface StageHistoryEvent {
  actor_type?: string | null;
  kind?: string | null;
  from_status?: string | null;
  to_status?: string | null;
  payload?: unknown;
  payload_json?: string | null;
  created_at?: string | null;
}

export interface ResolveStageInput {
  cluster: CaseClusterRow;
  attributions: CaseAttributionRow[];
  tickets: StageTicket[];
  history: StageHistoryEvent[];
  release: ReleaseInfo | null;
  gate: GateInfo | null;
  experiment: ExperimentInfo | null;
  round: RoundInfo | null;
  targetClusterTitle?: string | null;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function payloadOf(event: StageHistoryEvent): Record<string, unknown> {
  return asRecord(event.payload ?? event.payload_json ?? {});
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function trackForRootCause(category: unknown): ClusterStageTrack {
  switch (category) {
    case "synonym":
    case "tokenization":
      return "rules";
    case "ranking":
    case "recall":
      return "model";
    case "data":
    case "frontend":
    case "other":
      return "data_engineering";
    default:
      return "pending";
  }
}

function stage(
  key: string,
  track: ClusterStageTrack,
  mainStatus: string,
  extra: Partial<Omit<ClusterStageInfo, "key" | "track" | "main_status">> = {},
): ClusterStageInfo {
  return {
    key,
    track,
    main_status: mainStatus,
    sub_stage: extra.sub_stage ?? null,
    links: extra.links ?? [],
    reason: extra.reason ?? null,
    target_cluster_id: extra.target_cluster_id ?? null,
    target_cluster_title: extra.target_cluster_title ?? null,
    ticket_status: extra.ticket_status ?? null,
  };
}

const HANDOFF_TYPES = new Set([
  "cluster.handoff",
  "rules.release.handoff",
  "cluster.handoff_rules",
]);
const MANUAL_RULE_TYPES = new Set([
  "rule_draft_tuned",
  "rule_created_manually",
  "rules.manual_edit",
]);
const IGNORE_TYPES = new Set([
  "cluster.ignored",
  "cluster.ignore",
  "cluster.ignored_reason",
]);

export function resolveClusterStage(input: ResolveStageInput): ClusterStageInfo {
  const { cluster, attributions, tickets, history } = input;
  const status = cluster.status;
  const mainStatus = status as string;
  const humanAttribution = attributions.find((entry) => entry.proposed_by === "human");
  const aiAttribution = attributions.find((entry) => entry.proposed_by !== "human");
  const track = trackForRootCause(cluster.root_cause_category);

  // Convergence (merge / ignore) takes precedence for closed clusters.
  const mergeEvent = history.find((event) => {
    const payload = payloadOf(event);
    return (
      event.from_status === "merged" ||
      payload.type === "cluster.merged_into" ||
      (event.to_status === "closed" && typeof payload.target_cluster_id === "string" && Boolean(payload.target_cluster_id))
    );
  });
  if (mergeEvent) {
    const payload = payloadOf(mergeEvent);
    const targetId =
      str(payload.target_cluster_id) ??
      str(payload.merged_into_cluster_id) ??
      str(payload.into_cluster_id);
    if (targetId) {
      return stage("merged", "convergence", mainStatus, {
        sub_stage: "merged",
        target_cluster_id: targetId,
        target_cluster_title: input.targetClusterTitle ?? null,
        links: [
          {
            kind: "cluster",
            target_id: targetId,
            label: input.targetClusterTitle ?? targetId,
            to: `/cases/clusters/${encodeURIComponent(targetId)}`,
          },
        ],
      });
    }
  }
  const ignoreEvent = history.find((event) => {
    const payload = payloadOf(event);
    return (
      IGNORE_TYPES.has(String(payload.type ?? "")) ||
      payload.status === "ignored" ||
      payload.decision === "ignored" ||
      event.from_status === "ignored" ||
      event.to_status === "ignored"
    );
  });
  if (ignoreEvent) {
    const payload = payloadOf(ignoreEvent);
    const reason =
      str(payload.reason) ?? str(payload.note) ?? str(payload.close_reason) ?? null;
    return stage("ignored", "convergence", mainStatus, {
      sub_stage: "ignored",
      reason,
    });
  }
  if (status === "closed") {
    const closureEvent = history.find(
      (event) => payloadOf(event).type === "cluster.closure_confirmed",
    );
    const closurePayload = closureEvent ? payloadOf(closureEvent) : {};
    return stage("closed", "verification", mainStatus, {
      sub_stage: "closed",
      reason: str(closurePayload.note) ?? null,
    });
  }

  const releaseVersion = input.release?.ruleset_version ?? cluster.linked_ruleset_version;
  const gateInfo = input.gate;
  const gateRunId =
    gateInfo?.id ??
    input.release?.gate_run_id ??
    latestHistoryString(history, "gate_run_id");
  const roundId = input.round?.id ?? latestHistoryString(history, "round_id");
  const experimentId =
    input.experiment?.id ??
    input.release?.linked_experiment_id ??
    cluster.linked_experiment_id;

  const baseLinks = dedupeLinks([
    releaseVersion ? rulesetLink(releaseVersion, input.release?.ruleset_name ?? null) : null,
    gateRunId ? gateLink(gateRunId) : null,
    experimentId ? experimentLink(experimentId, input.experiment?.name ?? null) : null,
    roundId ? roundLink(roundId, input.round?.name ?? null) : null,
  ]);

  const ticketLinks = tickets.slice(0, 3).map((ticket) =>
    ticketLink(cluster.id, ticket.id, ticket.title ?? ticket.id),
  );
  const linksWithTickets = dedupeLinks([...baseLinks, ...ticketLinks]);

  if (status === "open") {
    if (!aiAttribution && !humanAttribution && !cluster.root_cause_category) {
      return stage("pending_ai_attribution", "pending", mainStatus, {
        sub_stage: "ai",
      });
    }
    if (!humanAttribution) {
      return stage("pending_human_confirmation", track, mainStatus, {
        sub_stage: "human_confirmation",
        links: linksWithTickets,
      });
    }
  }

  if (
    (status === "open" || status === "attributed") &&
    !humanAttribution
  ) {
    if (aiAttribution || cluster.root_cause_category) {
      return stage("pending_human_confirmation", track, mainStatus, {
        sub_stage: "human_confirmation",
        links: linksWithTickets,
      });
    }
    return stage("pending_ai_attribution", "pending", mainStatus, {
      sub_stage: "ai",
    });
  }

  if (status === "attributed" && !input.release && tickets.length === 0) {
    return stage("pending_disposition", track, mainStatus, {
      sub_stage: "disposition",
      links: baseLinks,
    });
  }

  if (status === "verified") {
    if (experimentId) {
      const experimentStatus = input.experiment?.status ?? null;
      if (experimentStatus === "concluded") {
        return stage("online_verified", "verification", mainStatus, {
          sub_stage: "online_experiment_verified",
          links: linksWithTickets,
        });
      }
      if (
        experimentStatus === "running" ||
        experimentStatus === "paused" ||
        experimentStatus === null
      ) {
        return stage("online_experiment_running", "verification", mainStatus, {
          sub_stage: "online_experiment",
          links: linksWithTickets,
        });
      }
    }
    return stage("offline_verified", "verification", mainStatus, {
      sub_stage: "offline_verified",
      links: linksWithTickets,
    });
  }

  // fixing (and attributed clusters that already have a disposition object).
  if (track === "rules" || Boolean(releaseVersion)) {
    const aiRequester = ["ai", "autopilot", "system", "agent"].includes(
      (input.release?.approval_requested_by ?? "").toLowerCase(),
    );
    const handoffEvent = history.some((event) =>
      HANDOFF_TYPES.has(String(payloadOf(event).type ?? payloadOf(event).event ?? "")),
    );
    const manualEvent = history.some(
      (event) =>
        MANUAL_RULE_TYPES.has(String(payloadOf(event).type ?? "")) ||
        (event.actor_type === "user" &&
          String(payloadOf(event).type ?? "").includes("rule")),
    );
    const aiDraft = aiRequester || (handoffEvent && !manualEvent);
    const releaseStatus = input.release?.status ?? null;

    if (gateInfo && (gateInfo.status === "queued" || gateInfo.status === "running")) {
      return stage("rule_gate_running", "rules", mainStatus, {
        sub_stage: "gate_running",
        links: linksWithTickets,
      });
    }
    if (
      (gateInfo && (gateInfo.verdict === "fail" || gateInfo.status === "failed")) ||
      releaseStatus === "rejected" ||
      releaseStatus === "rolled_back"
    ) {
      return stage("rule_gate_blocked", "rules", mainStatus, {
        sub_stage: "gate_blocked",
        links: linksWithTickets,
      });
    }
    if (releaseStatus) {
      if (releaseStatus === "pending_approval") {
        return stage("rule_pending_approval", "rules", mainStatus, {
          sub_stage: "pending_approval",
          links: linksWithTickets,
        });
      }
      if (releaseStatus === "published_experiment") {
        if (experimentId) {
          const experimentStatus = input.experiment?.status ?? null;
          if (experimentStatus === "running" || experimentStatus === "paused") {
            return stage("online_experiment_running", "verification", mainStatus, {
              sub_stage: "online_experiment",
              links: linksWithTickets,
            });
          }
          if (experimentStatus === "concluded") {
            return stage("online_verified", "verification", mainStatus, {
              sub_stage: "online_experiment_verified",
              links: linksWithTickets,
            });
          }
        }
        return stage("offline_eval_pending", "verification", mainStatus, {
          sub_stage: "offline_eval",
          links: linksWithTickets,
        });
      }
      if (releaseStatus === "active") {
        if (experimentId) {
          const experimentStatus = input.experiment?.status ?? null;
          if (experimentStatus === "running" || experimentStatus === "paused") {
            return stage("online_experiment_running", "verification", mainStatus, {
              sub_stage: "online_experiment",
              links: linksWithTickets,
            });
          }
          if (experimentStatus === "concluded") {
            return stage("online_verified", "verification", mainStatus, {
              sub_stage: "online_experiment_verified",
              links: linksWithTickets,
            });
          }
        }
        return stage("offline_verified", "verification", mainStatus, {
          sub_stage: "offline_verified",
          links: linksWithTickets,
        });
      }
      if (releaseStatus === "draft") {
        return stage(aiDraft ? "rule_ai_draft" : "rule_human_tuning", "rules", mainStatus, {
          sub_stage: aiDraft ? "ai_draft" : "human_tuning",
          links: linksWithTickets,
        });
      }
      return stage(aiDraft ? "rule_ai_draft" : "rule_human_tuning", "rules", mainStatus, {
        sub_stage: aiDraft ? "ai_draft" : "human_tuning",
        links: linksWithTickets,
      });
    }
    if (handoffEvent) {
      return stage("rule_ai_draft", "rules", mainStatus, {
        sub_stage: "ai_draft",
        links: linksWithTickets,
      });
    }
    return stage("rule_human_tuning", "rules", mainStatus, {
      sub_stage: "human_tuning",
      links: linksWithTickets,
    });
  }

  if (track === "model" || track === "data_engineering") {
    const sortedTickets = [...tickets].sort((left, right) =>
      String(right.updated_at ?? "").localeCompare(String(left.updated_at ?? "")),
    );
    const active =
      sortedTickets.find((ticket) => !["resolved", "closed"].includes(ticket.status)) ??
      sortedTickets[0];
    const modelTrack = track === "model";
    if (!active) {
      return stage(
        modelTrack ? "model_pending_ticket" : "data_pending_ticket",
        track,
        mainStatus,
        { sub_stage: "no_ticket", links: baseLinks },
      );
    }
    if (active.status === "in_progress") {
      return stage(
        modelTrack ? "model_ticket_in_progress" : "data_ticket_in_progress",
        track,
        mainStatus,
        {
          sub_stage: "in_progress",
          ticket_status: active.status,
          links: linksWithTickets,
        },
      );
    }
    if (active.status === "open") {
      return stage(
        modelTrack ? "model_ticket_pending" : "data_ticket_pending",
        track,
        mainStatus,
        {
          sub_stage: "pending",
          ticket_status: active.status,
          links: linksWithTickets,
        },
      );
    }
    return stage("offline_eval_pending", "verification", mainStatus, {
      sub_stage: "offline_eval",
      ticket_status: active.status,
      links: linksWithTickets,
    });
  }

  if (status === "fixing") {
    return stage("pending_disposition", "pending", mainStatus, {
      sub_stage: "disposition",
      links: baseLinks,
    });
  }

  return stage("pending_human_confirmation", track, mainStatus, {
    sub_stage: "human_confirmation",
    links: linksWithTickets,
  });
}

function latestHistoryString(history: StageHistoryEvent[], field: string): string | null {
  for (const event of history) {
    const value = str(payloadOf(event)[field]);
    if (value) return value;
  }
  return null;
}

export function fallbackClusterStage(cluster: CaseClusterRow): ClusterStageInfo {
  return resolveClusterStage({
    cluster,
    attributions: [],
    tickets: [],
    history: [],
    release: null,
    gate: null,
    experiment: null,
    round: null,
  });
}
