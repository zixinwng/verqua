import { hashPassword, randomId, type PlatformDatabase } from "@verqua/platform";

export const DEMO_TENANT_SLUG = "demo";
export const DEMO_TENANT_NAME = "Verqua Demo";
export const DEMO_ADMIN_EMAIL = "admin@verqua.dev";
export const DEMO_REVIEWER_EMAIL = "reviewer@verqua.dev";
export const DEMO_PASSWORD = "verqua123";
export const DEMO_ADMIN_PASSWORD = DEMO_PASSWORD;
export const DEMO_ENABLED_MODULES = ["eval", "cases", "rules", "experiments"] as const;
export const DEMO_CONNECTOR_URL = process.env.DEMO_SEARCH_URL ?? "http://127.0.0.1:7801";

export interface SeedDemoOptions {
  now?: () => Date;
  demoSearchUrl?: string;
}

export interface SeedDemoResult {
  seeded: boolean;
  tenantId: string;
  demoSearchUrl: string;
}

interface DemoConnectorConfig {
  baseUrl: string;
  mode: "http";
}

/**
 * Idempotently creates the local demo tenant, its admin/reviewer accounts and
 * the default demo search connector. Existing demo data is never overwritten.
 */
export async function seedDemoData(
  db: PlatformDatabase,
  options: SeedDemoOptions = {},
): Promise<SeedDemoResult> {
  const demoSearchUrl =
    options.demoSearchUrl ?? process.env.DEMO_SEARCH_URL ?? DEMO_CONNECTOR_URL;
  const existing = await db.get<{ id: string }>(
    "SELECT id FROM tenants WHERE slug = ?",
    [DEMO_TENANT_SLUG],
  );
  if (existing) {
    return { seeded: false, tenantId: existing.id, demoSearchUrl };
  }

  const now = options.now ?? (() => new Date());
  const at = now().toISOString();
  const tenantId = randomId("ten");
  const adminId = randomId("usr");
  const reviewerId = randomId("usr");
  const connectorId = randomId("con");
  const adminPasswordHash = await hashPassword(DEMO_ADMIN_PASSWORD);
  const reviewerPasswordHash = await hashPassword(DEMO_PASSWORD);

  await db.transaction(async (tx) => {
    await tx.run(
      `INSERT INTO tenants (id, slug, name, enabled_modules, settings, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        tenantId,
        DEMO_TENANT_SLUG,
        DEMO_TENANT_NAME,
        JSON.stringify(DEMO_ENABLED_MODULES),
        "{}",
        at,
        at,
      ],
    );
    await tx.run(
      "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
      [adminId, DEMO_ADMIN_EMAIL, "Demo Admin", adminPasswordHash, at],
    );
    await tx.run(
      "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
      [reviewerId, DEMO_REVIEWER_EMAIL, "Demo Reviewer", reviewerPasswordHash, at],
    );
    await tx.run(
      "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
      [randomId("mem"), tenantId, adminId, "owner", at],
    );
    await tx.run(
      "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
      [randomId("mem"), tenantId, reviewerId, "editor", at],
    );
    const connectorConfig: DemoConnectorConfig = {
      baseUrl: demoSearchUrl,
      mode: "http",
    };
    await tx.run(
      `INSERT INTO connectors
        (id, tenant_id, name, type, config_json, encrypted_secrets, is_default, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        connectorId,
        tenantId,
        "Demo Search",
        "demo",
        JSON.stringify(connectorConfig),
        null,
        true,
        at,
        at,
      ],
    );
  });

  return { seeded: true, tenantId, demoSearchUrl };
}

export const seedDemo = seedDemoData;
