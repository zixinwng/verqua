import {
  signSessionToken,
  type DomainEventBus,
  type LlmClient,
  type PlatformDatabase,
} from "@verqua/platform";

export const TEST_SESSION_SECRET = "api-test-session-secret-at-least-32-bytes-long";
export const TEST_ENCRYPTION_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

export const TENANT_ID = "ten_api";
export const OWNER_ID = "usr_api_owner";
export const APPROVER_ID = "usr_api_approver";

export async function seedTenant(
  db: PlatformDatabase,
  options: {
    tenantId?: string;
    ownerId?: string;
    enabledModules?: string[];
    withApprover?: boolean;
  } = {},
): Promise<{ tenantId: string; ownerId: string; approverId?: string; token: string }> {
  const tenantId = options.tenantId ?? TENANT_ID;
  const ownerId = options.ownerId ?? OWNER_ID;
  const at = "2026-12-15T00:00:00.000Z";
  await db.run(
    `INSERT INTO tenants (id, slug, name, enabled_modules, settings, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      tenantId,
      tenantId,
      "API Tenant",
      JSON.stringify(
        options.enabledModules ?? ["eval", "cases", "rules", "experiments"],
      ),
      "{}",
      at,
      at,
    ],
  );
  await db.run(
    "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
    [ownerId, `${ownerId}@example.com`, "Owner", "unused", at],
  );
  await db.run(
    "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
    [`mem_${ownerId}`, tenantId, ownerId, "owner", at],
  );
  const token = signSessionToken(
    { userId: ownerId, tenantId, role: "owner" },
    TEST_SESSION_SECRET,
  );
  let approverId: string | undefined;
  if (options.withApprover) {
    approverId = APPROVER_ID;
    await db.run(
      "INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
      [approverId, `${approverId}@example.com`, "Approver", "unused", at],
    );
    await db.run(
      "INSERT INTO memberships (id, tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)",
      [`mem_${approverId}`, tenantId, approverId, "owner", at],
    );
  }
  return { tenantId, ownerId, token, ...(approverId ? { approverId } : {}) };
}

export function makeFakeLlmClient(): LlmClient {
  return {
    provider: "openai_compatible",
    model: "fake-judge",
    async generateStructured<T>(request: { system: string; user: string }) {
      const user = request.user;
      let answer: { grade: number; reason: string; confidence: number; symptom_tags: string[] };
      if (user.includes("新手机") || user.includes("旧手机") || user.includes("耳机")) {
        answer = { grade: 3, reason: "高度相关", confidence: 0.95, symptom_tags: [] };
      } else if (user.includes("手机壳")) {
        answer = { grade: 1, reason: "配件不符", confidence: 0.9, symptom_tags: [] };
      } else {
        answer = { grade: 2, reason: "一般", confidence: 0.8, symptom_tags: [] };
      }
      const raw = JSON.stringify(answer);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const parse = (request as any).parse as ((value: unknown) => T) | undefined;
      return {
        data: parse ? parse(JSON.parse(raw)) : (JSON.parse(raw) as T),
        raw,
        provider: "openai_compatible",
        model: "fake-judge",
        latencyMs: 1,
      };
    },
  };
}

export async function publishAndWait(
  bus: DomainEventBus,
  input: Parameters<DomainEventBus["publish"]>[0],
) {
  const result = await bus.publish(input);
  await new Promise((resolve) => setTimeout(resolve, 10));
  return result;
}
