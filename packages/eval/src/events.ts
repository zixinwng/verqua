import type { DomainEventBus, PlatformDatabase, VerquaEventEnvelope } from "@verqua/platform";
import { createGateRun, type GateDeps } from "./gates/lifecycle.js";

export interface EvalEventDeps extends GateDeps {
  db: PlatformDatabase;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Wires eval consumers onto the platform DomainEventBus:
 * - `rules.gate.requested` executes an offline regression gate and publishes
 *   `eval.gate.completed` (fast_llm immediately, hybrid_async on completion).
 */
export function registerEvalEventHandlers(
  bus: DomainEventBus,
  deps: EvalEventDeps,
): () => void {
  return bus.subscribe(
    "rules.gate.requested",
    async (event: VerquaEventEnvelope<unknown>) => {
      if (!isRecord(event.payload)) return;
      const payload = event.payload;
      const projectId =
        typeof payload.project_id === "string" && payload.project_id !== ""
          ? payload.project_id
          : event.projectId;
      if (!projectId) return;
      const request = isRecord(payload.request)
        ? payload.request
        : isRecord(payload.gate)
          ? payload.gate
          : payload;
      const sourceRef = isRecord(request.source_ref)
        ? request.source_ref
        : isRecord(payload.source_ref)
          ? payload.source_ref
          : undefined;
      const rulesetVersion =
        typeof payload.ruleset_version === "string" && payload.ruleset_version !== ""
          ? payload.ruleset_version
          : sourceRef && typeof sourceRef.ruleset_version === "string"
            ? sourceRef.ruleset_version
            : undefined;
      try {
        const result = await createGateRun(
          deps.db,
          { ...deps, bus },
          { tenantId: event.tenantId, projectId },
          request,
        );
        if (!result.ok) {
          await bus.publish({
            type: "eval.gate.completed",
            tenantId: event.tenantId,
            projectId,
            source: "eval",
            payload: {
              gate_run_id: null,
              round_id: null,
              ...(rulesetVersion ? { ruleset_version: rulesetVersion } : {}),
              ...(sourceRef ? { source_ref: sourceRef } : {}),
              status: "failed",
              verdict: "inconclusive",
              error_code: result.error,
              ...(result.detail ? { error_message: result.detail } : {}),
              failed_checks: ["gate_request_failed"],
              regressed_queries: [],
            },
          });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await bus.publish({
          type: "eval.gate.completed",
          tenantId: event.tenantId,
          projectId,
          source: "eval",
          payload: {
            gate_run_id: null,
            round_id: null,
            ...(rulesetVersion ? { ruleset_version: rulesetVersion } : {}),
            ...(sourceRef ? { source_ref: sourceRef } : {}),
            status: "failed",
            verdict: "inconclusive",
            error_code: "gate_execution_error",
            error_message: message,
            failed_checks: ["gate_execution_error"],
            regressed_queries: [],
          },
        });
      }
    },
    "eval",
  );
}
