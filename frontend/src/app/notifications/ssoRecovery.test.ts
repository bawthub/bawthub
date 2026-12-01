import assert from "node:assert/strict";
import test from "node:test";
import { createSsoRecovery, shouldCheckSso } from "./ssoRecovery";

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

const redirect = { type: "opaqueredirect", status: 0, ok: false } as Response;
const fetcher = (response: Response, calls: Array<{ url: string; init?: RequestInit }>): typeof fetch =>
  (async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return response;
  }) as typeof fetch;

test("SSO probe follows only an auth-endpoint redirect with a top-level navigation", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  let navigations = 0;
  const check = createSsoRecovery(fetcher(redirect, calls), () => { navigations++; }, storage(), () => 10_000);
  assert.equal(await check(), "redirected");
  assert.equal(await check(), "redirected");
  assert.equal(navigations, 1);
  assert.deepEqual(calls, [{
    url: "/api/chat/auth",
    init: { redirect: "manual", credentials: "same-origin", cache: "no-store" },
  }]);
});

test("expired login attempts are guarded across reloads, then re-enabled after healthy auth", async () => {
  const store = storage();
  let navigations = 0;
  let clock = 10_000;
  const expired = () => createSsoRecovery(fetcher(redirect, []), () => { navigations++; }, store, () => clock);
  assert.equal(await expired()(), "redirected");
  assert.equal(await expired()(), "guarded");
  assert.equal(navigations, 1);

  const healthy = createSsoRecovery(fetcher(Response.json({ entity_id: "operator" }), []), () => { navigations++; }, store, () => clock);
  assert.equal(await healthy(), "ok");
  assert.equal(await expired()(), "redirected");
  clock += 5 * 60 * 1000;
  assert.equal(await expired()(), "redirected");
  assert.equal(navigations, 3);
});

test("unrelated status codes and failed auth probes never trigger sign-in", async () => {
  assert.equal(shouldCheckSso(400), true);
  assert.equal(shouldCheckSso(401), true);
  assert.equal(shouldCheckSso(403), true);
  assert.equal(shouldCheckSso(500), true);
  for (const status of [200, 404, 429]) assert.equal(shouldCheckSso(status), false);
  let navigations = 0;
  const navigate = () => { navigations++; };
  const notExpired = createSsoRecovery(fetcher(Response.json({ error: "forbidden" }, { status: 403 }), []), navigate, storage());
  assert.equal(await notExpired(), "ok");
  const offline = createSsoRecovery((async () => { throw new TypeError("Load failed"); }) as typeof fetch, navigate);
  assert.equal(await offline(), "unavailable");
  assert.equal(navigations, 0);
});

test("simultaneous failures share one auth probe and one navigation", async () => {
  let calls = 0;
  let navigations = 0;
  const check = createSsoRecovery((async () => {
    calls++;
    await new Promise((resolve) => setTimeout(resolve, 0));
    return redirect;
  }) as typeof fetch, () => { navigations++; }, storage(), () => 10_000);
  assert.deepEqual(await Promise.all([check(), check(), check()]), ["redirected", "redirected", "redirected"]);
  assert.equal(calls, 1);
  assert.equal(navigations, 1);
});
