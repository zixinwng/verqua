import { beforeEach, describe, expect, it } from "vitest";
import { DomainEventBus, type PlatformDatabase } from "@verqua/platform";
import { CasesService, createCasesRoutes } from "../src/index.js";
import {
  TENANT_ID,
  TEST_SESSION_SECRET,
  ownerToken,
  postJson,
  seedApiToken,
  setupCasesDb,
} from "./helpers.js";

describe("cases HTTP routes", () => {
  let db: PlatformDatabase;
  let service: CasesService;
  let app: ReturnType<typeof createCasesRoutes>;

  beforeEach(async () => {
    db = await setupCasesDb();
    const bus = new DomainEventBus({ db });
    service = new CasesService({ db, eventBus: bus });
    app = createCasesRoutes({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      service,
    });
  });

  it("requires authentication and the cases module switch", async () => {
    const unauth = await app.request("/clusters");
    expect(unauth.status).toBe(401);

    const disabledDb = await setupCasesDb({ enabledModules: ["eval", "rules", "experiments"] });
    const disabledApp = createCasesRoutes({
      db: disabledDb,
      sessionSecret: TEST_SESSION_SECRET,
    });
    const disabled = await disabledApp.request("/clusters", {
      headers: { authorization: `Bearer ${ownerToken()}` },
    });
    expect(disabled.status).toBe(403);
    expect(await disabled.json()).toMatchObject({ error: "module_disabled", module: "cases" });
  });

  it("accepts scoped cases:ingest tokens and rejects tokens without the scope", async () => {
    const scoped = await seedApiToken(db, ["cases:ingest"]);
    const response = await app.request(
      "/ingest/badcases",
      postJson(
        {
          source: "online_signal",
          items: [{ query: "iphone16pro", affected_pv: 340, signal_type: "zero_result" }],
        },
        scoped,
      ),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ingested: number; cluster_ids: string[] };
    expect(body.ingested).toBe(1);
    expect(body.cluster_ids).toHaveLength(1);

    const noScope = await seedApiToken(db, ["rules:read"]);
    const denied = await app.request(
      "/ingest/badcases",
      postJson({ source: "manual", items: [{ query: "x" }] }, noScope),
    );
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: "insufficient_scope", scope: "cases:ingest" });
  });

  it("exposes ingest, cluster read model, attribution, handoff and split/merge routes", async () => {
    const token = ownerToken();
    const ingest = await app.request(
      "/ingest/badcases",
      postJson(
        {
          source: "manual",
          items: [
            { query: "iphone16pro", affected_pv: 200 },
            { query: "iPhone 16 Pro", affected_pv: 50 },
            { query: "洗衣机", affected_pv: 10 },
          ],
        },
        token,
      ),
    );
    expect(ingest.status).toBe(200);

    const listResponse = await app.request("/clusters?attention=1&sort=affected_pv_desc", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(listResponse.status).toBe(200);
    const listBody = (await listResponse.json()) as {
      items: Array<{ cluster_id: string; case_count: number; affected_pv: number }>;
    };
    expect(listBody.items.length).toBe(2);
    const top = listBody.items[0]!;
    expect(top.case_count).toBe(2);

    const attribute = await app.request(
      `/clusters/${top.cluster_id}/attribute`,
      postJson({ force_rule: true }, token),
    );
    expect(attribute.status).toBe(200);
    const attributed = (await attribute.json()) as { status: string; fallback: boolean };
    expect(attributed.status).toBe("attributed");
    expect(attributed.fallback).toBe(true);

    const handoff = await app.request(
      `/clusters/${top.cluster_id}/handoff`,
      postJson({}, token),
    );
    expect(handoff.status).toBe(200);
    expect(await handoff.json()).toMatchObject({ cluster_id: top.cluster_id });

    const casesResponse = await app.request(
      `/cases?cluster_id=${top.cluster_id}`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    const casesBody = (await casesResponse.json()) as { items: Array<{ id: string }> };
    expect(casesBody.items).toHaveLength(2);

    const split = await app.request(
      `/clusters/${top.cluster_id}/split`,
      postJson({ case_ids: [casesBody.items[0]!.id], title: "split" }, token),
    );
    expect(split.status).toBe(200);
    const splitBody = (await split.json()) as { created_cluster_id: string };
    expect(splitBody.created_cluster_id).toBeTruthy();

    const merge = await app.request(
      "/clusters/merge",
      postJson(
        {
          cluster_ids: [top.cluster_id, splitBody.created_cluster_id],
          target_cluster_id: top.cluster_id,
        },
        token,
      ),
    );
    expect(merge.status).toBe(200);
    expect(await merge.json()).toMatchObject({ moved_cases: 1 });

    const recluster = await app.request(
      `/clusters/${top.cluster_id}/recluster`,
      postJson({}, token),
    );
    expect(recluster.status).toBe(200);

    const events = await app.request(`/clusters/${top.cluster_id}/events`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(events.status).toBe(200);
    expect(((await events.json()) as { items: unknown[] }).items.length).toBeGreaterThan(0);

    const csv = await app.request(
      "/ingest/import",
      postJson(
        {
          format: "csv",
          content: "query,affected_pv\nCSV 查询,5\n",
          dry_run: true,
        },
        token,
      ),
    );
    expect(csv.status).toBe(200);
    expect(await csv.json()).toMatchObject({ dry_run: true, valid: 1 });
  });

  it("returns structured 422 errors for invalid payloads", async () => {
    const token = ownerToken();
    const response = await app.request(
      "/ingest/badcases",
      postJson({ source: "patrol", items: [{ query: "x" }] }, token),
    );
    expect(response.status).toBe(422);
    const body = (await response.json()) as { error: string; details: string[] };
    expect(body.error).toBe("invalid_params");
    expect(body.details.length).toBeGreaterThan(0);
  });
});
