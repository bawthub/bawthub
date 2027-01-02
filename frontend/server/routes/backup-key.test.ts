// TASK-5096: who gets the recovery file, how saving it is confirmed, and Setup waiting for it.
import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { BackupKeyUnavailable, createBackupKeyClient, type BackupKeyClient, type BackupKeyStatus } from "../lib/auth/backupKey";
import { setRequestUser, setSignInStatus, type RequestUserInfo } from "../lib/identity/requestUser";
import { setServiceCaller, type ServiceCaller } from "../lib/identity/serviceCaller";
import { proxyRoutes } from "../middleware/proxy";
import { routeGuard } from "../middleware/routeGuard";
import { createBackupKeyRoutes, createBackupKeySetupGuard } from "./backup-key";

const FILE = "BawtHub recovery v1\nInstallation: home\nCreated: 2026-01-01\nROOT-SAMPLE\nBACKUP-SAMPLE\n";
const SAVED = "2026-01-01T12:00:00+00:00";
const ADMIN: RequestUserInfo = { id: "alice", email: null, via: "session", role: "admin" };
const down = async () => { throw new BackupKeyUnavailable("backup_key_unreachable"); };

function fixture(options: {
  user?: RequestUserInfo; caller?: ServiceCaller; signIn?: boolean; installation?: string;
  status?: Partial<BackupKeyStatus> | null; client?: Partial<BackupKeyClient>;
} = {}) {
  const signIn = options.signIn ?? true;
  const calls: string[] = [];
  const who = { user: options.user ?? ADMIN };
  const clock = { now: 1_000 };
  const client: BackupKeyClient = {
    status: async () => options.status === null ? null : { available: true, confirmedAt: null, required: false, ...options.status },
    file: async (installation) => { calls.push(`file ${installation}`); return { file: FILE, digest: "d1" }; },
    confirm: async (digest) => { calls.push(`confirm ${digest}`); return SAVED; },
    ...options.client,
  };
  const app = new Hono<AppEnv>();
  app.use("/api/*", async (c, next) => {
    if (signIn) setSignInStatus(c, "user");
    setRequestUser(c, who.user);
    if (options.caller) setServiceCaller(c, options.caller);
    await next();
  });
  app.use("/api/*", routeGuard);
  app.use("/api/*", createBackupKeySetupGuard({ signIn, client }));
  app.route("/", createBackupKeyRoutes({ signIn, client, now: () => clock.now, installation: () => options.installation ?? "home" }));
  app.all("/api/*", (c) => { calls.push(`forwarded ${c.req.path}`); return c.text("forwarded"); });
  const post = (path: string, body?: unknown) => app.request(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });
  return {
    calls, who, clock, post,
    nightly: () => app.request("/api/backup-key/nightly"),
    status: async () => (await app.request("/api/backup-key")).json() as Promise<Record<string, unknown>>,
    download: () => post("/api/backup-key/download"),
    confirm: (downloadId: unknown) => post("/api/backup-key/confirm", { downloadId }),
  };
}

const codeOf = async (res: Response) => (await res.json() as { code: string }).code;
const idOf = (res: Response) => res.headers.get("X-Backup-Key-Download")!;

test("only admins can see nightly backup locations; no recovery file is requested", async () => {
  assert.equal((await fixture({ user: { ...ADMIN, role: "user" } }).nightly()).status, 403);
  const admin = fixture();
  const response = await admin.nightly();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(admin.calls, []);
});

test("a signed-in admin downloads the file and confirms it once", async () => {
  const f = fixture();
  assert.deepEqual(await f.status(), { available: true, canDownload: true, reason: null, confirmedAt: null, required: false });
  const res = await f.download();
  assert.equal(res.status, 200);
  assert.equal(await res.text(), FILE);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.equal(res.headers.get("Content-Disposition"), 'attachment; filename="bawthub-recovery.txt"');
  const saved = await f.confirm(idOf(res));
  assert.deepEqual([saved.status, await saved.json()], [200, { confirmedAt: SAVED }]);
  assert.equal(await codeOf(await f.confirm(idOf(res))), "download_expired");
  assert.deepEqual(f.calls, ["file home", "confirm d1"]);
});

test("no bot, service, token, link sign-in, proxy, picked user or member gets it", async () => {
  const cases: [string, Parameters<typeof fixture>[0]][] = [
    ["member", { user: { ...ADMIN, role: "user" } }],
    ["access token", { user: { ...ADMIN, role: null } }],
    ["link or home network", { user: { ...ADMIN, short: true } }],
    ["proxy", { user: { ...ADMIN, via: "proxy" } }],
    ["picked", { user: { ...ADMIN, via: "picker" } }],
    ["service token", { caller: { kind: "service", verified: true } }],
    ["bot", { caller: { kind: "bot", botId: "helper", verified: true } }],
    ["bot let into admin routes", { user: { ...ADMIN, via: "bot" }, caller: { kind: "bot", botId: "helper", verified: true, actingUser: "alice" } }],
    ["sign-in off", { signIn: false }],
    ["sign-in off, picked", { signIn: false, user: { ...ADMIN, via: "picker" } }],
  ];
  for (const [name, options] of cases) {
    const f = fixture(options);
    for (const res of [await f.download(), await f.confirm("anything")]) {
      assert.ok([403, 409].includes(res.status), `${name}: ${res.status}`);
      assert.doesNotMatch(await res.text(), /SAMPLE/, name);
    }
    assert.deepEqual(f.calls, [], name);
  }
});

test("the page is told why it can't download", async () => {
  const read = async (options: Parameters<typeof fixture>[0]) => fixture(options).status();
  const off = await read({ signIn: false, user: { ...ADMIN, via: "picker" }, status: { required: true } });
  assert.match(String(off.reason), /bh backup key FILE/);
  assert.deepEqual([off.canDownload, off.required], [false, false], "an install without sign-in is never held up");
  const byLink = await read({ user: { ...ADMIN, short: true }, status: { required: true } });
  assert.match(String(byLink.reason), /password or passkey/);
  assert.deepEqual([byLink.canDownload, byLink.required], [false, true]);
  const broken = await read({ status: { available: false } });
  assert.deepEqual([broken.available, broken.canDownload, typeof broken.reason], [false, false, "string"]);
  const old = await read({ status: null });
  assert.deepEqual([old.available, old.canDownload, old.required], [false, false, false]);
  assert.equal((await read({ status: { confirmedAt: SAVED } })).confirmedAt, SAVED);
});

test("a download id is its own user's and lasts 15 minutes", async () => {
  const f = fixture();
  const id = idOf(await f.download());
  f.who.user = { ...ADMIN, id: "bob" };
  assert.equal(await codeOf(await f.confirm(id)), "download_expired");
  f.who.user = ADMIN;
  f.clock.now += 15 * 60_000;
  assert.equal(await codeOf(await f.confirm(id)), "download_expired");
  for (const bad of [undefined, 7, ""]) assert.equal((await f.confirm(bad)).status, 400);
  assert.deepEqual(f.calls, ["file home"]);
});

test("a changed key asks for a new download; an unreachable backend keeps the id", async () => {
  const changed = fixture({ client: { confirm: async () => null } });
  const stale = await changed.confirm(idOf(await changed.download()));
  assert.deepEqual([stale.status, await codeOf(stale)], [409, "backup_key_changed"]);

  let up = false;
  const flaky = fixture({ client: { confirm: async () => (up ? SAVED : down()) } });
  const id = idOf(await flaky.download());
  assert.equal((await flaky.confirm(id)).status, 503);
  up = true;
  assert.equal((await flaky.confirm(id)).status, 200);
});

test("the installation's name is always one printable line", async () => {
  for (const [raw, name] of [["", "bawthub"], [" my\nplace\u2603 ", "myplace"], ["x".repeat(200), "x".repeat(100)]]) {
    const f = fixture({ installation: raw });
    await f.download();
    assert.deepEqual(f.calls, [`file ${name}`]);
  }
});

// ── Setup ──────────────────────────────────────────────────────────────────

const CREATES = [
  "/api/chat/proxy/v1/setup/first-bot", "/api/chat/proxy/v1/setup/bot-presets", "/api/llm/setup/first-bot/",
  "/api/chat/setup/bot-presets", "/api/chat/proxy/v1/setup%2Ffirst-bot", "/api/chat/proxy//v1/setup/%62ot-presets",
];

test("the first bot waits for the file, whatever way the path is written, and nothing is forwarded", async () => {
  const f = fixture({ status: { required: true } });
  for (const path of CREATES) {
    const res = await f.post(path, {});
    assert.equal(res.status, 409, path);
    const body = await res.json() as { code: string; detail: string };
    assert.equal(body.code, "backup_key_not_saved");
    assert.match(body.detail, /recovery file/);
  }
  assert.deepEqual(f.calls, []);
  assert.equal((await f.post("/api/chat/proxy/v1/setup/seed", {})).status, 200, "the rest of Setup carries on");
});

test("nothing is held up once saved, with sign-in off, or by an older backend", async () => {
  for (const options of [{}, { signIn: false, status: { required: true } }, { status: null }]) {
    for (const path of CREATES) assert.equal((await fixture(options).post(path, {})).status, 200, path);
  }
});

test("a backend that can't answer doesn't let the first bot through", async () => {
  const f = fixture({ client: { status: down } });
  assert.equal((await f.post(CREATES[0], {})).status, 503);
  assert.deepEqual(f.calls, []);
});

// ── The backend, and the proxy around it ───────────────────────────────────

test("the client sends the service token and never repeats the file in an error", async () => {
  const sent: string[] = [];
  let reply = Response.json({ file: FILE, digest: "d1" });
  const client = createBackupKeyClient({
    baseUrl: async () => "http://llm.test", token: () => "t".repeat(40),
    fetch: async (url, init) => {
      sent.push(`${init?.method} ${String(url)} ${new Headers(init?.headers).get("authorization") === `Bearer ${"t".repeat(40)}`}`);
      return reply;
    },
  });
  assert.deepEqual(await client.file("home"), { file: FILE, digest: "d1" });
  reply = Response.json({ detail: "backup_key_changed" }, { status: 409 });
  assert.equal(await client.confirm("d1"), null);
  reply = Response.json({ detail: "Not Found" }, { status: 404 });
  assert.equal(await client.status(), null);
  assert.deepEqual(sent, [
    "POST http://llm.test/v1/internal/backup-key/file true", "POST http://llm.test/v1/internal/backup-key/confirm true",
    "GET http://llm.test/v1/internal/backup-key true",
  ]);
  reply = Response.json({ file: FILE });
  await assert.rejects(client.file("home"), (err: Error) => err instanceof BackupKeyUnavailable && !err.message.includes("SAMPLE"));
  reply = Response.json({ detail: "backup_key_unavailable" }, { status: 503 });
  await assert.rejects(client.file("home"), { code: "backup_key_unavailable" });
});

test("no proxy path reaches the backend's own routes, even for an admin", async (t) => {
  const upstream: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === "/health") return Response.json({ status: "ok" });
    upstream.push(url.pathname);
    return Response.json({ file: FILE });
  });
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => { setSignInStatus(c, "user"); setRequestUser(c, ADMIN); await next(); });
  app.route("/", proxyRoutes);
  for (const [method, path] of [
    ["GET", "/api/chat/proxy/v1/internal/backup-key"], ["POST", "/api/chat/proxy/v1/internal/backup-key/file"],
    ["POST", "/api/llm/internal/backup-key/file/"], ["POST", "/api/chat/internal/backup-key/confirm"],
    ["POST", "/api/chat/proxy/v1/internal%2Fbackup-key%2Ffile"], ["POST", "/api/chat/proxy//v1//internal/%62ackup-key/file"],
    ["POST", "/api/media/%2e%2e/internal/backup-key/file"], ["POST", "/api/llm/internal/backup-key/file?x=1"],
  ]) {
    const res = await app.request(path, { method });
    assert.ok(res.status === 404 || res.status === 400, `${path}: ${res.status}`);
    assert.doesNotMatch(await res.text(), /SAMPLE/);
  }
  assert.deepEqual(upstream, []);
});
