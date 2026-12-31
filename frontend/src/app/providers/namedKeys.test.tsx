/** TASK-4548: several named API keys per provider, each with its own dated credit. */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import type { ProviderUsage, UsageBalance, UsageCredit } from "@/app/chat/useUsage";
import { ConfirmHost } from "@/lib/ui/confirmAction";
import { useAppStore } from "@/lib/useAppStore";
import { zonedLocal, viewerTimeZone } from "@/lib/viewerTimeZone";
import { creditExpiry, nextCredit } from "./creditExpiry";
import { creditChange, ProviderKeyForm } from "./ProviderBalanceControl";
import { ProviderAccountList } from "./ProviderAccounts";
import { accountLabel, splitNumbered, type ProviderDescriptor } from "./useProviders";

const window = new Window({ url: "http://localhost/" }) as unknown as typeof globalThis.window;
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  HTMLInputElement: { configurable: true, value: window.HTMLInputElement },
  requestAnimationFrame: { configurable: true, value: (callback: FrameRequestCallback) => { callback(0); return 1; } },
  cancelAnimationFrame: { configurable: true, value: () => {} },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const DAY = 86_400;
const now = 1_800_000_000;
const credit = (remaining_usd: number, expires_at: number | null, amount_usd = remaining_usd): UsageCredit => ({ amount_usd, remaining_usd, expires_at });

test("an expiry turns yellow at 7 days and red at 1, only while more than $10 of it is left", () => {
  const tone = (left: number, seconds: number) => creditExpiry(credit(left, now + seconds), now * 1000).tone;
  assert.equal(tone(50, 7 * DAY + 60), null);
  assert.equal(tone(50, 7 * DAY), "soon");
  assert.equal(tone(50, DAY + 60), "soon");
  assert.equal(tone(50, DAY), "now");
  assert.equal(tone(50, 60), "now");
  assert.equal(tone(10, 60), null);
  assert.equal(tone(10.01, 60), "now");
  assert.equal(tone(50, -60), null);
});

test("an expiry reads in the viewer's own time zone", () => {
  const at = Date.UTC(2030, 0, 22, 1, 45) / 1000;
  const read = (zone: string) => creditExpiry(credit(50, at), (at - 26 * DAY) * 1000, zone);
  assert.deepEqual(read("America/Chicago"), { date: "Jan 21", span: "26 days", at: "Jan 21, 7:45 PM", full: "Jan 21, 2030 · 7:45 PM CST", tone: null });
  assert.equal(read("UTC").date, "Jan 22");
  assert.equal(creditExpiry(credit(50, null)).date, "No date");
  assert.equal(creditExpiry(credit(50, now), now * 1000).span, "Expired");
});

test("the next expiry skips spent and expired credit, and says expired only when nothing else is left", () => {
  const balance = (credits: UsageCredit[]) => ({ credits }) as unknown as UsageBalance;
  const live = credit(20, now + DAY), old = credit(0, now - DAY, 30);
  const later = credit(90, now + 9 * DAY), spent = credit(0, now + 60, 5);
  assert.equal(nextCredit(balance([old, credit(5, null), later, spent, live]), now * 1000), live);
  assert.equal(nextCredit(balance([old, credit(5, null)]), now * 1000), null);
  assert.equal(nextCredit(balance([old]), now * 1000), old);
  assert.equal(nextCredit(null), null);
});

test("the form sends new dates without amounts, so a running balance isn't reset", () => {
  const zone = viewerTimeZone();
  const local = (at: number) => zonedLocal(new Date(at * 1000).toISOString(), zone);
  const soon = now + 30 * DAY + 17, later = now + 60 * DAY, clock = now * 1000;
  const credits = [credit(0, now - DAY, 30), credit(20, soon), credit(40, null)];
  const row = (index: number) => {
    const { remaining_usd, expires_at } = credits[index];
    const fields = { amount: remaining_usd.toFixed(2), ends: expires_at ? local(expires_at) : "" };
    return { id: index, ...fields, saved: { index, ...fields, expires_at } };
  };
  const real = Date.now;
  Date.now = () => clock;
  try {
    assert.deepEqual(creditChange([row(1), row(2)], credits, clock), { credits: null });
    // The expired credit keeps its place, and an untouched date its exact second.
    assert.deepEqual(creditChange([row(1), { ...row(2), ends: local(later) }], credits, clock),
      { credits: [{ expires_at: now - DAY }, { expires_at: soon }, { expires_at: later }] });
    assert.deepEqual(creditChange([{ ...row(1), amount: "25" }, row(2)], credits, clock),
      { credits: [{ amount_usd: 25, expires_at: soon }, { amount_usd: 40, expires_at: null }] });
    assert.deepEqual(creditChange([row(2)], credits, clock), { credits: [{ amount_usd: 40, expires_at: null }] });
    assert.ok("error" in creditChange([{ ...row(1), amount: "" }], credits, clock));
    assert.ok("error" in creditChange([{ ...row(1), ends: local(now - DAY) }], credits, clock));
    assert.deepEqual(creditChange([{ id: 0, amount: "", ends: "" }], [], clock), { credits: null });
  } finally { Date.now = real; }
});

const key = (number: number, name: string, last4 = `000${number}`) =>
  ({ id: number > 1 ? `sample-api-${number}` : "sample-api", provider: "sample-api", number, name, last4 });
const descriptor = (number: number, name: string, connected = true): ProviderDescriptor => ({
  id: key(number, name).id, label: `Sample API · ${name}`, auth_methods: ["api_key"], key: key(number, name),
  connection: { provider: key(number, name).id, status: connected ? "connected" : "disconnected", auth_method: "api_key",
    account: null, meta: {}, connected, connected_at: null, updated_at: null },
});
const report = (number: number, name: string, credits: UsageCredit[] | null): ProviderUsage => ({
  provider: number > 1 ? `sample_api-${number}` : "sample_api", display_name: "Sample API", key: key(number, name), backend: null,
  kind: "balance", available: true, status: "ok", error: null, fetched_at: now, cached: false, limits: [],
  balance_supported: true, manual_balance_supported: true,
  balance: credits && { amount_usd: 50, remaining_usd: credits.reduce((sum, c) => sum + c.remaining_usd, 0), used_usd: 0, as_of: now,
    source: "bawt_recorded_estimate", updated_at: now, unpriced_turns: 0, credits, version: "v1" },
});

test("numbered ids: the first key keeps the plain id", () => {
  assert.deepEqual(splitNumbered("anthropic-api-12"), { base: "anthropic-api", number: 12 });
  assert.deepEqual(splitNumbered("anthropic-api"), { base: "anthropic-api", number: 1 });
  assert.deepEqual(splitNumbered("anthropic-api-0"), { base: "anthropic-api-0", number: 1 });
});

test("a route is labelled with its key once the provider has several, or the key a name", () => {
  const openai = (number: number, name: string) => {
    const id = number > 1 ? `openai-api-${number}` : "openai-api";
    return { ...descriptor(number, name), id, key: { ...key(number, name), id, provider: "openai-api" } };
  };
  assert.equal(accountLabel("openai-responses", [openai(1, "Account 1")]), undefined);
  assert.equal(accountLabel("openai-responses", [openai(1, "Team")]), "Team");
  const both = [openai(1, "Account 1"), openai(2, "Second")];
  assert.equal(accountLabel("openai-responses", both), "Account 1");
  assert.equal(accountLabel("openai-responses-2", both), "Second");
  assert.equal(accountLabel("openai-responses-3", both), undefined);
});

type Write = [method: string, url: string, body: unknown];

async function mount(t: TestContext, ui: React.ReactElement, reports: ProviderUsage[] = [], answer: (write: Write) => Response = () => Response.json({}), arrival: Promise<void> = Promise.resolve()) {
  const writes: Write[] = [];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["admin-access", useAppStore.getState().selectedUser], { isAdmin: true });
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input).replace("/api/chat/proxy/v1", "");
    if (init?.method && init.method !== "GET") {
      const write: Write = [init.method, url, init.body ? JSON.parse(String(init.body)) : null];
      writes.push(write);
      return answer(write);
    }
    if (url === "/api/admin-access") return Response.json({ isAdmin: true });
    await arrival;
    return Response.json(reports.find((r) => url.includes(`provider=${r.provider}`) && !url.includes(`provider=${r.provider}-`)) ?? {});
  });
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  t.after(async () => { await act(async () => root.unmount()); client.clear(); host.remove(); });
  await act(async () => root.render(<QueryClientProvider client={client}>{ui}<ConfirmHost /></QueryClientProvider>));
  await settle();
  return { host, writes };
}
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });

async function fill(host: Element, label: string, value: string) {
  const found = [...host.querySelectorAll("label")].find((l) => l.textContent?.startsWith(label));
  const input = found?.querySelector("input") ?? (found?.htmlFor && document.getElementById(found.htmlFor) as HTMLInputElement);
  assert.ok(input, `no field ${label}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}
async function submit(host: Element) {
  await act(async () => { host.querySelector("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true })); });
  await settle();
}
/** The last match: a confirmation sits after what asked for it. */
const press = async (text: string) => {
  const button = [...document.querySelectorAll("button")].findLast((b) => b.textContent === text || b.getAttribute("aria-label") === text);
  assert.ok(button, `no button ${text}`);
  await act(async () => button.click());
  await settle();
};

test("editing a key renames it by its id and leaves its credit alone", async (t) => {
  const saved: unknown[] = [];
  const { host, writes } = await mount(t, <ProviderKeyForm provider={report(2, "Second", [credit(30, null)])} onSaved={(change) => { saved.push(change); }} />);
  assert.match(host.textContent!, /•••• 0002/);
  await fill(host, "Name", "");
  await submit(host);
  assert.match(host.querySelector('[role="alert"]')!.textContent!, /Enter a name/);
  await fill(host, "Name", "Renamed");
  await submit(host);
  assert.equal(JSON.stringify(writes), JSON.stringify([["PATCH", "/providers/sample-api-2/key", { name: "Renamed" }]]));
  assert.deepEqual(saved, [{ renamed: true, name: "Renamed" }]);
});

test("one credit can be split into dated ones", async (t) => {
  const end = "2099-01-02T09:30";
  const { host, writes } = await mount(t, <ProviderKeyForm provider={report(1, "Account 1", [credit(30, null)])} onSaved={() => {}} />);
  await press("Add another credit");
  const amounts = [...host.querySelectorAll<HTMLInputElement>('input[inputmode="decimal"]')];
  assert.equal(amounts.length, 2);
  await fill(host, "Credit 1 left", "20");
  await fill(host, "Credit 2 left", "10");
  await act(async () => {
    const date = [...host.querySelectorAll<HTMLInputElement>('input[type="datetime-local"]')][1];
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(date, end);
    date.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await submit(host);
  assert.equal(JSON.stringify(writes), JSON.stringify([["PUT", "/usage/sample_api/balance",
    { credits: [{ amount_usd: 20, expires_at: null }, { amount_usd: 10, expires_at: new Date(end).getTime() / 1000 }],
      expected: "v1" }]]));
});

test("a provider's keys share one list; adding one goes to the same provider and needs a key", async (t) => {
  const { host, writes } = await mount(t, <ProviderAccountList accounts={[descriptor(2, "Second"), descriptor(1, "Account 1")]} onChanged={() => {}} />,
    [report(1, "Account 1", [credit(30, now + DAY)]), report(2, "Second", null)]);
  assert.match(host.textContent!, /Sample API.*2 connected.*Account 1.*\$30\.00.*Second.*Not set/s);
  await press("Add a key to Sample API");
  assert.equal(host.querySelector<HTMLInputElement>("form input")!.value, "Account 2", "the first free number, not one past the count");
  await submit(host);
  assert.match(host.querySelector('[role="alert"]')!.textContent!, /Enter the API key/);
  await fill(host, "Name", "Third");
  await fill(host, "API key", "placeholder-value");
  await fill(host, "Credit left", "12");
  await submit(host);
  assert.equal(JSON.stringify(writes), JSON.stringify([["POST", "/providers/sample-api/keys", { name: "Third", api_key: "placeholder-value", credits: [{ amount_usd: 12, expires_at: null }] }]]));
  assert.match(host.textContent!, /Third added\. No bots moved\./);
  assert.ok(!host.querySelector("form"));
});

for (const [title, opener, typed] of [
  ["adding", "Add a key to Sample API", { Name: "Trial", "API key": "placeholder-value" }],
  ["editing", "Edit Second details", { Name: "Renamed" }],
] as [string, string, Record<string, string>][]) {
  test(`a balance that arrives while ${title} a key keeps what was typed`, async (t) => {
    let arrive = () => {};
    const { host } = await mount(t, <ProviderAccountList accounts={[descriptor(1, "Account 1"), descriptor(2, "Second")]} onChanged={() => {}} />,
      [report(1, "Account 1", null), report(2, "Second", [credit(30, null)])], undefined, new Promise((resolve) => { arrive = resolve; }));
    if (title === "editing") await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label^="Second"]')!.click());
    await press(opener);
    for (const [label, value] of Object.entries(typed)) await fill(host, label, value);
    const form = host.querySelector("form")!;
    const read = () => [...form.querySelectorAll("input")].map((input) => input.value);
    assert.deepEqual(read(), Object.values(typed), "no credit fields before the report");
    const focused = document.activeElement;
    arrive();
    await settle();
    assert.ok(host.querySelector("form") === form);
    assert.deepEqual(read(), [...Object.values(typed), title === "editing" ? "30.00" : "", ""]);
    assert.ok(document.activeElement === focused);
  });
}

test("disconnecting a key a bot still uses says which bot", async (t) => {
  const { host, writes } = await mount(t, <ProviderAccountList accounts={[descriptor(1, "Account 1"), descriptor(2, "Second")]} onChanged={() => {}} />,
    [report(1, "Account 1", null), report(2, "Second", null)], () => Response.json({ disconnected: true, removed: false, used_by: "Ada" }));
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label^="Second"]')!.click());
  await press("Disconnect Second");
  await press("Disconnect");
  assert.equal(JSON.stringify(writes), JSON.stringify([["DELETE", "/providers/sample-api-2", null]]));
  assert.match(host.querySelector('[role="alert"]')!.textContent!, /still used by Ada/);
});

test("Claude subscriptions stay together, with adding another right under them", async (t) => {
  const claude = (id: string, label: string): ProviderDescriptor => ({ ...descriptor(1, label), id, label, auth_methods: ["cli_oauth"], key: undefined });
  const accounts = [claude("claude", "Claude"), descriptor(1, "Account 1"), claude("claude-2", "Claude account 2")];
  let changes = 0;
  const { host, writes } = await mount(t, <ProviderAccountList accounts={accounts} onChanged={() => { changes++; }} />, [report(1, "Account 1", null)]);
  assert.match(host.textContent!, /Claude.*Claude account 2.*\+ Add Claude subscription.*Sample API.*\+ Add key/s);
  await press("+ Add Claude subscription");
  assert.equal(JSON.stringify(writes), JSON.stringify([["POST", "/providers/claude/accounts", null]]));
  assert.equal(changes, 1);

  const { host: fixing } = await mount(t, <ProviderAccountList accounts={accounts} addsClaude={false} onChanged={() => {}} />);
  assert.doesNotMatch(fixing.textContent!, /Add Claude subscription/);
  const { host: keysOnly } = await mount(t, <ProviderAccountList accounts={[descriptor(1, "Account 1")]} onChanged={() => {}} />);
  assert.doesNotMatch(keysOnly.textContent!, /Add Claude subscription/);
});

test("a provider with no key connected keeps its connect card", async (t) => {
  const { host } = await mount(t, <ProviderAccountList accounts={[descriptor(1, "Account 1", false)]} onChanged={() => {}} />);
  assert.doesNotMatch(host.textContent!, /Add key/);
  assert.match(host.textContent!, /Connect/);
});
