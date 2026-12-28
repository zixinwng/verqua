import { beforeEach, describe, expect, it } from "vitest";
import { DomainEventBus, type LlmClient, type PlatformDatabase } from "@verqua/platform";
import {
  AUTOPILOT_BRIEF_COMPLETED_EVENT,
  AUTOPILOT_TRIAGE_BRIEF_EVENT,
  CASES_CLUSTER_CLOSED_EVENT,
  CASES_ROUTING_TICKET_UPDATED_EVENT,
  RANKING_TRAINING_JOB_COMPLETED_EVENT,
} from "@verqua/shared";
import { RulesService, type AutopilotClusterContext } from "../src/index.js";
import { APPROVER_ID, OWNER_ID, PROJECT_ID, TENANT_ID, setupRulesDb } from "./helpers.js";

function fakeLlm(raw: unknown): LlmClient {
  return {
    provider: "openai_compatible",
    model: "fake-model",
    async generateStructured<T>() {
      return {
        data: raw as T,
        raw: JSON.stringify(raw),
        provider: "openai_compatible",
        model: "fake-model",
        latencyMs: 2,
      };
    },
  };
}

const clusters: AutopilotClusterContext[] = [
  {
    cluster_id: "clu_synonym",
    title: "降噪耳机同义词缺失",
    status: "attributed",
    root_cause_category: "synonym",
    root_cause_summary: "缺少双向同义词",
    affected_pv: 3200,
    case_count: 2,
    representative_queries: [
      { query: "降噪耳机" },
      { query: "主动降噪耳机" },
      { query: "头戴式耳机" },
      { query: "蓝牙耳机" },
      { query: "入耳式耳机" },
      { query: "第六个词" },
    ],
    query_set_id: "qset_cluster_synonym",
  },
  {
    cluster_id: "clu_ranking",
    title: "排序偏差",
    status: "attributed",
    root_cause_category: "ranking",
    root_cause_summary: "销量特征权重过高",
    affected_pv: 5150,
    case_count: 3,
    representative_queries: [{ query: "防晒衣" }, { query: "露营灯" }],
  },
  {
    cluster_id: "clu_engineering",
    title: "类目属性错挂",
    status: "attributed",
    root_cause_category: "data",
    root_cause_summary: "属性缺失",
    affected_pv: 900,
    case_count: 1,
    representative_queries: [{ query: "机械键盘" }],
  },
  {
    cluster_id: "clu_unattributed",
    title: "未归因簇",
    status: "open",
    root_cause_category: null,
    affected_pv: 100,
    case_count: 1,
    representative_queries: [{ query: "未知词" }],
  },
];

function ports(list: AutopilotClusterContext[] = clusters) {
  return {
    listActiveClusters: async () => list,
    getCluster: async (_tenantId: string, _projectId: string, clusterId: string) =>
      list.find((cluster) => cluster.cluster_id === clusterId) ?? null,
    validateExperiment: async () => true,
  };
}

describe("autopilot cockpit backend", () => {
  let db: PlatformDatabase;
  let bus: DomainEventBus;

  beforeEach(async () => {
    db = await setupRulesDb();
    bus = new DomainEventBus({ db });
  });

  function service(extra: Partial<ConstructorParameters<typeof RulesService>[0]> = {}) {
    return new RulesService({ db, eventBus: bus, autopilotPorts: ports(), ...extra });
  }

  it("persists per-project mode settings and rejects invalid modes", async () => {
    const rules = service();
    const defaults = await rules.getAutopilotSettings(TENANT_ID, PROJECT_ID);
    expect(defaults).toMatchObject({
      project_id: PROJECT_ID,
      mode: "suggest",
      last_patrol_at: null,
      llm_available: false,
    });
    const updated = await rules.updateAutopilotSettings(TENANT_ID, {
      project_id: PROJECT_ID,
      mode: "semi_auto",
      actor_id: OWNER_ID,
    });
    expect(updated.mode).toBe("semi_auto");
    await expect(
      rules.updateAutopilotSettings(TENANT_ID, { project_id: PROJECT_ID, mode: "yolo" }),
    ).rejects.toMatchObject({ code: "invalid_params" });
    expect((await rules.getAutopilotSettings(TENANT_ID, PROJECT_ID)).mode).toBe("semi_auto");
  });

  it("resolves the tenant LLM lazily for availability and rule suggestions", async () => {
    const resolvedTenants: string[] = [];
    const llm = fakeLlm({
      rules: [
        {
          type: "synonym",
          match: { mode: "contains", pattern: "降噪耳机" },
          priority: 90,
          payload: { direction: "two_way", terms: ["降噪耳机", "主动降噪耳机"] },
          confidence: 0.92,
          reason: "同义词",
        },
      ],
    });
    const rules = service({
      llmClientResolver: async (tenantId) => {
        resolvedTenants.push(tenantId);
        return llm;
      },
    });
    const settings = await rules.getAutopilotSettings(TENANT_ID, PROJECT_ID);
    expect(settings.llm_available).toBe(true);
    const suggestion = await rules.generateSuggestion(TENANT_ID, {
      project_id: PROJECT_ID,
      query: "降噪耳机",
    });
    expect(resolvedTenants).toContain(TENANT_ID);
    expect(suggestion.provider).toBe("openai_compatible");
    expect(suggestion.model).toBe("fake-model");
    expect(suggestion.rules.length).toBeGreaterThan(0);
  });

  it("patrols active clusters in suggest mode, dedupes, and records summary", async () => {
    const rules = service();
    const result = await rules.patrolAutopilot(TENANT_ID, {
      project_id: PROJECT_ID,
      actor_id: OWNER_ID,
    });
    expect(result.summary.scanned).toBe(4);
    expect(result.summary.created).toBe(3);
    expect(result.summary.skipped_needs_attribution).toBe(1);
    expect(result.summary.by_track).toEqual({ rules: 1, model: 1, engineering: 1 });
    const rulesRun = result.runs.find((run) => run.source.cluster_id === "clu_synonym")!;
    expect(rulesRun.status).toBe("awaiting_adoption");
    expect(rulesRun.preview_snapshot).toMatchObject({ schema_version: 2 });
    const queries = (rulesRun.preview_snapshot as { queries: unknown[] }).queries;
    expect(queries).toHaveLength(5);
    expect((rulesRun.decision_context as any).experiment.query_set_id).toBe("qset_cluster_synonym");
    const rankingRun = result.runs.find((run) => run.source.cluster_id === "clu_ranking")!;
    expect(rankingRun.status).toBe("model_track_recommended");
    expect(rankingRun.triage).toMatchObject({ track: "model", temporary: false });
    const engRun = result.runs.find((run) => run.source.cluster_id === "clu_engineering")!;
    expect(engRun.status).toBe("model_track_recommended");
    expect(engRun.triage).toMatchObject({ track: "engineering" });

    const settings = await rules.getAutopilotSettings(TENANT_ID, PROJECT_ID);
    expect(settings.last_patrol_at).toBeTruthy();
    expect(settings.last_patrol_summary).toMatchObject({ created: 3, skipped_needs_attribution: 1 });

    const second = await rules.patrolAutopilot(TENANT_ID, { project_id: PROJECT_ID });
    expect(second.summary.created).toBe(0);
    expect(second.summary.skipped_existing).toBe(3);
  });

  it("semi-auto patrol adopts and requests gate, then gate pass awaits post-gate decision", async () => {
    const rules = service();
    await rules.updateAutopilotSettings(TENANT_ID, { project_id: PROJECT_ID, mode: "semi_auto" });
    const result = await rules.patrolAutopilot(TENANT_ID, {
      project_id: PROJECT_ID,
      actor_id: OWNER_ID,
      cluster_ids: ["clu_synonym"],
    });
    const run = result.runs[0]!;
    expect(run.status).toBe("waiting_gate");
    expect(run.ruleset_version).toBe("rp-main-search-main-v1");
    const release = await rules.getRelease(TENANT_ID, run.ruleset_version!);
    expect(release.status).toBe("pending_gate");

    await bus.publish({
      type: "eval.gate.completed",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "eval",
      payload: {
        gate_run_id: "gate_pass_1",
        verdict: "pass",
        ruleset_version: run.ruleset_version,
        mode: "fast_llm",
      },
    });
    const afterGate = await rules.getAutopilotRun(TENANT_ID, run.run_id);
    expect(afterGate.status).toBe("gate_passed");
    expect(afterGate.gate_run_id).toBe("gate_pass_1");
    const pending = await rules.getRelease(TENANT_ID, run.ruleset_version!);
    expect(pending.status).toBe("pending_approval");

    const contextBefore = afterGate.decision_context as any;
    expect(contextBefore.experiment.eligible).toBe(false);
    expect(contextBefore.experiment.blocked_reason).toBe("approval_required");
    expect(contextBefore.experiment.link).toBeNull();
    expect(contextBefore.experiment.ruleset_version).toBe(run.ruleset_version);

    const submitted1 = await rules.submitAutopilotApproval(TENANT_ID, run.run_id, {
      actor_id: OWNER_ID,
    });
    const submitted2 = await rules.submitAutopilotApproval(TENANT_ID, run.run_id, {
      actor_id: OWNER_ID,
    });
    expect(submitted1.release?.status).toBe("pending_approval");
    expect(submitted1.approval?.status).toBe("pending");
    expect(submitted2.approval?.id).toBe(submitted1.approval?.id);

    const approved = await rules.approveRelease(TENANT_ID, run.ruleset_version!, APPROVER_ID);
    expect(approved.release.status).toBe("published_experiment");
    const afterApprove = await rules.getAutopilotRun(TENANT_ID, run.run_id);
    const context = afterApprove.decision_context as any;
    expect(context.experiment.eligible).toBe(true);
    expect(context.experiment.blocked_reason).toBeNull();
    expect(context.experiment.link).toContain("/experiments/new?");
    expect(context.experiment.link).toContain("ruleset_version=rp-main-search-main-v1");
    expect(context.experiment.link).toContain("cluster_id=clu_synonym");
    expect(context.experiment.link).toContain("query_set_id=qset_cluster_synonym");
    expect(context.experiment.link).toContain("pipeline_profile=default");
    expect(context.experiment.link).toContain("autopilot_run_id=");

    const linked = await rules.linkAutopilotExperiment(TENANT_ID, run.run_id, {
      experiment_id: "exp_1",
      project_id: PROJECT_ID,
      actor_id: OWNER_ID,
    });
    expect(linked.status).toBe("experiment_created");
    expect(linked.experiment_id).toBe("exp_1");
  });

  it("guarded auto never auto-approves a low-risk release", async () => {
    const llm = fakeLlm({
      rules: [
        {
          type: "synonym",
          match: { mode: "contains", pattern: "降噪耳机" },
          priority: 90,
          payload: { direction: "two_way", terms: ["降噪耳机", "主动降噪耳机"] },
          confidence: 0.92,
          reason: "同义词",
        },
      ],
    });
    const rules = service({ llmClient: llm });
    await rules.updateAutopilotSettings(TENANT_ID, {
      project_id: PROJECT_ID,
      mode: "guarded_auto",
    });
    const result = await rules.patrolAutopilot(TENANT_ID, {
      project_id: PROJECT_ID,
      cluster_ids: ["clu_synonym"],
    });
    const run = result.runs[0]!;
    expect(run.status).toBe("waiting_gate");
    await bus.publish({
      type: "eval.gate.completed",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "eval",
      payload: {
        gate_run_id: "gate_guarded",
        verdict: "pass",
        ruleset_version: run.ruleset_version,
        mode: "fast_llm",
      },
    });
    const after = await rules.getAutopilotRun(TENANT_ID, run.run_id);
    expect(after.status).toBe("gate_passed");
    expect(after.triage).toMatchObject({
      decision: "submit_approval",
      approval_submitted_by: "autopilot",
    });
    const release = await rules.getRelease(TENANT_ID, run.ruleset_version!);
    expect(release.status).toBe("pending_approval");
    expect(release.approved_by).toBeNull();
  });

  it("supports adopt/tune/dismiss with validation, preview refresh and idempotency", async () => {
    const rules = service();
    const started = await rules.startAutopilot(TENANT_ID, {
      project_id: PROJECT_ID,
      source_cluster_id: "clu_synonym",
      cluster_context: clusters[0] as unknown as Record<string, unknown>,
      mode: "suggest",
      request_gate: false,
      actor_id: OWNER_ID,
    });
    expect(started.status).toBe("awaiting_adoption");
    const snapshot = started.preview_snapshot as { queries: unknown[] };
    expect(snapshot.queries).toHaveLength(5);

    await expect(
      rules.tuneAutopilotRun(TENANT_ID, started.run_id, {
        rules: [{ index: 0, payload: { direction: "two_way", terms: [] } }],
      }),
    ).rejects.toMatchObject({ code: "invalid_params" });
    const tuned = await rules.tuneAutopilotRun(TENANT_ID, started.run_id, {
      rules: [
        {
          index: 0,
          priority: 200,
          payload: { direction: "two_way", terms: ["降噪耳机", "主动降噪耳机", "ANC"] },
        },
      ],
      actor_id: OWNER_ID,
    });
    expect(tuned.triage).toMatchObject({ decision: "tune" });
    expect(tuned.status).toBe("awaiting_adoption");

    await expect(
      rules.dismissAutopilotRun(TENANT_ID, started.run_id, { reason: "  " }),
    ).rejects.toMatchObject({ code: "invalid_params" });
    const dismissed = await rules.dismissAutopilotRun(TENANT_ID, started.run_id, {
      reason: "已有更优规则",
      actor_id: OWNER_ID,
    });
    expect(dismissed.status).toBe("dismissed");
    expect(dismissed.triage).toMatchObject({
      decision: "dismissed",
      decision_note: "已有更优规则",
    });
    expect((await rules.dismissAutopilotRun(TENANT_ID, started.run_id, { reason: "again" })).status).toBe(
      "dismissed",
    );
  });

  it("adopts a decision with auto gate and rejects invalid transitions", async () => {
    const rules = service();
    const started = await rules.startAutopilot(TENANT_ID, {
      project_id: PROJECT_ID,
      source_cluster_id: "clu_synonym",
      cluster_context: clusters[0] as unknown as Record<string, unknown>,
      mode: "suggest",
      actor_id: OWNER_ID,
    });
    expect(started.status).toBe("awaiting_adoption");
    await expect(
      rules.submitAutopilotApproval(TENANT_ID, started.run_id),
    ).rejects.toMatchObject({ code: "invalid_transition" });
    const adopted = await rules.adoptAutopilotRun(TENANT_ID, started.run_id, {
      actor_id: OWNER_ID,
      request_gate: true,
    });
    expect(adopted.status).toBe("waiting_gate");
    expect(adopted.ruleset_version).toBe("rp-main-search-main-v1");
    const again = await rules.adoptAutopilotRun(TENANT_ID, started.run_id, {
      actor_id: OWNER_ID,
    });
    expect(again.status).toBe("waiting_gate");
  });

  it("guards model/engineering root causes and syncs briefs through the event contract", async () => {
    const received: Array<{ type: string; projectId?: string; payload: any }> = [];
    bus.on(
      AUTOPILOT_TRIAGE_BRIEF_EVENT,
      (event) => {
        received.push({
          type: event.type,
          ...(event.projectId ? { projectId: event.projectId } : {}),
          payload: event.payload,
        });
      },
      "cases",
    );
    const rules = service();
    const started = await rules.startAutopilot(TENANT_ID, {
      project_id: PROJECT_ID,
      source_cluster_id: "clu_ranking",
      cluster_context: clusters[1] as unknown as Record<string, unknown>,
      mode: "suggest",
      actor_id: OWNER_ID,
    });
    expect(started.status).toBe("model_track_recommended");
    expect(started.triage).toMatchObject({
      track: "model",
      root_cause_category: "ranking",
    });
    const briefResult = await rules.triageAutopilotRun(TENANT_ID, started.run_id, {
      action: "generate_brief",
      actor_id: OWNER_ID,
    });
    expect(briefResult.status).toBe("model_brief_created");
    expect(briefResult.triage).toMatchObject({
      track: "model",
      decision: "brief_created",
      brief_sync: { status: "synced" },
    });
    expect(received).toHaveLength(1);
    expect(received[0]!.projectId).toBe(PROJECT_ID);
    expect(received[0]!.payload.brief).toMatchObject({
      run_id: started.run_id,
      cluster_id: "clu_ranking",
      track: "model",
      temporary_mitigation: true,
    });
  });

  it("keeps brief sync active regardless of legacy enabled_modules", async () => {
    const disabledDb = await setupRulesDb({ enabledModules: ["rules", "eval", "experiments"] });
    const disabledBus = new DomainEventBus({ db: disabledDb });
    const rules = new RulesService({ db: disabledDb, eventBus: disabledBus, autopilotPorts: ports() });
    const started = await rules.startAutopilot(TENANT_ID, {
      project_id: PROJECT_ID,
      source_cluster_id: "clu_engineering",
      cluster_context: clusters[2] as unknown as Record<string, unknown>,
      mode: "suggest",
      actor_id: OWNER_ID,
    });
    expect(started.status).toBe("model_track_recommended");
    const brief = await rules.triageAutopilotRun(TENANT_ID, started.run_id, {
      action: "generate_brief",
      actor_id: OWNER_ID,
    });
    expect(brief.status).toBe("model_brief_created");
    expect(brief.triage).toMatchObject({
      track: "engineering",
      brief_sync: { status: "synced" },
    });
  });

  it("generates temporary fallback rules only on model-track runs", async () => {
    const rules = service();
    const started = await rules.startAutopilot(TENANT_ID, {
      project_id: PROJECT_ID,
      source_cluster_id: "clu_ranking",
      cluster_context: clusters[1] as unknown as Record<string, unknown>,
      mode: "suggest",
      actor_id: OWNER_ID,
    });
    const temporary = await rules.triageAutopilotRun(TENANT_ID, started.run_id, {
      action: "temporary_rule",
      actor_id: OWNER_ID,
    });
    expect(temporary.status).toBe("awaiting_adoption");
    expect(temporary.triage).toMatchObject({
      track: "rules",
      original_track: "model",
      temporary: true,
      decision: "temporary_rule",
    });
    expect(temporary.suggestion).toMatchObject({ provider: "rule-fallback" });
    const warnings = (temporary.suggestion as { warnings: string[] }).warnings;
    expect(warnings.some((entry) => entry.includes("temporary_mitigation"))).toBe(true);
  });

  it("supports cancelling, patrol dedupe, safe resume, and manual completion on model_brief_created runs", async () => {
    const completedEvents: Array<{ type: string; projectId?: string; payload: any }> = [];
    bus.on(
      AUTOPILOT_BRIEF_COMPLETED_EVENT,
      (event) => {
        completedEvents.push({
          type: event.type,
          ...(event.projectId ? { projectId: event.projectId } : {}),
          payload: event.payload,
        });
      },
      "cases",
    );
    const rules = service();
    const started = await rules.startAutopilot(TENANT_ID, {
      project_id: PROJECT_ID,
      source_cluster_id: "clu_ranking",
      cluster_context: clusters[1] as unknown as Record<string, unknown>,
      mode: "suggest",
      actor_id: OWNER_ID,
    });
    const briefed = await rules.triageAutopilotRun(TENANT_ID, started.run_id, {
      action: "generate_brief",
      actor_id: OWNER_ID,
    });
    expect(briefed.status).toBe("model_brief_created");

    // Patrol must skip active model_brief_created run
    const repatrol = await rules.patrolAutopilot(TENANT_ID, {
      project_id: PROJECT_ID,
      cluster_ids: ["clu_ranking"],
      actor_id: OWNER_ID,
    });
    expect(repatrol.summary.created).toBe(0);
    expect(repatrol.summary.skipped_existing).toBe(1);

    // Resume must be a safe no-op
    const resumed = await rules.resumeAutopilot(TENANT_ID, briefed.run_id, OWNER_ID);
    expect(resumed.status).toBe("model_brief_created");

    // Manual complete transitions to completed and publishes event once
    const completed = await rules.completeAutopilotRun(TENANT_ID, briefed.run_id, {
      note: "已上线排序模型 v2",
      external_ref: "rmv_123",
      actor_id: OWNER_ID,
    });
    expect(completed.status).toBe("completed");
    expect(completed.triage).toMatchObject({
      completion_source: "manual",
      completion_ref: "rmv_123",
      completion_note: "已上线排序模型 v2",
      completed_by: OWNER_ID,
    });
    expect(completedEvents).toHaveLength(1);
    expect(completedEvents[0]?.projectId).toBe(PROJECT_ID);
    expect(completedEvents[0]?.payload).toMatchObject({
      run_id: briefed.run_id,
      cluster_id: "clu_ranking",
      completion_source: "manual",
      external_ref: "rmv_123",
    });

    // Idempotent repeat
    const repeat = await rules.completeAutopilotRun(TENANT_ID, briefed.run_id, {
      note: "duplicate",
    });
    expect(repeat.status).toBe("completed");
    expect(completedEvents).toHaveLength(1);

    // Reject invalid transition from awaiting_adoption
    const rulesRun = await rules.startAutopilot(TENANT_ID, {
      project_id: PROJECT_ID,
      source_cluster_id: "clu_synonym",
      cluster_context: clusters[0] as unknown as Record<string, unknown>,
      mode: "suggest",
      actor_id: OWNER_ID,
    });
    await expect(
      rules.completeAutopilotRun(TENANT_ID, rulesRun.run_id, { actor_id: OWNER_ID }),
    ).rejects.toMatchObject({ code: "invalid_transition" });

    // Cancel works on model_brief_created
    const engStarted = await rules.startAutopilot(TENANT_ID, {
      project_id: PROJECT_ID,
      source_cluster_id: "clu_engineering",
      cluster_context: clusters[2] as unknown as Record<string, unknown>,
      mode: "suggest",
      actor_id: OWNER_ID,
    });
    const engBrief = await rules.triageAutopilotRun(TENANT_ID, engStarted.run_id, {
      action: "generate_brief",
      actor_id: OWNER_ID,
    });
    const cancelled = await rules.cancelAutopilotRun(TENANT_ID, engBrief.run_id);
    expect(cancelled.status).toBe("cancelled");
  });

  it("auto-completes model_brief_created runs on cluster close, ticket resolved, experiment rollout, and ranking job complete", async () => {
    const rules = service();

    // 1. Cluster closed
    const r1 = await rules.triageAutopilotRun(
      TENANT_ID,
      (
        await rules.startAutopilot(TENANT_ID, {
          project_id: PROJECT_ID,
          source_cluster_id: "clu_ranking",
          cluster_context: clusters[1] as unknown as Record<string, unknown>,
          mode: "suggest",
          actor_id: OWNER_ID,
        })
      ).run_id,
      { action: "generate_brief", actor_id: OWNER_ID },
    );
    await bus.publish({
      type: CASES_CLUSTER_CLOSED_EVENT,
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "cases",
      payload: {
        cluster_id: "clu_ranking",
        project_id: PROJECT_ID,
        source: "closure_confirmed",
        note: "verified",
        closed_by: OWNER_ID,
        closed_at: "2026-12-27T12:00:00.000Z",
      },
    });
    const r1After = await rules.getAutopilotRun(TENANT_ID, r1.run_id);
    expect(r1After.status).toBe("completed");
    expect(r1After.triage).toMatchObject({ completion_source: "cluster_closed" });

    // 2. Ticket updated: in_progress ignored, resolved completes
    const r2 = await rules.triageAutopilotRun(
      TENANT_ID,
      (
        await rules.startAutopilot(TENANT_ID, {
          project_id: PROJECT_ID,
          source_cluster_id: "clu_engineering",
          cluster_context: clusters[2] as unknown as Record<string, unknown>,
          mode: "suggest",
          actor_id: OWNER_ID,
        })
      ).run_id,
      { action: "generate_brief", actor_id: OWNER_ID },
    );
    await bus.publish({
      type: CASES_ROUTING_TICKET_UPDATED_EVENT,
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "cases",
      payload: {
        ticket_id: "tkt_1",
        cluster_id: "clu_engineering",
        project_id: PROJECT_ID,
        kind: "data_engineering",
        status: "in_progress",
        previous_status: "open",
        updated_at: "2026-12-27T12:01:00.000Z",
      },
    });
    expect((await rules.getAutopilotRun(TENANT_ID, r2.run_id)).status).toBe("model_brief_created");
    await bus.publish({
      type: CASES_ROUTING_TICKET_UPDATED_EVENT,
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "cases",
      payload: {
        ticket_id: "tkt_1",
        cluster_id: "clu_engineering",
        project_id: PROJECT_ID,
        kind: "data_engineering",
        status: "resolved",
        previous_status: "in_progress",
        updated_at: "2026-12-27T12:02:00.000Z",
      },
    });
    const r2After = await rules.getAutopilotRun(TENANT_ID, r2.run_id);
    expect(r2After.status).toBe("completed");
    expect(r2After.triage).toMatchObject({
      completion_source: "ticket_resolved",
      completion_ref: "tkt_1",
    });

    // 3. Experiment rollout
    const r3 = await rules.triageAutopilotRun(
      TENANT_ID,
      (
        await rules.startAutopilot(TENANT_ID, {
          project_id: PROJECT_ID,
          source_cluster_id: "clu_ranking",
          cluster_context: clusters[1] as unknown as Record<string, unknown>,
          mode: "suggest",
          actor_id: OWNER_ID,
        })
      ).run_id,
      { action: "generate_brief", actor_id: OWNER_ID },
    );
    await bus.publish({
      type: "experiments.concluded",
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "experiments",
      payload: {
        experiment_id: "exp_rank_1",
        decision: "rollout",
        cluster_ids: ["clu_ranking"],
      },
    });
    const r3After = await rules.getAutopilotRun(TENANT_ID, r3.run_id);
    expect(r3After.status).toBe("completed");
    expect(r3After.triage).toMatchObject({
      completion_source: "experiment_rollout",
      completion_ref: "exp_rank_1",
    });

    // 4. Ranking training job completed
    const r4 = await rules.triageAutopilotRun(
      TENANT_ID,
      (
        await rules.startAutopilot(TENANT_ID, {
          project_id: PROJECT_ID,
          source_cluster_id: "clu_ranking",
          cluster_context: clusters[1] as unknown as Record<string, unknown>,
          mode: "suggest",
          actor_id: OWNER_ID,
        })
      ).run_id,
      { action: "generate_brief", actor_id: OWNER_ID },
    );
    await bus.publish({
      type: RANKING_TRAINING_JOB_COMPLETED_EVENT,
      tenantId: TENANT_ID,
      projectId: PROJECT_ID,
      source: "ranking",
      payload: {
        job_id: "rtj_1",
        model_id: "rm_1",
        version_id: "rmv_1",
        version: "v1",
        project_id: PROJECT_ID,
        cluster_id: "clu_ranking",
        completed_at: "2026-12-27T12:03:00.000Z",
      },
    });
    const r4After = await rules.getAutopilotRun(TENANT_ID, r4.run_id);
    expect(r4After.status).toBe("completed");
    expect(r4After.triage).toMatchObject({
      completion_source: "ranking_model_verified",
      completion_ref: "rmv_1",
    });
  });

  it("enriches rule suggestions with lightweight cluster_context via autopilotPorts or stored fallback", async () => {
    const rules = service();
    await rules.generateSuggestion(TENANT_ID, {
      project_id: PROJECT_ID,
      source_cluster_id: "clu_synonym",
      query: "降噪耳机",
      actor_id: OWNER_ID,
    });
    const items = await rules.listSuggestions(TENANT_ID, { project_id: PROJECT_ID });
    expect(items).toHaveLength(1);
    expect(items[0]?.cluster_context).toMatchObject({
      cluster_id: "clu_synonym",
      title: "降噪耳机同义词缺失",
      root_cause_category: "synonym",
      root_cause_summary: "缺少双向同义词",
      affected_pv: 3200,
      case_count: 2,
    });

    // Without autopilotPorts, falls back to stored source_ref_json
    const rulesNoPorts = new RulesService({ db, eventBus: bus });
    const fallbackItems = await rulesNoPorts.listSuggestions(TENANT_ID, {
      project_id: PROJECT_ID,
    });
    expect(fallbackItems[0]?.cluster_context).toBeUndefined();

    await rulesNoPorts.generateSuggestion(TENANT_ID, {
      project_id: PROJECT_ID,
      source_cluster_id: "clu_stored",
      query: "咖啡机",
      cluster_context: {
        title: "咖啡机同义词",
        root_cause_category: "synonym",
        root_cause_summary: "别名未召回",
        affected_pv: 500,
        case_count: 1,
      },
      actor_id: OWNER_ID,
    });
    const storedList = await rulesNoPorts.listSuggestions(TENANT_ID, {
      project_id: PROJECT_ID,
      source_cluster_id: "clu_stored",
    });
    expect(storedList[0]?.cluster_context).toMatchObject({
      cluster_id: "clu_stored",
      title: "咖啡机同义词",
      affected_pv: 500,
    });
  });

  it("tracks suggestion origin and isolates manual drafts from autopilot queues", async () => {
    const rules = service();
    // Direct manual call defaults to sandbox_manual / enqueue_autopilot: false
    const manual = await rules.generateSuggestion(TENANT_ID, {
      project_id: PROJECT_ID,
      query: "手工草稿词",
      actor_id: OWNER_ID,
    });
    expect(manual.origin).toBe("sandbox_manual");
    expect(manual.enqueue_autopilot).toBe(false);

    // Explicit enqueue sets autopilot origin
    const enqueued = await rules.generateSuggestion(TENANT_ID, {
      project_id: PROJECT_ID,
      query: "显式入队词",
      enqueue_autopilot: true,
      actor_id: OWNER_ID,
    });
    expect(enqueued.origin).toBe("autopilot");
    expect(enqueued.enqueue_autopilot).toBe(true);

    // startAutopilot creates an autopilot-origin suggestion
    const run = await rules.startAutopilot(TENANT_ID, {
      project_id: PROJECT_ID,
      source_cluster_id: "clu_synonym",
      query: "降噪耳机",
      mode: "suggest",
      actor_id: OWNER_ID,
    });
    expect(run.suggestion_id).toBeTruthy();
    const runSug = await rules.getSuggestion(TENANT_ID, run.suggestion_id!);
    expect(runSug.origin).toBe("autopilot");
    expect(runSug.enqueue_autopilot).toBe(true);

    // Legacy DB row without origin/enqueue_autopilot in source_ref_json
    const now = "2026-12-20T00:00:00.000Z";
    await db.run(
      `INSERT INTO rule_autopilot_runs (
         id, tenant_id, project_id, kind, source_query, provider, model, confidence_max,
         status, rules_json, warnings_json, current_step, steps_json, source_ref_json,
         created_by, created_at, updated_at
       ) VALUES (?, ?, ?, 'suggestion', ?, 'rule-fallback', 'deterministic-v1', 0.5,
         'ready', '[]', '[]', 'queued', '[]', '{}', ?, ?, ?)`,
      ["sug_legacy_row", TENANT_ID, PROJECT_ID, "历史遗留词", OWNER_ID, now, now],
    );
    const legacy = await rules.getSuggestion(TENANT_ID, "sug_legacy_row");
    expect(legacy.origin).toBe("legacy_suggestion");
    expect(legacy.enqueue_autopilot).toBe(false);

    const autopilotOnly = await rules.listSuggestions(TENANT_ID, {
      project_id: PROJECT_ID,
      origin: "autopilot",
      enqueue_autopilot: true,
    });
    expect(autopilotOnly.map((item) => item.suggestion_id).sort()).toEqual(
      [enqueued.suggestion_id, run.suggestion_id!].sort(),
    );

    const legacyOnly = await rules.listSuggestions(TENANT_ID, {
      project_id: PROJECT_ID,
      origin: "legacy_suggestion",
    });
    expect(legacyOnly.map((item) => item.suggestion_id)).toEqual(["sug_legacy_row"]);

    const manualOnly = await rules.listSuggestions(TENANT_ID, {
      project_id: PROJECT_ID,
      origin: "sandbox_manual",
      enqueue_autopilot: false,
    });
    expect(manualOnly.map((item) => item.suggestion_id)).toEqual([manual.suggestion_id]);

    // Triage temporary rule also marks suggestion as autopilot / enqueue_autopilot: true
    const modelRun = await rules.startAutopilot(TENANT_ID, {
      project_id: PROJECT_ID,
      source_cluster_id: "clu_ranking",
      query: "机械键盘",
      mode: "suggest",
      actor_id: OWNER_ID,
    });
    const triaged = await rules.triageAutopilotRun(TENANT_ID, modelRun.run_id, {
      action: "temporary_rule",
      actor_id: OWNER_ID,
    });
    expect(triaged.suggestion_id).toBeTruthy();
    const tempSug = await rules.getSuggestion(TENANT_ID, triaged.suggestion_id!);
    expect(tempSug.origin).toBe("autopilot");
    expect(tempSug.enqueue_autopilot).toBe(true);
  });
});
