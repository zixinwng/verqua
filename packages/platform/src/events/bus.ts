import { createSignatureHeader, ENABLED_MODULES } from "@verqua/shared";
import type { EnabledModule } from "@verqua/shared";
import { appendAudit } from "../audit.js";
import { decryptSecret, type EncryptionKeyInput } from "../crypto.js";
import type { PlatformDatabase } from "../db/database.js";
import { randomId } from "../ids.js";
import {
  parseEnabledModules,
  safeJsonParse,
  type OutboundWebhookRow,
  type TenantRow,
} from "../types.js";
import type {
  DomainEventHandler,
  PublishEventInput,
  PublishEventResult,
  VerquaEventEnvelope,
  WebhookDeliveryOutcome,
} from "./types.js";

export const WEBHOOK_TIMEOUT_MS = 5000;
export const WEBHOOK_RETENTION_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface DomainEventBusOptions {
  db?: PlatformDatabase;
  getEnabledModules?: (tenantId: string) => Promise<readonly string[]>;
  encryptionKey?: EncryptionKeyInput;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  webhookTimeoutMs?: number;
  retentionDays?: number;
}

interface MatchableWebhook {
  id: string;
  tenant_id: string;
  name: string;
  url: string;
  events: string[];
  encrypted_secret: string;
}

function targetModuleOf(eventType: string): EnabledModule | null {
  const first = eventType.split(".")[0];
  if (!first) return null;
  return (ENABLED_MODULES as readonly string[]).includes(first)
    ? (first as EnabledModule)
    : null;
}

interface SubscriberEntry {
  handler: DomainEventHandler;
  module?: EnabledModule;
}

export class DomainEventBus {
  private readonly handlers = new Map<string, Set<SubscriberEntry>>();
  private readonly pending = new Set<Promise<void>>();

  constructor(private readonly options: DomainEventBusOptions = {}) {}

  subscribe<T = unknown>(
    type: string,
    handler: DomainEventHandler<T>,
    module?: EnabledModule,
  ): () => void {
    const entry: SubscriberEntry = {
      handler: handler as DomainEventHandler,
      ...(module ? { module } : {}),
    };
    const set = this.handlers.get(type) ?? new Set<SubscriberEntry>();
    set.add(entry);
    this.handlers.set(type, set);
    return () => {
      set.delete(entry);
      if (set.size === 0) this.handlers.delete(type);
    };
  }

  on<T = unknown>(
    type: string,
    handler: DomainEventHandler<T>,
    module?: EnabledModule,
  ): () => void {
    return this.subscribe(type, handler, module);
  }

  private now(): Date {
    return this.options.now ? this.options.now() : new Date();
  }

  private async resolveEnabledModules(
    tenantId: string,
    override?: readonly string[],
  ): Promise<readonly string[]> {
    if (override) return override;
    if (this.options.getEnabledModules) {
      return this.options.getEnabledModules(tenantId);
    }
    if (this.options.db) {
      const row = await this.options.db.get<TenantRow>(
        "SELECT id, slug, name, enabled_modules, settings, created_at, updated_at FROM tenants WHERE id = ?",
        [tenantId],
      );
      if (row) return parseEnabledModules(row.enabled_modules);
      return [];
    }
    return ENABLED_MODULES;
  }

  async publish<T = unknown>(
    input: PublishEventInput<T>,
  ): Promise<PublishEventResult<T>> {
    const targetModule = targetModuleOf(input.type);
    const projectId =
      typeof input.projectId === "string" && input.projectId.trim().length > 0
        ? input.projectId.trim()
        : undefined;
    if (targetModule && !projectId) {
      throw new Error(`projectId is required for business-module event: ${input.type}`);
    }
    const now = this.now();
    const event: VerquaEventEnvelope<T> = {
      id: input.id ?? randomId("evt"),
      type: input.type,
      tenantId: input.tenantId,
      ...(projectId ? { projectId } : {}),
      occurredAt: input.occurredAt ?? now.toISOString(),
      source: input.source ?? "platform",
      payload: input.payload,
    };

    let enabledModules: readonly string[] | null = null;
    const getEnabledModules = async (): Promise<readonly string[]> => {
      if (enabledModules === null) {
        enabledModules = await this.resolveEnabledModules(
          event.tenantId,
          input.enabledModules,
        );
      }
      return enabledModules;
    };
    if (targetModule) {
      const enabled = await getEnabledModules();
      if (!enabled.includes(targetModule)) {
        return {
          event,
          skipped: true,
          skippedReason: "module_disabled",
          handled: 0,
          handlerErrors: 0,
          webhookScheduled: 0,
        };
      }
    }

    const rawCallbacks = [
      ...(this.handlers.get(event.type) ?? []),
      ...(this.handlers.get("*") ?? []),
    ];
    let callbacks = rawCallbacks;
    if (rawCallbacks.some((entry) => entry.module)) {
      const enabled = await getEnabledModules();
      callbacks = rawCallbacks.filter(
        (entry) => !entry.module || enabled.includes(entry.module),
      );
    }
    let handled = 0;
    let handlerErrors = 0;
    const settled = await Promise.allSettled(
      callbacks.map((entry) => Promise.resolve().then(() => entry.handler(event))),
    );
    for (const outcome of settled) {
      handled += 1;
      if (outcome.status === "rejected") handlerErrors += 1;
    }

    let webhookScheduled = 0;
    if (this.options.db) {
      const matching = await this.findMatchingWebhooks(event);
      for (const hook of matching) {
        webhookScheduled += 1;
        const task = this.deliverWebhook(hook, event)
          .then(() => undefined)
          .catch(() => undefined)
          .finally(() => {
            this.pending.delete(task);
          });
        this.pending.add(task);
      }
    }

    return {
      event,
      skipped: false,
      handled,
      handlerErrors,
      webhookScheduled,
    };
  }

  /** Waits for all in-flight non-blocking outbound webhook deliveries. */
  async flush(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.allSettled([...this.pending]);
    }
  }

  private async findMatchingWebhooks(
    event: VerquaEventEnvelope,
  ): Promise<MatchableWebhook[]> {
    const db = this.options.db;
    if (!db) return [];
    const rows = await db.all<OutboundWebhookRow>(
      `SELECT id, tenant_id, name, url, events, encrypted_secret, enabled, created_at
       FROM outbound_webhooks
       WHERE tenant_id = ? AND enabled = ?`,
      [event.tenantId, true],
    );
    const matched: MatchableWebhook[] = [];
    for (const row of rows) {
      const events = safeJsonParse<unknown>(row.events, []);
      if (!Array.isArray(events)) continue;
      const list = events.filter((value): value is string => typeof value === "string");
      if (list.includes("*") || list.includes(event.type)) {
        matched.push({
          id: row.id,
          tenant_id: row.tenant_id,
          name: row.name,
          url: row.url,
          events: list,
          encrypted_secret: row.encrypted_secret,
        });
      }
    }
    return matched;
  }

  private async deliverWebhook(
    hook: MatchableWebhook,
    event: VerquaEventEnvelope,
  ): Promise<WebhookDeliveryOutcome> {
    const db = this.options.db;
    const deliveryId = randomId("whd");
    const now = this.now();
    const retentionDays = this.options.retentionDays ?? WEBHOOK_RETENTION_DAYS;
    const expiresAt = new Date(now.getTime() + retentionDays * DAY_MS).toISOString();
    if (db) {
      await db.run(
        `INSERT INTO webhook_deliveries
          (id, tenant_id, delivery_id, source, event, status, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          randomId("whr"),
          event.tenantId,
          deliveryId,
          "platform",
          event.type,
          "pending",
          now.toISOString(),
          expiresAt,
        ],
      );
    }

    let status: "delivered" | "failed" = "failed";
    let error: string | undefined;
    try {
      if (!this.options.encryptionKey) {
        throw new Error("encryption_key_unavailable");
      }
      const secret = await decryptSecret(
        this.options.encryptionKey,
        hook.encrypted_secret,
      );
      const rawBody = JSON.stringify(event);
      const controller = new AbortController();
      const timeoutMs = this.options.webhookTimeoutMs ?? WEBHOOK_TIMEOUT_MS;
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const fetchImpl = this.options.fetchImpl ?? fetch;
        const response = await fetchImpl(hook.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-verqua-signature": createSignatureHeader(secret, rawBody),
            "x-verqua-delivery-id": deliveryId,
            "x-verqua-event": event.type,
            "x-verqua-webhook-id": hook.id,
          },
          body: rawBody,
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`http_${response.status}`);
        }
        status = "delivered";
      } finally {
        clearTimeout(timer);
      }
    } catch (cause) {
      const name = (cause as { name?: string } | undefined)?.name;
      if (name === "AbortError") error = "webhook_timeout";
      else if (cause instanceof Error) error = cause.message;
      else error = "webhook_delivery_failed";
    }

    if (db) {
      await db.run("UPDATE webhook_deliveries SET status = ? WHERE tenant_id = ? AND delivery_id = ?", [
        status,
        event.tenantId,
        deliveryId,
      ]);
      await appendAudit(db, {
        tenantId: event.tenantId,
        actorId: null,
        actorType: "webhook",
        action:
          status === "delivered"
            ? "webhook.delivery.delivered"
            : "webhook.delivery.failed",
        resourceType: "outbound_webhook",
        resourceId: hook.id,
        detail: {
          delivery_id: deliveryId,
          event: event.type,
          status,
          ...(error ? { error } : {}),
        },
        now,
      });
    }
    return {
      webhookId: hook.id,
      deliveryId,
      status,
      ...(error ? { error } : {}),
    };
  }
}
