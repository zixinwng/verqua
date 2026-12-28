import type { Context, Hono } from "hono";
import {
  requireAuth,
  resolveProjectRole,
  resolveTenantProject,
  type ChangeRequestService,
  type PlatformDatabase,
  type PlatformEnv,
  type ProjectRole,
} from "@verqua/platform";
import { listPipelineReleases, type RulesService } from "@verqua/rules";

export type InboxCategory = "guardrail" | "release" | "change_request" | "autopilot";
export type InboxPriority = "P0" | "P1" | "P2";
export type InboxState = "pending" | "handled";

export interface InboxItem {
  id: string;
  category: InboxCategory;
  sub_type: string;
  priority: InboxPriority;
  title: string;
  summary: string;
  project_id: string | null;
  project_name: string | null;
  submitted_by: string | null;
  created_at: string;
  status: string;
  can_act: boolean;
  cannot_act_reason?: string;
  target_route: string;
  meta: Record<string, unknown>;
}

export interface InboxCounts {
  guardrail: number;
  release: number;
  change_request: number;
  autopilot: number;
}

export interface InboxSummaryResponse {
  total_pending: number;
  urgent_count: number;
  counts: InboxCounts;
  degraded_categories: string[];
  updated_at: string;
}

export interface InboxItemsResponse {
  items: InboxItem[];
  total: number;
  counts: InboxCounts;
  degraded_categories: string[];
}

export interface ApprovalInboxRoutesDeps {
  db: PlatformDatabase;
  sessionSecret: string;
  rulesService: RulesService;
  changeRequests: ChangeRequestService;
  now?: () => Date;
}

interface ProjectMeta {
  id: string;
  name: string;
  slug: string;
  approvalPolicyMode: "dual_review" | "self_review" | "gate_auto_admit";
  searchAiAnswerEnabled: boolean;
}

const PRIORITY_RANK: Record<InboxPriority, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
};

const VALID_CATEGORIES = new Set<string>([
  "all",
  "guardrail",
  "release",
  "change_request",
  "autopilot",
]);

function emptyCounts(): InboxCounts {
  return {
    guardrail: 0,
    release: 0,
    change_request: 0,
    autopilot: 0,
  };
}

function parseApprovalPolicyMode(
  raw: string | null | undefined,
): "dual_review" | "self_review" | "gate_auto_admit" {
  if (!raw) return "dual_review";
  try {
    const parsed = JSON.parse(raw) as { mode?: unknown };
    if (parsed?.mode === "self_review") return "self_review";
    if (parsed?.mode === "gate_auto_admit") return "gate_auto_admit";
    return "dual_review";
  } catch {
    return "dual_review";
  }
}

function isReviewerRole(
  isTenantAdmin: boolean,
  role: ProjectRole | null,
): boolean {
  return (
    isTenantAdmin ||
    role === "project_admin" ||
    role === "editor"
  );
}

function safeJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

function inClause(values: readonly string[]): string {
  return values.map(() => "?").join(", ");
}

function sortInboxItems(items: InboxItem[]): InboxItem[] {
  return [...items].sort((a, b) => {
    const prioDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    if (prioDiff !== 0) return prioDiff;
    return b.created_at.localeCompare(a.created_at);
  });
}

function releaseCanAct(input: {
  isHumanUser: boolean;
  policyMode: "dual_review" | "self_review" | "gate_auto_admit";
  submittedBy: string | null;
  actorUserId: string | null;
  status: string;
}): { can_act: boolean; cannot_act_reason?: string } {
  if (input.status !== "pending_approval") {
    return { can_act: false };
  }
  if (!input.isHumanUser) {
    return { can_act: false, cannot_act_reason: "human_approval_required" };
  }
  if (
    input.policyMode === "dual_review" &&
    input.submittedBy &&
    input.actorUserId &&
    input.submittedBy === input.actorUserId
  ) {
    return { can_act: false, cannot_act_reason: "dual_review_self_submitted" };
  }
  return { can_act: true };
}

export async function buildApprovalInbox(
  deps: ApprovalInboxRoutesDeps,
  input: {
    tenantId: string;
    enabledModulesRaw?: string | null;
    projectId?: string | null;
    scope: "project" | "all";
    category: "all" | InboxCategory;
    state: InboxState;
    limit: number;
    offset: number;
    actorType: string;
    actorRole: string | null;
    actorUserId: string | null;
  },
): Promise<{
  summary: InboxSummaryResponse;
  itemsResponse: InboxItemsResponse;
}> {
  const now = deps.now ? deps.now() : new Date();
  const nowIso = now.toISOString();
  const sevenDaysAgoIso = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();

  const isHumanUser = input.actorType === "user";
  const isTenantAdmin =
    isHumanUser && (input.actorRole === "owner" || input.actorRole === "admin");

  const modules = {
    rules: true,
    experiments: true,
  };

  // Load tenant projects with policy metadata
  const allProjectRows = await deps.db.all<{
    id: string;
    name: string;
    slug: string;
    approval_policy_json: string | null;
    ai_capabilities_json: string | null;
  }>(
    "SELECT id, name, slug, approval_policy_json, ai_capabilities_json FROM projects WHERE tenant_id = ? ORDER BY is_default DESC, created_at ASC",
    [input.tenantId],
  );
  const projectMap = new Map<string, ProjectMeta>();
  for (const row of allProjectRows) {
    const aiCaps = safeJsonObject(row.ai_capabilities_json);
    const searchAiAnswerEnabled =
      (typeof aiCaps.enabled === "boolean" ? aiCaps.enabled : true) &&
      aiCaps.search_ai_answer === true;
    projectMap.set(row.id, {
      id: row.id,
      name: row.name,
      slug: row.slug,
      approvalPolicyMode: parseApprovalPolicyMode(row.approval_policy_json),
      searchAiAnswerEnabled,
    });
  }

  const targetProjectIds =
    input.scope === "all"
      ? allProjectRows.map((row) => row.id)
      : input.projectId
        ? [input.projectId]
        : allProjectRows.length > 0
          ? [allProjectRows[0]!.id]
          : [];

  // Per-project role resolution (non-approvers get silent zero without 403)
  const reviewerProjectIds: string[] = [];
  const changeRequestProjectIds: string[] = [];
  if (isHumanUser) {
    for (const pid of targetProjectIds) {
      const role = isTenantAdmin
        ? "project_admin"
        : await resolveProjectRole(
            deps.db,
            input.tenantId,
            pid,
            input.actorUserId ?? "",
            input.actorRole,
          );
      if (isReviewerRole(isTenantAdmin, role)) {
        reviewerProjectIds.push(pid);
      }
      if (isTenantAdmin || role === "project_admin") {
        changeRequestProjectIds.push(pid);
      }
    }
  }

  const counts = emptyCounts();
  const pendingItems: InboxItem[] = [];
  const handledItems: InboxItem[] = [];
  const degraded: string[] = [];
  const includeHandled = input.state === "handled";

  // 1. P0 Guardrail alerts (experiments module)
  if (modules.experiments && reviewerProjectIds.length > 0) {
    try {
      const alertRows = await deps.db.all<{
        id: string;
        project_id: string;
        experiment_id: string;
        experiment_name: string | null;
        alert_type: string;
        severity: string;
        variant_key: string | null;
        message: string;
        details: string | null;
        suggested_conclusion: string | null;
        status: string;
        created_at: string;
        updated_at: string;
      }>(
        `SELECT a.id, a.project_id, a.experiment_id, e.name AS experiment_name,
                a.alert_type, a.severity, a.variant_key, a.message, a.details,
                a.suggested_conclusion, a.status, a.created_at, a.updated_at
         FROM exp_alerts a
         LEFT JOIN exp_experiments e
           ON e.id = a.experiment_id AND e.tenant_id = a.tenant_id
         WHERE a.tenant_id = ?
           AND a.project_id IN (${inClause(reviewerProjectIds)})
           AND (
             a.status = 'open'
             ${includeHandled ? "OR (a.status IN ('acknowledged', 'resolved') AND a.updated_at >= ?)" : ""}
           )
         ORDER BY a.created_at DESC
         LIMIT 200`,
        includeHandled
          ? [input.tenantId, ...reviewerProjectIds, sevenDaysAgoIso]
          : [input.tenantId, ...reviewerProjectIds],
      );
      for (const row of alertRows) {
        const proj = projectMap.get(row.project_id);
        const item: InboxItem = {
          id: `guardrail:${row.id}`,
          category: "guardrail",
          sub_type: "guardrail_alert",
          priority: "P0",
          title: row.experiment_name
            ? `${row.experiment_name} · ${row.alert_type}`
            : row.alert_type,
          summary: row.message,
          project_id: row.project_id,
          project_name: proj?.name ?? null,
          submitted_by: "system",
          created_at: row.created_at,
          status: row.status,
          can_act: isHumanUser && row.status === "open",
          target_route: `/experiments/${encodeURIComponent(row.experiment_id)}`,
          meta: {
            alert_id: row.id,
            experiment_id: row.experiment_id,
            experiment_name: row.experiment_name ?? row.experiment_id,
            alert_type: row.alert_type,
            severity: row.severity,
            variant_key: row.variant_key,
            suggested_conclusion: row.suggested_conclusion,
            details: safeJsonObject(row.details),
            updated_at: row.updated_at,
          },
        };
        if (row.status === "open") {
          counts.guardrail += 1;
          pendingItems.push(item);
        } else {
          handledItems.push(item);
        }
      }
    } catch {
      degraded.push("guardrail");
    }
  }

  // 2. P1 Releases: ruleset releases (Main/Overlay/absorb/rollback) + pipeline versions (rules module)
  if (modules.rules && reviewerProjectIds.length > 0) {
    try {
      const reviewerProjectSet = new Set(reviewerProjectIds);
      const releases = await deps.rulesService.listReleases(
        input.tenantId,
        reviewerProjectIds.length === 1 ? { project_id: reviewerProjectIds[0]! } : {},
      );
      for (const rel of releases) {
        if (!reviewerProjectSet.has(rel.project_id)) continue;
        const proj = projectMap.get(rel.project_id);
        const policyMode = proj?.approvalPolicyMode ?? "dual_review";
        const submittedBy = rel.approval_requested_by ?? rel.published_by ?? null;
        const isPending = rel.status === "pending_approval";
        const decidedAt = rel.published_at ?? rel.rolled_back_at ?? rel.created_at;
        const isRecentHandled =
          !isPending &&
          rel.approved_by !== null &&
          decidedAt >= sevenDaysAgoIso &&
          ["published_experiment", "active", "rolled_back", "superseded"].includes(rel.status);
        if (!isPending && !(includeHandled && isRecentHandled)) continue;

        const eligibility = releaseCanAct({
          isHumanUser,
          policyMode,
          submittedBy,
          actorUserId: input.actorUserId,
          status: rel.status,
        });
        const item: InboxItem = {
          id: `release:${rel.ruleset_version}`,
          category: "release",
          sub_type: "ruleset_release",
          priority: "P1",
          title: rel.ruleset_version,
          summary: `${rel.ruleset_slug} (${rel.status})`,
          project_id: rel.project_id,
          project_name: proj?.name ?? null,
          submitted_by: submittedBy,
          created_at: rel.created_at,
          status: rel.status,
          can_act: eligibility.can_act,
          ...(eligibility.cannot_act_reason
            ? { cannot_act_reason: eligibility.cannot_act_reason }
            : {}),
          target_route: `/rules/releases?tab=rulesets&ruleset_version=${encodeURIComponent(rel.ruleset_version)}`,
          meta: {
            ruleset_id: rel.ruleset_id,
            ruleset_slug: rel.ruleset_slug,
            ruleset_version: rel.ruleset_version,
            target: rel.target,
            gate_run_id: rel.gate_run_id ?? null,
            gate_verdict: rel.gate_verdict ?? null,
            merge_batch_id: rel.merge_batch_id ?? null,
            has_merge_plan: Boolean(rel.merge_plan),
            approval_policy_mode: policyMode,
            approved_by: rel.approved_by ?? null,
            conflict_count: (() => {
              const summary = rel.conflict_summary as
                | { blocking?: unknown[]; conflicts?: unknown[] }
                | undefined;
              const blocking = Array.isArray(summary?.blocking) ? summary.blocking.length : 0;
              const conflicts = Array.isArray(summary?.conflicts) ? summary.conflicts.length : 0;
              return blocking + conflicts;
            })(),
          },
        };
        if (isPending) {
          counts.release += 1;
          pendingItems.push(item);
        } else {
          handledItems.push(item);
        }
      }

      const pipelineReleases = await listPipelineReleases(
        deps.rulesService.runtime,
        input.tenantId,
        reviewerProjectIds.length === 1 ? { project_id: reviewerProjectIds[0]! } : {},
      );
      for (const pv of pipelineReleases) {
        if (!reviewerProjectSet.has(pv.project_id)) continue;
        const proj = projectMap.get(pv.project_id);
        const policyMode = proj?.approvalPolicyMode ?? "dual_review";
        const submittedBy = pv.approval_requested_by ?? pv.created_by ?? null;
        const isPending = pv.status === "pending_approval";
        const decidedAt = pv.decided_at ?? pv.published_at ?? pv.created_at;
        const isRecentHandled =
          !isPending && Boolean(pv.decided_at) && decidedAt >= sevenDaysAgoIso;
        if (!isPending && !(includeHandled && isRecentHandled)) continue;

        const eligibility = releaseCanAct({
          isHumanUser,
          policyMode,
          submittedBy,
          actorUserId: input.actorUserId,
          status: pv.status,
        });
        const item: InboxItem = {
          id: `pipeline_release:${pv.pipeline_version}`,
          category: "release",
          sub_type: "pipeline_release",
          priority: "P1",
          title: pv.pipeline_version,
          summary: `${pv.profile_name || pv.slug} (${pv.status})`,
          project_id: pv.project_id,
          project_name: proj?.name ?? null,
          submitted_by: submittedBy,
          created_at: pv.requested_at ?? pv.created_at,
          status: pv.status,
          can_act: eligibility.can_act,
          ...(eligibility.cannot_act_reason
            ? { cannot_act_reason: eligibility.cannot_act_reason }
            : {}),
          target_route: `/rules/releases?tab=pipelines&version=${encodeURIComponent(pv.pipeline_version)}`,
          meta: {
            profile_id: pv.profile_id,
            profile_name: pv.profile_name,
            slug: pv.slug,
            pipeline_version: pv.pipeline_version,
            approval_policy_mode: policyMode,
            approved_by: pv.approved_by ?? null,
          },
        };
        if (isPending) {
          counts.release += 1;
          pendingItems.push(item);
        } else {
          handledItems.push(item);
        }
      }

      // 2c. Pending AI Answer Prompt versions (strictly opt-in projects only)
      const aiAnswerProjectIds = reviewerProjectIds.filter(
        (pid) => projectMap.get(pid)?.searchAiAnswerEnabled === true,
      );
      if (aiAnswerProjectIds.length > 0) {
        const aaRows = await deps.db.all<{
          id: string;
          project_id: string;
          profile_id: string;
          version: string;
          status: string;
          submitted_by: string | null;
          submitted_at: string | null;
          approved_by: string | null;
          approved_at: string | null;
          rejected_at: string | null;
          created_by: string | null;
          created_at: string;
        }>(
          `SELECT id, project_id, profile_id, version, status, submitted_by, submitted_at,
                  approved_by, approved_at, rejected_at, created_by, created_at
           FROM ai_answer_versions
           WHERE tenant_id = ?
             AND project_id IN (${inClause(aiAnswerProjectIds)})
             AND (
               status = 'pending_approval'
               ${includeHandled ? "OR (status IN ('approved', 'rejected', 'active') AND COALESCE(approved_at, rejected_at, created_at) >= ?)" : ""}
             )
           ORDER BY created_at DESC
           LIMIT 100`,
          includeHandled
            ? [input.tenantId, ...aiAnswerProjectIds, sevenDaysAgoIso]
            : [input.tenantId, ...aiAnswerProjectIds],
        );
        for (const aa of aaRows) {
          const proj = projectMap.get(aa.project_id);
          const policyMode = proj?.approvalPolicyMode ?? "dual_review";
          const submittedBy = aa.submitted_by ?? aa.created_by ?? null;
          const isPending = aa.status === "pending_approval";
          const eligibility = releaseCanAct({
            isHumanUser,
            policyMode,
            submittedBy,
            actorUserId: input.actorUserId,
            status: aa.status,
          });
          const item: InboxItem = {
            id: `ai_answer_version:${aa.id}`,
            category: "release",
            sub_type: "ai_answer_version",
            priority: "P1",
            title: aa.version,
            summary: `AI Answer Prompt (${aa.status})`,
            project_id: aa.project_id,
            project_name: proj?.name ?? null,
            submitted_by: submittedBy,
            created_at: aa.submitted_at ?? aa.created_at,
            status: aa.status,
            can_act: eligibility.can_act,
            ...(eligibility.cannot_act_reason
              ? { cannot_act_reason: eligibility.cannot_act_reason }
              : {}),
            target_route: `/rules/ai-answers?tab=versions&version=${encodeURIComponent(aa.id)}`,
            meta: {
              profile_id: aa.profile_id,
              version_id: aa.id,
              version: aa.version,
              approval_policy_mode: policyMode,
            },
          };
          if (isPending) {
            counts.release += 1;
            pendingItems.push(item);
          } else {
            handledItems.push(item);
          }
        }
      }
    } catch {
      degraded.push("release");
    }
  }

  // 3. P1 Production change requests (tenant owner/admin or matching project_admin only)
  if (isHumanUser && (isTenantAdmin || changeRequestProjectIds.length > 0)) {
    try {
      const crProjectSet = new Set(changeRequestProjectIds);
      const list = await deps.changeRequests.list(input.tenantId, {
        ...(input.scope === "project" && changeRequestProjectIds.length === 1
          ? { projectId: changeRequestProjectIds[0]! }
          : {}),
        limit: 200,
      });
      for (const row of list) {
        if (row.project_id === null) {
          if (!isTenantAdmin) continue;
        } else if (!crProjectSet.has(row.project_id)) {
          continue;
        }
        const isPending = row.status === "pending";
        const handledAt = row.applied_at ?? row.decided_at ?? row.updated_at;
        const isRecentHandled = !isPending && handledAt >= sevenDaysAgoIso;
        if (!isPending && !(includeHandled && isRecentHandled)) continue;

        const proj = row.project_id ? projectMap.get(row.project_id) : undefined;
        const item: InboxItem = {
          id: `cr:${row.id}`,
          category: "change_request",
          sub_type: row.kind,
          priority: "P1",
          title: row.title,
          summary: row.summary ?? "",
          project_id: row.project_id,
          project_name: proj?.name ?? null,
          submitted_by: row.proposer_id ?? row.proposer_type,
          created_at: row.created_at,
          status: row.status,
          can_act: isHumanUser && (row.status === "pending" || row.status === "approved"),
          target_route: `/inbox?category=change_request&item_id=${encodeURIComponent(`cr:${row.id}`)}`,
          meta: {
            change_request_id: row.id,
            kind: row.kind,
            risk_level: row.risk_level,
            proposer_type: row.proposer_type,
            expires_at: row.expires_at,
            decided_by: row.decided_by,
            applied_at: row.applied_at,
            apply_error: row.apply_error,
          },
        };
        if (isPending) {
          counts.change_request += 1;
          pendingItems.push(item);
        } else {
          handledItems.push(item);
        }
      }
    } catch {
      degraded.push("change_request");
    }
  }

  // 4. P2 AI Autopilot decisions & pending AI suggestions (rules module)
  if (modules.rules && reviewerProjectIds.length > 0) {
    try {
      const runRows = await deps.db.all<{
        id: string;
        project_id: string;
        kind: string;
        ruleset_id: string | null;
        suggestion_id: string | null;
        source_cluster_id: string | null;
        source_query: string | null;
        status: string;
        ruleset_version: string | null;
        gate_run_id: string | null;
        source_ref_json: string | null;
        created_by: string;
        created_at: string;
        updated_at: string;
      }>(
        `SELECT id, project_id, kind, ruleset_id, suggestion_id, source_cluster_id,
                source_query, status, ruleset_version, gate_run_id, source_ref_json,
                created_by, created_at, updated_at
         FROM rule_autopilot_runs
         WHERE tenant_id = ?
           AND project_id IN (${inClause(reviewerProjectIds)})
           AND (
             (kind = 'run' AND status IN ('awaiting_adoption', 'gate_passed', 'model_track_recommended'))
             OR (kind = 'suggestion' AND status NOT IN ('accepted', 'dismissed', 'failed'))
             ${
               includeHandled
                 ? "OR (kind = 'run' AND status IN ('completed', 'dismissed', 'model_brief_created', 'experiment_created') AND updated_at >= ?)"
                 : ""
             }
           )
         ORDER BY created_at DESC
         LIMIT 200`,
        includeHandled
          ? [input.tenantId, ...reviewerProjectIds, sevenDaysAgoIso]
          : [input.tenantId, ...reviewerProjectIds],
      );

      for (const row of runRows) {
        const proj = projectMap.get(row.project_id);
        const sourceRef = safeJsonObject(row.source_ref_json);
        const clusterContext =
          sourceRef.cluster_context && typeof sourceRef.cluster_context === "object"
            ? (sourceRef.cluster_context as Record<string, unknown>)
            : null;
        const clusterTitle =
          typeof clusterContext?.title === "string" ? clusterContext.title : null;
        const clusterId =
          row.source_cluster_id ??
          (typeof clusterContext?.cluster_id === "string"
            ? clusterContext.cluster_id
            : typeof sourceRef.cluster_id === "string"
              ? sourceRef.cluster_id
              : null);
        const isSuggestion = row.kind === "suggestion";
        if (isSuggestion && sourceRef.enqueue_autopilot === false) {
          continue;
        }
        const isPending = isSuggestion
          ? !["accepted", "dismissed", "failed"].includes(row.status)
          : ["awaiting_adoption", "gate_passed", "model_track_recommended"].includes(row.status);
        const item: InboxItem = {
          id: isSuggestion ? `autopilot_suggestion:${row.id}` : `autopilot:${row.id}`,
          category: "autopilot",
          sub_type: isSuggestion ? "ai_suggestion" : "autopilot_run",
          priority: "P2",
          title: clusterTitle ?? row.source_query ?? row.id,
          summary: isSuggestion
            ? `ai_suggestion (${row.status})`
            : `autopilot (${row.status})`,
          project_id: row.project_id,
          project_name: proj?.name ?? null,
          submitted_by: row.created_by || "ai",
          created_at: row.created_at,
          status: row.status,
          can_act: isHumanUser && isPending,
          target_route: clusterId
            ? `/overview/autopilot?cluster_id=${encodeURIComponent(clusterId)}`
            : "/overview/autopilot",
          meta: {
            kind: row.kind,
            run_id: isSuggestion ? null : row.id,
            suggestion_id: isSuggestion ? row.id : row.suggestion_id,
            ruleset_id: row.ruleset_id,
            ruleset_version: row.ruleset_version,
            gate_run_id: row.gate_run_id,
            source_cluster_id: clusterId,
            cluster_title: clusterTitle,
            source_query: row.source_query,
            autopilot_status: row.status,
          },
        };
        if (isPending) {
          counts.autopilot += 1;
          pendingItems.push(item);
        } else {
          handledItems.push(item);
        }
      }
    } catch {
      degraded.push("autopilot");
    }
  }

  const totalPending =
    counts.guardrail + counts.release + counts.change_request + counts.autopilot;
  const sourceList = input.state === "handled" ? handledItems : pendingItems;
  const filtered =
    input.category === "all"
      ? sourceList
      : sourceList.filter((item) => item.category === input.category);
  const sorted = sortInboxItems(filtered);
  const paginated = sorted.slice(input.offset, input.offset + input.limit);

  return {
    summary: {
      total_pending: totalPending,
      urgent_count: counts.guardrail,
      counts,
      degraded_categories: degraded,
      updated_at: nowIso,
    },
    itemsResponse: {
      items: paginated,
      total: sorted.length,
      counts,
      degraded_categories: degraded,
    },
  };
}

export function registerApprovalInboxRoutes(
  app: Hono<PlatformEnv>,
  deps: ApprovalInboxRoutesDeps,
): void {
  const auth = requireAuth({
    db: deps.db,
    sessionSecret: deps.sessionSecret,
    ...(deps.now ? { now: deps.now } : {}),
  });

  const resolveRequestContext = async (c: Context<PlatformEnv>) => {
    const tenant = c.get("tenant");
    const actor = c.get("auth");
    const isTenantAdmin =
      actor.type === "user" && (actor.role === "owner" || actor.role === "admin");
    const scopeParam = c.req.query("scope");
    const scope: "project" | "all" =
      scopeParam === "all" && isTenantAdmin ? "all" : "project";
    const projectKey = c.req.query("project_id");
    let projectId: string | null = null;
    if (scope !== "all" && projectKey && projectKey.trim() !== "") {
      const project = await resolveTenantProject(deps.db, tenant.id, projectKey.trim());
      if (!project) {
        return { error: c.json({ error: "project_not_found" }, 404) };
      }
      projectId = project.id;
    }
    const actorUserId = actor.type === "user" ? actor.userId ?? actor.id : null;
    return {
      tenantId: tenant.id,
      enabledModulesRaw: tenant.enabled_modules,
      projectId,
      scope,
      actorType: actor.type,
      actorRole: actor.type === "user" ? (actor.role ?? null) : null,
      actorUserId,
    };
  };

  const summaryHandler = async (c: Context<PlatformEnv>) => {
    const ctx = await resolveRequestContext(c);
    if ("error" in ctx) return ctx.error;
    const { summary } = await buildApprovalInbox(deps, {
      ...ctx,
      category: "all",
      state: "pending",
      limit: 1,
      offset: 0,
    });
    return c.json(summary);
  };

  const itemsHandler = async (c: Context<PlatformEnv>) => {
    const ctx = await resolveRequestContext(c);
    if ("error" in ctx) return ctx.error;
    const rawCategory = c.req.query("category") ?? "all";
    const category = (VALID_CATEGORIES.has(rawCategory) ? rawCategory : "all") as
      | "all"
      | InboxCategory;
    const state: InboxState = c.req.query("state") === "handled" ? "handled" : "pending";
    const limitRaw = Number(c.req.query("limit") ?? 50);
    const offsetRaw = Number(c.req.query("offset") ?? 0);
    const limit = Number.isFinite(limitRaw)
      ? Math.max(1, Math.min(100, Math.floor(limitRaw)))
      : 50;
    const offset = Number.isFinite(offsetRaw) ? Math.max(0, Math.floor(offsetRaw)) : 0;
    const { itemsResponse } = await buildApprovalInbox(deps, {
      ...ctx,
      category,
      state,
      limit,
      offset,
    });
    return c.json(itemsResponse);
  };

  app.get("/v1/inbox/summary", auth, summaryHandler);
  app.get("/api/inbox/summary", auth, summaryHandler);
  app.get("/v1/inbox/items", auth, itemsHandler);
  app.get("/api/inbox/items", auth, itemsHandler);
}
