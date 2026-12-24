import {
  appendAudit,
  type DomainEventBus,
  type PlatformDatabase,
} from "@verqua/platform";
import { getExperiment, type ExperimentDetail } from "./assignment.js";
import { ExperimentError } from "./errors.js";
import {
  pauseExperimentDetailed,
  type LifecycleActor,
} from "./lifecycle.js";
import {
  ALERT_COLUMNS,
  serializeAlert,
  type ExperimentAlert,
  type RawAlertRow,
} from "./telemetry.js";

export type AlertStatus = "open" | "acknowledged" | "resolved";

const ALLOWED_TRANSITIONS: Record<AlertStatus, readonly AlertStatus[]> = {
  open: ["open", "acknowledged", "resolved"],
  acknowledged: ["acknowledged", "resolved"],
  resolved: ["resolved"],
};

export interface AlertActor extends LifecycleActor {}

export interface AlertActionOptions {
  actor?: AlertActor;
  now?: Date;
  bus?: DomainEventBus;
}

function actorOf(actor: AlertActor | undefined): LifecycleActor {
  const type =
    actor?.type === "token" || actor?.type === "system" ? actor.type : "user";
  return { type, id: actor?.id ?? null };
}

async function getAlertRow(
  db: PlatformDatabase,
  tenantId: string,
  alertId: string,
): Promise<RawAlertRow> {
  const row = await db.get<RawAlertRow>(
    `SELECT ${ALERT_COLUMNS} FROM exp_alerts WHERE id = ? AND tenant_id = ?`,
    [alertId, tenantId],
  );
  if (!row) throw new ExperimentError(404, "not_found");
  return row;
}

export async function updateAlertStatus(
  db: PlatformDatabase,
  tenantId: string,
  alertId: string,
  input: { status: AlertStatus; note?: string | null },
  options: AlertActionOptions = {},
): Promise<{ alert: ExperimentAlert; event_published: boolean }> {
  if (!["open", "acknowledged", "resolved"].includes(input.status)) {
    throw new ExperimentError(400, "invalid_request", "invalid alert status");
  }
  const row = await getAlertRow(db, tenantId, alertId);
  const current = row.status as AlertStatus;
  const target = input.status;
  if (!ALLOWED_TRANSITIONS[current]?.includes(target)) {
    throw new ExperimentError(
      409,
      "invalid_state_transition",
      `cannot transition alert from ${current} to ${target}`,
    );
  }
  if (target === current) {
    return { alert: serializeAlert(row), event_published: false };
  }
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const actor = actorOf(options.actor);
  const note = typeof input.note === "string" && input.note.trim() !== ""
    ? input.note.trim()
    : null;
  if (target === "acknowledged") {
    await db.run(
      `UPDATE exp_alerts SET status = ?, acknowledged_by = ?, acknowledged_at = ?, updated_at = ? WHERE id = ?`,
      [target, actor.id, nowIso, nowIso, alertId],
    );
  } else if (target === "resolved") {
    await db.run(
      `UPDATE exp_alerts
       SET status = ?, resolved_by = ?, resolved_at = ?, resolution_note = ?, updated_at = ?
       WHERE id = ?`,
      [target, actor.id, nowIso, note ?? row.resolution_note ?? null, nowIso, alertId],
    );
  } else {
    await db.run(
      "UPDATE exp_alerts SET status = ?, updated_at = ? WHERE id = ?",
      [target, nowIso, alertId],
    );
  }
  const updated = await getAlertRow(db, tenantId, alertId);
  const action = target === "resolved" ? "experiment.alert.resolved" : "experiment.alert.acknowledged";
  await appendAudit(db, {
    tenantId,
    actorId: actor.id,
    actorType: actor.type,
    action,
    resourceType: "experiment_alert",
    resourceId: alertId,
    detail: {
      project_id: updated.project_id,
      experiment_id: updated.experiment_id,
      from: current,
      to: target,
      note,
    },
    now,
  });
  let eventPublished = false;
  if (options.bus) {
    const result = await options.bus.publish({
      type: target === "resolved" ? "experiments.alert.resolved" : "experiments.alert.acknowledged",
      tenantId,
      projectId: updated.project_id,
      source: "experiments",
      occurredAt: nowIso,
      payload: {
        alert_id: alertId,
        experiment_id: updated.experiment_id,
        project_id: updated.project_id,
        alert_type: updated.alert_type,
        severity: updated.severity,
        variant_key: updated.variant_key,
        status: target,
        actor_id: actor.id,
        note,
        occurred_at: nowIso,
      },
    });
    eventPublished = !result.skipped;
  }
  return { alert: serializeAlert(updated), event_published: eventPublished };
}

export async function pauseExperimentFromAlert(
  db: PlatformDatabase,
  tenantId: string,
  alertId: string,
  input: { reason?: string | null } = {},
  options: AlertActionOptions = {},
): Promise<{
  alert: ExperimentAlert;
  experiment: ExperimentDetail;
  paused: boolean;
  event_published: boolean;
}> {
  const row = await getAlertRow(db, tenantId, alertId);
  const experiment = await getExperiment(db, tenantId, row.experiment_id);
  if (!experiment) throw new ExperimentError(404, "not_found");
  const now = options.now ?? new Date();
  const actor = actorOf(options.actor);
  let paused = false;
  let pauseEventPublished = false;
  let updatedExperiment = experiment;
  if (experiment.status === "running") {
    const reason =
      typeof input.reason === "string" && input.reason.trim() !== ""
        ? input.reason.trim()
        : `护栏告警处置：${row.alert_type}${row.variant_key ? ` (${row.variant_key})` : ""}`;
    const pauseResult = await pauseExperimentDetailed(
      db,
      tenantId,
      experiment.id,
      reason,
      { now, actor, ...(options.bus ? { bus: options.bus } : {}) },
    );
    updatedExperiment = pauseResult.experiment;
    paused = true;
    pauseEventPublished = pauseResult.event_published;
  } else if (experiment.status !== "paused") {
    throw new ExperimentError(
      409,
      "invalid_state_transition",
      `cannot pause experiment from ${experiment.status}`,
    );
  }

  let alertEventPublished = false;
  if ((row.status as AlertStatus) === "open") {
    const note =
      typeof input.reason === "string" && input.reason.trim() !== ""
        ? input.reason.trim()
        : "已通过告警一键暂停实验";
    const updated = await updateAlertStatus(
      db,
      tenantId,
      alertId,
      { status: "acknowledged", note },
      { now, actor, ...(options.bus ? { bus: options.bus } : {}) },
    );
    alertEventPublished = updated.event_published;
  }
  const alert = serializeAlert(await getAlertRow(db, tenantId, alertId));
  return {
    alert,
    experiment: updatedExperiment,
    paused,
    event_published: pauseEventPublished || alertEventPublished,
  };
}
