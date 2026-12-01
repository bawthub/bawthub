import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { PrismaClient } from "@prisma/client";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../pgTestDatabase";
import { createInspectionSessions, INSPECTION_SESSION_TTL_MINUTES } from "./inspectionSessions";
import { observeInspectionTasks } from "./inspectionObservation";

let db: PgTestDatabase | undefined;
let prisma: PrismaClient;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("inspection_session");
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("../prisma"));
});

after(async () => {
  await prisma?.$disconnect();
  await db?.close();
});

test("inspection consent is owner-only, exact-origin and bot bound, revocable and generation scoped", { skip }, async () => {
  const owner = { id: "owner-auth", entityId: "owner-profile", name: "Owner", email: "owner@tenant.invalid", role: "admin" };
  const other = { id: "other-auth", entityId: "other-profile", name: "Other", email: "other@tenant.invalid", role: "admin" };
  await prisma.authUser.createMany({ data: [owner, other] });
  await prisma.authBootstrap.create({ data: { id: "owner", entityId: owner.entityId, state: "done" } });
  const baseURL = "https://tenant.invalid:8443";
  let time = 1_800_000_000_000;
  const now = () => new Date(time);
  const service = createInspectionSessions(prisma, { sessions: true, baseURL }, now);
  const caller = { accountId: owner.id, userId: owner.entityId, botId: "installed-bot", origin: baseURL };
  assert.deepEqual(await service.lookup(caller), { status: "authorization_required" });
  assert.equal(await service.authorize(other.id, caller.botId), null);
  assert.equal(await service.authorize(owner.entityId, caller.botId), null, "profile ID is not an auth-account ID");
  const authRowsBefore = await prisma.authSession.count();
  const expiresAt = new Date(time + 60_000 * INSPECTION_SESSION_TTL_MINUTES);
  assert.deepEqual(await service.authorize(owner.id, caller.botId), { expiresAt });
  const initial = await service.lookup(caller);
  assert.equal(initial.status, "connected");
  assert.deepEqual(initial.session.expiresAt, expiresAt);
  assert.equal(await service.stillConnected(initial.session), true);
  for (const denied of [
    { ...caller, accountId: other.id },
    { ...caller, userId: other.entityId },
    { ...caller, botId: "another-bot" },
  ]) {
    assert.deepEqual(await service.lookup(denied), { status: "authorization_required" });
  }
  for (const origin of ["https://tenant.invalid", "http://tenant.invalid:8443", "https://other.invalid:8443", `${baseURL}/`]) {
    assert.deepEqual(await service.lookup({ ...caller, origin }), { status: "wrong_origin" });
  }
  const movedOrigin = "https://new-origin.invalid";
  const moved = createInspectionSessions(prisma, { sessions: true, baseURL: movedOrigin }, now);
  assert.deepEqual(await moved.lookup({ ...caller, origin: movedOrigin }), { status: "wrong_origin" });
  const enroll = createInspectionSessions(prisma, { sessions: true, baseURL, enroll: true }, now);
  assert.equal(await enroll.authorize(owner.id, caller.botId), null);
  assert.deepEqual(await enroll.lookup(caller), { status: "not_configured" });

  assert.equal(await service.revoke(other.id, caller.botId), false);
  time = expiresAt.valueOf();
  assert.deepEqual(await service.lookup(caller), { status: "expired" });
  assert.equal(await service.stillConnected(initial.session), false);
  await service.authorize(owner.id, caller.botId);
  assert.equal(await service.stillConnected(initial.session), false);
  const next = await service.lookup(caller);
  assert.equal(next.status, "connected");
  assert.equal(await service.revoke(owner.id, caller.botId), true);
  assert.deepEqual(await service.lookup(caller), { status: "revoked" });
  assert.equal(await service.stillConnected(next.session), false);
  await service.authorize(owner.id, caller.botId);
  assert.equal(await service.stillConnected(next.session), false);
  await prisma.authUser.update({ where: { id: owner.id }, data: { banned: true } });
  assert.deepEqual(await service.lookup(caller), { status: "authorization_required" });
  assert.equal(await service.authorize(owner.id, caller.botId), null);
  assert.equal(await prisma.authSession.count(), authRowsBefore, "inspection must never mint an ordinary sign-in");
});

test("an in-flight snapshot cannot escape expiry, revocation, or replacement", { skip }, async () => {
  const owner = await prisma.authUser.create({ data: {
    id: "render-owner-auth", entityId: "render-owner", name: "Render owner", email: "render-owner@tenant.invalid", role: "admin",
  } });
  await prisma.authBootstrap.upsert({ where: { id: "owner" },
    create: { id: "owner", entityId: owner.entityId, state: "done" },
    update: { entityId: owner.entityId, state: "done" },
  });
  const baseURL = "https://tenant.invalid:8443";
  let time = 1_800_001_000_000;
  const sessions = createInspectionSessions(prisma, { sessions: true, baseURL }, () => new Date(time));
  const caller = { accountId: owner.id, userId: owner.entityId, botId: "in-flight-bot", origin: baseURL };
  const image = Buffer.from("synthetic renderer result");
  const observe = (whileRendering?: () => Promise<unknown>) => observeInspectionTasks({
    sessions, db: prisma, renderer: { async render() { await whileRendering?.(); return image; } },
  }, caller, "phone");

  assert.deepEqual(await observe(async () => assert.fail("unauthorized inspection must not render")), { status: "authorization_required" });
  const grant = await sessions.authorize(owner.id, caller.botId);
  assert.ok(grant);
  assert.deepEqual(await observe(), { status: "connected", screenshot: image });
  assert.deepEqual(await observe(async () => { time = grant.expiresAt.valueOf(); }), { status: "expired" });
  await sessions.authorize(owner.id, caller.botId);
  assert.deepEqual(await observe(() => sessions.revoke(owner.id, caller.botId)), { status: "revoked" });
  await sessions.authorize(owner.id, caller.botId);
  assert.deepEqual(await observe(async () => {
    await sessions.revoke(owner.id, caller.botId);
    await sessions.authorize(owner.id, caller.botId);
  }), { status: "authorization_required" });
  assert.deepEqual(await observe(), { status: "connected", screenshot: image });
});
