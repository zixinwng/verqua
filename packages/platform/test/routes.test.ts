import { beforeEach, describe, expect, it } from "vitest";
import {
  createPlatformRoutes,
  hashPassword,
  type PlatformDatabase,
} from "../src/index.js";
import {
  addMember,
  createTestDb,
  seedTenant,
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
  TENANT_ID,
} from "./helpers.js";

interface FetchCall {
  url: string;
  init?: RequestInit;
}

async function setup() {
  const db = await createTestDb();
  await seedTenant(db);
  const password = await hashPassword("owner-pass");
  await db.run("UPDATE users SET password_hash = ? WHERE id = ?", [password, "usr_owner"]);
  await addMember(db, {
    id: "usr_viewer",
    email: "viewer@example.com",
    role: "viewer",
    passwordHash: password,
  });
  const fetchCalls: FetchCall[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    fetchCalls.push({ url, init });
    if (url.includes("fail.example")) {
      return new Response("down", { status: 503 });
    }
    if (url.includes("llm401.example")) {
      return new Response("unauthorized", { status: 401 });
    }
    if (url.includes("llm404.example")) {
      return new Response("missing model", { status: 404 });
    }
    if (url.includes("llm-slow.example")) {
      return await new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        const abort = () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        };
        if (signal?.aborted) {
          abort();
          return;
        }
        signal?.addEventListener("abort", abort, { once: true });
      });
    }
    if (url.includes("llm-network.example")) {
      throw new TypeError("fetch failed");
    }
    if (url.includes("llm-ok.example")) {
      return new Response(JSON.stringify({ choices: [] }), { status: 200 });
    }
    return new Response("ok", { status: 200 });
  };
  const app = createPlatformRoutes({
    db,
    sessionSecret: TEST_SESSION_SECRET,
    encryptionKey: TEST_ENCRYPTION_KEY,
    fetchImpl,
    llmTestTimeoutMs: 25,
  });
  return { db, app, fetchCalls };
}

async function login(
  app: ReturnType<typeof createPlatformRoutes>,
  email: string,
  password: string,
): Promise<string> {
  const response = await app.request("/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { token: string };
  return body.token;
}

function autorized(token: string): { authorization: string } {
  return { authorization: `Bearer ${token}` };
}

function postJson(body: unknown, token?: string) {
  return {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  };
}

function patchJson(body: unknown, token: string) {
  return {
    method: "PATCH",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  };
}

function deleteAuth(token: string) {
  return { method: "DELETE", headers: { authorization: `Bearer ${token}` } };
}

describe("platform HTTP routes", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let ownerToken: string;

  beforeEach(async () => {
    ctx = await setup();
    ownerToken = await login(ctx.app, "usr_owner@example.com", "owner-pass");
  });

  it("logs in, rejects bad credentials, and returns /auth/me", async () => {
    const bad = await ctx.app.request(
      "/auth/login",
      postJson({ email: "usr_owner@example.com", password: "wrong" }),
    );
    expect(bad.status).toBe(401);
    expect(await bad.json()).toEqual({ error: "invalid_credentials" });

    const malformed = await ctx.app.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "not-json",
    });
    expect(malformed.status).toBe(400);

    const unauth = await ctx.app.request("/auth/me");
    expect(unauth.status).toBe(401);

    const me = await ctx.app.request("/auth/me", { headers: autorized(ownerToken) });
    expect(me.status).toBe(200);
    const body = (await me.json()) as {
      auth: { type: string; role: string };
      user: { email: string };
      tenant: { id: string; enabled_modules: string[] };
    };
    expect(body.auth).toMatchObject({ type: "user", role: "owner" });
    expect(body.user.email).toBe("usr_owner@example.com");
    expect(body.tenant.id).toBe(TENANT_ID);
    expect(body.tenant.enabled_modules).toEqual([
      "eval",
      "cases",
      "rules",
      "experiments",
    ]);
  });

  it("reads and updates tenant settings and module switches with RBAC", async () => {
    const tenantBefore = await ctx.app.request("/tenant", {
      headers: autorized(ownerToken),
    });
    expect(tenantBefore.status).toBe(200);

    const patched = await ctx.app.request(
      "/tenant",
      patchJson({ name: "Renamed Tenant", settings: { theme: "dark" } }, ownerToken),
    );
    expect(patched.status).toBe(200);
    expect(await patched.json()).toMatchObject({
      name: "Renamed Tenant",
      settings: { theme: "dark" },
    });

    const modules = await ctx.app.request(
      "/modules",
      patchJson({ enabled_modules: ["eval", "rules"] }, ownerToken),
    );
    expect(modules.status).toBe(410);
    expect(await modules.json()).toEqual({
      error: "module_switches_deprecated",
      replacement: "/v1/platform/projects/:id",
    });

    const viewerToken = await login(ctx.app, "viewer@example.com", "owner-pass");
    const forbidden = await ctx.app.request(
      "/modules",
      patchJson({ enabled_modules: ["eval"] }, viewerToken),
    );
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toMatchObject({ error: "forbidden" });
  });

  it("creates, lists, updates, authenticates and revokes scoped API tokens", async () => {
    const created = await ctx.app.request(
      "/api-tokens",
      postJson(
        {
          name: "ci-token",
          scopes: ["rules:write"],
          expires_at: "2027-01-01T00:00:00.000Z",
        },
        ownerToken,
      ),
    );
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as {
      token: string;
      item: {
        id: string;
        token_prefix: string;
        scopes: string[];
        token_hash?: string;
      };
    };
    expect(createdBody.token.startsWith("vqt_")).toBe(true);
    expect(createdBody.item.scopes).toEqual(["rules:write"]);
    expect(createdBody.item.token_hash).toBeUndefined();
    expect(createdBody.item.token_prefix).toBe(createdBody.token.slice(0, 12));

    const meWithToken = await ctx.app.request("/auth/me", {
      headers: autorized(createdBody.token),
    });
    expect(meWithToken.status).toBe(200);
    expect(
      ((await meWithToken.json()) as { auth: { type: string; scopes: string[] } }).auth,
    ).toMatchObject({ type: "token", scopes: ["rules:write"] });

    const list = await ctx.app.request("/api-tokens", {
      headers: autorized(ownerToken),
    });
    const listText = await list.text();
    expect(listText).toContain("ci-token");
    expect(listText).not.toContain("token_hash");

    const patched = await ctx.app.request(
      `/api-tokens/${createdBody.item.id}`,
      patchJson({ name: "renamed-token", scopes: ["*"] }, ownerToken),
    );
    expect(patched.status).toBe(200);
    expect(await patched.json()).toMatchObject({
      item: { name: "renamed-token", scopes: ["*"] },
    });

    const revoked = await ctx.app.request(
      `/api-tokens/${createdBody.item.id}`,
      deleteAuth(ownerToken),
    );
    expect(revoked.status).toBe(200);
    expect(await revoked.json()).toEqual({ id: createdBody.item.id, revoked: true });

    const afterRevoke = await ctx.app.request("/auth/me", {
      headers: autorized(createdBody.token),
    });
    expect(afterRevoke.status).toBe(401);
  });

  it("manages connectors with secret masking and connection tests", async () => {
    const created = await ctx.app.request(
      "/connectors",
      postJson(
        {
          name: "Demo Search",
          type: "demo",
          config: { index: "products" },
          secrets: { token: "super-secret-token" },
          is_default: true,
        },
        ownerToken,
      ),
    );
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as {
      item: {
        id: string;
        has_secret: boolean;
        is_default: boolean;
        encrypted_secrets?: string;
      };
    };
    expect(createdBody.item.has_secret).toBe(true);
    expect(createdBody.item.is_default).toBe(true);
    expect(createdBody.item.encrypted_secrets).toBeUndefined();
    expect(JSON.stringify(createdBody)).not.toContain("super-secret-token");

    const stored = await ctx.db.get<{ encrypted_secrets: string }>(
      "SELECT encrypted_secrets FROM connectors WHERE id = ?",
      [createdBody.item.id],
    );
    expect(stored!.encrypted_secrets.startsWith("enc:v1:")).toBe(true);
    expect(stored!.encrypted_secrets).not.toContain("super-secret-token");

    const second = await ctx.app.request(
      "/connectors",
      postJson(
        {
          name: "ES",
          type: "rest_json",
          config: { endpoint: "https://search.example/health" },
          secrets: { token: "es-token" },
          is_default: true,
        },
        ownerToken,
      ),
    );
    const secondBody = (await second.json()) as { item: { id: string } };
    const listAfterSecond = (await (
      await ctx.app.request("/connectors", { headers: autorized(ownerToken) })
    ).json()) as { items: Array<{ id: string; is_default: boolean; has_secret: boolean }> };
    expect(listAfterSecond.items).toHaveLength(2);
    expect(listAfterSecond.items.find((item) => item.id === createdBody.item.id)?.is_default).toBe(
      false,
    );
    expect(listAfterSecond.items.find((item) => item.id === secondBody.item.id)?.is_default).toBe(
      true,
    );

    const patched = await ctx.app.request(
      `/connectors/${createdBody.item.id}`,
      patchJson({ name: "Demo Renamed", config: { index: "catalog" } }, ownerToken),
    );
    expect(patched.status).toBe(200);
    expect(await patched.json()).toMatchObject({
      item: { name: "Demo Renamed", config: { index: "catalog" }, has_secret: true },
    });

    const demoTest = await ctx.app.request(
      `/connectors/${createdBody.item.id}/test`,
      { method: "POST", headers: autorized(ownerToken) },
    );
    expect(demoTest.status).toBe(200);
    expect(await demoTest.json()).toMatchObject({ ok: true, type: "demo" });

    const restTest = await ctx.app.request(
      `/connectors/${secondBody.item.id}/test`,
      { method: "POST", headers: autorized(ownerToken) },
    );
    expect(restTest.status).toBe(200);
    expect(await restTest.json()).toMatchObject({ ok: true, status: 200 });
    const call = ctx.fetchCalls.find((item) => item.url === "https://search.example/health");
    expect(call).toBeDefined();
    expect((call!.init?.headers as Record<string, string>).authorization).toBe(
      "Bearer es-token",
    );

    const failing = await ctx.app.request(
      "/connectors",
      postJson(
        {
          name: "Broken",
          type: "elasticsearch",
          config: { endpoint: "https://fail.example" },
        },
        ownerToken,
      ),
    );
    const failingBody = (await failing.json()) as { item: { id: string } };
    const failTest = await ctx.app.request(
      `/connectors/${failingBody.item.id}/test`,
      { method: "POST", headers: autorized(ownerToken) },
    );
    expect(failTest.status).toBe(200);
    expect(await failTest.json()).toMatchObject({ ok: false, status: 503 });

    const invalid = await ctx.app.request(
      "/connectors",
      postJson({ name: "Bad", type: "unknown" }, ownerToken),
    );
    expect(invalid.status).toBe(400);

    const removed = await ctx.app.request(
      `/connectors/${createdBody.item.id}`,
      deleteAuth(ownerToken),
    );
    expect(removed.status).toBe(200);
    const missing = await ctx.app.request(`/connectors/${createdBody.item.id}`, {
      headers: autorized(ownerToken),
    });
    expect(missing.status).toBe(404);
  });

  it("manages LLM providers with API key masking and single default", async () => {
    const created = await ctx.app.request(
      "/llm-providers",
      postJson(
        {
          name: "OpenAI Judge",
          kind: "openai_compatible",
          base_url: "https://api.example/v1",
          model: "gpt-4o-mini",
          api_key: "sk-super-secret",
          is_default: true,
        },
        ownerToken,
      ),
    );
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as {
      item: {
        id: string;
        has_api_key: boolean;
        encrypted_api_key?: string;
        is_default: boolean;
      };
    };
    expect(createdBody.item.has_api_key).toBe(true);
    expect(createdBody.item.encrypted_api_key).toBeUndefined();
    expect(JSON.stringify(createdBody)).not.toContain("sk-super-secret");

    const stored = await ctx.db.get<{ encrypted_api_key: string }>(
      "SELECT encrypted_api_key FROM llm_providers WHERE id = ?",
      [createdBody.item.id],
    );
    expect(stored!.encrypted_api_key.startsWith("enc:v1:")).toBe(true);

    const second = await ctx.app.request(
      "/llm-providers",
      postJson(
        {
          name: "Workers AI",
          kind: "workers_ai",
          model: "@cf/meta/llama-3.1-8b-instruct",
          is_default: true,
        },
        ownerToken,
      ),
    );
    expect(second.status).toBe(201);
    const secondBody = (await second.json()) as {
      item: { id: string; has_api_key: boolean };
    };
    expect(secondBody.item.has_api_key).toBe(false);

    const list = (await (
      await ctx.app.request("/llm-providers", { headers: autorized(ownerToken) })
    ).json()) as { items: Array<{ id: string; is_default: boolean }> };
    expect(list.items).toHaveLength(2);
    expect(list.items.find((item) => item.id === createdBody.item.id)?.is_default).toBe(false);
    expect(list.items.find((item) => item.id === secondBody.item.id)?.is_default).toBe(true);

    const patched = await ctx.app.request(
      `/llm-providers/${createdBody.item.id}`,
      patchJson({ model: "gpt-4.1-mini", api_key: "sk-rotated" }, ownerToken),
    );
    expect(patched.status).toBe(200);
    expect(await patched.json()).toMatchObject({
      item: { model: "gpt-4.1-mini", has_api_key: true },
    });
    const rotated = await ctx.db.get<{ encrypted_api_key: string }>(
      "SELECT encrypted_api_key FROM llm_providers WHERE id = ?",
      [createdBody.item.id],
    );
    expect(rotated!.encrypted_api_key).not.toBe(stored!.encrypted_api_key);

    const invalid = await ctx.app.request(
      "/llm-providers",
      postJson({ name: "Bad", kind: "other", model: "m" }, ownerToken),
    );
    expect(invalid.status).toBe(400);

    const removed = await ctx.app.request(
      `/llm-providers/${secondBody.item.id}`,
      deleteAuth(ownerToken),
    );
    expect(removed.status).toBe(200);
  });

  it("auto-defaults the first usable LLM provider and promotes a replacement when the default is removed", async () => {
    const incomplete = await ctx.app.request(
      "/llm-providers",
      postJson(
        {
          name: "Incomplete",
          kind: "openai_compatible",
          base_url: "https://api.example/v1",
          model: "gpt-4o-mini",
          is_default: false,
        },
        ownerToken,
      ),
    );
    expect(incomplete.status).toBe(201);
    const incompleteBody = (await incomplete.json()) as {
      item: { id: string; is_default: boolean };
    };
    expect(incompleteBody.item.is_default).toBe(false);

    const completed = await ctx.app.request(
      `/llm-providers/${incompleteBody.item.id}`,
      patchJson({ api_key: "sk-first" }, ownerToken),
    );
    expect(completed.status).toBe(200);
    const completedBody = (await completed.json()) as {
      item: { is_default: boolean };
    };
    expect(completedBody.item.is_default).toBe(true);

    const second = await ctx.app.request(
      "/llm-providers",
      postJson(
        {
          name: "Second",
          kind: "openai_compatible",
          base_url: "https://api.example/v1",
          model: "gpt-4.1-mini",
          api_key: "sk-second",
          is_default: false,
        },
        ownerToken,
      ),
    );
    expect(second.status).toBe(201);
    const secondBody = (await second.json()) as {
      item: { id: string; is_default: boolean };
    };
    expect(secondBody.item.is_default).toBe(false);

    const removed = await ctx.app.request(
      `/llm-providers/${incompleteBody.item.id}`,
      deleteAuth(ownerToken),
    );
    expect(removed.status).toBe(200);
    const list = (await (
      await ctx.app.request("/llm-providers", { headers: autorized(ownerToken) })
    ).json()) as { items: Array<{ id: string; is_default: boolean }> };
    expect(list.items.find((item) => item.id === secondBody.item.id)?.is_default).toBe(true);
  });

  it("tests LLM provider connectivity with a minimal probe and maps failures", async () => {
    async function createProvider(body: Record<string, unknown>) {
      const response = await ctx.app.request(
        "/llm-providers",
        postJson(body, ownerToken),
      );
      expect(response.status).toBe(201);
      return ((await response.json()) as { item: { id: string } }).item;
    }

    const okProvider = await createProvider({
      name: "Probe OK",
      kind: "openai_compatible",
      base_url: "https://llm-ok.example/v1/",
      model: "gpt-probe",
      api_key: "sk-probe-secret",
    });

    const callsBefore = ctx.fetchCalls.length;
    const unauth = await ctx.app.request(`/llm-providers/${okProvider.id}/test`, {
      method: "POST",
    });
    expect(unauth.status).toBe(401);
    const viewerToken = await login(ctx.app, "viewer@example.com", "owner-pass");
    const forbidden = await ctx.app.request(`/llm-providers/${okProvider.id}/test`, {
      method: "POST",
      headers: autorized(viewerToken),
    });
    expect(forbidden.status).toBe(403);
    expect(ctx.fetchCalls).toHaveLength(callsBefore);

    const missing = await ctx.app.request("/llm-providers/llm_missing/test", {
      method: "POST",
      headers: autorized(ownerToken),
    });
    expect(missing.status).toBe(404);

    const ok = await ctx.app.request(`/llm-providers/${okProvider.id}/test`, {
      method: "POST",
      headers: autorized(ownerToken),
    });
    expect(ok.status).toBe(200);
    const okBody = (await ok.json()) as {
      ok: boolean;
      latency_ms: number;
      model: string;
      status: number;
    };
    expect(okBody).toMatchObject({
      ok: true,
      model: "gpt-probe",
      status: 200,
    });
    expect(typeof okBody.latency_ms).toBe("number");
    expect(okBody.latency_ms).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(okBody)).not.toContain("sk-probe-secret");
    const probeCall = ctx.fetchCalls[ctx.fetchCalls.length - 1]!;
    expect(probeCall.url).toBe("https://llm-ok.example/v1/chat/completions");
    expect(probeCall.init?.method).toBe("POST");
    expect((probeCall.init?.headers as Record<string, string>).authorization).toBe(
      "Bearer sk-probe-secret",
    );
    expect(
      (probeCall.init?.headers as Record<string, string>)["x-opencode-session"],
    ).toBeUndefined();
    const probeBody = JSON.parse(String(probeCall.init?.body)) as {
      model: string;
      max_tokens: number;
      messages: Array<{ role: string; content: string }>;
    };
    expect(probeBody.model).toBe("gpt-probe");
    expect(probeBody.max_tokens).toBe(1);
    expect(probeBody.messages).toHaveLength(1);

    const opencodeProvider = await createProvider({
      name: "OpenCode Go",
      kind: "openai_compatible",
      base_url: "https://opencode.ai/inference/go/openai/v1",
      model: "deepseek-v4.1-flash",
      api_key: "oc_sk_probe",
    });
    const opencodeResponse = await ctx.app.request(
      `/llm-providers/${opencodeProvider.id}/test`,
      { method: "POST", headers: autorized(ownerToken) },
    );
    expect(opencodeResponse.status).toBe(200);
    expect(await opencodeResponse.json()).toMatchObject({
      ok: true,
      model: "deepseek-v4.1-flash",
      status: 200,
    });
    const opencodeCall = ctx.fetchCalls[ctx.fetchCalls.length - 1]!;
    expect(opencodeCall.url).toBe(
      "https://opencode.ai/inference/go/openai/v1/chat/completions",
    );
    expect(
      (opencodeCall.init?.headers as Record<string, string>)["x-opencode-session"],
    ).toMatch(/^ses_[0-9a-f]+$/u);

    const incomplete = await createProvider({
      name: "Probe Missing Key",
      kind: "openai_compatible",
      base_url: "https://llm-ok.example/v1",
      model: "gpt-probe",
    });
    const incompleteResponse = await ctx.app.request(
      `/llm-providers/${incomplete.id}/test`,
      { method: "POST", headers: autorized(ownerToken) },
    );
    expect(incompleteResponse.status).toBe(200);
    expect(await incompleteResponse.json()).toMatchObject({
      ok: false,
      latency_ms: 0,
      model: "gpt-probe",
      error: "invalid_config",
    });

    const unauthorizedProvider = await createProvider({
      name: "Probe 401",
      kind: "openai_compatible",
      base_url: "https://llm401.example/v1",
      model: "gpt-probe",
      api_key: "sk-bad",
    });
    const unauthorizedResponse = await ctx.app.request(
      `/llm-providers/${unauthorizedProvider.id}/test`,
      { method: "POST", headers: autorized(ownerToken) },
    );
    expect(unauthorizedResponse.status).toBe(200);
    expect(await unauthorizedResponse.json()).toMatchObject({
      ok: false,
      model: "gpt-probe",
      error: "invalid_api_key",
      status: 401,
    });

    const missingModelProvider = await createProvider({
      name: "Probe 404",
      kind: "openai_compatible",
      base_url: "https://llm404.example/v1",
      model: "missing-model",
      api_key: "sk-good",
    });
    const missingModelResponse = await ctx.app.request(
      `/llm-providers/${missingModelProvider.id}/test`,
      { method: "POST", headers: autorized(ownerToken) },
    );
    expect(missingModelResponse.status).toBe(200);
    expect(await missingModelResponse.json()).toMatchObject({
      ok: false,
      model: "missing-model",
      error: "model_not_found",
      status: 404,
    });

    const slowProvider = await createProvider({
      name: "Probe Timeout",
      kind: "openai_compatible",
      base_url: "https://llm-slow.example/v1",
      model: "slow-model",
      api_key: "sk-good",
    });
    const timeoutResponse = await ctx.app.request(
      `/llm-providers/${slowProvider.id}/test`,
      { method: "POST", headers: autorized(ownerToken) },
    );
    expect(timeoutResponse.status).toBe(200);
    const timeoutBody = (await timeoutResponse.json()) as {
      ok: boolean;
      model: string;
      error: string;
      status?: number;
    };
    expect(timeoutBody).toMatchObject({
      ok: false,
      model: "slow-model",
      error: "timeout",
    });
    expect(timeoutBody.status).toBeUndefined();

    const networkProvider = await createProvider({
      name: "Probe Network",
      kind: "openai_compatible",
      base_url: "https://llm-network.example/v1",
      model: "network-model",
      api_key: "sk-good",
    });
    const networkResponse = await ctx.app.request(
      `/llm-providers/${networkProvider.id}/test`,
      { method: "POST", headers: autorized(ownerToken) },
    );
    expect(networkResponse.status).toBe(200);
    expect(await networkResponse.json()).toMatchObject({
      ok: false,
      model: "network-model",
      error: "connection_failed",
    });

    const workersProvider = await createProvider({
      name: "Workers Probe",
      kind: "workers_ai",
      model: "@cf/meta/llama-3.1-8b-instruct",
    });
    const workersCallsBefore = ctx.fetchCalls.length;
    const workersResponse = await ctx.app.request(
      `/llm-providers/${workersProvider.id}/test`,
      { method: "POST", headers: autorized(ownerToken) },
    );
    expect(workersResponse.status).toBe(200);
    expect(await workersResponse.json()).toMatchObject({
      ok: false,
      latency_ms: 0,
      model: "@cf/meta/llama-3.1-8b-instruct",
      error: "binding_not_configured",
    });
    expect(ctx.fetchCalls).toHaveLength(workersCallsBefore);
  });

  it("manages outbound webhooks with secret masking", async () => {
    const created = await ctx.app.request(
      "/outbound-webhooks",
      postJson(
        {
          name: "CaseLoop Hook",
          url: "https://hooks.example/caseloop",
          events: ["eval.round.completed", "cases.cluster.handoff"],
          secret: "whsec_test",
        },
        ownerToken,
      ),
    );
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as {
      item: {
        id: string;
        has_secret: boolean;
        events: string[];
        encrypted_secret?: string;
      };
    };
    expect(createdBody.item.has_secret).toBe(true);
    expect(createdBody.item.encrypted_secret).toBeUndefined();
    expect(createdBody.item.events).toEqual(["eval.round.completed", "cases.cluster.handoff"]);
    expect(JSON.stringify(createdBody)).not.toContain("whsec_test");

    const stored = await ctx.db.get<{ encrypted_secret: string }>(
      "SELECT encrypted_secret FROM outbound_webhooks WHERE id = ?",
      [createdBody.item.id],
    );
    expect(stored!.encrypted_secret.startsWith("enc:v1:")).toBe(true);

    const patched = await ctx.app.request(
      `/outbound-webhooks/${createdBody.item.id}`,
      patchJson({ enabled: false, events: ["*"], secret: "whsec_rotated" }, ownerToken),
    );
    expect(patched.status).toBe(200);
    expect(await patched.json()).toMatchObject({
      item: { enabled: false, events: ["*"], has_secret: true },
    });

    const list = await ctx.app.request("/outbound-webhooks", {
      headers: autorized(ownerToken),
    });
    const listBody = (await list.json()) as {
      items: Array<{ id: string; has_secret: boolean }>;
    };
    expect(listBody.items).toHaveLength(1);
    expect(listBody.items[0]!.has_secret).toBe(true);

    const invalid = await ctx.app.request(
      "/outbound-webhooks",
      postJson({ name: "Bad", url: "ftp://nope", events: [], secret: "s" }, ownerToken),
    );
    expect(invalid.status).toBe(400);

    const removed = await ctx.app.request(
      `/outbound-webhooks/${createdBody.item.id}`,
      deleteAuth(ownerToken),
    );
    expect(removed.status).toBe(200);
  });

  it("enforces viewer RBAC and exposes filtered audit logs to admins", async () => {
    const viewerToken = await login(ctx.app, "viewer@example.com", "owner-pass");
    expect(
      (
        await ctx.app.request("/connectors", {
          headers: autorized(viewerToken),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await ctx.app.request(
          "/connectors",
          postJson({ name: "Nope", type: "demo" }, viewerToken),
        )
      ).status,
    ).toBe(403);
    expect(
      (await ctx.app.request("/api-tokens", { headers: autorized(viewerToken) })).status,
    ).toBe(403);
    expect(
      (await ctx.app.request("/audit-logs", { headers: autorized(viewerToken) })).status,
    ).toBe(403);

    await ctx.app.request(
      "/connectors",
      postJson({ name: "Audited", type: "demo", config: {} }, ownerToken),
    );
    await ctx.app.request(
      "/outbound-webhooks",
      postJson(
        {
          name: "Audited Hook",
          url: "https://hooks.example/audit",
          events: ["*"],
          secret: "whsec_audit",
        },
        ownerToken,
      ),
    );
    const auditRes = await ctx.app.request("/audit-logs", {
      headers: autorized(ownerToken),
    });
    expect(auditRes.status).toBe(200);
    const auditBody = (await auditRes.json()) as {
      items: Array<{ action: string; resource_type: string; detail: unknown }>;
    };
    const actions = auditBody.items.map((item) => item.action);
    expect(actions).toContain("connector.created");
    expect(actions).toContain("outbound_webhook.created");
    const connectorAudit = auditBody.items.find((item) => item.action === "connector.created");
    expect(connectorAudit?.detail).toMatchObject({ type: "demo" });
    expect(JSON.stringify(auditBody)).not.toContain("whsec_audit");

    const filtered = await ctx.app.request("/audit-logs?action=connector.created&limit=1", {
      headers: autorized(ownerToken),
    });
    const filteredBody = (await filtered.json()) as {
      items: Array<{ action: string }>;
      limit: number;
    };
    expect(filteredBody.limit).toBe(1);
    expect(filteredBody.items).toHaveLength(1);
    expect(filteredBody.items[0]!.action).toBe("connector.created");
  });

  it("isolates tenant resources", async () => {
    await ctx.db.run(
      "INSERT INTO tenants (id, slug, name, enabled_modules, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [
        "ten_other",
        "other",
        "Other",
        '["eval"]',
        "{}",
        "2026-12-15T00:00:00.000Z",
        "2026-12-15T00:00:00.000Z",
      ],
    );
    const otherHash = await hashPassword("other-pass");
    await addMember(ctx.db, {
      id: "usr_other",
      tenantId: "ten_other",
      email: "other@example.com",
      role: "owner",
      passwordHash: otherHash,
    });
    const otherToken = await login(ctx.app, "other@example.com", "other-pass");

    await ctx.app.request(
      "/connectors",
      postJson({ name: "Tenant One Connector", type: "demo" }, ownerToken),
    );
    const otherList = (await (
      await ctx.app.request("/connectors", { headers: autorized(otherToken) })
    ).json()) as { items: unknown[] };
    expect(otherList.items).toEqual([]);

    const otherLogin = await ctx.app.request("/auth/me", {
      headers: autorized(otherToken),
    });
    const meBody = (await otherLogin.json()) as { tenant: { id: string; enabled_modules: string[] } };
    expect(meBody.tenant).toMatchObject({ id: "ten_other", enabled_modules: ["eval"] });
  });

  it("manages Search Projects lifecycle, default switching, connector bindings, and connector deletion guard", async () => {
    const viewerToken = await login(ctx.app, "viewer@example.com", "owner-pass");

    // Viewer cannot create projects
    const forbidden = await ctx.app.request(
      "/projects",
      postJson({ name: "Main Search", slug: "main-search" }, viewerToken),
    );
    expect(forbidden.status).toBe(403);

    // Create two connectors in current tenant
    const primaryRes = await ctx.app.request(
      "/connectors",
      postJson({ name: "Primary ES", type: "demo", is_default: true }, ownerToken),
    );
    expect(primaryRes.status).toBe(201);
    const primaryConn = ((await primaryRes.json()) as { item: { id: string } }).item;

    const stagingRes = await ctx.app.request(
      "/connectors",
      postJson({ name: "Staging ES", type: "demo" }, ownerToken),
    );
    expect(stagingRes.status).toBe(201);
    const stagingConn = ((await stagingRes.json()) as { item: { id: string } }).item;

    // Create first project as default
    const createMain = await ctx.app.request(
      "/projects",
      postJson(
        {
          name: "主搜",
          slug: "main-search",
          description: "Main search app",
          primary_connector_id: primaryConn.id,
          staging_connector_id: stagingConn.id,
          field_mapping: { title: "title", price: "price" },
          is_default: true,
        },
        ownerToken,
      ),
    );
    expect(createMain.status).toBe(201);
    const mainProj = ((await createMain.json()) as {
      item: {
        id: string;
        slug: string;
        is_default: boolean;
        primary_connector_id: string;
        staging_connector_id: string;
        field_mapping: Record<string, unknown>;
      };
    }).item;
    expect(mainProj.slug).toBe("main-search");
    expect(mainProj.is_default).toBe(true);
    expect(mainProj.primary_connector_id).toBe(primaryConn.id);
    expect(mainProj.staging_connector_id).toBe(stagingConn.id);
    expect(mainProj.field_mapping).toEqual({ title: "title", price: "price" });

    // Duplicate slug rejected with 409
    const dupSlug = await ctx.app.request(
      "/projects",
      postJson({ name: "Duplicate", slug: "main-search" }, ownerToken),
    );
    expect(dupSlug.status).toBe(409);
    expect(await dupSlug.json()).toMatchObject({ error: "project_slug_conflict" });

    // Foreign or unknown connector rejected with 404
    const badConn = await ctx.app.request(
      "/projects",
      postJson(
        { name: "Bad", slug: "bad-proj", primary_connector_id: "con_nonexistent" },
        ownerToken,
      ),
    );
    expect(badConn.status).toBe(404);
    expect(await badConn.json()).toMatchObject({ error: "connector_not_found" });

    // Connector referenced by project cannot be deleted
    const delConnBlocked = await ctx.app.request(
      `/connectors/${primaryConn.id}`,
      deleteAuth(ownerToken),
    );
    expect(delConnBlocked.status).toBe(409);
    expect(await delConnBlocked.json()).toMatchObject({
      error: "connector_in_use",
      project_ids: [mainProj.id],
    });

    // Cannot archive or delete the default project while it is default
    const archiveDefault = await ctx.app.request(
      `/projects/${mainProj.id}`,
      patchJson({ status: "archived" }, ownerToken),
    );
    expect(archiveDefault.status).toBe(409);
    expect(await archiveDefault.json()).toMatchObject({ error: "default_project_protected" });

    const deleteDefault = await ctx.app.request(
      `/projects/${mainProj.id}`,
      deleteAuth(ownerToken),
    );
    expect(deleteDefault.status).toBe(409);
    expect(await deleteDefault.json()).toMatchObject({ error: "default_project_protected" });

    // Create second project and switch default to it
    const createShop = await ctx.app.request(
      "/projects",
      postJson({ name: "商家搜索", slug: "shop-search", is_default: true }, ownerToken),
    );
    expect(createShop.status).toBe(201);
    const shopProj = ((await createShop.json()) as { item: { id: string; is_default: boolean } })
      .item;
    expect(shopProj.is_default).toBe(true);

    // GET /projects/:slug resolves by slug as well as id
    const getBySlug = await ctx.app.request("/projects/shop-search", {
      headers: autorized(viewerToken),
    });
    expect(getBySlug.status).toBe(200);
    expect(await getBySlug.json()).toMatchObject({ item: { id: shopProj.id, slug: "shop-search" } });

    const listRes = await ctx.app.request("/projects", { headers: autorized(viewerToken) });
    expect(listRes.status).toBe(200);
    const listed = ((await listRes.json()) as {
      items: Array<{ id: string; is_default: boolean }>;
    }).items;
    expect(listed).toHaveLength(2);
    expect(listed[0]!.id).toBe(shopProj.id);
    expect(listed[0]!.is_default).toBe(true);
    expect(listed.find((p) => p.id === mainProj.id)?.is_default).toBe(false);

    // Now mainProj is no longer default, so it can be deleted, freeing primaryConn
    const delMain = await ctx.app.request(`/projects/${mainProj.id}`, deleteAuth(ownerToken));
    expect(delMain.status).toBe(200);

    const delConnOk = await ctx.app.request(
      `/connectors/${primaryConn.id}`,
      deleteAuth(ownerToken),
    );
    expect(delConnOk.status).toBe(200);
  });

  it("manages project ai_capabilities defaults, partial PATCH, validation, and audit logs", async () => {
    const createRes = await ctx.app.request(
      "/projects",
      postJson({ name: "AI Project", slug: "ai-proj" }, ownerToken),
    );
    expect(createRes.status).toBe(201);
    const created = (
      (await createRes.json()) as {
        item: {
          id: string;
          ai_capabilities: Record<string, boolean>;
        };
      }
    ).item;
    expect(created.ai_capabilities).toEqual({
      enabled: true,
      autopilot: true,
      diagnosis: true,
      eval_assist: true,
      experiment_assist: true,
      search_ai_answer: false,
    });

    const invalidCreate = await ctx.app.request(
      "/projects",
      postJson(
        { name: "Bad AI", slug: "bad-ai", ai_capabilities: { unknown_key: false } },
        ownerToken,
      ),
    );
    expect(invalidCreate.status).toBe(400);
    expect(await invalidCreate.json()).toEqual({
      error: "invalid_request",
      field: "ai_capabilities",
    });

    const invalidType = await ctx.app.request(
      `/projects/${created.id}`,
      patchJson({ ai_capabilities: { autopilot: "no" } }, ownerToken),
    );
    expect(invalidType.status).toBe(400);
    expect(await invalidType.json()).toEqual({
      error: "invalid_request",
      field: "ai_capabilities",
    });

    const patchRes = await ctx.app.request(
      `/projects/${created.id}`,
      patchJson({ ai_capabilities: { autopilot: false } }, ownerToken),
    );
    expect(patchRes.status).toBe(200);
    const patched = (
      (await patchRes.json()) as { item: { ai_capabilities: Record<string, boolean> } }
    ).item;
    expect(patched.ai_capabilities).toEqual({
      enabled: true,
      autopilot: false,
      diagnosis: true,
      eval_assist: true,
      experiment_assist: true,
      search_ai_answer: false,
    });

    const audits = await ctx.app.request(
      "/audit-logs?action=project.ai_capabilities_updated",
      { headers: autorized(ownerToken) },
    );
    expect(audits.status).toBe(200);
    const auditBody = (await audits.json()) as {
      items: Array<{ action: string; resource_id: string; detail: { before: unknown; after: unknown } }>;
    };
    expect(auditBody.items).toHaveLength(1);
    expect(auditBody.items[0]!.resource_id).toBe(created.id);
    expect(auditBody.items[0]!.detail).toMatchObject({
      project_id: created.id,
      before: { enabled: true, autopilot: true, diagnosis: true, eval_assist: true, experiment_assist: true, search_ai_answer: false },
      after: { enabled: true, autopilot: false, diagnosis: true, eval_assist: true, experiment_assist: true, search_ai_answer: false },
    });
  });
});
