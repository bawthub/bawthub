import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createShellHandoffRoutes, parseCookieHeader, SHELL_HANDOFF_DONE_PATH } from "./shellHandoff";

const verifier = "v".repeat(43);
const challenge = createHash("sha256").update(verifier).digest("base64url");
const trusted = { BAWTHUB_IDENTITY_HEADERS: "trusted" } as NodeJS.ProcessEnv;
const signedIn = {
  "x-forwarded-email": "owner@example.com",
  cookie: "theme=dark; _oauth2_proxy_0=abc|def; _oauth2_proxy_1=ghi; other=1",
};
type App = ReturnType<typeof createShellHandoffRoutes>;

function form(fields: Record<string, string>) {
  return { "content-type": "application/x-www-form-urlencoded", body: new URLSearchParams(fields).toString() };
}

async function confirm(app: App, headers: Record<string, string> = signedIn, ch = challenge) {
  const { body, ...ct } = form({ challenge: ch });
  return app.request("/api/shell/handoff/start", { method: "POST", headers: { ...headers, ...ct, "sec-fetch-site": "same-origin" }, body });
}

function codeOf(res: Response): string {
  assert.equal(res.status, 303);
  const loc = res.headers.get("location") ?? "";
  assert.ok(loc.startsWith(`${SHELL_HANDOFF_DONE_PATH}?code=`), loc);
  return new URL(loc, "https://x").searchParams.get("code") ?? "";
}

function claim(app: App, code: string, v = verifier) {
  const { body, ...ct } = form({ code, verifier: v });
  return app.request("/api/shell/handoff/claim", { method: "POST", headers: ct, body });
}

test("the start page asks first and issues nothing on a GET", async () => {
  const app = createShellHandoffRoutes({ env: trusted });
  const res = await app.request(`/api/shell/handoff/start?challenge=${challenge}`, { headers: signedIn });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("location"), null);
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  const html = await res.text();
  assert.match(html, /owner@example\.com/);
  assert.match(html, /method="post"/);
});

test("hands only the proxy session cookies to the app, once", async () => {
  const app = createShellHandoffRoutes({ env: trusted });
  const code = codeOf(await confirm(app));
  const res = await claim(app, code);
  assert.equal(res.status, 200);
  const set = res.headers.getSetCookie();
  assert.deepEqual(set.map((s) => s.split(";")[0]), ["_oauth2_proxy_0=abc|def", "_oauth2_proxy_1=ghi"]);
  assert.ok(set.every((s) => s.includes("Secure") && s.includes("HttpOnly")));
  assert.equal((await claim(app, code)).status, 400);
});

test("a cross-site confirm is refused", async () => {
  const app = createShellHandoffRoutes({ env: trusted });
  const { body, ...ct } = form({ challenge });
  const res = await app.request("/api/shell/handoff/start", { method: "POST", headers: { ...signedIn, ...ct, "sec-fetch-site": "cross-site" }, body });
  assert.equal(res.status, 403);
});

test("a wrong verifier burns the code", async () => {
  const app = createShellHandoffRoutes({ env: trusted });
  const code = codeOf(await confirm(app));
  assert.equal((await claim(app, code, "w".repeat(43))).status, 400);
  assert.equal((await claim(app, code)).status, 400);
});

test("codes expire after a minute", async () => {
  let t = 0;
  const app = createShellHandoffRoutes({ env: trusted, now: () => t });
  const code = codeOf(await confirm(app));
  t = 61_000;
  assert.equal((await claim(app, code)).status, 400);
});

test("refuses without a proxy-signed-in request", async () => {
  assert.equal((await confirm(createShellHandoffRoutes({ env: {} as NodeJS.ProcessEnv }))).status, 404);
  const app = createShellHandoffRoutes({ env: trusted });
  assert.equal((await confirm(app, { cookie: signedIn.cookie })).status, 404);
  assert.equal((await confirm(app, { "x-forwarded-email": "owner@example.com", cookie: "theme=dark" })).status, 404);
  assert.equal((await confirm(app, signedIn, "short")).status, 400);
  assert.equal((await app.request("/api/shell/handoff/start?challenge=short", { headers: signedIn })).status, 400);
});

test("cookie names are configurable", async () => {
  const app = createShellHandoffRoutes({ env: { ...trusted, BAWTHUB_SHELL_HANDOFF_COOKIES: "sess" } });
  const code = codeOf(await confirm(app, { "x-forwarded-email": "a@example.com", cookie: "sess=1; _oauth2_proxy=2" }));
  assert.deepEqual((await claim(app, code)).headers.getSetCookie().map((s) => s.split(";")[0]), ["sess=1"]);
});

test("parses cookie headers and drops malformed pairs", () => {
  assert.deepEqual(parseCookieHeader("a=1; b = 2 ;bad; c=x y"), [["a", "1"], ["b", "2"]]);
});
