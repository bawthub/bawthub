import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { AccountDetails, accountIssue, AccountLists, AccountRow, headlineLimit, isApiCredit, USAGE_TO_ADAPTER, type Account } from "./accounts";
import { balanceRequest } from "@/app/providers/ProviderBalanceControl";
import type { ProviderDescriptor } from "@/app/providers/useProviders";
import type { ProviderUsage } from "@/app/chat/useUsage";

const report: ProviderUsage = {
  provider: "sample", display_name: "Sample API", backend: null, kind: "balance",
  access_path_key: "sample-api", available: true, status: "ok", error: null,
  fetched_at: 110, cached: false, limits: [], balance_supported: true, manual_balance_supported: true,
  balance: { amount_usd: 50, remaining_usd: 43.75, used_usd: 6.25,
    as_of: 100, source: "bawt_recorded_estimate" },
};
const descriptor: ProviderDescriptor = {
  id: "sample", label: "Sample API", auth_methods: ["api_key"],
  connection: { provider: "sample", status: "connected", auth_method: "api_key",
    account: null, meta: {}, connected: true, connected_at: null, updated_at: null },
};

const account = (usage: Partial<ProviderUsage> = {}, connected = true, over: Partial<Account> = {}): Account => ({
  provider: { ...report, ...usage }, descriptor: { ...descriptor, connection: { ...descriptor.connection, connected } }, ...over,
});
const details = (value: Account, editBalance = false) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(AccountDetails, {
  account: value, onBalanceSaved: () => {}, onVisibility: () => {}, updating: false, editBalance,
})));
const row = (value: Account) => renderToStaticMarkup(createElement(AccountRow, { account: value, onOpen: () => {} }));

const windows: Partial<ProviderUsage> = { kind: "subscription_windows", balance: null, balance_supported: false, limits: [
  { id: "five_hour", label: "5-hour", used_pct: 12, resets_at: null, window: "5h", severity: "normal", active: true },
  { id: "seven_day", label: "Weekly", used_pct: 91, resets_at: null, window: "7d", severity: "normal", active: true },
] };
const subscription = (over: Partial<ProviderUsage> = {}) => account({ ...windows, ...over }, true,
  { descriptor: { ...descriptor, auth_methods: ["device_oauth"], connection: { ...descriptor.connection, auth_method: null } } });

test("an API account shows its credit in the row and the balance math in its details", () => {
  assert.match(row(account()), /Estimated/);
  assert.match(row(account()), /\$43\.75/);
  const html = details(account());
  assert.match(html, /Balance entered/);
  assert.match(html, /\$50\.00/);
  assert.match(html, /\$6\.25/);
  assert.match(html, /API credit left/);
  assert.match(html, /Enter balance/);
  assert.doesNotMatch(html, /<input/);
});

test("the balance form opens from a balance link, and directly when no balance is set", () => {
  for (const html of [details(account(), true), details(account({ balance: null }))]) {
    assert.match(html, /id="balance-sample"/);
    assert.match(html, /<input[^>]*type="number"[^>]*>/);
    assert.match(html, /Set balance as of now/);
  }
  assert.match(row(account({ balance: null })), /Not set/);
  assert.doesNotMatch(row(account({ balance: null })), /\$0/);
});

test("provider-reported credit shows supplied total and account usage", () => {
  const usage = account({ manual_balance_supported: false,
    balance: { amount_usd: 80, remaining_usd: 73.5, used_usd: 6.5, as_of: null, source: "provider_reported" } });
  assert.match(row(usage), /Reported/);
  const html = details(usage);
  assert.match(html, /Total credit.*\$80\.00/);
  assert.match(html, /Used.*\$6\.50/);
  assert.doesNotMatch(html, /Original deposit and account-wide charges are unknown/);
});

test("provider-reported remaining credit without a total keeps unknown-total copy", () => {
  assert.match(details(account({ manual_balance_supported: false,
    balance: { amount_usd: null, remaining_usd: 43.75, used_usd: null, as_of: null, source: "provider_reported" } })),
  /Original deposit and account-wide charges are unknown/);
});

test("connected API-key accounts keep the input visible against an older usage service", () => {
  const html = details(account({ kind: "subscription_windows", balance_supported: undefined, balance: undefined }));
  assert.match(html, /<input[^>]*type="number"[^>]*disabled=""[^>]*>/);
  assert.match(html, /update is needed before a balance can be saved/);
});

test("a disconnected account says so and offers no balance writes, even when usage reports available", () => {
  const usage = { ...report, provider: "openai_api", display_name: "OpenAI API", balance: null };
  assert.equal(USAGE_TO_ADAPTER[usage.provider], "openai-api");
  const off = account(usage, false);
  assert.match(row(off), /Not connected/);
  assert.equal(accountIssue(off), null);
  assert.doesNotMatch(details(off), /<input|Enter balance/);
});

test("a subscription leads with its fullest limit and lists every limit in its details", () => {
  const sub = subscription();
  assert.equal(isApiCredit(sub), false);
  assert.equal(headlineLimit(sub.provider)?.label, "Weekly");
  assert.match(row(sub), /91%/);
  assert.match(details(sub), /12% used/);
  assert.match(details(sub), /91% used/);
});

test("unknown usage is worded, never shown as zero", () => {
  const html = row(subscription({ limits: [], status: "error", error: "offline" }));
  assert.match(html, /Unknown/);
  assert.match(html, /Could not check usage/);
  assert.doesNotMatch(html, /0%/);
});

test("only shared limit windows are named once in the header", () => {
  const list = (accounts: Account[]) => renderToStaticMarkup(createElement(AccountLists, { accounts, onOpen: () => {} }));
  const other = subscription({ provider: "other", display_name: "Other", limits: [{ ...windows.limits![0], used_pct: 40 }] });
  const visible = (html: string) => html.replace(/ (?:aria-label|title)="[^"]*"/g, "");
  assert.equal(visible(list([subscription(), subscription({ provider: "b" })])).match(/Weekly/g)?.length, 1);
  const mixed = visible(list([subscription(), other]));
  assert.match(mixed, /Weekly/);
  assert.match(mixed, /5-hour/);
});

test("generic balance writes send only the current amount; clear uses DELETE", async (t) => {
  const requests: Array<{ url: string; method: string; body: unknown }> = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(null, { status: 204 });
  });
  await balanceRequest(report, 75.5);
  await balanceRequest(report, null);
  assert.deepEqual(requests, [
    { url: "/api/chat/proxy/v1/usage/sample/balance", method: "PUT", body: { amount_usd: 75.5 } },
    { url: "/api/chat/proxy/v1/usage/sample/balance", method: "DELETE", body: null },
  ]);
});
