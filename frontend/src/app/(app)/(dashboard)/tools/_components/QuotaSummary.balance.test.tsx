/** TASK-4348: an API balance the user enters himself can be updated right from Home's usage card. */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import { MemoryRouter } from "react-router-dom";
import { applyPushedUsage } from "@/app/chat/usage/balanceEvents";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { ConfirmHost } from "@/lib/ui/confirmAction";
import QuotaSummary from "./QuotaSummary";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  Event: { configurable: true, value: window.Event },
  CustomEvent: { configurable: true, value: window.CustomEvent },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  HTMLInputElement: { configurable: true, value: window.HTMLInputElement },
  requestAnimationFrame: { configurable: true, value: (callback: FrameRequestCallback) => { callback(0); return 1; } },
  cancelAnimationFrame: { configurable: true, value: () => {} },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const at = 1_792_000_000;
const base = { backend: null, kind: "balance", available: true, status: "ok", error: null, fetched_at: at + 200,
  cached: false, limits: [], balance_supported: true, manual_balance_supported: true };
const estimate = { amount_usd: 135, remaining_usd: 22.99, used_usd: 112.01, as_of: at,
  source: "bawt_recorded_estimate", updated_at: at + 100, unpriced_turns: 331 };
const saved = (provider: string, name: string, amount: number) => ({ ...base, provider, display_name: name, fetched_at: at + 900,
  balance: { amount_usd: amount, remaining_usd: amount, used_usd: 0, as_of: at + 900, source: "bawt_recorded_estimate", updated_at: at + 900, unpriced_turns: 0 } });

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const control = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
/** Opens an account's row, unless it is open. */
const expand = (name: string) => act(async () => document.querySelector<HTMLButtonElement>(`button[aria-expanded="false"][aria-label^="${name}"]`)?.click());
/** Opens the row, then its balance form. */
async function edit(name: string, verb = "Update") {
  await expand(name);
  await act(async () => control(`${verb} balance for ${name}`)!.click());
}
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

async function home(t: TestContext, providers: object[], { admin = true, save, read }: { admin?: boolean; save?: (url: string, init: RequestInit) => Response | Promise<Response>; read?: () => Promise<Response> } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  client.setQueryData(["runtime-settings", "global"], { settings: [{ key: "inactive_usage_providers", value: [] }] });
  let reads = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method && init.method !== "GET") {
      assert.ok(save, `Unexpected write: ${init.method} ${url}`);
      return save(url, init);
    }
    if (url === "/api/admin-access") return Response.json({ isAdmin: admin });
    if (url.startsWith("/api/chat/proxy/v1/usage")) { reads++; return read ? read() : Response.json({ fetched_at: at + 200, providers }); }
    return Response.json({});
  });
  const host = document.createElement("div");
  document.body.append(host);
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(host);
  t.after(async () => { await act(async () => root.unmount()); client.clear(); host.remove(); });
  await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><QuotaSummary /><ConfirmHost /></MemoryRouter></QueryClientProvider>));
  await flush();
  await flush();
  return { host, reads: () => reads };
}

const press = (text: string) => act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent === text)!.click());

async function type(amount: string) {
  const input = dialog()!.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, amount);
    input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
  });
}

async function enter(amount: string) {
  await type(amount);
  await act(async () => { dialog()!.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event); });
  await flush();
}

test("Update saves the real credit: the amount changes and Balance details go, without reading usage again", async (t) => {
  const writes: unknown[] = [];
  const { host, reads } = await home(t, [{ ...base, provider: "typed_one", display_name: "Typed One", balance: estimate }], {
    save: (url, init) => {
      writes.push([init.method, url, JSON.parse(String(init.body))]);
      return Response.json(saved("typed_one", "Typed One", 80));
    },
  });
  assert.match(host.textContent!, /≈ \$22\.99/);
  assert.doesNotMatch(host.textContent!, /uncounted/);
  await expand("Typed One");
  const details = [...host.querySelectorAll("details")];
  assert.deepEqual(details.map((d) => [d.open, /331 turns uncounted/.test(d.textContent!)]), [[false, true]]);
  const before = reads();
  await edit("Typed One");
  await enter("80");
  assert.deepEqual(writes, [["PUT", "/api/chat/proxy/v1/usage/typed_one/balance", { credits: [{ amount_usd: 80, expires_at: null }] }]]);
  assert.ok(!dialog(), "a saved balance closes the popup");
  assert.match(host.textContent!, /\$80\.00/);
  assert.doesNotMatch(host.textContent!, /uncounted|≈/);
  assert.equal(reads(), before);
});

test("an account with no balance opens the same popup from Set balance", async (t) => {
  const { host } = await home(t, [{ ...base, provider: "typed_two", display_name: "Typed Two", balance: null }], {
    save: () => Response.json(saved("typed_two", "Typed Two", 12.5)),
  });
  await expand("Typed Two");
  const set = control("Set balance for Typed Two")!;
  assert.equal(set.textContent, "Set balance");
  await act(async () => set.click());
  await enter("12.5");
  assert.ok(!dialog());
  assert.match(host.textContent!, /\$12\.50/);
  assert.ok(control("Update balance for Typed Two"));
});

test("a refused save keeps the popup open with the reason, and the row unchanged", async (t) => {
  const { host } = await home(t, [{ ...base, provider: "typed_three", display_name: "Typed Three", balance: estimate }], {
    save: () => Response.json({ error: "Balance store is offline" }, { status: 503 }),
  });
  await edit("Typed Three");
  await enter("80");
  assert.match(dialog()!.querySelector('[role="alert"]')!.textContent!, /Balance store is offline/);
  assert.equal(useNotificationStore.getState().notifications.length, 0, "said once, in the form");
  assert.match(host.textContent!, /\$22\.99/);
});

test("a slow save reply and an older usage read can't undo a newer balance", async (t) => {
  let reply!: (response: Response) => void;
  let read: ((response: Response) => void) | null = null;
  const old = { ...base, provider: "typed_six", display_name: "Typed Six", balance: estimate };
  const { host } = await home(t, [old], {
    save: () => new Promise((resolve) => { reply = resolve; }),
    read: () => new Promise((resolve) => { read = resolve; }),
  });
  await act(async () => read!(Response.json({ fetched_at: at + 200, providers: [old] })));
  await flush();
  await edit("Typed Six");
  await enter("80");
  // A read from before the save is still on its way.
  read = null;
  await act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === "refresh")!.click());
  assert.ok(read);
  const newer = { ...saved("typed_six", "Typed Six", 80), fetched_at: at + 950 };
  newer.balance = { ...newer.balance, remaining_usd: 79.5, used_usd: 0.5, updated_at: at + 950 };
  await act(async () => { applyPushedUsage(new QueryClient(), { access_path_key: "typed-six", report: newer }); });
  assert.match(host.textContent!, /\$79\.50/);
  await act(async () => reply(Response.json(saved("typed_six", "Typed Six", 80))));
  await flush();
  await act(async () => (read as unknown as (response: Response) => void)(Response.json({ fetched_at: at + 200, providers: [old] })));
  await flush();
  assert.match(host.textContent!, /\$79\.50/);
  assert.doesNotMatch(host.textContent!, /\$80\.00|\$22\.99/);
});

test("Clear beats a balance from earlier in the same second, and one saved later in it beats the Clear", async (t) => {
  const provider = { ...base, provider: "typed_seven", display_name: "Typed Seven", balance: { ...estimate, updated_at: at + 900.05 } };
  const { host } = await home(t, [provider], {
    save: () => Response.json({ ...provider, fetched_at: at + 900, balance: null, balance_updated_at: at + 900.1 }),
  });
  await edit("Typed Seven");
  await press("Clear");
  await flush();
  await press("Remove estimate");
  await flush();
  assert.ok(control("Set balance for Typed Seven"));
  await press("refresh");
  await flush();
  assert.ok(control("Set balance for Typed Seven"));
  assert.doesNotMatch(host.textContent!, /\$22\.99/);
  const other = saved("typed_seven", "Typed Seven", 64);
  other.balance.updated_at = at + 900.4;
  await act(async () => { applyPushedUsage(new QueryClient(), { access_path_key: "typed-seven", report: { ...other, balance_updated_at: at + 900.4 } }); });
  assert.match(host.textContent!, /\$64\.00/);
});

for (const change of ["save", "clear"] as const) {
  test(`a slow ${change} from a closed popup updates the row but leaves the reopened popup and its text alone`, async (t) => {
    let reply!: (response: Response) => void;
    const name = `Slow ${change}`, provider = { ...base, provider: `slow_${change}`, display_name: name, balance: estimate };
    const { host } = await home(t, [provider], { save: () => new Promise((resolve) => { reply = resolve; }) });
    const update = () => edit(name);
    await update();
    if (change === "save") await enter("80");
    else { await press("Clear"); await flush(); await press("Remove estimate"); await flush(); }
    await act(async () => control("Close")!.click());
    await update();
    await type("96.40");
    await act(async () => reply(Response.json(change === "save" ? saved(provider.provider, name, 80) : { ...provider, fetched_at: at + 900, balance: null })));
    await flush();
    assert.equal(dialog()?.querySelector("input")?.value, "96.40");
    if (change === "save") assert.match(host.textContent!, /\$80\.00/);
    else assert.ok(control(`Set balance for ${name}`));
  });
}

test("a save refused after its popup closed is said in a notice", async (t) => {
  let reply!: (response: Response) => void;
  await home(t, [{ ...base, provider: "typed_eight", display_name: "Typed Eight", balance: estimate }], {
    save: () => new Promise((resolve) => { reply = resolve; }),
  });
  useNotificationStore.getState().clear();
  await edit("Typed Eight");
  await enter("80");
  await act(async () => control("Close")!.click());
  await act(async () => reply(Response.json({ error: "Balance store is offline" }, { status: 503 })));
  await flush();
  const [notice] = useNotificationStore.getState().notifications;
  assert.equal(notice?.title, "Typed Eight balance wasn't saved");
  assert.match(notice.message, /Balance store is offline/);
});

test("credit the provider reports itself gets no control, with or without an amount", async (t) => {
  const own = { ...base, manual_balance_supported: false };
  const { host } = await home(t, [
    { ...own, provider: "own_one", display_name: "Own One", balance: { ...estimate, source: "provider_reported", unpriced_turns: 0 } },
    { ...own, provider: "own_two", display_name: "Own Two", balance: null },
  ]);
  assert.match(host.textContent!, /\$22\.99/);
  assert.match(host.textContent!, /Unavailable/);
  for (const name of ["Own One", "Own Two"]) await expand(name);
  assert.ok(!document.querySelector('button[aria-haspopup="dialog"]'));
});

test("someone who isn't an admin sees the balances but no control", async (t) => {
  const { host } = await home(t, [
    { ...base, provider: "typed_four", display_name: "Typed Four", balance: estimate },
    { ...base, provider: "typed_five", display_name: "Typed Five", balance: null },
  ], { admin: false });
  assert.match(host.textContent!, /\$22\.99/);
  assert.match(host.textContent!, /Not set/);
  for (const name of ["Typed Four", "Typed Five"]) await expand(name);
  assert.ok(!document.querySelector('button[aria-haspopup="dialog"]'));
});
