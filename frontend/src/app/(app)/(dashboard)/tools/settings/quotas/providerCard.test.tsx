import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { AccountDetails, accountGroups, accountId, accountProblem, isApiCredit, type Account } from "./accounts";
import { accountTone, AccountTiles } from "./AccountTiles";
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
const tiles = (accounts: Account[], props: Partial<Parameters<typeof AccountTiles>[0]> = {}) =>
  renderToStaticMarkup(createElement(MemoryRouter, null, createElement(AccountTiles, { accounts, onRenamed: () => {}, ...props })));
const rows = (...accounts: Account[]) => tiles(accounts);
const visible = (html: string) => html.replace(/ (?:aria-label|title)="[^"]*"/g, "");
const text = (html: string) => html.replace(/<[^>]*>/g, "");

const windows: Partial<ProviderUsage> = { kind: "subscription_windows", balance: null, balance_supported: false, limits: [
  { id: "five_hour", label: "5-hour", used_pct: 12, resets_at: null, window: "5h", severity: "normal", active: true },
  { id: "seven_day", label: "Weekly", used_pct: 91, resets_at: null, window: "7d", severity: "normal", active: true },
] };
const subscription = (over: Partial<ProviderUsage> = {}) => account({ ...windows, ...over }, true,
  { descriptor: { ...descriptor, auth_methods: ["device_oauth"], connection: { ...descriptor.connection, auth_method: null } } });

test("an API account shows its credit on the tile and the balance math in its details", () => {
  assert.match(rows(account()), /\$43\.75/);
  const html = details(account());
  assert.match(html, /Balance entered/);
  assert.match(html, /\$50\.00/);
  assert.match(html, /\$6\.25/);
  assert.doesNotMatch(html, /43\.75/, "details don't repeat the tile");
  assert.doesNotMatch(html, /<input/);
});

test("an account with no balance says so, never zero", () => {
  assert.match(rows(account({ balance: null })), /No balance set/);
  assert.doesNotMatch(rows(account({ balance: null })), /\$0/);
});

test("credit the server keeps from someone who isn't an admin isn't called missing", () => {
  for (const manual_balance_supported of [true, false]) {
    const seen = text(tiles([account({ balance: null, manual_balance_supported })], { readOnly: true }));
    assert.match(seen, /Admin only/);
    assert.doesNotMatch(seen, /No balance set|Balance unavailable/);
  }
  assert.match(text(tiles([account({ balance: null }, false)], { readOnly: true })), /Not connected/);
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
  assert.equal(accountProblem(off), null);
  assert.doesNotMatch(details(off), /<input/);
});

test("a subscription gets one tile that names it once and holds every limit", () => {
  const sub = subscription();
  assert.equal(isApiCredit(sub), false);
  const html = rows(sub, subscription({ provider: "sample-2", display_name: "Second plan" }));
  assert.match(visible(html), /Weekly.*91%.*5-hour.*12%/s);
  assert.equal(html.match(/<article/g)?.length, 2);
  assert.doesNotMatch(html, /<button/, "nothing opens");
  assert.equal(visible(html).match(/Sample API/g)?.length, 1);
  assert.doesNotMatch(details(sub), /12%|91%/, "details don't repeat the tile");
});

test("unknown usage is worded, never shown as zero", () => {
  const html = text(rows(subscription({ limits: [], status: "error", error: "offline" })));
  assert.match(html, /Usage unknown/);
  assert.match(html, /Could not check usage\. offline/);
  assert.doesNotMatch(html, /0%/);
});

const day = 86_400, soon = () => Math.floor(Date.now() / 1000);
const credits = (...list: Array<[left: number, days: number | null]>) => account({ balance: { ...report.balance!, unpriced_turns: 0,
  credits: list.map(([left, days]) => ({ amount_usd: left, remaining_usd: left, expires_at: days == null ? null : soon() + days * day })) } });

test("a tile shows a date only when there is one, and several dated credits each", () => {
  assert.doesNotMatch(rows(credits([43.75, null])), /Expires|never ends|No date/);
  assert.match(text(rows(credits([43.75, 13.9]))), /Expires [A-Z][a-z]{2} \d+, \d+:\d\d [AP]M/);
  assert.match(text(rows(credits([43.75, -1]))), /Expired/);
  const several = text(rows(credits([30, 5.2], [13.75, null])));
  assert.match(several, /\$30\.00.*6 days.*\$13\.75.*never ends/);
  assert.doesNotMatch(several, /Expires/);
});

test("the all-models weekly limit leads and the others follow with short names", () => {
  const limit = (id: string, label: string, window: string, used_pct: number, resets_at: number | null = null) =>
    ({ id, label, window, used_pct, resets_at, severity: "normal", active: true });
  const at = soon() + 2 * 3600 + 90, session = limit("session_5h", "5-hour limit", "5h", 8, at);
  const all = text(rows(subscription({ limits: [session, limit("weekly_fable", "Weekly · Fable", "7d", 3), limit("weekly_all", "Weekly · all models", "7d", 14, at)] })));
  assert.match(all, /Weekly 14%Resets [^%]*\d [AP]M · in 2h 1m5-hour 8%Resets [^%]*\d [AP]MFable 3%$/);
  // No weekly limit: the first one leads.
  assert.match(text(rows(subscription({ limits: [{ ...session, resets_at: soon() - 60 }] }))), /5-hour 8%Resetting now$/);
});

test("a reset names its day within a week, and its date from then on", () => {
  const reset = (days: number) => text(rows(subscription({ limits: [{ ...windows.limits![1], resets_at: soon() + days * day + 60 }] })));
  assert.match(reset(3), /Resets (Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d+:\d\d [AP]M/);
  for (const days of [7, 20]) assert.match(reset(days), /Resets [A-Z][a-z]{2} \d+, \d+:\d\d [AP]M/);
});

test("accounts are grouped by company, subscriptions first, and lone keys share the last group", () => {
  const key = (provider: string, display_name = provider) => account({ provider, display_name });
  const plan = (provider: string) => subscription({ provider, display_name: provider });
  const shape = (...list: Account[]) => accountGroups(list).map(({ label, subscriptions, keys }) =>
    [label, subscriptions.map((one) => one.provider.provider), keys.map((one) => one.provider.provider)]);
  assert.deepEqual(shape(key("openrouter"), key("openai_api"), key("anthropic_api"), key("anthropic_api-2"), plan("openai_chatgpt"), key("xai"), plan("claude"), plan("claude-2"), key("unheard_of")), [
    ["Anthropic", ["claude", "claude-2"], ["anthropic_api", "anthropic_api-2"]],
    ["OpenAI", ["openai_chatgpt"], ["openai_api"]],
    ["Other providers", [], ["openrouter", "xai", "unheard_of"]],
  ]);
  assert.deepEqual(shape(key("xai"), key("openrouter")), [[null, [], ["xai", "openrouter"]]], "nothing to tell apart, so no heading");
  assert.deepEqual(shape(key("anthropic_api"), key("anthropic_api-2")), [["Anthropic", [], ["anthropic_api", "anthropic_api-2"]]]);
});

test("a tile is colored by what needs attention", () => {
  assert.equal(accountTone(account()), null);
  assert.equal(accountTone(subscription()), "error");
  assert.equal(accountTone(credits([43.75, 3])), "warning");
  assert.equal(accountTone(credits([43.75, 0.5])), "error");
  assert.equal(accountTone(credits([4, 0.5])), null);
  assert.equal(accountTone(account({ status: "rate_limited" })), "warning");
});

test("an expired sign-in keeps its last values and offers Reconnect to someone who may use it", () => {
  // Half a minute over: the page's clock can be a little behind this one.
  const stale = (provider: string) => subscription({ provider, status: "stale", fetched_at: soon() - 3 * 3600 - 30 });
  assert.match(text(rows(stale("claude"))), /91%.*Sign-in expired\. Last values from 3h ago\.Reconnect/);
  assert.match(rows(stale("claude")), /<button[^>]*aria-label="Reconnect /);
  assert.match(rows(stale("other")), /<a [^>]*href="\/ops\/limits"/);
  assert.match(tiles([stale("other")], { onDetails: () => {} }), /<button[^>]*aria-label="Reconnect /);
  assert.doesNotMatch(tiles([stale("claude")], { readOnly: true }), /Reconnect/);
});

test("Details is offered only where something opens it", () => {
  assert.doesNotMatch(rows(account(), subscription()), /Details/);
  assert.equal(text(tiles([account(), subscription()], { onDetails: () => {} })).match(/Details/g)?.length, 2);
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
