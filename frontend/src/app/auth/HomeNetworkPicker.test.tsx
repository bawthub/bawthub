import assert from "node:assert/strict";
import { after, afterEach, before, mock, test, type TestContext } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import type { Root } from "react-dom/client";

const win = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  HTMLElement: { configurable: true, value: win.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

let passkeyAttempts = 0;
mock.module("@/lib/auth/authClient", {
  namedExports: {
    PASSWORDS_DIFFER: "The two passwords don't match.",
    signInWithPassword: async () => null,
    signInWithPasskey: async () => { passkeyAttempts += 1; return null; },
    listOidcProviders: async () => [{ providerId: "test-provider", displayName: "Test provider" }],
    startOidc: async (id: string) => { started.push(id); return null; },
  },
});
mock.module("@/lib/auth/signInState", { namedExports: { claimOwner: async () => {} } });
// Exercise the real provider buttons without the unrelated app refresh stream.
mock.module("@/lib/notifications/liveRefresh", { namedExports: { useLiveRefresh() {} } });

let SignInForm: typeof import("./SignInScreens").SignInForm;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ({ SignInForm } = await import("./SignInScreens"));
  ({ createRoot } = await import("react-dom/client"));
});

let root: Root | null = null;
let client: QueryClient | null = null;
let completions = 0;
let started: string[] = [];
const onDone = () => { completions += 1; };

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  client?.clear();
  client = null;
  document.body.replaceChildren();
  completions = 0;
  passkeyAttempts = 0;
  started = [];
  win.sessionStorage.clear();
});
after(() => win.happyDOM.close());

type Request = { url: string; method: string; credentials?: RequestCredentials; cache?: RequestCache; body?: BodyInit | null; headers?: HeadersInit };
function stubRequests(t: TestContext, discovery: () => Promise<Response>, post: () => Promise<Response> = async () => Response.json({ ok: true })) {
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    requests.push({ url, method: init?.method ?? "GET", credentials: init?.credentials, cache: init?.cache, body: init?.body, headers: init?.headers });
    if (url === "/api/auth/home-network/users" && !init?.method) return discovery();
    if (url === "/api/auth/sign-in/home-network" && init?.method === "POST") return post();
    throw new Error("Unexpected request: tests never contact protected APIs");
  });
  return requests;
}

async function render(provider: Record<string, unknown> = {}) {
  if (!root) {
    root = createRoot(document.body.appendChild(document.createElement("div")));
    client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(["auth", "oidc-providers"], [{ providerId: "test-provider", displayName: "Test provider", ...provider }]);
  }
  await act(async () => root!.render(
    <QueryClientProvider client={client!}><SignInForm onDone={onDone} /></QueryClientProvider>,
  ));
}

function button(label: string) {
  const found = [...document.querySelectorAll("button")].find((item) => item.textContent === label);
  assert.ok(found, `Expected button: ${label}`);
  return found;
}

/** At home the password form is folded behind its own button, never removed. */
function assertNormalSignIn(atHome = false) {
  if (atHome) {
    assert.ok(document.querySelector('input[type="password"]') === null);
    assert.equal(button("Sign in with email and password").disabled, false);
  } else {
    assert.ok(document.querySelector('input[type="email"]'));
    assert.ok(document.querySelector('input[type="password"]'));
    assert.equal(button("Sign in").disabled, false);
  }
  assert.equal(button("Sign in with a passkey").disabled, false);
  assert.equal(button("Sign in with Test provider").disabled, false);
}

const users = [{ id: "user-a", name: "Alex" }, { id: "user-b", name: "River" }];

for (const [name, discovery] of [
  ["empty/off-network", async () => Response.json({ users: [] })],
  ["sessions disabled", async () => new Response(null, { status: 404 })],
  ["refused discovery", async () => new Response("private diagnostic", { status: 403 })],
  ["server failure", async () => new Response("private diagnostic", { status: 500 })],
  ["network failure", async () => { throw new Error("private diagnostic"); }],
  ["malformed response", async () => Response.json({ users: [{ id: 17, name: null }] })],
] as const) {
  test(`picker stays hidden for ${name}, leaving normal sign-in available`, async (t) => {
    const requests = stubRequests(t, discovery);
    await render();
    assert.ok(!document.querySelector("section"));
    assert.ok(!document.querySelector('[role="alert"]'));
    assert.doesNotMatch(document.body.textContent ?? "", /private diagnostic/);
    assertNormalSignIn();
    assert.equal(requests.length, 1);
    assert.equal(completions, 0);
  });
}

test("discovery runs once on mount, not on rerender, focus, wake or reconnect", async (t) => {
  const requests = stubRequests(t, async () => Response.json({ users }));
  await render();
  await act(async () => {
    win.dispatchEvent(new win.Event("focus"));
    win.dispatchEvent(new win.Event("pageshow"));
    win.dispatchEvent(new win.Event("online"));
    win.document.dispatchEvent(new win.Event("visibilitychange"));
  });
  await render();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "/api/auth/home-network/users");
  assert.equal(requests[0].credentials, "same-origin");
  assert.equal(requests[0].cache, "no-store");
  assert.equal(document.querySelector("h2")?.textContent, "You're at home. Who's this?");
  assertNormalSignIn(true);
});

test("long spaced and unbroken names retain wrapping full-width button styles", async (t) => {
  const names = [
    "A very long household member display name that needs multiple lines in a narrow sign-in pane",
    "A".repeat(180),
  ];
  stubRequests(t, async () => Response.json({ users: names.map((name, index) => ({ id: `long-${index}`, name })) }));
  await render();
  for (const name of names) {
    const control = button(name);
    assert.equal(control.type, "button");
    assert.ok(control.classList.contains("min-h-11"));
    assert.ok(control.classList.contains("w-full"));
    assert.ok(control.className.includes("focus-visible:ring-2"));
    const label = control.querySelector("span");
    assert.ok(label);
    assert.equal(label.textContent, name);
    assert.ok(label.classList.contains("min-w-0"));
    assert.ok(label.classList.contains("whitespace-normal"));
    assert.ok(label.classList.contains("[overflow-wrap:anywhere]"));
    assert.ok(!label.classList.contains("truncate"));
  }
});

test("selection sends only the chosen user ID, disables all choices in flight, and completes on success", async (t) => {
  let finish!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { finish = resolve; });
  const requests = stubRequests(t, async () => Response.json({ users }), () => pending);
  await render();
  await act(async () => button("River").click());
  assert.equal(button("Alex").disabled, true);
  assert.equal(button("River").disabled, true);
  assert.equal(document.querySelector('[role="status"]')?.textContent, "Signing in…");
  assert.equal(completions, 0);
  assertNormalSignIn(true);
  await act(async () => button("Alex").click());
  assert.equal(requests.length, 2);
  const post = requests[1];
  assert.equal(post.url, "/api/auth/sign-in/home-network");
  assert.equal(post.method, "POST");
  assert.equal(post.credentials, "same-origin");
  assert.equal(new Headers(post.headers).get("Content-Type"), "application/json");
  assert.equal(post.body, JSON.stringify({ userId: "user-b" }));
  await act(async () => finish(Response.json({ ok: true })));
  assert.equal(completions, 1);
  assert.ok(!document.querySelector('[role="alert"]'));
});

for (const [name, post] of [
  ["POST refusal", async () => Response.json({ error: "private eligibility diagnostic" }, { status: 403 })],
  ["POST network error", async () => { throw new Error("private eligibility diagnostic"); }],
  ["unsuccessful body", async () => Response.json({ ok: false })],
] as const) {
  test(`${name} stays inline without diagnostics or fallback and leaves recovery working`, async (t) => {
    const requests = stubRequests(t, async () => Response.json({ users }), post);
    await render();
    await act(async () => button("Alex").click());
    const picker = document.querySelector("section");
    assert.ok(picker);
    assert.equal(picker.querySelector('[role="alert"]')?.textContent, "Couldn't sign in on this network. Try another sign-in method.");
    assert.doesNotMatch(document.body.textContent ?? "", /private eligibility diagnostic/);
    assert.equal(button("Alex").disabled, false);
    assert.equal(button("River").disabled, false);
    assert.equal(completions, 0);
    assert.equal(requests.length, 2, "no fallback request to an old picker");
    assertNormalSignIn(true);
    await act(async () => button("Sign in with a passkey").click());
    assert.equal(passkeyAttempts, 1);
    assert.equal(completions, 1, "normal recovery still invokes the session recheck");
  });
}

test("the password form unfolds at home and nothing shows before discovery settles", async (t) => {
  let settle!: (response: Response) => void;
  stubRequests(t, () => new Promise<Response>((resolve) => { settle = resolve; }));
  await render();
  assert.ok(document.querySelector("button") === null);
  assert.ok(document.querySelector('[role="status"]'));
  await act(async () => settle(Response.json({ users })));
  await act(async () => button("Sign in with email and password").click());
  assert.ok(document.querySelector('input[type="password"]'));
  assert.equal(button("Sign in").disabled, false);
});

test("a straight-there provider opens once away from home, and never at home or after a sign-out", async (t) => {
  stubRequests(t, async () => Response.json({ users: [] }));
  await render({ autoRedirect: true });
  assert.deepEqual(started, ["test-provider"]);
  // Back without a session: the screen stays instead of bouncing again.
  await act(async () => root!.unmount());
  root = null;
  await render({ autoRedirect: true });
  assert.deepEqual(started, ["test-provider"]);
  assertNormalSignIn();
});

test("the at-home list wins over a straight-there provider", async (t) => {
  stubRequests(t, async () => Response.json({ users }));
  await render({ autoRedirect: true });
  assert.deepEqual(started, []);
  assert.ok(button("Alex"));
});
