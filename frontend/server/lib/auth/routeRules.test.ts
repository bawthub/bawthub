// Every route the server answers has one declared rule (routeRules.ts), and
// the rule that applies to a request is the one written for its route.
import assert from "node:assert/strict";
import test, { before } from "node:test";
import { backendPath, BEFORE_SIGN_IN, HUB_RULES, LLM_RULES, PROXIED_ROUTES, ruleFor, RuleTable, VOICE_RULES } from "./routeRules";

/** Checks and wrappers that run in front of routes and answer none themselves. */
const MIDDLEWARE = new Set([
  "ALL /*", "ALL /api/*", "ALL /api/clog/csp-reports", "ALL /api/auth/oidc/providers", "ALL /api/auth/home-network/*",
  "ALL /api/system/health/checks/*", "ALL /api/tasks/retros/*", "ALL /api/tasks/releases/*", "ALL /api/tasks/releases",
  "ALL /api/preferences/navigation/*", "ALL /api/preferences/slash-commands/*", "ALL /api/repos/files/*",
]);

let app: (typeof import("../../app"))["app"];
let routes: { key: string; handler: unknown }[];
let guardAt: number;

before(async () => {
  // Building the app opens no connection; Prisma only needs an address to exist.
  process.env.DATABASE_URL ??= "postgresql://user:unused@127.0.0.1:1/none";
  ({ app } = await import("../../app"));
  routes = app.routes.map((route) => ({ key: `${route.method} ${route.path}`, handler: route.handler }));
  guardAt = app.routes.findIndex((route) => route.handler.name === "routeGuard");
});

test("every route has one rule, or is declared to run before sign-in", () => {
  assert.ok(guardAt > 0, "the route guard is mounted");
  const missing: string[] = [];
  routes.forEach(({ key }, at) => {
    if (MIDDLEWARE.has(key) || PROXIED_ROUTES.has(key)) return;
    if (at < guardAt ? !(key in BEFORE_SIGN_IN) : !HUB_RULES.lines.has(key)) missing.push(key);
  });
  assert.deepEqual(missing, [], "add a line for each of these in server/lib/auth/routeRules.ts");
});

test("a proxied catch-all is only ever mounted behind the guard", () => {
  routes.forEach(({ key }, at) => { if (PROXIED_ROUTES.has(key)) assert.ok(at > guardAt, key); });
});

test("no rule is left behind for a route that is gone", () => {
  const live = new Set(routes.map((route) => route.key));
  const stale = [...HUB_RULES.lines.keys(), ...Object.keys(BEFORE_SIGN_IN), ...PROXIED_ROUTES, ...MIDDLEWARE]
    .filter((key) => !live.has(key));
  assert.deepEqual(stale, []);
});

test("each request gets the rule of the route that answers it", () => {
  for (const [line, rule] of HUB_RULES.lines) {
    const [method, pattern] = line.split(" ");
    const path = pattern.replace(/:[A-Za-z]+(\{[^}]*\})?/g, "sample");
    const matched = app.router.match(method, path)[0] as unknown as [[unknown, { method: string; path: string }], unknown][];
    const answers = matched.map(([[, route]]) => `${route.method} ${route.path}`)
      .find((key) => HUB_RULES.lines.has(key) || PROXIED_ROUTES.has(key));
    assert.equal(answers, line, `${line} is hidden behind another route`);
    assert.equal(ruleFor(method, path), rule, line);
  }
});

test("a route nobody declared has no rule", () => {
  assert.equal(ruleFor("GET", "/api/brand-new"), null);
  assert.equal(ruleFor("DELETE", "/api/tasks"), null);
  assert.equal(ruleFor("GET", "/api/chat/playground/x"), null);
});

test("the most specific line wins, whatever the order", () => {
  const user = { who: "user" } as const;
  const admin = { who: "admin" } as const;
  const person = { who: "person" } as const;
  const table = new RuleTable().add(admin, "ALL /*").add(user, "GET /*", "GET /a/:id").add(person, "GET /a/b", "GET /a/:n{[0-9]+}/c");
  assert.equal(table.match("GET", "/a/b"), person);
  assert.equal(table.match("GET", "/a/x"), user);
  assert.equal(table.match("POST", "/a/x"), admin);
  assert.equal(table.match("GET", "/a/7/c"), person);
  assert.equal(table.match("GET", "/a/x/c"), user);
  assert.throws(() => table.add(user, "GET /a/b"), /declared twice/);
});

test("a proxied write nobody listed needs an admin; a read needs a user", () => {
  assert.equal(ruleFor("POST", "/api/chat/proxy/v1/brand-new")?.who, "admin");
  assert.equal(ruleFor("GET", "/api/llm/brand-new")?.who, "user");
  assert.equal(ruleFor("HEAD", "/api/llm/brand-new")?.who, "user");
  assert.equal(ruleFor("GET", "/api/chat/proxy/v1/admin/brand-new")?.who, "admin");
  assert.equal(ruleFor("GET", "/api/chat/proxy/v1/internal/brand-new")?.who, "admin");
  assert.equal(ruleFor("POST", "/api/v1/tts/admin/restart")?.who, "admin");
  assert.equal(ruleFor("POST", "/api/v1/tts/admin/restart")?.who, "admin");
});

test("another spelling of a proxied path gets the same rule", () => {
  const restart = LLM_RULES.lines.get("POST /v1/history/summarize");
  for (const path of [
    "/api/chat/history/summarize", "/api/llm/history/summarize", "/api/chat/proxy/v1/history/summarize/",
    "/api/chat/proxy//v1//history/summarize", "/api/chat/proxy/v1/history%2Fsummarize", "/api/media/%2e%2e/history/summarize",
  ]) assert.equal(ruleFor("POST", path), restart, path);
  assert.equal(ruleFor("GET", "/api/chat/proxy//example.com/v1/admin/x")?.who, "user");
  assert.equal(backendPath("//example.com/v1/bots"), "/example.com/v1/bots");
  assert.equal(ruleFor("GET", "/api/v1/tts%2Fadmin/providers"), VOICE_RULES.lines.get("GET /v1/tts/admin/*"));
});

test("a path that can be read two ways needs an admin", () => {
  for (const path of ["/api/llm/bots%3Fx", "/api/llm/a%23b", "/api/llm/%25zz", "/api/v1/%zz"]) {
    assert.equal(ruleFor("GET", path)?.who, "admin", path);
  }
});
