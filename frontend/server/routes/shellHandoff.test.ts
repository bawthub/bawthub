import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createShellHandoffRoutes, DESKTOP_SIGN_IN_PAGE, parseCookieHeader, SHELL_HANDOFF_DONE_PATH } from "./shellHandoff";

const verifier = "v".repeat(43);
const challenge = createHash("sha256").update(verifier).digest("base64url");
const SECRET = "p".repeat(40);
const trusted = { BAWTHUB_IDENTITY_HEADERS: "trusted", BAWTHUB_IDENTITY_PROXY_SECRET: SECRET } as NodeJS.ProcessEnv;
const signedIn = {
  "x-forwarded-email": "owner@example.com",
  "x-bawthub-proxy-secret": SECRET,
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
  assert.equal((await confirm(app, { "x-forwarded-email": "owner@example.com", cookie: signedIn.cookie })).status, 404);
  assert.equal((await confirm(app, { ...signedIn, cookie: "theme=dark" })).status, 404);
  assert.equal((await confirm(app, signedIn, "short")).status, 400);
  assert.equal((await app.request("/api/shell/handoff/start?challenge=short", { headers: signedIn })).status, 400);
});

test("the iPhone app gets its code through its own link, other devices never do", async () => {
  const app = createShellHandoffRoutes({ env: trusted });
  const iphone = { ...signedIn, "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)" };
  const android = { ...signedIn, "user-agent": "Mozilla/5.0 (Linux; Android 16)" };
  const start = await app.request(`/api/shell/handoff/start?challenge=${challenge}.ios`, { headers: iphone });
  assert.ok((await start.text()).includes(`name="challenge" value="${challenge}.ios"`));

  const post = (headers: Record<string, string>) => {
    const { body, ...ct } = form({ challenge: `${challenge}.ios` });
    return app.request("/api/shell/handoff/start", { method: "POST", headers: { ...headers, ...ct, "sec-fetch-site": "same-origin" }, body });
  };
  const res = await post(iphone);
  const code = codeOf(res);
  const done = res.headers.get("location") ?? "";
  assert.match(done, /&app=ios$/);
  assert.ok((await (await app.request(done, { headers: iphone })).text()).includes(`url=bawthub-app://handoff?code=${code}"`));
  assert.doesNotMatch(await (await app.request(done, { headers: android })).text(), /bawthub-app:/);
  assert.doesNotMatch(await (await app.request(`${SHELL_HANDOFF_DONE_PATH}?app=ios&code=%22%3E`, { headers: iphone })).text(), /bawthub-app:/);
  assert.equal((await claim(app, code)).status, 200);
});

test("the Android app gets the same link only on an install configured with a port", async () => {
  const ch = `${challenge}.android`;
  const install = (address: Record<string, string>) => createShellHandoffRoutes({ env: { ...trusted, ...address } });
  const start = (app: App, headers: Record<string, string>) => app.request(`/api/shell/handoff/start?challenge=${ch}`, { headers });
  const withPort = "https://hub.example.com:8443";

  // The configured address decides, also behind a proxy that drops the port from Host.
  for (const host of ["hub.example.com:8443", "hub.example.com"]) {
    const app = install({ BAWTHUB_AUTH_URL: "", LLM_BAWT_PUBLIC_ORIGIN: withPort });
    const headers = { ...signedIn, host };
    assert.ok((await (await start(app, headers)).text()).includes(`name="challenge" value="${ch}"`), host);
    const res = await confirm(app, headers, ch);
    const code = codeOf(res);
    const done = await app.request(res.headers.get("location") ?? "", { headers });
    assert.ok((await done.text()).includes(`url=bawthub-app://handoff?code=${code}"`), host);
    assert.equal((await claim(app, code)).status, 200, host);
  }

  // A request can't ask for it by naming a port.
  const refused: Record<string, string>[] = [
    {},
    { BAWTHUB_AUTH_URL: "https://hub.example.com" },
    { BAWTHUB_AUTH_URL: "https://hub.example.com:443" },
    { LLM_BAWT_PUBLIC_ORIGIN: "https://hub.example.com", AGENT_ORIGIN: withPort },
    { BAWTHUB_AUTH_URL: "https://hub.example.com:443", LLM_BAWT_PUBLIC_ORIGIN: withPort },
    { BAWTHUB_AUTH_URL: "hub.example.com", LLM_BAWT_PUBLIC_ORIGIN: withPort },
    { AGENT_ORIGIN: "http://10.0.0.5:3000" },
  ];
  for (const address of refused) {
    const app = install(address);
    const headers = { ...signedIn, host: "hub.example.com:8443", "x-forwarded-host": "hub.example.com:8443" };
    const label = JSON.stringify(address);
    assert.equal((await start(app, headers)).status, 400, label);
    assert.equal((await confirm(app, headers, ch)).status, 400, label);
    const done = await app.request(`${SHELL_HANDOFF_DONE_PATH}?code=${"c".repeat(43)}&app=android`, { headers });
    assert.doesNotMatch(await done.text(), /bawthub-app:/, label);
  }
});

test("phone: with BawtHub's own sign-in, signs in first, then claiming creates the app's own session once", async () => {
  const made: unknown[] = [];
  let who: string | null = null;
  const app = createShellHandoffRoutes({
    env: {} as NodeJS.ProcessEnv,
    person: async () => who === null ? null : { label: who, mint: async (kind) => { made.push(kind); return minted("p1"); } },
  });
  const ch = `${challenge}.ios`;
  const start = `/api/shell/handoff/start?challenge=${ch}`;
  const out = await app.request(start);
  assert.equal(out.status, 303);
  assert.equal(out.headers.get("location"), `${DESKTOP_SIGN_IN_PAGE}?app=${ch}`);
  assert.equal((await confirm(app, {}, ch)).status, 403);

  who = "Sam <b>";
  assert.match(await (await app.request(start)).text(), /Sam &#60;b&#62;/);
  const code = codeOf(await confirm(app, {}, ch));
  assert.deepEqual(made, []);
  const done = await claim(app, code);
  assert.match(done.headers.getSetCookie()[0], /^hub\.session=p1; .*HttpOnly.*Secure/);
  assert.equal((await claim(app, code)).status, 400);
  assert.deepEqual(made, ["phone"]);

  const other = codeOf(await confirm(app, {}, ch));
  assert.equal((await claim(app, other, "w".repeat(43))).status, 400);
  assert.deepEqual(made, ["phone"]);
});

test("cookie names are configurable", async () => {
  const app = createShellHandoffRoutes({ env: { ...trusted, BAWTHUB_SHELL_HANDOFF_COOKIES: "sess" } });
  const code = codeOf(await confirm(app, { ...signedIn, "x-forwarded-email": "a@example.com", cookie: "sess=1; _oauth2_proxy=2" }));
  assert.deepEqual((await claim(app, code)).headers.getSetCookie().map((s) => s.split(";")[0]), ["sess=1"]);
});

test("parses cookie headers and drops malformed pairs", () => {
  assert.deepEqual(parseCookieHeader("a=1; b = 2 ;bad; c=x y"), [["a", "1"], ["b", "2"]]);
});

const app0 = `${challenge}.51234`;
const desktop = "/api/shell/handoff/desktop";
const minted = (value: string) => [{ name: "hub.session", value, path: "/", httpOnly: true, secure: true, sameSite: "Lax" as const, expires: Math.floor(Date.now() / 1000) + 86_400 }];

async function confirmDesktop(app: App, headers: Record<string, string> = {}, value = app0) {
  const { body, ...ct } = form({ app: value });
  return app.request(desktop, { method: "POST", headers: { ...ct, "sec-fetch-site": "same-origin", ...headers }, body });
}

test("desktop: the code goes only to this computer, and claiming creates the app's own session once", async () => {
  let sessions = 0;
  const app = createShellHandoffRoutes({ env: {} as NodeJS.ProcessEnv, person: async () => ({ label: "Sam <b>", mint: async () => minted(`s${++sessions}`) }) });
  const ask = await app.request(`${desktop}?app=${app0}`);
  assert.equal(ask.status, 200);
  assert.match(await ask.text(), /Sam &#60;b&#62;/);
  const res = await confirmDesktop(app);
  assert.equal(res.status, 303);
  const to = new URL(res.headers.get("location") ?? "");
  assert.equal(to.origin, "http://127.0.0.1:51234");
  assert.equal(sessions, 0);
  const code = to.searchParams.get("code") ?? "";
  const done = await claim(app, code);
  assert.equal(done.status, 200);
  const [cookie] = done.headers.getSetCookie();
  assert.match(cookie, /^hub\.session=s1; .*HttpOnly.*Secure/);
  assert.equal((await claim(app, code)).status, 400);
  assert.equal(sessions, 1);
});

test("desktop: a wrong verifier creates no session", async () => {
  let sessions = 0;
  const app = createShellHandoffRoutes({ env: {} as NodeJS.ProcessEnv, person: async () => ({ label: "Sam", mint: async () => { sessions++; return []; } }) });
  const code = new URL((await confirmDesktop(app)).headers.get("location") ?? "").searchParams.get("code") ?? "";
  assert.equal((await claim(app, code, "w".repeat(43))).status, 400);
  assert.equal((await claim(app, code)).status, 400);
  assert.equal(sessions, 0);
});

test("desktop: someone not signed in goes to the sign-in page and can't confirm", async () => {
  const app = createShellHandoffRoutes({ env: {} as NodeJS.ProcessEnv, person: async () => null });
  const res = await app.request(`${desktop}?app=${app0}`);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), `${DESKTOP_SIGN_IN_PAGE}?app=${app0}`);
  assert.equal((await confirmDesktop(app)).status, 403);
});

test("desktop: behind a sign-in proxy the proxy's session is copied", async () => {
  const app = createShellHandoffRoutes({ env: trusted });
  const code = new URL((await confirmDesktop(app, signedIn)).headers.get("location") ?? "").searchParams.get("code") ?? "";
  assert.deepEqual((await claim(app, code)).headers.getSetCookie().map((s) => s.split(";")[0]), ["_oauth2_proxy_0=abc|def", "_oauth2_proxy_1=ghi"]);
});

test("desktop: bad addresses, cross-site confirms and outages are refused", async () => {
  const app = createShellHandoffRoutes({ env: {} as NodeJS.ProcessEnv, person: async () => ({ label: "Sam", mint: async () => [] }) });
  for (const bad of ["", challenge, `${challenge}.80`, `${challenge}.70000`, `${challenge}.1234@evil.example`, `short.51234`]) {
    assert.equal((await app.request(`${desktop}?app=${encodeURIComponent(bad)}`)).status, 400, bad);
    assert.equal((await confirmDesktop(app, {}, bad)).status, 400, bad);
  }
  assert.equal((await confirmDesktop(app, { "sec-fetch-site": "cross-site" })).status, 403);
  const down = createShellHandoffRoutes({ env: {} as NodeJS.ProcessEnv, person: async () => { throw new Error("db"); } });
  assert.equal((await down.request(`${desktop}?app=${app0}`)).status, 404);
  assert.equal((await createShellHandoffRoutes({ env: {} as NodeJS.ProcessEnv }).request(`${desktop}?app=${app0}`)).status, 404);
});
