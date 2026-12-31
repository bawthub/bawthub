/** TASK-3871: the password card shows, copies, hides and refuses as designed. */
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { beforeEach, mock } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { copyToClipboard } from "@/lib/clipboard";
import { RequestError } from "@/lib/requestError";
import { secretIssue } from "@/lib/useSecretReveal";
import type { ToolActivityCall } from "./activity/agentActivity";
import { ChatPaneBotContext } from "./chatPaneBot";
import { ChatStreamActionsContext, type ChatStreamActions } from "./stream/chatStreamActions";
import { useAppStore } from "@/lib/useAppStore";
import ClaudeToolCallCard from "./ClaudeToolCallCard";
import { asSecretShowCall, isSecretShowName, secretExpired, secretShow } from "./secretShow";

const VALUE = "made-up Value 42!";
const LATER = new Date(Date.now() + 3_600_000).toISOString();

const call = (result: Record<string, unknown> = {}, over: Partial<ToolActivityCall> = {}): ToolActivityCall => ({
  key: "k", turnId: "t", messageId: "m", index: 0, iteration: 1, createdAt: "2026-01-01T00:00:00Z",
  name: "mcp__bawthub__secret_show", status: "completed",
  arguments: { name: "show-1", label: "sample router", username: "sample-admin" },
  result: JSON.stringify({ status: "shown", name: "show-1", expires_at: LATER, ...result }),
  ...over,
} as ToolActivityCall);

let requests: string[] = [];
let reply: () => Response = () => Response.json({ name: "show-1", value: VALUE });
let written: string[] = [];
let sent: string[] = [];
const actions = {
  startStream: async (input: { userMessage: { content: string } }) => { sent.push(input.userMessage.content); },
} as unknown as ChatStreamActions;
let clipboardOk = true;
beforeEach(() => {
  requests = []; written = []; sent = [];
  useAppStore.setState({ selectedUser: "alice" }); clipboardOk = true;
  reply = () => Response.json({ name: "show-1", value: VALUE });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (!String(url).includes("/bot-secrets/")) return Response.json({});
    requests.push(`${init?.method} ${url}`);
    return reply();
  }) as typeof fetch;
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
    writeText: async (text: string) => { if (!clipboardOk) throw new Error("denied"); written.push(text); },
  } });
  document.execCommand = () => false;
});

async function mount(c: ToolActivityCall, density: "minimal" | "preview" | "expanded" = "minimal", chat: ChatStreamActions | null = null) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const client = new QueryClient();
  await act(async () => root.render(
    <QueryClientProvider client={client}><MemoryRouter>
      <ChatPaneBotContext.Provider value="sample-bot"><ChatStreamActionsContext.Provider value={chat}>
        <ClaudeToolCallCard call={c} defaultExpanded={false} groupViewLevel={density} />
      </ChatStreamActionsContext.Provider></ChatPaneBotContext.Provider>
    </MemoryRouter></QueryClientProvider>));
  const card = () => host.querySelector<HTMLElement>("[data-testid=secret-show-card]");
  return {
    host, client, card,
    text: () => card()?.textContent ?? "",
    tap: async (label: string) => {
      const button = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
      assert.ok(button, `${label} button`);
      await act(async () => { button.click(); await new Promise((r) => setImmediate(r)); });
    },
    done: async () => { await act(async () => root.unmount()); await client.cancelQueries(); client.clear(); host.remove(); },
  };
}

test("only a finished secret_show with a valid receipt makes a card", () => {
  assert.equal(isSecretShowName("mcp__bawthub__secret_show"), true);
  assert.equal(isSecretShowName("secret_request"), false);
  assert.deepEqual(secretShow(call()), { name: "show-1", label: "sample router", username: "sample-admin", expiresAt: LATER, stored: true });
  assert.equal(secretShow(call({}, { status: "pending" })), null);
  assert.equal(secretShow(call({ status: "unauthorized" })), null);
  assert.equal(secretShow(call({ name: "../x" })), null);
  assert.equal(secretShow(call({ status: "not_stored" }))?.stored, false);
});

const command = (output: string, over: Partial<ToolActivityCall> = {}) => call({}, {
  name: "Bash", arguments: { command: "some-vault --show 'sample router'" }, result: output, ...over });
const receipt = (over: Record<string, unknown> = {}) => JSON.stringify({
  card: "secret_show", status: "shown", name: "show-1", expires_at: LATER, label: "sample router", username: "sample-admin", ...over });

test("a command that prints one receipt makes the same card", async () => {
  for (const output of [
    `${receipt()}\n`,
    `/usr/local/bin/some-vault\n${receipt()}\n`,
    `{not json\n${receipt()}\r\ndone`,
  ]) assert.deepEqual(secretShow(asSecretShowCall(command(output))), secretShow(call()), output);
  for (const plain of [
    command(`${receipt()}\n${receipt({ name: "show-2" })}`),
    command(`the receipt was ${receipt()}`),
    command(receipt({ card: undefined })),
    command(receipt({ name: "../x" })),
    command(receipt(), { arguments: { command: "cat notes.json" } }),
    command(receipt(), { status: "pending" }),
    command(receipt(), { error: true }),
    command(receipt(), { name: "Read" }),
  ]) assert.equal(asSecretShowCall(plain), plain);

  for (const density of ["minimal", "preview", "expanded"] as const) {
    const view = await mount(command(receipt()), density);
    assert.match(view.text(), /sample router/, density);
    assert.equal(requests.length, 0);
    await view.done();
  }
  const view = await mount(command(receipt()));
  await view.tap("Show password");
  assert.ok(view.text().includes(VALUE));
  await view.done();
});

test("server refusals map to what the person can do about them", () => {
  assert.equal(secretIssue(new RequestError("not_found", 404), LATER), "expired");
  assert.equal(secretIssue(new RequestError("not_found", 404), null), "missing");
  assert.equal(secretIssue(new RequestError("x", 401), null), "signedOut");
  assert.equal(secretIssue(new RequestError("x", 403, "sign_in_required"), null), "signInOff");
  assert.equal(secretIssue(new RequestError("x", 403, "admin_required"), null), "notAdmin");
  assert.equal(secretIssue(new RequestError("boom", 503), LATER), null);
  assert.equal(secretExpired("2020-01-01T00:00:00Z"), true);
  assert.equal(secretExpired(null), false);
});

test("opens at every density and fetches nothing until a tap", async () => {
  for (const density of ["minimal", "preview", "expanded"] as const) {
    const view = await mount(call(), density);
    assert.match(view.text(), /sample-admin/, density);
    assert.match(view.text(), /••••/);
    assert.match(view.host.textContent ?? "", /secret_showsample router(?!.*label)/);
    assert.equal(requests.length, 0);
    await view.done();
  }
});

test("the card names the password in full and keeps its feedback line", async () => {
  const label = (host: HTMLElement) => host.querySelector<HTMLElement>("[data-secret-label]")!;
  const lines = (host: HTMLElement) => host.querySelector("[data-testid=secret-show-card]")!.children.length;
  const short = await mount(call());
  assert.equal(label(short.host).textContent, "sample router");
  assert.doesNotMatch(label(short.host).className, /hidden/);
  const before = lines(short.host);
  await short.tap("Show password");
  assert.equal(lines(short.host), before);
  await short.done();
  const args = { name: "show-1", label: "sample router for the guest network, upstairs rack" };
  const long = await mount(call({ expires_at: "2020-01-01T00:00:00Z" }, { arguments: args }));
  assert.equal(label(long.host).textContent, args.label);
  assert.doesNotMatch(label(long.host).className, /hidden/);
  await long.done();
});

test("Show reveals the value; hiding, Escape and a hidden tab drop it", async () => {
  const view = await mount(call());
  await view.tap("Show password");
  assert.ok(view.text().includes(VALUE));
  assert.match(view.text(), /Hides in \d+s/);
  assert.deepEqual(requests, ["POST /api/chat/proxy/v1/internal/bot-secrets/show-1/reveal"]);
  assert.ok(!JSON.stringify(view.client.getQueryCache().getAll().map((q) => q.state.data)).includes(VALUE));
  await view.tap("Hide password");
  assert.ok(!view.host.innerHTML.includes(VALUE));

  await view.tap("Show password");
  await act(async () => { document.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape" }) as unknown as Event); });
  assert.ok(!view.host.innerHTML.includes(VALUE));

  await view.tap("Show password");
  Object.defineProperty(document, "hidden", { configurable: true, value: true });
  await act(async () => { document.dispatchEvent(new win.Event("visibilitychange") as unknown as Event); });
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
  assert.ok(!view.host.innerHTML.includes(VALUE));
  await view.done();
});

test("the value hides by itself after 30 seconds", async () => {
  const view = await mount(call());
  // Only the hide timer is long; run it at once instead of waiting.
  const real = window.setTimeout;
  const delays: number[] = [];
  const spy = mock.method(window, "setTimeout", ((fn: () => void, ms = 0) => {
    if (ms > 25_000) { delays.push(ms); return real(fn, 20); }
    return real(fn, ms);
  }) as typeof window.setTimeout);
  await view.tap("Show password");
  await act(async () => { await new Promise((r) => real(r, 60)); });
  spy.mock.restore();
  assert.ok(delays.length > 0 && delays.every((ms) => ms <= 30_000));
  assert.ok(!view.host.innerHTML.includes(VALUE));
  await view.done();
});

test("a value that arrives after the card was hidden never appears", async () => {
  const view = await mount(call());
  let release = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  const plain = globalThis.fetch;
  globalThis.fetch = (async (...args: Parameters<typeof fetch>) => { await gate; return plain(...args); }) as typeof fetch;
  await view.tap("Show password");
  await act(async () => { document.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape" }) as unknown as Event); });
  await act(async () => { release(); await new Promise((r) => setTimeout(r, 20)); });
  assert.ok(!view.host.innerHTML.includes(VALUE));
  await view.done();
});

test("Copy works without showing the value, and a blocked copy says what to do", async () => {
  const view = await mount(call());
  await view.tap("Copy password");
  assert.deepEqual(written, [VALUE]);
  assert.ok(!view.host.innerHTML.includes(VALUE));
  assert.match(view.text(), /Password copied\./);
  await view.tap("Copy username");
  assert.deepEqual(written, [VALUE, "sample-admin"]);
  assert.equal(requests.length, 1);
  clipboardOk = false;
  await view.tap("Copy password");
  assert.match(view.text(), /Couldn’t copy\. Show the value/);
  await view.done();
});

test("a refused clipboard write is not retried once the card is hidden", async () => {
  const flush = () => new Promise((r) => setImmediate(r));
  for (const showFirst of [false, true]) {
    const view = await mount(call());
    if (showFirst) await view.tap("Show password");
    let refuse = () => {};
    const pending = () => new Promise<void>((_, reject) => { refuse = () => reject(new Error("denied")); });
    const later: string[] = [];
    let writes = 0;
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      write: pending,
      // Shown: this is the first write, left pending. Hidden: any call is a retry.
      writeText: async (text: string) => { writes += 1; if (showFirst && writes === 1) return pending(); later.push(text); },
    } });
    globalThis.ClipboardItem = class { constructor(public items: unknown) {} } as unknown as typeof ClipboardItem;
    document.execCommand = () => { later.push("legacy"); return true; };
    try {
      await view.tap("Copy password");
      await act(async () => { document.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape" }) as unknown as Event); });
      await act(async () => { refuse(); await flush(); await flush(); });
      assert.deepEqual(later, [], showFirst ? "shown" : "hidden");
      assert.ok(!document.body.innerHTML.includes(VALUE));
    } finally {
      delete (globalThis as { ClipboardItem?: unknown }).ClipboardItem;
    }
    await view.done();
  }
});

test("a refused fetch behind a refused clipboard write shows only the card's own message", async () => {
  const unhandled: unknown[] = [];
  const note = (reason: unknown) => { unhandled.push(reason); };
  process.on("unhandledRejection", note);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
    write: async () => { throw new Error("denied"); }, writeText: async () => { throw new Error("denied"); },
  } });
  globalThis.ClipboardItem = class { constructor(public items: unknown) {} } as unknown as typeof ClipboardItem;
  reply = () => Response.json({ error: "x", code: "admin_required", detail: "x" }, { status: 403 });
  try {
    const view = await mount(call());
    await view.tap("Copy password");
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    assert.match(view.text(), /Only an admin/);
    assert.deepEqual(unhandled, []);
    await view.done();
  } finally {
    process.off("unhandledRejection", note);
    delete (globalThis as { ClipboardItem?: unknown }).ClipboardItem;
  }
});

test("the legacy copy leaves nothing in the page when it throws", async () => {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
  let during = 0;
  document.execCommand = () => { during = document.querySelectorAll("textarea").length; throw new Error("blocked"); };
  assert.equal(await copyToClipboard(VALUE), false);
  assert.equal(during, 1);
  assert.equal(document.querySelectorAll("textarea").length, 0);
});

test("expired, missing and refused cards replace the rows and fetch nothing more", async () => {
  const outside = await mount(call({ expires_at: "2020-01-01T00:00:00Z" }));
  assert.match(outside.text(), /This card expired/);
  assert.doesNotMatch(outside.text(), /Ask again/);
  await outside.done();
  const expired = await mount(call({ expires_at: "2020-01-01T00:00:00Z" }), "minimal", actions);
  assert.match(expired.text(), /This card expired.*Ask again/);
  assert.ok(expired.host.querySelector("button[aria-label='Show password']") === null);
  await act(async () => { [...expired.host.querySelectorAll("button")].find((b) => b.textContent === "Ask again")!.click(); });
  assert.deepEqual(sent, ["The password card for sample router expired. Please show it again."]);
  await expired.done();
  const missing = await mount(call({ status: "not_stored", expires_at: null }));
  assert.match(missing.text(), /Password not found.*Manage in Settings/);
  await missing.done();
  assert.equal(requests.length, 0);

  reply = () => Response.json({ error: "x", code: "sign_in_required", detail: "x" }, { status: 403 });
  const refused = await mount(call());
  await refused.tap("Show password");
  assert.match(refused.text(), /Turn on sign-in/);
  await refused.done();
});
