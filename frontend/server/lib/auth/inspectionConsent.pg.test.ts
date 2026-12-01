import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { Hono } from "hono";
import type { PrismaClient } from "@prisma/client";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../pgTestDatabase";
import { createInspectionConsentRoutes, INSPECTION_CONSENT_PATH } from "../../routes/inspection-consent";
import { setRequestUser } from "../identity/requestUser";
import { ENROLL_SESSION_AGENT, mintShortSession } from "./browserCheck";
import { createInspectionChatAdmission, inspectionChatHeaders } from "./inspectionChatAdmission";
import { requestWithClientIp } from "./clientIp";
import { prismaDatabase } from "./instance";
import { createInspectionSessions } from "./inspectionSessions";
import { createAuthRuntime } from "./runtime";
import { DEFAULT_AUTH_SETTINGS } from "./settings";

let db: PgTestDatabase | undefined;
let prisma: PrismaClient;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("inspection_consent");
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("../prisma"));
});

after(async () => {
  await prisma?.$disconnect();
  await db?.close();
});

test("consent uses the real owner cookie and exact origin, not headers, short sessions or another admin", { skip }, async () => {
  const baseURL = "https://tenant.invalid:8443";
  const deployment = { sessions: true as const, baseURL };
  const secret = randomBytes(32).toString("base64url");
  const password = randomBytes(24).toString("base64url");
  const runtime = createAuthRuntime({
    deployment, secret: async () => secret, settings: async () => DEFAULT_AUTH_SETTINGS,
    database: () => prismaDatabase(prisma), peer: () => "203.0.113.9",
  });
  const auth = await runtime.getAuth();
  const sessions = createInspectionSessions(prisma, deployment);
  const ownerProfile = "fixture-owner";
  const botId = "fixture-bot";
  const path = `${INSPECTION_CONSENT_PATH}/${botId}`;
  const app = new Hono();
  let ready = true;
  let registryReads = 0;
  app.route("/", createInspectionConsentRoutes({
    runtime, sessions, isInstalledBot: async (id) => id === botId, isAvailable: async () => ready,
    listInstalledBots: async () => {
      registryReads++;
      return [{ id: botId, name: "Fixture bot" }, { id: "invalid/bot", name: "Unselectable" }];
    },
  }));
  app.all("/api/auth/*", async (c) => auth.handler(requestWithClientIp(c.req.raw, await runtime.clientIp(c))));

  async function signIn(entityId: string) {
    const email = `${entityId}@tenant.invalid`;
    const { user } = await auth.api.createUser({ body: { email, password, name: "Fixture account", role: "admin", data: { entityId } } });
    const response = await app.request(`${baseURL}/api/auth/sign-in/email`, {
      method: "POST", headers: { Origin: baseURL, "Content-Type": "application/json" }, body: JSON.stringify({ email, password }),
    });
    assert.equal(response.status, 200);
    const cookie = response.headers.getSetCookie().map((value) => value.split(";", 1)[0]).join("; ");
    assert.ok(cookie.length > 0, "password sign-in should set a cookie");
    return { cookie, id: user.id };
  }
  const owner = await signIn(ownerProfile);
  await prisma.authBootstrap.create({ data: { id: "owner", entityId: ownerProfile, state: "done" } });
  const other = await signIn("fixture-other-admin");
  const short = await mintShortSession(auth, owner.id, new Date(Date.now() + 60_000), ENROLL_SESSION_AGENT);
  const shortCookie = short.cookies.map(({ name, value }) => `${name}=${value}`).join("; ");
  const loginCount = await prisma.authSession.count();

  // Stand in for userGuard's output to test the separate live-cookie check.
  const admission = new Hono();
  const header = "X-LLM-Bawt-Inspection-Admission";
  let guardUser = ownerProfile;
  admission.use("/api/chat", async (c, next) => {
    setRequestUser(c, { id: guardUser, via: "session", email: null, role: "admin" });
    await next();
  });
  admission.use("/api/chat", createInspectionChatAdmission(runtime, sessions));
  admission.all("/api/chat", (c) => c.json(inspectionChatHeaders(c)));
  const marker = async (cookie?: string, origin = baseURL, method = "POST") => {
    const headers = new Headers({ Origin: origin, [header]: '["forged","https://tenant.invalid:8443"]' });
    if (cookie) headers.set("Cookie", cookie);
    const result = await admission.request(`${baseURL}/api/chat`, { method, headers });
    assert.equal(result.status, 200, "unverified inspection must not block ordinary chat");
    return result.json();
  };
  assert.deepEqual(await marker(owner.cookie), { [header]: JSON.stringify([owner.id, baseURL]) });
  for (const cookie of [undefined, shortCookie, other.cookie]) assert.deepEqual(await marker(cookie), {});
  assert.deepEqual(await marker(owner.cookie, "https://elsewhere.invalid:8443"), {});
  assert.deepEqual(await marker(owner.cookie, baseURL, "GET"), {});
  guardUser = "different-profile";
  assert.deepEqual(await marker(owner.cookie), {});

  const request = (method: string, cookie?: string, origin = baseURL, target = path) => app.request(`${baseURL}${target}`, {
    method, headers: cookie ? { cookie, Origin: origin } : { Origin: origin },
  });

  for (const [cookie, expected] of [[undefined, 401], [other.cookie, 403], [shortCookie, 403]] as const) {
    assert.equal((await request("GET", cookie, baseURL, INSPECTION_CONSENT_PATH)).status, expected);
  }
  assert.equal(registryReads, 0);
  assert.deepEqual(await (await request("GET", owner.cookie, baseURL, INSPECTION_CONSENT_PATH)).json(), {
    bots: [{ id: botId, name: "Fixture bot" }], available: true, durationMinutes: 30,
  });
  assert.equal((await request("POST")).status, 401);
  assert.equal((await app.request(`${baseURL}${path}`, { method: "POST", headers: {
    Origin: baseURL, "X-Forwarded-User": ownerProfile, "X-BawtHub-Bot-Id": botId, Cookie: `bawthub-subject=${ownerProfile}`,
  } })).status, 401);
  assert.equal((await request("POST", other.cookie)).status, 403);
  assert.equal((await request("POST", shortCookie)).status, 403);
  assert.equal((await request("POST", owner.cookie, "https://tenant.invalid")).status, 403);
  assert.equal((await request("POST", owner.cookie, baseURL, `${INSPECTION_CONSENT_PATH}/absent`)).status, 404);
  assert.deepEqual(await (await request("GET", owner.cookie)).json(), { status: "authorization_required" });

  const approved = await request("POST", owner.cookie);
  assert.equal(approved.status, 200);
  assert.equal(approved.headers.get("Cache-Control"), "no-store");
  assert.equal(approved.headers.getSetCookie().length, 0);
  const status = await approved.json();
  assert.ok(status && typeof status === "object" && "expiresAt" in status);
  assert.deepEqual(status, { status: "connected", expiresAt: status.expiresAt });
  assert.equal(typeof status.expiresAt, "string");
  assert.deepEqual(await (await request("GET", owner.cookie)).json(), status);
  assert.equal((await request("GET", other.cookie)).status, 403);
  assert.equal((await request("DELETE", other.cookie)).status, 403);
  assert.equal((await request("DELETE", owner.cookie, "https://elsewhere.invalid:8443")).status, 403);
  ready = false;
  assert.equal((await request("POST", owner.cookie)).status, 503);
  assert.equal((await request("DELETE", owner.cookie)).status, 204);
  assert.deepEqual(await (await request("GET", owner.cookie)).json(), { status: "revoked" });
  assert.equal(await prisma.authSession.count(), loginCount, "inspection leaves ordinary sign-ins unchanged");
});
