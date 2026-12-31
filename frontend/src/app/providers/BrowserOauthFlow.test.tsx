import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import React, { act, StrictMode } from "react";
import { Window } from "happy-dom";
import BrowserOauthFlow from "./BrowserOauthFlow";
import { providersApi, adaptersForVendor } from "./useProviders";
import { clearPendingBrowserLogin, readPendingBrowserLogin, savePendingBrowserLogin } from "./browserOauthPending";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

beforeEach(() => { window.sessionStorage.clear(); window.localStorage.clear(); });

async function mount({ providerId = "chatgpt-app", card = false } = {}) {
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const done: string[] = [];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const { ProviderAccountCard } = card ? await import("./ProviderConnections") : { ProviderAccountCard: null };
  const flow = ProviderAccountCard ? <QueryClientProvider client={client}><ProviderAccountCard descriptor={{
    id: providerId, label: "ChatGPT (app-authorized)", auth_methods: ["browser_oauth"],
    connection: { provider: providerId, status: "disconnected", auth_method: null, account: null,
      meta: {}, connected: false, connected_at: null, updated_at: null },
  }} onChanged={() => done.push("done")} /></QueryClientProvider>
    : <BrowserOauthFlow providerId={providerId} providerLabel="ChatGPT (app-authorized)" onDone={() => done.push("done")} onCancel={() => done.push("cancel")} />;
  await act(async () => root.render(<StrictMode>{flow}</StrictMode>));
  return { host, done, input: () => host.querySelector<HTMLInputElement>("input")!,
    button: (label: string) => Array.from(host.querySelectorAll("button")).find(el => el.textContent === label)!,
    cleanup: async () => { await act(async () => root.unmount()); host.remove(); client.clear(); } };
}

async function enter(ui: Awaited<ReturnType<typeof mount>>, value: string) {
  await act(async () => {
    // Use the native setter so React sees an actual input change.
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(ui.input(), value);
    ui.input().dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
  });
}

test("normal browser flow starts once under StrictMode, masks callback and completes privately", async t => {
  const start = t.mock.method(providersApi, "startBrowserLogin", async () => ({ session_id: "one", verification_uri: "https://auth.openai.com/test", instructions: null }));
  let submitted: string[] = [];
  t.mock.method(providersApi, "completeBrowserLogin", async (id: string, session: string, callback: string) => {
    submitted = [id, session, callback];
    return { status: "connected" };
  });
  const ui = await mount();
  try {
    assert.equal(start.mock.callCount(), 1);
    assert.ok(ui.input().hasAttribute("data-secret-field"));
    assert.equal(ui.input().autocomplete, "off");
    assert.equal(ui.host.querySelector("a")?.getAttribute("rel"), "noreferrer noopener");
    assert.match(ui.host.textContent!, /other connections and model selections stay unchanged/);
    await enter(ui, "http://127.0.0.1:1455/auth/callback?code=synthetic-private");
    assert.equal(ui.button("Complete connection").disabled, false);
    await act(async () => ui.button("Complete connection").click());
    assert.deepEqual(submitted, ["chatgpt-app", "one", "http://127.0.0.1:1455/auth/callback?code=synthetic-private"]);
    assert.equal(ui.input().value, "");
    assert.deepEqual(ui.done, ["done"]);
    assert.equal(window.localStorage.length, 0);
    assert.equal(window.location.href, "http://localhost/");
    assert.deepEqual(adaptersForVendor("openai"), ["openai-api", "codex", "chatgpt-app"]);
  } finally { await ui.cleanup(); }
});

test("failed completion clears secrets, uses fixed error, and restart cancels old attempt", async t => {
  let attempt = 0;
  const cancelled: string[] = [];
  t.mock.method(providersApi, "startBrowserLogin", async () => ({ session_id: String(++attempt), verification_uri: "https://auth.openai.com/test", instructions: null }));
  t.mock.method(providersApi, "completeBrowserLogin", async () => { throw new Error("secret-code-provider-body"); });
  t.mock.method(providersApi, "cancelBrowserLogin", async (_id: string, session: string) => { cancelled.push(session); return {}; });
  const ui = await mount();
  try {
    await enter(ui, "synthetic-private");
    await act(async () => ui.button("Complete connection").click());
    assert.equal(ui.input().value, "");
    assert.doesNotMatch(ui.host.textContent!, /secret-code-provider-body|synthetic-private/);
    assert.match(ui.host.textContent!, /Sign-in could not be completed/);
    await act(async () => ui.button("Start again").click());
    assert.equal(attempt, 2);
    assert.deepEqual(cancelled, ["1"]);
    await act(async () => ui.button("Cancel sign-in").click());
    assert.deepEqual(cancelled, ["1", "2"]);
    assert.deepEqual(ui.done, ["cancel"]);
    assert.equal(window.sessionStorage.length, 0);
  } finally { await ui.cleanup(); }
});

test("full account card remount restores the same form without a new start or saved callback", async t => {
  const start = t.mock.method(providersApi, "startBrowserLogin", async () => ({ session_id: "original", verification_uri: "https://auth.openai.com/test?state=synthetic-state", instructions: null }));
  const complete = t.mock.method(providersApi, "completeBrowserLogin", async () => ({ status: "connected" }));
  t.mock.method(providersApi, "cancelBrowserLogin", async () => ({}));
  const first = await mount({ card: true });
  assert.ok(first.input() === null);
  await act(async () => first.button("Connect").click());
  await enter(first, "http://127.0.0.1:1455/auth/callback?code=synthetic-unsaved");
  const stored = window.sessionStorage.getItem(window.sessionStorage.key(0)!)!;
  assert.deepEqual(Object.keys(JSON.parse(stored)).sort(), ["expires_at", "session_id"]);
  assert.doesNotMatch(stored, /synthetic-unsaved|synthetic-state|auth.openai|callback|code|token/i);
  await first.cleanup();
  const second = await mount({ card: true });
  try {
    assert.equal(start.mock.callCount(), 1);
    assert.equal(complete.mock.callCount(), 0, "reload must never auto-submit");
    assert.equal(second.input().value, "");
    assert.match(second.host.textContent!, /pending sign-in was restored/);
    assert.ok(second.host.querySelector("a") === null, "authorization URL is not persisted");
    await enter(second, "synthetic-returned-value");
    await act(async () => second.button("Complete connection").click());
    assert.deepEqual(complete.mock.calls[0].arguments, ["chatgpt-app", "original", "synthetic-returned-value"]);
    assert.equal(window.sessionStorage.length, 0);
    assert.ok(second.input() === null, "successful completion closes original parent form");
  } finally { await second.cleanup(); }
});

test("expired handle restores an expiry notice, clears storage and never starts auth automatically", async t => {
  savePendingBrowserLogin("chatgpt-app", { session_id: "expired", expires_at: Date.now() - 1 });
  const start = t.mock.method(providersApi, "startBrowserLogin", async () => { throw new Error("must not start"); });
  const complete = t.mock.method(providersApi, "completeBrowserLogin", async () => ({}));
  const ui = await mount({ card: true });
  try {
    assert.match(ui.host.textContent!, /sign-in attempt expired/);
    assert.ok(ui.input() === null);
    assert.equal(start.mock.callCount(), 0);
    assert.equal(complete.mock.callCount(), 0);
    assert.equal(window.sessionStorage.length, 0);
  } finally { await ui.cleanup(); }
});

test("server-expired original is cleared with a fixed message and no duplicate start", async t => {
  savePendingBrowserLogin("chatgpt-app", { session_id: "server-expired", expires_at: Date.now() + 50_000 });
  const start = t.mock.method(providersApi, "startBrowserLogin", async () => { throw new Error("must not start"); });
  t.mock.method(providersApi, "completeBrowserLogin", async () => { throw new Error("Sign-in is missing or expired. Start again."); });
  const ui = await mount();
  try {
    await enter(ui, "synthetic-only");
    await act(async () => ui.button("Complete connection").click());
    assert.equal(ui.host.querySelector('[role="alert"]')?.textContent, "Sign-in is missing or expired. Start again.");
    assert.ok(ui.input() === null);
    assert.equal(window.sessionStorage.length, 0);
    assert.equal(start.mock.callCount(), 0);
    assert.doesNotMatch(ui.host.textContent!, /synthetic-only/);
  } finally { await ui.cleanup(); }
});

for (const [diagnostic, terminal] of [
  ["Invalid callback URL.", false],
  ["Paste the full original 127.0.0.1 callback URL.", false],
  ["Invalid duplicate callback parameters.", false],
  ["Authorization was denied or callback validation failed.", false],
  ["Registration did not return an issued application ID.", false],
  ["Protected credential storage is unavailable.", false],
  ["Sign-in expired. Start again.", true],
  ["Sign-in is missing or expired. Start again.", true],
  ["Sign-in validation or exchange failed. Start again; if needed disconnect BawtHub in ChatGPT Settings.", true],
  ["Connection changed during sign-in. Start again.", true],
  ["Application registration changed. Start again.", true],
] as const) {
  test(`completion shows the exact safe app diagnostic: ${diagnostic}`, async t => {
    savePendingBrowserLogin("chatgpt-app", { session_id: "diagnostic-attempt", expires_at: Date.now() + 50_000 });
    const start = t.mock.method(providersApi, "startBrowserLogin", async () => { throw new Error("must not start"); });
    t.mock.method(providersApi, "completeBrowserLogin", async () => { throw new Error(diagnostic); });
    const ui = await mount();
    try {
      await enter(ui, "synthetic-private");
      await act(async () => ui.button("Complete connection").click());
      assert.equal(ui.host.querySelector('[role="alert"]')?.textContent, diagnostic);
      assert.equal(ui.input() === null, terminal);
      assert.equal(readPendingBrowserLogin("chatgpt-app") === null, terminal);
      if (!terminal) assert.equal(ui.input().value, "");
      assert.equal(start.mock.callCount(), 0, "errors must not restart sign-in automatically");
      assert.doesNotMatch(ui.host.textContent!, /synthetic-private/);
      assert.equal(window.localStorage.length, 0);
    } finally { await ui.cleanup(); }
  });
}

test("diagnostic allowlist rejects even a known message with appended private payload", async t => {
  t.mock.method(providersApi, "startBrowserLogin", async () => ({ session_id: "safe", verification_uri: "https://auth.openai.com/test", instructions: null }));
  t.mock.method(providersApi, "completeBrowserLogin", async () => {
    throw new Error("Authorization was denied or callback validation failed. private-code-token");
  });
  const ui = await mount();
  try {
    await enter(ui, "synthetic-private");
    await act(async () => ui.button("Complete connection").click());
    assert.equal(ui.host.querySelector('[role="alert"]')?.textContent, "Sign-in could not be completed. Please try again later or start again.");
    assert.doesNotMatch(ui.host.textContent!, /private-code-token|synthetic-private|Check the callback/);
    assert.equal(ui.input().value, "");
  } finally { await ui.cleanup(); }
});

test("an open form expires locally without starting or submitting auth", async t => {
  savePendingBrowserLogin("chatgpt-app", { session_id: "timer", expires_at: Date.now() + 50_000 });
  let expire: (() => void) | undefined;
  t.mock.method(window, "setTimeout", (handler: () => void) => { expire = handler; return 10; });
  t.mock.method(window, "clearTimeout", () => undefined);
  const start = t.mock.method(providersApi, "startBrowserLogin", async () => { throw new Error("must not start"); });
  const ui = await mount();
  try {
    await enter(ui, "synthetic-only");
    assert.ok(expire);
    await act(async () => expire!());
    assert.ok(ui.input() === null);
    assert.match(ui.host.textContent!, /sign-in attempt expired/);
    assert.equal(window.sessionStorage.length, 0);
    assert.equal(start.mock.callCount(), 0);
  } finally { await ui.cleanup(); }
});

test("pending storage is provider/tab isolated and late cleanup cannot clear a replacement", () => {
  savePendingBrowserLogin("one", { session_id: "a", expires_at: Date.now() + 50_000 });
  savePendingBrowserLogin("two", { session_id: "b", expires_at: Date.now() + 50_000 });
  clearPendingBrowserLogin("one", "older");
  assert.equal(readPendingBrowserLogin("one")?.session_id, "a");
  assert.equal(readPendingBrowserLogin("two")?.session_id, "b");
  const otherTab = new Window({ url: "http://localhost/" });
  Object.defineProperty(globalThis, "window", { configurable: true, value: otherTab });
  try { assert.equal(readPendingBrowserLogin("one"), null); }
  finally { Object.defineProperty(globalThis, "window", { configurable: true, value: window }); }
  clearPendingBrowserLogin("one", "a");
  assert.equal(readPendingBrowserLogin("one"), null);
  assert.equal(readPendingBrowserLogin("two")?.session_id, "b");
  assert.equal(window.localStorage.length, 0);
});

test("storage failure warns honestly but preserves the current in-memory attempt", async t => {
  t.mock.method(window.sessionStorage, "setItem", () => { throw new Error("storage disabled"); });
  const start = t.mock.method(providersApi, "startBrowserLogin", async () => ({ session_id: "memory-only", verification_uri: "https://auth.openai.com/test", instructions: null }));
  const complete = t.mock.method(providersApi, "completeBrowserLogin", async () => ({}));
  const ui = await mount();
  try {
    assert.match(ui.host.textContent!, /cannot retain the pending form/);
    await enter(ui, "synthetic-only");
    await act(async () => ui.button("Complete connection").click());
    assert.equal(start.mock.callCount(), 1);
    assert.equal(complete.mock.calls[0].arguments[1], "memory-only");
    assert.equal(window.sessionStorage.length, 0);
  } finally { await ui.cleanup(); }
});

test("late start from an unmounted card cannot overwrite a newer mounted attempt", async t => {
  type Start = { session_id: string; verification_uri: string; instructions: null };
  let resolveOld!: (value: Start) => void;
  let resolveNew!: (value: Start) => void;
  const oldRequest = new Promise<Start>(resolve => { resolveOld = resolve; });
  const newRequest = new Promise<Start>(resolve => { resolveNew = resolve; });
  let calls = 0;
  const start = t.mock.method(providersApi, "startBrowserLogin", () => ++calls === 1 ? oldRequest : newRequest);
  const first = await mount();
  await first.cleanup();
  const second = await mount();
  try {
    await act(async () => resolveNew({ session_id: "new-owner", verification_uri: "https://auth.openai.com/test", instructions: null }));
    assert.equal(readPendingBrowserLogin("chatgpt-app")?.session_id, "new-owner");
    await act(async () => resolveOld({ session_id: "old-owner", verification_uri: "https://auth.openai.com/test", instructions: null }));
    assert.equal(readPendingBrowserLogin("chatgpt-app")?.session_id, "new-owner");
    assert.equal(start.mock.callCount(), 2, "one start per actual mounted attempt, not StrictMode effect");
  } finally { await second.cleanup(); }
  const reloaded = await mount({ card: true });
  try {
    assert.match(reloaded.host.textContent!, /pending sign-in was restored/);
    assert.equal(readPendingBrowserLogin("chatgpt-app")?.session_id, "new-owner");
    assert.equal(start.mock.callCount(), 2);
  } finally { await reloaded.cleanup(); }
});
