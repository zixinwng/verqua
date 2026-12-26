import { beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import {
  createEncryption,
  decryptSecret,
  DecryptionError,
  encryptSecret,
  EncryptionFormatError,
  EncryptionKeyError,
  generateApiToken,
  hashApiToken,
  hashPassword,
  importEncryptionKey,
  isEncryptedSecret,
  parseTokenScopes,
  requireAuth,
  requireModule,
  requireRole,
  requireScope,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
  type PlatformDatabase,
  type PlatformEnv,
} from "../src/index.js";
import {
  addMember,
  createTestDb,
  seedTenant,
  TEST_ENCRYPTION_KEY,
  TEST_SESSION_SECRET,
  TENANT_ID,
  VIEWER_ID,
} from "./helpers.js";

const BASE64_KEY = "ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8=";
const HEX_KEY = "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f";

describe("AES-256-GCM secret encryption", () => {
  it("round-trips with hex and base64 keys and uses randomized IVs", async () => {
    const hexEnvelope = await encryptSecret(HEX_KEY, "héllo-secret-🔐");
    const base64Envelope = await encryptSecret(BASE64_KEY, "héllo-secret-🔐");
    expect(isEncryptedSecret(hexEnvelope)).toBe(true);
    expect(hexEnvelope.startsWith("enc:v1:")).toBe(true);
    await expect(decryptSecret(HEX_KEY, hexEnvelope)).resolves.toBe("héllo-secret-🔐");
    await expect(decryptSecret(BASE64_KEY, base64Envelope)).resolves.toBe("héllo-secret-🔐");
    const again = await encryptSecret(HEX_KEY, "héllo-secret-🔐");
    expect(again).not.toBe(hexEnvelope);
    const key = await importEncryptionKey(TEST_ENCRYPTION_KEY);
    const cipher = await createEncryption(TEST_ENCRYPTION_KEY);
    const envelope = await cipher.encrypt("bound-cipher");
    await expect(decryptSecret(key, envelope)).resolves.toBe("bound-cipher");
    await expect(cipher.decrypt(envelope)).resolves.toBe("bound-cipher");
  });

  it("fails closed on tampering, wrong key, and malformed envelopes", async () => {
    const envelope = await encryptSecret(HEX_KEY, "top-secret");
    await expect(decryptSecret(BASE64_KEY, envelope)).rejects.toBeInstanceOf(DecryptionError);
    const pieces = envelope.split(":");
    const cipherBytes = pieces[3]!;
    const tampered = `${pieces[0]}:${pieces[1]}:${pieces[2]}:${cipherBytes.slice(0, -2)}xx`;
    await expect(decryptSecret(HEX_KEY, tampered)).rejects.toThrow();
    await expect(decryptSecret(HEX_KEY, "not-encrypted")).rejects.toBeInstanceOf(
      EncryptionFormatError,
    );
    await expect(decryptSecret(HEX_KEY, "enc:v1:bad")).rejects.toBeInstanceOf(
      EncryptionFormatError,
    );
  });

  it("rejects invalid key material", async () => {
    await expect(encryptSecret("short", "x")).rejects.toBeInstanceOf(EncryptionKeyError);
    await expect(encryptSecret("zzzz", "x")).rejects.toBeInstanceOf(EncryptionKeyError);
    await expect(encryptSecret(new Uint8Array(31), "x")).rejects.toBeInstanceOf(
      EncryptionKeyError,
    );
  });
});

describe("passwords and tokens", () => {
  it("hashes and verifies passwords with WebCrypto PBKDF2", async () => {
    const hash = await hashPassword("correct horse battery staple");
    expect(hash.startsWith("pbkdf2$sha256$")).toBe(true);
    await expect(verifyPassword("correct horse battery staple", hash)).resolves.toBe(true);
    await expect(verifyPassword("wrong", hash)).resolves.toBe(false);
    await expect(verifyPassword("x", "garbage")).resolves.toBe(false);
    await expect(verifyPassword("x", "pbkdf2$sha256$0$YQ==$Yg==")).resolves.toBe(false);
  });

  it("uses the cheap demo work factor only when VERQUA_DEMO_MODE is enabled", async () => {
    const previous = process.env.VERQUA_DEMO_MODE;
    try {
      process.env.VERQUA_DEMO_MODE = "true";
      const demoHash = await hashPassword("demo-pass1");
      expect(demoHash.startsWith("pbkdf2$sha256$1000$")).toBe(true);
      await expect(verifyPassword("demo-pass1", demoHash)).resolves.toBe(true);

      delete process.env.VERQUA_DEMO_MODE;
      const strongHash = await hashPassword("demo-pass1");
      expect(strongHash.startsWith("pbkdf2$sha256$120000$")).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.VERQUA_DEMO_MODE;
      else process.env.VERQUA_DEMO_MODE = previous;
    }
  });

  it("generates API tokens, hashes them, and parses scopes", () => {
    const generated = generateApiToken();
    expect(generated.token.startsWith("vqt_")).toBe(true);
    expect(generated.tokenPrefix).toBe(generated.token.slice(0, 12));
    expect(generated.tokenHash).toBe(hashApiToken(generated.token));
    expect(generated.tokenHash).not.toBe(generated.token);
    expect(parseTokenScopes('["rules:write","*"]')).toEqual(["rules:write", "*"]);
    expect(parseTokenScopes("not-json")).toEqual([]);
    expect(parseTokenScopes(null)).toEqual([]);
  });

  it("signs and verifies HMAC session tokens with expiry checks", () => {
    const now = new Date("2026-12-15T00:00:00.000Z");
    const token = signSessionToken(
      { userId: "u1", tenantId: TENANT_ID, role: "admin" },
      TEST_SESSION_SECRET,
      { now, ttlSeconds: 60 },
    );
    expect(token.startsWith("vqsess.")).toBe(true);
    const claims = verifySessionToken(token, TEST_SESSION_SECRET, new Date(now.getTime() + 30_000));
    expect(claims).toMatchObject({
      sub: "u1",
      tenantId: TENANT_ID,
      role: "admin",
      exp: Math.floor(now.getTime() / 1000) + 60,
    });
    expect(verifySessionToken(token, TEST_SESSION_SECRET, new Date(now.getTime() + 61_000))).toBeNull();
    expect(verifySessionToken(`${token}tampered`, TEST_SESSION_SECRET, now)).toBeNull();
    expect(verifySessionToken(token, "other-secret", now)).toBeNull();
  });
});

describe("auth middleware and RBAC", () => {
  let db: PlatformDatabase;

  beforeEach(async () => {
    db = await createTestDb();
    await seedTenant(db, { enabledModules: ["eval"] });
    const passwordHash = await hashPassword("password-123");
    await addMember(db, {
      id: "usr_viewer",
      email: "viewer@example.com",
      role: "viewer",
      passwordHash,
    });
    await addMember(db, {
      id: "usr_admin",
      email: "admin@example.com",
      role: "admin",
      passwordHash,
    });
  });

  function makeApp() {
    const app = new Hono<PlatformEnv>();
    const auth = requireAuth({
      db,
      sessionSecret: TEST_SESSION_SECRET,
      now: () => new Date("2026-12-15T00:00:00.000Z"),
    });
    app.get("/me", auth, (c) =>
      c.json({ auth: c.get("auth"), modules: c.get("tenant").enabled_modules }),
    );
    app.get("/admin", auth, requireRole("admin"), (c) => c.json({ ok: true }));
    app.get("/editor", auth, requireRole("editor"), (c) => c.json({ ok: true }));
    app.get("/scoped", auth, requireScope("rules:write"), (c) => c.json({ ok: true }));
    app.get("/eval", auth, requireModule("eval"), (c) => c.json({ ok: true }));
    app.get("/cases", auth, requireModule("cases"), (c) => c.json({ ok: true }));
    return app;
  }

  it("authenticates signed sessions and rejects invalid/missing credentials", async () => {
    const app = makeApp();
    const token = signSessionToken(
      { userId: "usr_admin", tenantId: TENANT_ID, role: "admin" },
      TEST_SESSION_SECRET,
      { now: new Date("2026-12-15T00:00:00.000Z") },
    );
    const ok = await app.request("/me", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { auth: { role: string; type: string } };
    expect(body.auth).toMatchObject({ type: "user", role: "admin", tenantId: TENANT_ID });

    const unauth = await app.request("/me");
    expect(unauth.status).toBe(401);
    const bad = await app.request("/me", { headers: { authorization: "Bearer nope" } });
    expect(bad.status).toBe(401);
  });

  it("enforces role hierarchy including owner > admin > editor > viewer", async () => {
    const app = makeApp();
    const now = new Date("2026-12-15T00:00:00.000Z");
    const ownerToken = signSessionToken(
      { userId: "usr_owner", tenantId: TENANT_ID, role: "owner" },
      TEST_SESSION_SECRET,
      { now },
    );
    const adminToken = signSessionToken(
      { userId: "usr_admin", tenantId: TENANT_ID, role: "admin" },
      TEST_SESSION_SECRET,
      { now },
    );
    const viewerToken = signSessionToken(
      { userId: "usr_viewer", tenantId: TENANT_ID, role: "viewer" },
      TEST_SESSION_SECRET,
      { now },
    );

    expect(
      (await app.request("/admin", { headers: { authorization: `Bearer ${ownerToken}` } })).status,
    ).toBe(200);
    expect(
      (await app.request("/admin", { headers: { authorization: `Bearer ${adminToken}` } })).status,
    ).toBe(200);
    expect(
      (await app.request("/admin", { headers: { authorization: `Bearer ${viewerToken}` } })).status,
    ).toBe(403);
    expect(
      (await app.request("/editor", { headers: { authorization: `Bearer ${viewerToken}` } })).status,
    ).toBe(403);
  });

  it("keeps requireModule as a backward-compatible passthrough middleware", async () => {
    const app = makeApp();
    const now = new Date("2026-12-15T00:00:00.000Z");
    const token = signSessionToken(
      { userId: VIEWER_ID, tenantId: TENANT_ID, role: "viewer" },
      TEST_SESSION_SECRET,
      { now },
    );
    const enabled = await app.request("/eval", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(enabled.status).toBe(200);
    const casesRes = await app.request("/cases", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(casesRes.status).toBe(200);
  });

  it("authenticates scoped API tokens and enforces scopes/expiry/revocation", async () => {
    const app = makeApp();
    const now = new Date("2026-12-15T00:00:00.000Z");
    const generated = generateApiToken();
    await db.run(
      `INSERT INTO api_tokens
        (id, tenant_id, name, token_hash, token_prefix, scopes, expires_at, revoked_at, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        "tok_scoped",
        TENANT_ID,
        "scoped",
        generated.tokenHash,
        generated.tokenPrefix,
        JSON.stringify(["rules:write"]),
        "2026-12-20T00:00:00.000Z",
        null,
        "usr_owner",
        now.toISOString(),
      ],
    );
    const headers = { authorization: `Bearer ${generated.token}` };
    const me = await app.request("/me", { headers });
    expect(me.status).toBe(200);
    expect(((await me.json()) as { auth: { type: string; scopes: string[] } }).auth).toMatchObject({
      type: "token",
      scopes: ["rules:write"],
    });
    expect((await app.request("/scoped", { headers })).status).toBe(200);
    expect((await app.request("/admin", { headers })).status).toBe(403);

    const noScopeToken = generateApiToken();
    await db.run(
      `INSERT INTO api_tokens
        (id, tenant_id, name, token_hash, token_prefix, scopes, expires_at, revoked_at, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        "tok_noscope",
        TENANT_ID,
        "nosecope",
        noScopeToken.tokenHash,
        noScopeToken.tokenPrefix,
        "[]",
        null,
        null,
        "usr_owner",
        now.toISOString(),
      ],
    );
    const denied = await app.request("/scoped", {
      headers: { authorization: `Bearer ${noScopeToken.token}` },
    });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({ error: "insufficient_scope", scope: "rules:write" });

    await db.run("UPDATE api_tokens SET revoked_at = ? WHERE id = ?", [
      "2026-12-16T00:00:00.000Z",
      "tok_scoped",
    ]);
    expect((await app.request("/scoped", { headers })).status).toBe(401);

    const expired = generateApiToken();
    await db.run(
      `INSERT INTO api_tokens
        (id, tenant_id, name, token_hash, token_prefix, scopes, expires_at, revoked_at, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        "tok_expired",
        TENANT_ID,
        "expired",
        expired.tokenHash,
        expired.tokenPrefix,
        '["*"]',
        "2026-12-14T00:00:00.000Z",
        null,
        "usr_owner",
        now.toISOString(),
      ],
    );
    expect(
      (
        await app.request("/scoped", {
          headers: { authorization: `Bearer ${expired.token}` },
        })
      ).status,
    ).toBe(401);
  });
});
