import { beforeEach, describe, expect, it } from "vitest";
import { verifySignatureHeader } from "@verqua/shared";
import {
  CORE_DOMAIN_EVENTS,
  DomainEventBus,
  encryptSecret,
  type PlatformDatabase,
  type VerquaEventEnvelope,
} from "../src/index.js";
import {
  createTestDb,
  seedTenant,
  TEST_ENCRYPTION_KEY,
  TENANT_ID,
} from "./helpers.js";

const WEBHOOK_SECRET = "whsec_platform_test_secret";

async function insertWebhook(
  db: PlatformDatabase,
  input: {
    id?: string;
    events?: string[];
    enabled?: boolean;
    secret?: string;
    url?: string;
  } = {},
) {
  const encrypted = await encryptSecret(
    TEST_ENCRYPTION_KEY,
    input.secret ?? WEBHOOK_SECRET,
  );
  await db.run(
    `INSERT INTO outbound_webhooks
      (id, tenant_id, name, url, events, encrypted_secret, enabled, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      input.id ?? "whk_test",
      TENANT_ID,
      "Test webhook",
      input.url ?? "https://hooks.example/verqua",
      JSON.stringify(input.events ?? ["eval.round.completed"]),
      encrypted,
      input.enabled ?? true,
      "2026-12-15T00:00:00.000Z",
    ],
  );
}

describe("DomainEventBus", () => {
  let db: PlatformDatabase;

  beforeEach(async () => {
    db = await createTestDb();
    await seedTenant(db);
  });

  it("exposes the core cross-module event contracts", () => {
    expect(CORE_DOMAIN_EVENTS).toEqual([
      "eval.round.completed",
      "cases.cluster.handoff",
      "cases.routing.ticket_created",
      "rules.gate.requested",
      "eval.gate.completed",
      "rules.ruleset.published",
      "rules.ruleset.rolled_back",
      "experiments.concluded",
    ]);
  });

  it("dispatches envelopes to subscribed handlers and supports unsubscribe", async () => {
    const bus = new DomainEventBus({ db, now: () => new Date("2026-12-15T01:02:03.000Z") });
    const received: VerquaEventEnvelope<{ round_id: string }>[] = [];
    const unsubscribe = bus.subscribe<{ round_id: string }>(
      "eval.round.completed",
      (event) => {
        received.push(event);
      },
    );
    const result = await bus.publish({
      type: "eval.round.completed",
      tenantId: TENANT_ID,
      projectId: "prj_1",
      source: "eval-service",
      payload: { round_id: "rnd_1" },
    });
    expect(result.skipped).toBe(false);
    expect(result.handled).toBe(1);
    expect(result.handlerErrors).toBe(0);
    expect(result.webhookScheduled).toBe(0);
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      type: "eval.round.completed",
      tenantId: TENANT_ID,
      projectId: "prj_1",
      occurredAt: "2026-12-15T01:02:03.000Z",
      source: "eval-service",
      payload: { round_id: "rnd_1" },
    });
    expect(received[0]!.id).toMatch(/^evt_/u);

    unsubscribe();
    await bus.publish({
      type: "eval.round.completed",
      tenantId: TENANT_ID,
      projectId: "prj_1",
      payload: { round_id: "rnd_2" },
    });
    expect(received).toHaveLength(1);
  });

  it("requires projectId on business-module events while allowing platform events without projectId", async () => {
    const bus = new DomainEventBus({ db });
    await expect(
      bus.publish({
        type: "eval.round.completed",
        tenantId: TENANT_ID,
        payload: { round_id: "rnd_missing" },
      }),
    ).rejects.toThrow(/projectId is required/u);

    const platformResult = await bus.publish({
      type: "platform.tenant.updated",
      tenantId: TENANT_ID,
      payload: { slug: "demo" },
    });
    expect(platformResult.skipped).toBe(false);
    expect(platformResult.event.projectId).toBeUndefined();
  });

  it("isolates consumer failures from the publisher", async () => {
    const bus = new DomainEventBus({ db });
    let goodCalls = 0;
    bus.subscribe("rules.gate.requested", () => {
      throw new Error("consumer exploded");
    });
    bus.subscribe("rules.gate.requested", () => {
      goodCalls += 1;
    });
    const result = await bus.publish({
      type: "rules.gate.requested",
      tenantId: TENANT_ID,
      projectId: "prj_1",
      payload: { gate_id: "g1" },
    });
    expect(result.skipped).toBe(false);
    expect(result.handled).toBe(2);
    expect(result.handlerErrors).toBe(1);
    expect(goodCalls).toBe(1);
  });

  it("keeps core modules enabled on DB fallback while honoring explicit enabledModules override", async () => {
    await db.run("UPDATE tenants SET enabled_modules = ? WHERE id = ?", [
      JSON.stringify(["eval"]),
      TENANT_ID,
    ]);
    await insertWebhook(db, { id: "whk_eval", events: ["eval.gate.completed"] });
    await insertWebhook(db, { id: "whk_cases", events: ["cases.cluster.handoff"] });
    const calls: string[] = [];
    const fetchCalls: string[] = [];
    const bus = new DomainEventBus({
      db,
      encryptionKey: TEST_ENCRYPTION_KEY,
      fetchImpl: async (input) => {
        fetchCalls.push(String(input));
        return new Response("ok", { status: 200 });
      },
    });
    bus.subscribe("cases.cluster.handoff", () => {
      calls.push("cases");
    });
    const deliveredFromDbFallback = await bus.publish({
      type: "cases.cluster.handoff",
      tenantId: TENANT_ID,
      projectId: "prj_1",
      payload: { cluster_id: "c1" },
    });
    expect(deliveredFromDbFallback.skipped).toBe(false);
    expect(deliveredFromDbFallback.handled).toBe(1);
    await bus.flush();
    calls.length = 0;
    fetchCalls.length = 0;

    const skipped = await bus.publish({
      type: "cases.cluster.handoff",
      tenantId: TENANT_ID,
      projectId: "prj_1",
      enabledModules: ["eval"],
      payload: { cluster_id: "c1" },
    });
    expect(skipped).toMatchObject({
      skipped: true,
      skippedReason: "module_disabled",
      handled: 0,
      webhookScheduled: 0,
    });
    await bus.flush();
    expect(calls).toEqual([]);
    expect(fetchCalls).toEqual([]);

    bus.subscribe("eval.gate.completed", () => {
      calls.push("eval");
    });
    const delivered = await bus.publish({
      type: "eval.gate.completed",
      tenantId: TENANT_ID,
      projectId: "prj_1",
      enabledModules: ["eval"],
      payload: { gate_id: "g1" },
    });
    expect(delivered.skipped).toBe(false);
    expect(delivered.handled).toBe(1);
    expect(calls).toEqual(["eval"]);
  });

  it("skips subscriber handlers whose module is disabled via getEnabledModules", async () => {
    const calls: string[] = [];
    const bus = new DomainEventBus({ db, getEnabledModules: async () => ["eval"] });
    bus.subscribe("eval.round.completed", () => calls.push("eval-subscriber"), "eval");
    bus.subscribe("eval.round.completed", () => calls.push("cases-subscriber"), "cases");
    const result = await bus.publish({
      type: "eval.round.completed",
      tenantId: TENANT_ID,
      projectId: "prj_1",
      payload: { round_id: "rnd_1" },
    });
    expect(result.skipped).toBe(false);
    expect(result.handled).toBe(1);
    expect(calls).toEqual(["eval-subscriber"]);
  });

  it("signs and delivers matching outbound webhooks non-blockingly, recording delivery + audit", async () => {
    await insertWebhook(db, {
      id: "whk_match",
      events: ["eval.round.completed"],
    });
    await insertWebhook(db, {
      id: "whk_wildcard",
      events: ["*"],
      url: "https://hooks.example/wildcard",
    });
    await insertWebhook(db, {
      id: "whk_other",
      events: ["rules.ruleset.published"],
      url: "https://hooks.example/other",
    });
    await insertWebhook(db, {
      id: "whk_disabled",
      events: ["*"],
      enabled: false,
      url: "https://hooks.example/disabled",
    });

    const calls: Array<{
      url: string;
      headers: Record<string, string>;
      body: string;
    }> = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      calls.push({
        url: String(input),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: String(init?.body ?? ""),
      });
      return new Response("accepted", { status: 202 });
    };
    const bus = new DomainEventBus({
      db,
      encryptionKey: TEST_ENCRYPTION_KEY,
      fetchImpl,
      now: () => new Date("2026-12-15T00:00:00.000Z"),
    });

    const result = await bus.publish({
      type: "eval.round.completed",
      tenantId: TENANT_ID,
      projectId: "prj_1",
      payload: { round_id: "rnd_9" },
    });
    expect(result.webhookScheduled).toBe(2);
    await bus.flush();

    expect(calls.map((call) => call.url).sort()).toEqual([
      "https://hooks.example/verqua",
      "https://hooks.example/wildcard",
    ]);
    for (const call of calls) {
      expect(verifySignatureHeader(WEBHOOK_SECRET, call.body, call.headers["x-verqua-signature"]!)).toBe(true);
      expect(call.headers["x-verqua-event"]).toBe("eval.round.completed");
      expect(call.headers["x-verqua-delivery-id"]).toMatch(/^whd_/u);
      const envelope = JSON.parse(call.body) as VerquaEventEnvelope<{ round_id: string }>;
      expect(envelope).toMatchObject({
        type: "eval.round.completed",
        tenantId: TENANT_ID,
        payload: { round_id: "rnd_9" },
      });
      expect(envelope.id).toBe(result.event.id);
    }

    const deliveries = await db.all<{
      delivery_id: string;
      source: string;
      event: string;
      status: string;
      created_at: string;
      expires_at: string;
    }>("SELECT delivery_id, source, event, status, created_at, expires_at FROM webhook_deliveries");
    expect(deliveries).toHaveLength(2);
    for (const delivery of deliveries) {
      expect(delivery.source).toBe("platform");
      expect(delivery.event).toBe("eval.round.completed");
      expect(delivery.status).toBe("delivered");
      expect(Date.parse(delivery.expires_at)).toBeGreaterThan(Date.parse(delivery.created_at));
    }

    const audits = await db.all<{ action: string; resource_type: string; resource_id: string; detail: string }>(
      "SELECT action, resource_type, resource_id, detail FROM audit_logs WHERE action LIKE 'webhook.%'",
    );
    expect(audits).toHaveLength(2);
    expect(audits.every((row) => row.action === "webhook.delivery.delivered")).toBe(true);
    expect(audits.every((row) => row.resource_type === "outbound_webhook")).toBe(true);
    expect(JSON.parse(audits[0]!.detail)).toMatchObject({
      event: "eval.round.completed",
      status: "delivered",
    });
  });

  it("records failed deliveries when the endpoint fails or times out", async () => {
    await insertWebhook(db, { id: "whk_fail", events: ["experiments.concluded"] });
    const bus = new DomainEventBus({
      db,
      encryptionKey: TEST_ENCRYPTION_KEY,
      fetchImpl: async () => new Response("nope", { status: 500 }),
      now: () => new Date("2026-12-15T00:00:00.000Z"),
    });
    await bus.publish({
      type: "experiments.concluded",
      tenantId: TENANT_ID,
      projectId: "prj_1",
      payload: { experiment_id: "exp_1" },
    });
    await bus.flush();
    const delivery = await db.get<{ status: string }>(
      "SELECT status FROM webhook_deliveries WHERE event = ?",
      ["experiments.concluded"],
    );
    expect(delivery?.status).toBe("failed");
    const audit = await db.get<{ action: string; detail: string }>(
      "SELECT action, detail FROM audit_logs WHERE action = ?",
      ["webhook.delivery.failed"],
    );
    expect(audit).toBeDefined();
    expect(JSON.parse(audit!.detail)).toMatchObject({ error: "http_500", status: "failed" });

    await db.run("UPDATE outbound_webhooks SET events = ? WHERE id = ?", [
      JSON.stringify(["rules.ruleset.published"]),
      "whk_fail",
    ]);
    const timeoutBus = new DomainEventBus({
      db,
      encryptionKey: TEST_ENCRYPTION_KEY,
      webhookTimeoutMs: 5,
      fetchImpl: (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          });
        }),
    });
    await timeoutBus.publish({
      type: "rules.ruleset.published",
      tenantId: TENANT_ID,
      projectId: "prj_1",
      payload: { ruleset_id: "rs_1" },
    });
    await timeoutBus.flush();
    const timedOut = await db.get<{ status: string }>(
      "SELECT status FROM webhook_deliveries WHERE event = ?",
      ["rules.ruleset.published"],
    );
    expect(timedOut?.status).toBe("failed");
    const timeoutAudit = await db.get<{ detail: string }>(
      "SELECT detail FROM audit_logs WHERE action = ? ORDER BY created_at DESC LIMIT 1",
      ["webhook.delivery.failed"],
    );
    expect(JSON.parse(timeoutAudit!.detail)).toMatchObject({ error: "webhook_timeout" });
  });
});
