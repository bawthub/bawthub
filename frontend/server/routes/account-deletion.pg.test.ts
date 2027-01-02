// TASK-4766: "Delete my account" against the real migrations, the real sign-in
// and a stand-in llm-bawt. Needs TENANT_PG_TEST_URL on a THROWAWAY cluster
// (pgTestDatabase.ts); skipped otherwise.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { Hono } from "hono";
import type { PrismaClient } from "@prisma/client";
import type { BootstrapDeps } from "../lib/auth/bootstrap";
import { CLIENT_IP_HEADER } from "../lib/auth/clientIp";
import type { AuthRuntime } from "../lib/auth/runtime";
import type { AccountDeletionState } from "@/lib/accountDeletion";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../lib/pgTestDatabase";

const ORIGIN = "https://bawthub.example.test";
const PATH = "/api/account/deletion";
const PASSWORD = "correct horse battery";
const ASSET = "ma_01ABCDEFGHJKMNPQRSTVWXYZ01";
const OWN_ASSET: Record<string, string> = { "sam-gone": "ma_01ABCDEFGHJKMNPQRSTVWXYZ02", "kit-stays": "ma_01ABCDEFGHJKMNPQRSTVWXYZ03" };

let db: PgTestDatabase | undefined;
let prisma: PrismaClient;
let runtime: AuthRuntime;
let routes: typeof import("./account-deletion");
let erasure: typeof import("../lib/auth/personErasure");
let bootstrap: typeof import("../lib/auth/bootstrap");
let subject: typeof import("../lib/identity/requestUser");

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t4766");
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("../lib/prisma"));
  routes = await import("./account-deletion");
  erasure = await import("../lib/auth/personErasure");
  bootstrap = await import("../lib/auth/bootstrap");
  subject = await import("../lib/identity/requestUser");
  const { createAuthRuntime } = await import("../lib/auth/runtime");
  const { prismaDatabase } = await import("../lib/auth/instance");
  const { DEFAULT_AUTH_SETTINGS } = await import("../lib/auth/settings");
  runtime = createAuthRuntime({
    deployment: { sessions: true, baseURL: ORIGIN },
    secret: async () => "q".repeat(43),
    settings: async () => DEFAULT_AUTH_SETTINGS,
    database: () => prismaDatabase(prisma),
    peer: () => "203.0.113.9",
  });
});

after(async () => {
  await prisma?.$disconnect();
  await db?.close();
});

beforeEach(async () => {
  if (skip) return;
  const { rows } = await db!.raw.query(`SELECT string_agg(format('%I', table_name), ', ') AS t FROM information_schema.tables
    WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'`);
  await db!.raw.query(`TRUNCATE ${rows[0].t} CASCADE`);
});

/** A server with these people, answered by a stand-in llm-bawt. `signedOut`: sign-in off, acting as this id. */
function server(people: string[], options: { signedOut?: string; ownerEntityId?: string } = {}) {
  const live = new Set(people);
  const upstream = {
    erased: [] as { id: string; keep: string[] }[],
    disconnected: [] as string[],
    connected: new Set(["email", "calendar"]),
    owners: [] as string[],
    logs: [] as string[],
    onErase: async (): Promise<void> => {},
  };
  const directory = {
    has: async (id: string) => live.has(id), exists: async (id: string) => live.has(id),
    list: async () => [...live], invalidate: () => {},
  };
  const setup: BootstrapDeps = {
    db: prisma, directory, ownerEntityId: options.ownerEntityId,
    profiles: {
      upsert: async (id) => { live.add(id); },
      recordOwner: async (id) => { upstream.owners.push(id); },
    },
    createOwner: async ({ entityId, name, email, password }) => {
      const auth = await runtime.getAuth();
      await auth.api.createUser({ body: { email, password, name, role: "admin", data: { entityId } } });
    },
    newCode: () => "NEXT-CODE-0000-0000",
    log: (line) => { upstream.logs.push(line); },
  };
  const app = new Hono();
  app.use("/api/account/*", async (c, next) => {
    if (options.signedOut) {
      subject.setRequestUser(c, { id: options.signedOut, email: null, via: "picker" });
    } else {
      const found = await runtime.sessionUser(c);
      if (found.status !== "user") return c.json({ code: "user_required" }, 401);
      subject.setRequestUser(c, { id: found.user.entityId, email: null, via: "session", role: found.user.role, short: found.user.short });
      subject.setSignInStatus(c, "user");
    }
    return next();
  });
  app.route("/", routes.createAccountDeletionRoutes({
    runtime, signIn: !options.signedOut, db: () => prisma, setup: () => setup, directory,
    erasure: {
      erase: async (id, keep) => {
        await upstream.onErase();
        upstream.erased.push({ id, keep });
        live.delete(id);
      },
      disconnect: async (id) => {
        upstream.disconnected.push(id);
        return upstream.connected.delete(id);
      },
    },
  }));
  const send = async (body: object, cookie = "", headers: Record<string, string> = {}) => {
    const response = await app.request(`${ORIGIN}${PATH}`, {
      method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie, ...headers }, body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  const look = async (cookie = "") =>
    await (await app.request(`${ORIGIN}${PATH}`, { headers: { Cookie: cookie } })).json() as AccountDeletionState;
  return { upstream, setup, send, look };
}

let signIns = 0;

/** An account, and the cookie of a password sign-in, each from its own address: sign-ins are rate limited by address. */
async function account(entityId: string, role: "admin" | "user" = "admin") {
  const auth = await runtime.getAuth();
  const email = `${entityId}@example.test`;
  const { user } = await auth.api.createUser({ body: { email, password: PASSWORD, name: entityId, role, data: { entityId } } });
  const response = await auth.handler(new Request(`${ORIGIN}/api/auth/sign-in/email`, {
    method: "POST", headers: { Origin: ORIGIN, "Content-Type": "application/json", [CLIENT_IP_HEADER]: `198.51.100.${++signIns}` },
    body: JSON.stringify({ email, password: PASSWORD }),
  }));
  assert.equal(response.status, 200);
  return { id: user.id, cookie: response.headers.getSetCookie().map((value) => value.split(";", 1)[0]).join("; ") };
}

const owned = (entityId: string) => prisma.authBootstrap.create({ data: { id: "owner", state: "done", entityId, claimedAt: new Date() } });

/** One of everything a person leaves behind, for `id`. */
async function leaveTraces(id: string) {
  const at = new Date();
  await prisma.userPreference.create({ data: { entityId: id, key: "k", value: "v" } });
  await prisma.navigationAdmin.create({ data: { entityId: id } });
  await prisma.navShortcut.create({ data: { entityId: id, chord: "g h" } });
  await prisma.webPushSubscription.create({ data: { entityId: id, endpoint: `https://push.example.test/${id}`, p256dh: "p", auth: "a" } });
  await prisma.botReplyNotification.create({ data: { entityId: id, botId: "helper", turnId: `turn-${id}`, title: "hi" } });
  await prisma.voiceProfile.create({ data: { userId: id, model: "m", seconds: 1, embedding: [] } });
  await prisma.callLogEntry.create({ data: { userId: id, at, tag: "t", text: "x" } });
  await prisma.avatarClipVote.create({ data: { userId: id, modelPath: "m", clipId: "c", clipLabel: "l", slot: "idle", speed: 1, verdict: "up" } });
  await prisma.feedback.create({ data: { userId: id, page: "/" } });
  await prisma.feedback.create({ data: { userId: "other", page: "/", fixedBy: id } });
  await prisma.authVerification.create({ data: { id: `v1-${id}`, identifier: `enroll:${id}`, value: "x", expiresAt: at } });

  const task = await prisma.agentTask.create({ data: { shortId: `TASK-${id}`, title: "A shared card", imageLabels: { shown: ASSET } } });
  await prisma.agentConversationIdentity.create({ data: { sessionId: `s-${id}`, botId: "helper", userId: id } });
  await prisma.agentTaskSession.create({
    data: { taskId: task.id, sessionId: `s-${id}`, botId: "helper", userId: id, source: "AGENT", turns: { create: { triggerMessageId: "m", source: "AGENT" } } },
  });
  const review = await prisma.agentTaskReview.create({
    data: { taskId: task.id, actorType: "user", actorId: id, stage: "DESIGN", verdict: "COMMENT", body: "Kept", idempotencyKey: "same" },
  });
  await prisma.agentTaskReviewFinding.create({
    data: { reviewId: review.id, ordinal: 1, severity: "NIT", title: "t", detail: "d", resolvedByActorType: "user", resolvedByActorId: id },
  });
  await prisma.agentTaskTextRevision.create({ data: { taskId: task.id, field: "title", value: "Before", actorType: "user", actorId: id } });
  await prisma.agentActivity.create({ data: { type: "RENAMED", actorType: "user", actorId: id, taskId: task.id, meta: { title: "typed words", status: "QUEUED" } } });
  await prisma.agentActivity.create({ data: { type: "ASSIGNED", actorType: "bot", actorId: "helper", taskId: task.id, meta: { assignedBy: id, userId: id, title: "a bot's words" } } });
  await prisma.agentInitiativeState.create({
    data: { taskId: task.id, mandateVersion: "1", objective: "o", acceptanceCriteria: "a", currentTaskRef: "r", nextAction: "n", heldBy: id, holdReason: "typed words" },
  });
  await prisma.agentInitiativeEvent.create({ data: { taskId: task.id, runId: "r", generation: 1, kind: "control.hold", outcome: id, detail: { note: "typed words" } } });
  await prisma.navConfig.upsert({ where: { menuKey: "main" }, create: { menuKey: "main" }, update: {} });
  await prisma.navConfigRevision.create({ data: { menuKey: "main", version: (await prisma.navConfigRevision.count()) + 1, authorId: id, snapshot: {} } });
  await prisma.userPreference.create({ data: { entityId: id, key: "picture", value: OWN_ASSET[id] } });
  return task.id;
}

/** Every `Table.column` still holding this text. */
async function found(text: string): Promise<string[]> {
  const { rows } = await db!.raw.query(`SELECT c.table_name AS t, c.column_name AS c FROM information_schema.columns c
    JOIN information_schema.tables USING (table_schema, table_name)
    WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' AND data_type IN ('text', 'character varying', 'json', 'jsonb', 'ARRAY')`);
  const hits: string[] = [];
  for (const { t, c } of rows) {
    const { rows: [{ n }] } = await db!.raw.query(`SELECT count(*)::int AS n FROM "${t}" WHERE "${c}"::text LIKE $1`, [`%${text}%`]);
    if (n) hits.push(`${t}.${c}`);
  }
  return hits.sort();
}

test("one of several admins leaves: every trace goes, shared work and the others stay", { skip }, async () => {
  const sam = await account("sam-gone");
  const kit = await account("kit-stays");
  await owned("sam-gone");
  await prisma.authSettings.upsert({
    where: { id: "singleton" }, create: { id: "singleton", homeNetwork: { enabled: false, cidrs: [], excludedUserIds: [sam.id, kit.id] } },
    update: { homeNetwork: { enabled: false, cidrs: [], excludedUserIds: [sam.id, kit.id] } },
  });
  const card = await leaveTraces("sam-gone");
  await leaveTraces("kit-stays");
  const kitBefore = await found("kit-stays");
  const { upstream, send, look } = server(["sam-gone", "kit-stays"]);

  assert.deepEqual(await look(sam.cookie), { id: "sam-gone", confirm: "password", lastAdmin: false, others: true, connections: false });
  const done = await send({ id: "sam-gone", password: PASSWORD }, sam.cookie);
  assert.deepEqual(done, { status: 200, body: { deleted: true, next: "sign-in" } });

  // The card's own short id is the fixture's, not a trace of the person.
  assert.deepEqual(await found("sam-gone"), ["AgentTask.shortId"]);
  assert.deepEqual(await found(sam.id), []);
  // Kit, the admin who is left, becomes the recorded owner.
  assert.deepEqual(await found("kit-stays"), [...kitBefore, "AuthBootstrap.entityId"].sort());
  assert.deepEqual(upstream.erased, [{ id: "sam-gone", keep: [ASSET, OWN_ASSET["kit-stays"]] }]);
  assert.deepEqual(upstream.disconnected, []);
  assert.equal((await prisma.agentTaskReview.findFirst({ where: { taskId: card } }))?.body, "Kept");
  const activity = await prisma.agentActivity.findMany({ where: { taskId: card }, orderBy: { type: "asc" } });
  assert.deepEqual(activity.map((row) => [row.actorId, row.meta]), [
    ["helper", { assignedBy: "deleted-user", userId: "deleted-user", title: "a bot's words" }],
    ["deleted-user", { status: "QUEUED" }],
  ]);
  assert.equal((await prisma.authBootstrap.findUnique({ where: { id: "owner" } }))?.entityId, "kit-stays");
  assert.deepEqual(upstream.owners, ["kit-stays"]);
  // Two deleted people may have reviewed one card with the same retry key.
  assert.equal((await send({ id: "kit-stays", password: PASSWORD }, kit.cookie)).status, 200);
});

test("the last admin leaves: connections go, and setup opens for a new owner", { skip }, async () => {
  const sam = await account("sam-gone");
  await account("kid", "user");
  await owned("sam-gone");
  const { upstream, setup, send, look } = server(["sam-gone", "kid"], { ownerEntityId: "sam-gone" });
  assert.deepEqual(await look(sam.cookie), { id: "sam-gone", confirm: "password", lastAdmin: true, others: true, connections: true });
  assert.deepEqual((await send({ id: "sam-gone", password: PASSWORD }, sam.cookie)).body, { deleted: true, next: "setup" });
  assert.deepEqual(upstream.disconnected, ["email", "calendar", "gmail", "google-keep", "youtube"]);
  assert.equal(await bootstrap.ownerSetupState(prisma), "pending");
  assert.match(upstream.logs.join("\n"), /NEXT-CODE-0000-0000/);
  // The configured owner id is the deleted person's; a new owner still gets in.
  const claim = { code: "NEXT-CODE-0000-0000", name: "New Owner", email: "new@example.test", password: PASSWORD };
  assert.deepEqual(await bootstrap.claimOwner(setup, claim), { entityId: "new-owner" });
  assert.equal(await prisma.authUser.count(), 2);
});

test("the last two admins leave at once: the second still takes the connections along", { skip }, async () => {
  const sam = await account("sam-gone");
  const kit = await account("kit-stays");
  await owned("sam-gone");
  const { upstream, send } = server(["sam-gone", "kit-stays"]);
  // Sam's deletion waits at llm-bawt until Kit's has been confirmed too, when each still saw the other.
  let release = () => {};
  let began = () => {};
  const reached = new Promise<void>((resolve) => { began = resolve; });
  upstream.onErase = () => { began(); return new Promise<void>((resolve) => { release = resolve; }); };
  const first = send({ id: "sam-gone", password: PASSWORD }, sam.cookie);
  await reached;
  upstream.onErase = async () => {};
  const second = send({ id: "kit-stays", password: PASSWORD }, kit.cookie);
  for (let waiting = 0, tries = 0; !waiting; tries++) {
    assert.ok(tries < 200, "Kit's deletion never waited for Sam's");
    await new Promise((resolve) => setTimeout(resolve, 25));
    const { rows } = await db!.raw.query(`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
      AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`);
    waiting = rows[0].n;
  }
  assert.deepEqual(upstream.disconnected, []);
  release();
  assert.deepEqual((await first).body, { deleted: true, next: "sign-in" });
  assert.deepEqual((await second).body, { deleted: true, next: "setup" });
  assert.deepEqual(upstream.disconnected, ["email", "calendar", "gmail", "google-keep", "youtube"]);
  assert.equal(await bootstrap.ownerSetupState(prisma), "pending");
});

test("a wrong confirmation deletes nothing, and guessing is limited", { skip }, async () => {
  const sam = await account("sam-gone");
  await owned("sam-gone");
  const { upstream, send } = server(["sam-gone"]);
  const refusal = async (body: object, headers?: Record<string, string>) => {
    const { status, body: answer } = await send(body, sam.cookie, headers);
    assert.ok(status >= 400);
    return [answer.code, answer.partial];
  };
  assert.deepEqual(await refusal({ id: "sam-gone" }), ["password_required", false]);
  assert.deepEqual(await refusal({ id: "sam-gone", handle: "sam-gone" }), ["password_required", false]);
  assert.deepEqual(await refusal({ id: "kit-stays", password: PASSWORD }), ["user_changed", false]);
  assert.deepEqual(await refusal({ id: "sam-gone", password: PASSWORD }, { "Sec-Fetch-Site": "cross-site" }), ["wrong_origin", false]);
  for (let i = 0; i < 10; i++) assert.deepEqual(await refusal({ id: "sam-gone", password: "wrong" }), ["wrong_password", false]);
  assert.deepEqual(await refusal({ id: "sam-gone", password: PASSWORD }), ["too_many_tries", false]);
  assert.deepEqual([upstream.erased, upstream.disconnected, await prisma.authUser.count()], [[], [], 1]);
});

test("a passkey account needs a sign-in from the last few minutes", { skip }, async () => {
  const sam = await account("sam-gone");
  await account("kit-stays");
  await prisma.authAccount.deleteMany({ where: { userId: sam.id } });
  await prisma.authPasskey.create({
    data: { id: "pk", publicKey: "pk", userId: sam.id, credentialID: "c", counter: 0, deviceType: "singleDevice", backedUp: false },
  });
  const { send, look } = server(["sam-gone", "kit-stays"]);
  assert.equal((await look(sam.cookie)).confirm, "passkey");
  await prisma.authSession.updateMany({ where: { userId: sam.id }, data: { createdAt: new Date(Date.now() - 6 * 60_000) } });
  assert.equal((await send({ id: "sam-gone", handle: "sam-gone" }, sam.cookie)).body.code, "passkey_required");
  await prisma.authSession.updateMany({ where: { userId: sam.id }, data: { createdAt: new Date() } });
  assert.equal((await send({ id: "sam-gone" }, sam.cookie)).status, 200);
});

test("when llm-bawt refuses or stops, nothing here is lost and the answer says which", { skip }, async () => {
  const sam = await account("sam-gone");
  await account("kit-stays");
  await owned("sam-gone");
  await leaveTraces("sam-gone");
  const before = await found("sam-gone");
  const { upstream, send } = server(["sam-gone", "kit-stays"]);
  const attempt = () => send({ id: "sam-gone", password: PASSWORD }, sam.cookie);

  upstream.onErase = async () => { throw new erasure.ErasureFailed("erase_refused", false, "409", "A bot is still replying to you."); };
  assert.deepEqual(await attempt(), { status: 409, body: { error: "A bot is still replying to you.", code: "erase_refused", partial: false } });
  upstream.onErase = async () => { throw new erasure.ErasureFailed("erase_timeout", true); };
  const halfway = await attempt();
  assert.deepEqual([halfway.status, halfway.body.partial], [503, true]);
  assert.deepEqual(await found("sam-gone"), before);

  // A second request while one runs is turned away.
  let release = () => {};
  let began = () => {};
  const reached = new Promise<void>((resolve) => { began = resolve; });
  upstream.onErase = () => { began(); return new Promise<void>((resolve) => { release = resolve; }); };
  const running = attempt();
  await reached;
  assert.equal((await attempt()).body.code, "running");
  release();
  assert.equal((await running).status, 200);
});

test("with sign-in off, they type their id, and the last person takes the connections along", { skip }, async () => {
  await leaveTraces("sam-gone");
  const { upstream, send, look } = server(["sam-gone"], { signedOut: "sam-gone" });
  assert.deepEqual(await look(), { id: "sam-gone", confirm: "handle", lastAdmin: false, others: false, connections: true });
  assert.equal((await send({ id: "sam-gone", handle: "sam" })).body.code, "wrong_handle");
  assert.deepEqual((await send({ id: "sam-gone", handle: " sam-gone " })).body, { deleted: true, next: "first-run" });
  assert.deepEqual(await found("sam-gone"), ["AgentTask.shortId"]);
  assert.equal(upstream.disconnected.length, 5);
  assert.deepEqual(upstream.logs, []);
});
