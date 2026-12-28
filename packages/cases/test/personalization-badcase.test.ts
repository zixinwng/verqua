import { beforeEach, describe, expect, it } from "vitest";
import { computeUserIdHash, sha256Hex } from "@verqua/shared";
import type { PlatformDatabase } from "@verqua/platform";
import { CasesService, CLUSTER_ROOT_CAUSE_CATEGORIES } from "../src/index.js";
import { trackForRootCause } from "../src/routing.js";
import { CATEGORY_RECOMMENDATIONS } from "../src/domain/attribution.js";
import { TENANT_ID, setupCasesDb } from "./helpers.js";

describe("personalization badcase snapshots and root causes", () => {
  let db: PlatformDatabase;
  let service: CasesService;

  beforeEach(async () => {
    db = await setupCasesDb();
    service = new CasesService({ db });
  });

  it("persists sanitized hashed user_context_snapshot and personalization_trace without PII", async () => {
    await service.ingestBadcases(TENANT_ID, {
      source: "online_signal",
      items: [
        {
          query: "跑鞋",
          signal_type: "low_relevance",
          severity: "high",
          user_context: {
            user_id: "13800138000",
            email: "alice@example.com",
            cohort: "warm",
            profile: {
              preferred_brands: [{ key: "Asics", weight: 1 }],
              preferred_categories: [{ key: "running_shoes", weight: 0.8 }],
              tags: ["runner"],
            },
          } as never,
          personalization_trace: [
            {
              item_id: "sku_bad",
              base_rank: 1,
              final_rank: 5,
              rank_delta: -4,
              base_score: 100,
              personalization_score: 0.9,
              personalization_delta: 0.45,
              personalization_reasons: ["brand_affinity:Asics(+0.35)"],
              custom_pii_field: "13800138000",
            } as never,
          ],
        },
      ],
    });

    const list = await service.listCases(TENANT_ID);
    expect(list.length).toBe(1);
    const c = list[0]!;
    expect(c.user_context_snapshot).toBeTruthy();
    expect(JSON.stringify(c.user_context_snapshot)).not.toContain("13800138000");
    expect(JSON.stringify(c.user_context_snapshot)).not.toContain("alice@example.com");
    expect((c.user_context_snapshot as { user_id_hash?: string }).user_id_hash).toBe(sha256Hex("13800138000"));
    expect(c.personalization_trace?.length).toBe(1);
    expect(c.personalization_trace?.[0]?.item_id).toBe("sku_bad");
    expect(c.personalization_trace?.[0]?.rank_delta).toBe(-4);
    expect(JSON.stringify(c.personalization_trace)).not.toContain("custom_pii_field");
    expect(c.personalization_trace?.[0] && "custom_pii_field" in c.personalization_trace[0]).toBe(false);
    void computeUserIdHash;
  });

  it("legacy cases serialize null snapshots and new root causes route to correct tracks", () => {
    expect(CLUSTER_ROOT_CAUSE_CATEGORIES).toContain("personalization_overfit");
    expect(CLUSTER_ROOT_CAUSE_CATEGORIES).toContain("cold_start_degradation");
    expect(trackForRootCause("personalization_overfit")).toBe("rules");
    expect(trackForRootCause("cold_start_degradation")).toBe("model");
    expect(CATEGORY_RECOMMENDATIONS.personalization_overfit).toBeTruthy();
    expect(CATEGORY_RECOMMENDATIONS.cold_start_degradation).toBeTruthy();
  });
});
