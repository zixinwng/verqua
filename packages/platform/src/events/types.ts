export const CORE_DOMAIN_EVENTS = [
  "eval.round.completed",
  "cases.cluster.handoff",
  "cases.routing.ticket_created",
  "rules.gate.requested",
  "eval.gate.completed",
  "rules.ruleset.published",
  "rules.ruleset.rolled_back",
  "experiments.concluded",
] as const;

export type CoreDomainEventType = (typeof CORE_DOMAIN_EVENTS)[number];

export interface VerquaEventEnvelope<T = unknown> {
  id: string;
  type: string;
  tenantId: string;
  projectId?: string;
  occurredAt: string;
  source: string;
  payload: T;
}

export type DomainEventHandler<T = unknown> = (
  event: VerquaEventEnvelope<T>,
) => void | Promise<void>;

export interface PublishEventInput<T = unknown> {
  type: string;
  tenantId: string;
  payload: T;
  projectId?: string;
  source?: string;
  id?: string;
  occurredAt?: string;
  /** Overrides tenant lookup (useful for pure in-memory dispatch tests). */
  enabledModules?: readonly string[];
}

export interface PublishEventResult<T = unknown> {
  event: VerquaEventEnvelope<T>;
  skipped: boolean;
  skippedReason?: "module_disabled";
  handled: number;
  handlerErrors: number;
  webhookScheduled: number;
}

export interface WebhookDeliveryOutcome {
  webhookId: string;
  deliveryId: string;
  status: "delivered" | "failed";
  error?: string;
}
