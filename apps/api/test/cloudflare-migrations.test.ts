import { describe, expect, it } from "vitest";
import {
  createSqliteDatabase,
  MIGRATIONS_TABLE,
} from "@verqua/platform";
import {
  ALL_PACKAGE_MIGRATIONS,
  buildCloudflareMigrationPlan,
  findAlterTableAddColumns,
} from "../src/index.js";
// @ts-expect-error ESM script without declarations
import { buildCloudflareSeedSql } from "../scripts/export-cloudflare-seed.mjs";

const NOW = "2026-12-26T09:00:00.000Z";

async function listTables(db: Awaited<ReturnType<typeof createSqliteDatabase>>): Promise<Set<string>> {
  const rows = await db.all<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
  );
  return new Set(rows.map((row) => row.name));
}

describe("Cloudflare D1 incremental migration planner", () => {
  it("plans full creation on a fresh empty D1 and applies cleanly to SQLite", async () => {
    const plan = buildCloudflareMigrationPlan(
      ALL_PACKAGE_MIGRATIONS,
      { appliedIds: new Set(), existingTables: new Set() },
      NOW,
    );
    expect(plan.needsLedgerTable).toBe(true);
    expect(plan.adoptedBaselineIds).toEqual([]);
    expect(plan.pendingStepIds).toEqual([
      "platform:0001_init",
      "platform:0002_search_api_keys",
      "platform:0003_personalization",
      "platform:0004_ranking_personalization",
      "telemetry:0001_init",
      "telemetry:0002_tel_events_perf_indexes",
      "telemetry:0003_tel_item_daily_stats",
      "telemetry:0004_tel_user_profiles",
      "eval:0001_init",
      "eval:0002_eval_personas",
      "cases:0001_init",
      "cases:0002_personalization_badcase",
      "rules:0001_init",
      "experiments:0001_init",
      "experiments:0002_exp_events_experiment_occurred_idx",
    ]);

    const db = await createSqliteDatabase();
    try {
      for (const stmt of plan.statements) {
        await db.exec(stmt);
      }
      const tables = await listTables(db);
      expect(tables.has(MIGRATIONS_TABLE)).toBe(true);
      expect(tables.has("search_api_keys")).toBe(true);
      expect(tables.has("exp_metrics")).toBe(true);

      const ledger = await db.all<{ id: string }>(
        `SELECT "id" FROM "${MIGRATIONS_TABLE}" ORDER BY "id"`,
      );
      expect(ledger).toHaveLength(15);

      const second = buildCloudflareMigrationPlan(
        ALL_PACKAGE_MIGRATIONS,
        {
          appliedIds: new Set(ledger.map((r) => r.id)),
          existingTables: tables,
        },
        NOW,
      );
      expect(second.statements).toEqual([]);
      expect(second.needsLedgerTable).toBe(false);
      expect(second.pendingStepIds).toEqual([]);
      expect(second.adoptedBaselineIds).toEqual([]);
      expect(second.skippedStepIds).toHaveLength(15);
    } finally {
      await db.close();
    }
  });

  it("adopts a pre-ledger 583a62c D1 baseline and applies only platform:0002_search_api_keys", async () => {
    const db = await createSqliteDatabase();
    try {
      for (const spec of ALL_PACKAGE_MIGRATIONS) {
        const init = spec.steps.find((s) => s.id === "0001_init")!;
        await db.exec(init.sql.sqlite);
      }
      await db.run(
        "INSERT INTO tenants (id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        ["t_demo", "demo", "Demo", NOW, NOW],
      );
      await db.run(
        "INSERT INTO projects (id, tenant_id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        ["p_main", "t_demo", "main", "Main", NOW, NOW],
      );

      const existingTables = await listTables(db);
      expect(existingTables.has(MIGRATIONS_TABLE)).toBe(false);
      expect(existingTables.has("search_api_keys")).toBe(false);

      const alterTables = findAlterTableAddColumns(ALL_PACKAGE_MIGRATIONS, {
        appliedIds: new Set(),
        existingTables,
      });
      expect([...alterTables].sort()).toEqual([
        "case_items",
        "eval_items",
        "eval_judgments",
        "projects",
        "ranking_endpoints",
      ]);

      const plan = buildCloudflareMigrationPlan(
        ALL_PACKAGE_MIGRATIONS,
        {
          appliedIds: new Set(),
          existingTables,
          existingColumnsByTable: new Map([["projects", new Set(["id", "tenant_id", "slug"])]]),
        },
        NOW,
      );

      expect(plan.needsLedgerTable).toBe(true);
      expect(plan.adoptedBaselineIds).toEqual([
        "platform:0001_init",
        "telemetry:0001_init",
        "eval:0001_init",
        "cases:0001_init",
        "rules:0001_init",
        "experiments:0001_init",
      ]);
      expect(plan.pendingStepIds).toEqual([
        "platform:0002_search_api_keys",
        "platform:0003_personalization",
        "platform:0004_ranking_personalization",
        "telemetry:0002_tel_events_perf_indexes",
        "telemetry:0003_tel_item_daily_stats",
        "telemetry:0004_tel_user_profiles",
        "eval:0002_eval_personas",
        "cases:0002_personalization_badcase",
        "experiments:0002_exp_events_experiment_occurred_idx",
      ]);
      expect(plan.statements.some((s) => s.includes('CREATE TABLE IF NOT EXISTS "tenants"'))).toBe(false);
      expect(plan.statements.some((s) => s.includes('ALTER TABLE "projects" ADD COLUMN "gateway_public_url"'))).toBe(true);
      expect(plan.statements.some((s) => s.includes('CREATE TABLE IF NOT EXISTS "search_api_keys"'))).toBe(true);

      for (const stmt of plan.statements) {
        await db.exec(stmt);
      }

      const project = await db.get<{ id: string; gateway_public_url: string | null }>(
        "SELECT id, gateway_public_url FROM projects WHERE id = ?",
        ["p_main"],
      );
      expect(project).toEqual({ id: "p_main", gateway_public_url: null });
      const afterTables = await listTables(db);
      expect(afterTables.has("search_api_keys")).toBe(true);
      expect(afterTables.has("personalization_profile_providers")).toBe(true);
      expect(afterTables.has("personalization_settings")).toBe(true);
      expect(afterTables.has("tel_user_profiles")).toBe(true);
    } finally {
      await db.close();
    }
  });

  it("skips ALTER TABLE ADD COLUMN when remote column already exists", () => {
    const plan = buildCloudflareMigrationPlan(
      ALL_PACKAGE_MIGRATIONS,
      {
        appliedIds: new Set([
          "platform:0001_init",
          "telemetry:0001_init",
          "eval:0001_init",
          "cases:0001_init",
          "rules:0001_init",
          "experiments:0001_init",
        ]),
        existingTables: new Set([MIGRATIONS_TABLE, "projects", "ai_answer_usage_daily"]),
        existingColumnsByTable: new Map([["projects", new Set(["id", "gateway_public_url"])]]),
      },
      NOW,
    );
    expect(plan.needsLedgerTable).toBe(false);
    expect(plan.pendingStepIds).toEqual([
      "platform:0002_search_api_keys",
      "platform:0003_personalization",
      "platform:0004_ranking_personalization",
      "telemetry:0002_tel_events_perf_indexes",
      "telemetry:0003_tel_item_daily_stats",
      "telemetry:0004_tel_user_profiles",
      "eval:0002_eval_personas",
      "cases:0002_personalization_badcase",
      "experiments:0002_exp_events_experiment_occurred_idx",
    ]);
    expect(plan.statements.some((s) => s.includes('ALTER TABLE "projects"'))).toBe(false);
    expect(plan.statements.some((s) => s.includes('CREATE TABLE IF NOT EXISTS "search_api_keys"'))).toBe(true);
  });

  it("exports a full Cloudflare D1 seed SQL including _verqua_migrations ledger rows", async () => {
    const result = await buildCloudflareSeedSql({
      publicUrl: "https://verqua.example.workers.dev",
      now: NOW,
    });
    expect(result.tables).toContain(MIGRATIONS_TABLE);
    expect(result.tables).toContain("search_api_keys");
    expect(result.sql).toContain("platform:0002_search_api_keys");
  });
});
