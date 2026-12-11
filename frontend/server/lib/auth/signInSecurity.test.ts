import assert from "node:assert/strict";
import test from "node:test";
import { filterSharedRpExclusions, recordPasskeySite, sessionMode, signInSecurityReport } from "./signInSecurity";
import { DEFAULT_AUTH_SETTINGS } from "./settings";

const APP = "https://app.example.test";

function fakeDb(rows: Record<string, unknown>[]) {
  const calls: unknown[] = [];
  return {
    calls,
    db: {
      authPasskey: {
        findMany: async (args: { where: { userId: string } }) => rows.filter((r) => r.userId === args.where.userId),
        updateMany: async (args: unknown) => {
          calls.push(args);
          return { count: 1 };
        },
      },
    } as never,
  };
}

test("the report reflects the running deployment, header trust and stored settings", async () => {
  const { db } = fakeDb([
    { id: "k1", userId: "u1", name: "Laptop", rpId: "example.test", origin: APP, createdAt: new Date("2026-01-02T00:00:00Z") },
    { id: "k2", userId: "u1", name: null, rpId: null, origin: null, createdAt: null },
    { id: "k3", userId: "u2", name: "Theirs", rpId: "example.test", origin: APP, createdAt: null },
  ]);
  const report = await signInSecurityReport({
    deployment: { sessions: true, baseURL: APP, enroll: true, passkey: { rpID: "example.test", origins: [APP, "https://dev.example.test"] } },
    proxyHeadersTrusted: true,
    settings: { ...DEFAULT_AUTH_SETTINGS, passwordEnabled: false, oidcProviders: [{ providerId: "google", displayName: "Google", discoveryUrl: "https://idp.example.test", clientId: "c" }] },
    db,
    userId: "u1",
  });
  assert.deepEqual(report, {
    sessionMode: "enroll",
    signInOrigin: APP,
    proxyHeadersTrusted: true,
    passkey: { domain: "example.test", origins: [APP, "https://dev.example.test"] },
    passwordEnabled: false,
    oidcProviders: [{ providerId: "google", name: "Google" }],
    passkeys: [
      { id: "k1", name: "Laptop", domain: "example.test", origin: APP, createdAt: "2026-01-02T00:00:00.000Z" },
      { id: "k2", name: null, domain: null, origin: null, createdAt: null },
    ],
  });
});

test("signed out or sessions off: configuration only, no passkeys", async () => {
  const { db } = fakeDb([]);
  const off = await signInSecurityReport({ deployment: { sessions: false }, proxyHeadersTrusted: false, settings: DEFAULT_AUTH_SETTINGS, db, userId: null });
  assert.equal(off.sessionMode, "off");
  assert.equal(off.passkey, null);
  assert.equal(off.signInOrigin, null);
  assert.equal(off.passkeys, null);
  // No configured scope: the sign-in host only, as before.
  const on = await signInSecurityReport({ deployment: { sessions: true, baseURL: APP }, proxyHeadersTrusted: false, settings: DEFAULT_AUTH_SETTINGS, db, userId: null });
  assert.equal(sessionMode({ sessions: true, baseURL: APP }), "on");
  assert.deepEqual(on.passkey, { domain: "app.example.test", origins: [APP] });
});

test("shared RP registration keeps only matching exclusions and preserves the challenge", async () => {
  const options = { challenge: "test-challenge", rp: { id: "example.test" }, excludeCredentials: [
    { id: "same-rp", type: "public-key", transports: ["internal"] },
    { id: "old-site", type: "public-key" },
    { id: "unknown-rp", type: "public-key" },
  ] };
  const headers = new Headers({ "Cache-Control": "no-store", "Content-Length": "1000" });
  headers.append("Set-Cookie", "challenge=test; HttpOnly");
  headers.append("Set-Cookie", "session=test; HttpOnly");
  const response = Response.json(options, { headers });
  const db = { authPasskey: { findMany: async (query: unknown) => {
    assert.deepEqual(query, {
      where: { rpId: "example.test", credentialID: { in: ["same-rp", "old-site", "unknown-rp"] } },
      select: { credentialID: true },
    });
    return [{ credentialID: "same-rp" }];
  } } } as never;
  const filtered = await filterSharedRpExclusions(response, "example.test", () => db);
  assert.deepEqual(await filtered.json(), { ...options, excludeCredentials: [options.excludeCredentials[0]] });
  assert.deepEqual(filtered.headers.getSetCookie(), headers.getSetCookie());
  assert.equal(filtered.headers.get("cache-control"), "no-store");
  assert.equal(filtered.headers.get("content-length"), null);
});

test("recording a new passkey's site touches only that user's unrecorded row", async () => {
  const { db, calls } = fakeDb([]);
  await recordPasskeySite(db, "u1", { id: "k9", name: "Laptop" }, { domain: "example.test", origin: APP });
  await recordPasskeySite(db, "u1", null, { domain: "example.test", origin: APP });
  await recordPasskeySite(db, "u1", { error: "x" }, { domain: "example.test", origin: APP });
  assert.deepEqual(calls, [{ where: { id: "k9", userId: "u1", rpId: null }, data: { rpId: "example.test", origin: APP } }]);
});

test("an unnamed new passkey is named from its provider or device, plus the site", async () => {
  const host = new URL(APP).hostname;
  const { db, calls } = fakeDb([]);
  await recordPasskeySite(db, "u1", { id: "k1", name: null, aaguid: "D548826E-79B4-DB40-A3D8-11116F7E8349" }, { domain: "example.test", origin: APP });
  await recordPasskeySite(db, "u1", { id: "k2", aaguid: "00000000-0000-0000-0000-000000000000" }, { domain: "example.test", origin: APP },
    "Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36");
  await recordPasskeySite(db, "u1", { id: "k3", name: " " }, { domain: "example.test", origin: APP });
  const named = (calls as { where: { id: string; name?: null }; data: { name?: string } }[]).filter((c) => "name" in c.where);
  assert.deepEqual(named.map((c) => [c.where.id, c.data.name]), [
    ["k1", `Bitwarden, ${host}`],
    ["k2", `Android app, ${host}`],
    ["k3", `Passkey, ${host}`],
  ]);
});
