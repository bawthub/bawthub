/** Real PostgreSQL serialization; mocked credential service, no Google client. */
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { PrismaClient } from "@prisma/client";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../lib/pgTestDatabase";
import { createOidcRoutes } from "./oidc";
import type { AuthRuntime } from "../lib/auth/runtime";

const ORIGIN = "https://hub.example.com";
const PROVIDER = { providerId: "google", displayName: "Google", clientId: "fixture.apps.googleusercontent.com", discoveryUrl: "https://accounts.google.com/.well-known/openid-configuration" };
let db: PgTestDatabase;
let prisma: PrismaClient;
before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("oidc_save");
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("../lib/prisma"));
});
after(async () => {
  if (skip) return;
  await prisma?.$disconnect();
  await db?.close();
});
beforeEach(async () => {
  if (skip) return;
  await prisma.authSettings.deleteMany();
  await prisma.authSettings.create({ data: { id: "singleton", revision: 1 } });
});
const runtime: AuthRuntime = {
  deployment: { sessions: true, baseURL: ORIGIN },
  sessionUser: async () => ({ status: "user", user: { entityId: "owner", email: null, role: "admin" } }),
  getAuth: async () => { throw new Error("Unused by this route"); },
  clientIp: async () => null,
  allowAppPasskeys: async () => {},
};
const request = () => ({
  method: "PUT", headers: { origin: ORIGIN, "content-type": "application/json" },
  body: JSON.stringify({ providers: [PROVIDER], secrets: { google: "fixture-secret" }, expectedRevision: 1 }),
});

test("concurrent PostgreSQL saves write credentials exactly once and reject the stale revision", { skip, timeout: 30_000 }, async () => {
  let announce!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => { announce = resolve; });
  const proceed = new Promise<void>((resolve) => { release = resolve; });
  let writes = 0;
  let events = 0;
  const routes = createOidcRoutes(runtime, () => prisma, {
    readOidc: async () => "fixture-secret",
    writeOidc: async () => { writes++; announce(); await proceed; },
  }, async () => { events++; });
  const first = routes.request(`${ORIGIN}/api/auth/oidc/providers`, request());
  await started;
  const second = routes.request(`${ORIGIN}/api/auth/oidc/providers`, request());
  release();
  const results = await Promise.all([first, second]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal(writes, 1);
  assert.equal(events, 1);
  const stored = await prisma.authSettings.findUniqueOrThrow({ where: { id: "singleton" } });
  assert.equal(stored.revision, 2);
  assert.deepEqual(stored.oidcProviders, [PROVIDER]);
  assert.doesNotMatch(JSON.stringify(stored), /fixture-secret/);
});

test("credential failure rolls back the claimed revision and publishes no change", { skip }, async () => {
  let events = 0;
  const routes = createOidcRoutes(runtime, () => prisma, {
    readOidc: async () => "fixture-secret",
    writeOidc: async () => { throw new Error("sensitive diagnostic"); },
  }, async () => { events++; });
  const response = await routes.request(`${ORIGIN}/api/auth/oidc/providers`, request());
  assert.equal(response.status, 503);
  assert.doesNotMatch(await response.text(), /sensitive|fixture-secret/);
  const stored = await prisma.authSettings.findUniqueOrThrow({ where: { id: "singleton" } });
  assert.equal(stored.revision, 1);
  assert.deepEqual(stored.oidcProviders, []);
  assert.equal(events, 0);
});
