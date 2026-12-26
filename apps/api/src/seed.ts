import type { PlatformDatabase } from "@verqua/platform";
import { seedCasesData } from "./seed/cases.js";
import {
  DEMO_ADMIN_EMAIL,
  DEMO_ADMIN_PASSWORD,
  DEMO_ANNOTATOR_EMAIL,
  DEMO_CONNECTOR_URL,
  DEMO_ENABLED_MODULES,
  DEMO_OPS_EMAIL,
  DEMO_PASSWORD,
  DEMO_REVIEWER_EMAIL,
  DEMO_TENANT_NAME,
  DEMO_TENANT_SLUG,
  type SeedDemoOptions,
  type SeedDemoResult,
} from "./seed/constants.js";
import { seedEvalData } from "./seed/eval.js";
import { seedExperimentsData } from "./seed/experiments.js";
import { ensureDemoPlatform, seedPlatformGovernance } from "./seed/platform.js";
import { seedRankingData } from "./seed/ranking.js";
import { seedQuData } from "./seed/qu.js";
import { seedRulesData } from "./seed/rules.js";
import { seedTelemetryData } from "./seed/telemetry.js";
import { seedAiAnswerData } from "./seed/ai-answer.js";

export {
  DEMO_ADMIN_EMAIL,
  DEMO_ADMIN_PASSWORD,
  DEMO_ANNOTATOR_EMAIL,
  DEMO_CONNECTOR_URL,
  DEMO_ENABLED_MODULES,
  DEMO_OPS_EMAIL,
  DEMO_PASSWORD,
  DEMO_REVIEWER_EMAIL,
  DEMO_TENANT_NAME,
  DEMO_TENANT_SLUG,
  type SeedDemoOptions,
  type SeedDemoResult,
};

/**
 * Idempotently creates the local demo tenant and a deterministic 14-day
 * dataset spanning platform governance, telemetry, eval, cases, rules and
 * experiments. Every module guards its own marker rows; repeated calls leave
 * all row counts untouched and return `seeded: false`.
 */
export async function seedDemoData(
  db: PlatformDatabase,
  options: SeedDemoOptions = {},
): Promise<SeedDemoResult> {
  const demoSearchUrl =
    options.demoSearchUrl ?? process.env.DEMO_SEARCH_URL ?? DEMO_CONNECTOR_URL;
  const rankingBaseUrl = options.rankingBaseUrl ?? demoSearchUrl;
  const anchor = (options.now ?? (() => new Date()))();
  let seeded = false;
  let tenantId = "";

  await db.transaction(async (tx) => {
    const platform = await ensureDemoPlatform(tx, { anchor, demoSearchUrl });
    seeded = platform.created;
    tenantId = platform.ids.tenantId;
    const ctx = {
      ids: platform.ids,
      anchor,
      at: anchor.toISOString(),
      demoSearchUrl,
      rankingBaseUrl,
    };
    await seedPlatformGovernance(tx, ctx);
    await seedTelemetryData(tx, ctx);
    await seedEvalData(tx, ctx);
    await seedCasesData(tx, ctx);
    await seedRankingData(tx, ctx);
    await seedQuData(tx, ctx);
    await seedRulesData(tx, ctx);
    await seedExperimentsData(tx, ctx);
    await seedAiAnswerData(tx, ctx);
  });

  return { seeded, tenantId, demoSearchUrl };
}

export const seedDemo = seedDemoData;
export const seedDemoTenant = seedDemoData;
