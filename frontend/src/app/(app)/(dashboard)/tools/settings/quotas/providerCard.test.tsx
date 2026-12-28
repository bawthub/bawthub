import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { AccountDetails, accountId, accountIssue, AccountLists, isApiCredit, type Account } from "./accounts";
import { balanceRequest, ProviderKeyForm } from "@/app/providers/ProviderBalanceControl";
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
const details = (value: Account) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(AccountDetails, {
  account: value, onBalanceRefresh: () => {}, onVisibility: () => {}, updating: false,
})));
const rows = (...accounts: Account[]) => renderToStaticMarkup(createElement(AccountLists, { accounts, onRenamed: () => {} }));
const visible = (html: string) => html.replace(/ (?:aria-label|title)="[^"]*"/g, "");

const windows: Partial<ProviderUsage> = { kind: "subscription_windows", balance: null, balance_supported: false, limits: [
  { id: "five_hour", label: "5-hour", used_pct: 12, resets_at: null, window: "5h", severity: "normal", active: true },
  { id: "seven_day", label: "Weekly", used_pct: 91, resets_at: null, window: "7d", severity: "normal", active: true },
] };
const subscription = (over: Partial<ProviderUsage> = {}) => account({ ...windows, ...over }, true,
  { descriptor: { ...descriptor, auth_methods: ["device_oauth"], connection: { ...descriptor.connection, auth_method: null } } });

test("an API account shows its credit in the row and the balance math in its details", () => {
  assert.match(rows(account()), /\$43\.75/);
  const html = details(account());
  assert.match(html, /Balance entered/);
  assert.match(html, /\$50\.00/);
  assert.match(html, /\$6\.25/);
  assert.match(html, /API credit left/);
  assert.doesNotMatch(html, /<input/);
});

test("an account with no balance says so, never zero", () => {
  assert.match(rows(account({ balance: null })), /Not set/);
  assert.doesNotMatch(rows(account({ balance: null })), /\$0/);
});

test("several keys of one provider are named after the key; a lone default key after its provider", () => {
  const key = (number: number, name: string) => account({ provider: `sample-${number}`,
    key: { id: `sample-api-${number}`, provider: "sample-api", number, name, last4: `000${number}` } });
  assert.match(visible(rows(key(1, "Account 1"))), /Sample API/);
  assert.doesNotMatch(visible(rows(key(1, "Account 1"))), /Account 1/);
  const both = visible(rows(key(1, "Account 1"), key(2, "Team key")));
  assert.match(both, /Account 1.*•••• 0001.*Team key.*•••• 0002/s);
  assert.equal(accountId(key(2, "Team key").provider), "sample-api-2");
  assert.equal(accountId({ ...report, provider: "openai_chatgpt" }), "codex");
});

test("provider-reported credit shows supplied total and account usage", () => {
  const usage = account({ manual_balance_supported: false,
    balance: { amount_usd: 80, remaining_usd: 73.5, used_usd: 6.5, as_of: null, source: "provider_reported" } });
  assert.match(rows(usage), /\$73\.50/);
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

test("an older usage service can't save a balance, and the form says so", () => {
  const old = account({ kind: "subscription_windows", balance_supported: undefined, balance: undefined });
  const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
    createElement(ProviderKeyForm, { provider: old.provider, onSaved: () => {} })));
  assert.match(html, /update is needed before a balance can be saved/);
  assert.match(html, /<button[^>]*disabled=""/);
});

test("a disconnected account says so and offers no balance writes, even when usage reports available", () => {
  const usage = { ...report, provider: "openai_api", display_name: "OpenAI API", balance: null };
  const off = account(usage, false);
  assert.match(rows(off), /Not connected/);
  assert.equal(accountIssue(off), null);
  assert.doesNotMatch(details(off), /<input/);
});

test("a subscription gets a row per limit and lists them in its details", () => {
  const sub = subscription();
  assert.equal(isApiCredit(sub), false);
  assert.match(visible(rows(sub)), /5-hour.*12%.*Weekly.*91%/s);
  assert.match(details(sub), /12% used/);
  assert.match(details(sub), /91% used/);
});

test("unknown usage is worded, never shown as zero", () => {
  const html = rows(subscription({ limits: [], status: "error", error: "offline" }));
  assert.match(html, /Unknown/);
  assert.match(html, /Could not check usage/);
  assert.doesNotMatch(html, /0%/);
});

test("balance writes send the dated credits; clear uses DELETE", async (t) => {
  const requests: Array<{ url: string; method: string; body: unknown }> = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(null, { status: 204 });
  });
  await balanceRequest("sample", [{ amount_usd: 75.5, expires_at: 200 }]);
  await balanceRequest("sample", null);
  assert.deepEqual(requests, [
    { url: "/api/chat/proxy/v1/usage/sample/balance", method: "PUT", body: { credits: [{ amount_usd: 75.5, expires_at: 200 }] } },
    { url: "/api/chat/proxy/v1/usage/sample/balance", method: "DELETE", body: null },
  ]);
});
