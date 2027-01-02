import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { BROWSER_CHECK_ENTITY_ID } from "../lib/auth/browserCheck";
import type { AppEnv } from "../lib/env";
import { setRequestUser, setSignInStatus, type RequestUserInfo } from "../lib/identity/requestUser";
import { setServiceCaller, type ServiceCaller } from "../lib/identity/serviceCaller";
import { HUB_RULES } from "../lib/auth/routeRules";
import { mayUse, routeGuard } from "./routeGuard";

interface Who { user?: RequestUserInfo; caller?: ServiceCaller; signIn?: boolean }

const user = (via: RequestUserInfo["via"], role?: string, id = "alice"): RequestUserInfo => ({ id, email: null, via, role });
const WHO = {
  nobody: {},
  picked: { user: user("picker") },
  proxy: { user: user("proxy") },
  member: { user: user("session", "user"), signIn: true },
  admin: { user: user("session", "admin"), signIn: true },
  check: { user: user("session", "user", BROWSER_CHECK_ENTITY_ID), signIn: true },
  service: { caller: { kind: "service", verified: true }, signIn: true },
  bot: { caller: { kind: "bot", botId: "helper", verified: true }, signIn: true },
  forgedBot: { user: user("proxy"), caller: { kind: "bot", botId: "helper", verified: false } },
  admittedBot: { user: user("bot"), caller: { kind: "bot", botId: "helper", verified: true, actingUser: "alice" }, signIn: true },
} satisfies Record<string, Who>;

function appAs(who: Who) {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    if (who.signIn) setSignInStatus(c, who.user ? "user" : "none");
    if (who.user) setRequestUser(c, who.user);
    if (who.caller) setServiceCaller(c, who.caller);
    await next();
  });
  app.get("/may", (c) => c.json(mayUse(c, "POST", "/api/tasks/tasks/1/reviews")));
  app.use("/api/*", routeGuard);
  app.all("/api/*", async (c) => c.text(`ok ${await c.req.text()}`));
  return app;
}

/** "ok", or the code of the refusal. */
async function ask(who: Who, method: string, path: string, body?: unknown): Promise<string> {
  const res = await appAs(who).request(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  if (res.ok) return "ok";
  const { code, error, detail } = await res.json() as { code: string; error: string; detail?: string };
  // Pages show `detail` or `error`, whichever they read first: both are the sentence, never the code.
  for (const shown of [error, detail ?? error]) assert.match(shown, /^[A-Z].* /, code);
  assert.equal(res.status, code === "user_required" ? 401 : code === "unknown_route" ? 404 : 403, code);
  assert.equal(res.headers.get("cache-control"), "no-store");
  return code;
}

const NAMES = Object.keys(WHO) as (keyof typeof WHO)[];
async function outcomes(method: string, path: string) {
  return Object.fromEntries(await Promise.all(NAMES.map(async (name) => [name, await ask(WHO[name], method, path)])));
}

test("a public route passes everyone; an undeclared one is nobody's", async () => {
  assert.deepEqual(new Set(Object.values(await outcomes("GET", "/api/health"))), new Set(["ok"]));
  assert.deepEqual(new Set(Object.values(await outcomes("GET", "/api/not-a-route"))), new Set(["unknown_route"]));
});

test("a task write: any user, and bots with the service token", async () => {
  assert.deepEqual(await outcomes("POST", "/api/tasks/tasks"), {
    nobody: "user_required", picked: "ok", proxy: "ok", member: "ok", admin: "ok", check: "ok",
    service: "ok", bot: "ok", forgedBot: "ok", admittedBot: "ok",
  });
});

test("a decision that needs a real person is refused to bots and their check account", async () => {
  assert.deepEqual(await outcomes("POST", "/api/chat/approvals/1/resolve"), {
    nobody: "user_required", picked: "ok", proxy: "ok", member: "ok", admin: "ok", check: "person_required",
    service: "operator_required", bot: "operator_required", forgedBot: "operator_required", admittedBot: "operator_required",
  });
});

test("an admin route: an admin, or a bot let in for its turn's user", async () => {
  assert.deepEqual(await outcomes("DELETE", "/api/avatar/models"), {
    nobody: "user_required", picked: "ok", proxy: "ok", member: "admin_required", admin: "ok", check: "admin_required",
    service: "operator_required", bot: "operator_required", forgedBot: "operator_required", admittedBot: "ok",
  });
});

test("running an operation, granting and allowing the computer need a proven admin", async () => {
  for (const [method, path] of [["POST", "/api/chat/ops/run"], ["PUT", "/api/system/bot-grants/tag/bots/helper"], ["PUT", "/api/computer-access"]]) {
    assert.deepEqual(await outcomes(method, path), {
      nobody: "user_required", picked: "sign_in_required", proxy: "ok", member: "admin_required", admin: "ok", check: "admin_required",
      service: "operator_required", bot: "operator_required", forgedBot: "operator_required", admittedBot: "operator_required",
    }, path);
  }
});

test("the backup keys: only an admin's own password or passkey", async () => {
  for (const path of ["/api/backup-key/download", "/api/backup-key/confirm"]) {
    assert.deepEqual(await outcomes("POST", path), {
      nobody: "user_required", picked: "sign_in_required", proxy: "sign_in_required", member: "admin_required", admin: "ok", check: "admin_required",
      service: "operator_required", bot: "operator_required", forgedBot: "operator_required", admittedBot: "operator_required",
    }, path);
    const byLink: Who = { user: { ...user("session", "admin"), short: true }, signIn: true };
    assert.equal(await ask(byLink, "POST", path), "sign_in_required", path);
  }
});

test("the freeze: any proven person and an admitted bot, never the check account", async () => {
  assert.deepEqual(await outcomes("POST", "/api/system/freeze"), {
    nobody: "user_required", picked: "sign_in_required", proxy: "ok", member: "ok", admin: "ok", check: "person_required",
    service: "operator_required", bot: "operator_required", forgedBot: "operator_required", admittedBot: "ok",
  });
});

test("a service-only route takes the service token and nothing else", async () => {
  const result = await outcomes("POST", "/api/system/bots/helper/deleted");
  for (const name of NAMES) {
    const verified = (WHO[name] as Who).caller?.verified;
    assert.equal(result[name], verified ? "ok" : "operator_required", name);
  }
});

test("llm-bawt through the proxy: anyone reads, only an admin changes it, in every spelling", async () => {
  for (const path of ["/api/chat/proxy/v1/settings", "/api/llm/settings", "/api/chat/settings"]) {
    assert.equal(await ask(WHO.member, "GET", path), "ok", path);
    for (const who of [WHO.member, WHO.check]) assert.equal(await ask(who, "PUT", path), "admin_required", path);
    assert.equal(await ask(WHO.admin, "PUT", path), "ok", path);
  }
  assert.equal(await ask(WHO.member, "DELETE", "/api/chat/proxy/v1/personas%2Fx"), "admin_required");
  assert.equal(await ask(WHO.member, "GET", "/api/chat/proxy/v1/x/..%2Fadmin%2Fgates"), "admin_required");
});

test("the connected notes and a purge preview are read only by an admin", async () => {
  for (const path of ["integrations/keep/keep/notes", "integrations/keep/keep/notes/n1", "integrations/keep/keep/notes/n1/attachments/a1",
    "bots/helper/purge-preview"]) {
    for (const who of [WHO.member, WHO.check]) assert.equal(await ask(who, "GET", `/api/chat/proxy/v1/${path}`), "admin_required", path);
    assert.equal(await ask(WHO.admin, "GET", `/api/chat/proxy/v1/${path}`), "ok", path);
  }
  assert.equal(await ask(WHO.member, "GET", "/api/chat/proxy/v1/integrations/keep"), "ok");
});

test("a route needing llm-bawt's service token is never opened to a bot", async () => {
  assert.equal(await ask(WHO.member, "DELETE", "/api/chat/proxy/v1/history"), "ok");
  assert.equal(await ask(WHO.admittedBot, "DELETE", "/api/chat/proxy/v1/history"), "operator_required");
  assert.equal(await ask(WHO.admittedBot, "PATCH", "/api/chat/proxy/v1/tool-approval-policies/1"), "operator_required");
});

test("without admin, a person changes only their own profile", async () => {
  for (const [path, own] of [
    ["/api/llm/profiles/alice", true], ["/api/llm/profiles/Alice?entity_type=user", true],
    ["/api/chat/proxy/v1/profiles/user/alice", true], ["/api/llm/profiles/bob", false],
    ["/api/llm/profiles/alice?entity_type=bot", false], ["/api/chat/proxy/v1/profiles/user/bob", false],
    ["/api/chat/proxy/v1/profiles/bot/alice", false],
  ] as const) {
    assert.equal(await ask(WHO.member, "PATCH", path, {}), own ? "ok" : "admin_required", path);
    assert.equal(await ask(WHO.admin, "PATCH", path, {}), "ok", path);
  }
});

test("without admin, a person changes only their own attributes; the body still reaches the route", async (t) => {
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === "/health") return Response.json({ ok: true });
    assert.equal(url.searchParams.get("entity_id"), "alice");
    return Response.json({ attributes: [{ id: 7 }] });
  });
  const path = "/api/llm/profiles/attribute";
  const mine = { entity_type: "user", entity_id: "alice", key: "k" };
  const res = await appAs(WHO.member).request(path, { method: "POST", body: JSON.stringify(mine) });
  assert.equal(await res.text(), `ok ${JSON.stringify(mine)}`);
  for (const other of [{ ...mine, entity_id: "bob" }, { ...mine, entity_type: "bot" }, null, {}]) {
    assert.equal(await ask(WHO.member, "POST", path, other), "admin_required", JSON.stringify(other));
  }
  assert.equal(await ask(WHO.member, "PATCH", `${path}/7`, {}), "ok");
  assert.equal(await ask(WHO.member, "DELETE", `${path}/8`), "admin_required");
});

test("a failed ownership lookup refuses", async (t) => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("down"); });
  assert.equal(await ask(WHO.member, "DELETE", "/api/llm/profiles/attribute/7"), "admin_required");
});

test("a link opened in its own tab is refused in words; an API call in JSON", async () => {
  const app = appAs(WHO.member);
  const page = await app.request("/api/campus/houses/h1/preview", { headers: { accept: "text/html,*/*" } });
  assert.equal(page.status, 403);
  assert.equal(await page.text(), "Only an admin can do this");
});

test("mayUse answers what the guard would", async () => {
  for (const [name, expected] of [["member", true], ["bot", true], ["check", false], ["nobody", false], ["admittedBot", true]] as const) {
    assert.equal(await (await appAs(WHO[name]).request("/may")).json(), expected, name);
  }
});

// ── Every write route, by who may use it ───────────────────────────────────

/**
 * What a signed-in member, an admin, a bot, and a bot acting for its turn's
 * user get from each write route. It is written apart from routeRules.ts on
 * purpose: opening a write to more people has to be said twice. The first
 * line that matches decides, and a new write that matches none is admin only.
 */
const EVERYONE = ["member", "admin", "bot", "acting bot"];
const PEOPLE_AND_ACTING_BOTS = ["member", "admin", "acting bot"];
const WRITES: readonly (readonly [pattern: RegExp, allowed: readonly string[]])[] = [
  // Only llm-bawt reports these.
  [/ \/api\/tasks\/tasks\/:id\/activity$/, ["bot", "acting bot"]],
  [/ \/api\/system\/bots\/:slug\/(deleted|renamed)$/, ["bot", "acting bot"]],
  // Decisions a person makes, or an admin.
  [/ \/api\/chat\/approvals\/:id\/resolve$/, ["member", "admin"]],
  [/ \/api\/playground\/:id\/approve$/, ["member", "admin"]],
  // Deleting an account: only the person themselves.
  [/^POST \/api\/account\/deletion$/, ["member", "admin"]],
  [/ \/api\/computer-access\/dismiss$/, ["member", "admin"]],
  // Their own phone's test; a bot can't say it passed.
  [/ \/api\/system\/away\/check$/, ["member", "admin"]],
  [/ \/api\/page-handoffs\/:id\/(input|end)$/, ["member", "admin"]],
  [/ \/api\/(chat\/ops\/run|system\/bot-grants\/.*|computer-access|backup-key\/.*)$/, ["admin"]],
  // Shared work: tasks, projects, releases, and browser error reports.
  [/ \/api\/tasks\/tasks\/:taskRef\/conversation-context\//, PEOPLE_AND_ACTING_BOTS],
  [/ \/api\/tasks\//, EVERYONE],
  [/^PATCH \/api\/feedback\/:id$/, EVERYONE],
  [/^POST \/api\/clog$/, EVERYONE],
  // The installation: its health checks (bots keep them too), files and names.
  [/ \/api\/system\/health\/checks/, ["admin", "bot", "acting bot"]],
  [/ \/api\/system\/freeze/, PEOPLE_AND_ACTING_BOTS],
  // Anyone may add an avatar, as in chat; renaming or deleting one changes it for everybody.
  [/^POST \/api\/avatar\/models$/, PEOPLE_AND_ACTING_BOTS],
  [/ \/api\/(avatar\/models|notifications\/apple-push)\b/, ["admin", "acting bot"]],
  // A person's own chat, preferences and looks.
  [/^POST \/api\/repos\/work\/refresh$/, PEOPLE_AND_ACTING_BOTS],
  [/ \/api\/(chat|playground|avatar|feedback|uploads|preferences|notifications|bot-colors)(\/|$)/, PEOPLE_AND_ACTING_BOTS],
  [/./, ["admin", "acting bot"]],
];

test("every write route: what a member, an admin and a bot may do", async () => {
  const roles = { member: WHO.member, admin: WHO.admin, bot: WHO.bot, "acting bot": WHO.admittedBot };
  const wrong: string[] = [];
  const used = new Set<RegExp>();
  for (const line of HUB_RULES.lines.keys()) {
    const [method, pattern] = line.split(" ");
    if (method === "GET") continue;
    const [match, expected] = WRITES.find(([re]) => re.test(line))!;
    used.add(match);
    const path = pattern.replace(/:[A-Za-z]+(\{[^}]*\})?/g, "sample");
    const allowed: string[] = [];
    for (const [name, who] of Object.entries(roles)) if (await ask(who, method, path) === "ok") allowed.push(name);
    if (allowed.join() !== expected.join()) wrong.push(`${line}: ${allowed.join(", ") || "nobody"} (expected ${expected.join(", ")})`);
  }
  assert.deepEqual(wrong, []);
  assert.deepEqual(WRITES.filter(([re]) => !used.has(re)).map(([re]) => String(re)), [], "a line that matches no route");
});
