import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ProviderQuota } from "../ProviderQuota";
import { ProviderUsageDetails } from "../ContextPill";
import { useChatStore } from "../useChatStore";
import { usageQueryOptions, type ProviderUsage } from "../useUsage";
import { dispatchUnifiedEvent } from "../useUnifiedEventStream";
import { handleProviderBalanceEvent } from "./useProviderBalanceEvents";
import {
  applyBalanceUpdate, BALANCE_UPDATE_EVENT, forgetRecentBalanceUpdate,
  mergeProviderBalance, mergeRecentBalanceUpdates, refreshBalanceProvider, validBalanceUpdate,
  type BalanceUpdate,
} from "./balanceEvents";

Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });

const path = "sample-api";
const provider = "sample";
const report = (remaining: number, fetched = 100): ProviderUsage => ({
  provider, display_name: "Sample API", backend: null, kind: "balance",
  access_path_key: path, available: true, status: "ok", error: null,
  fetched_at: fetched, cached: false, limits: [], balance_supported: true,
  balance: {
    amount_usd: 50, remaining_usd: remaining, used_usd: 50 - remaining,
    as_of: 50, source: "bawt_recorded_estimate", updated_at: fetched,
  },
});
const update = (remaining: number, at: number): BalanceUpdate => ({
  provider, access_path_key: path, updated_at: at,
  balance: { ...report(remaining).balance!, updated_at: at },
});

function chip(client: QueryClient) {
  return renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(ProviderQuota, {
      selectedBot: "bot", model: `model@${path}`, modelLabel: "Model", provider: null,
    })));
}

test("turn completion updates the mounted chip cache immediately, even if chat already completed", () => {
  const client = new QueryClient();
  const key = usageQueryOptions("bot", null, path).queryKey;
  client.setQueryData(key, report(49));
  assert.match(chip(client), /API <\/span><span[^>]*>\$49\.00<\/span>/);
  useChatStore.getState().recordTurnCompletion({
    turnId: "balance-test-turn", botId: "bot", userId: "user", status: "completed", ts: 109,
  });
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<BalanceUpdate>).detail;
    applyBalanceUpdate(client, detail);
  };
  window.addEventListener(BALANCE_UPDATE_EVENT, listener);
  try {
    dispatchUnifiedEvent(JSON.stringify({
      _type: "turn_complete", bot_id: "bot", user_id: "user", turn_id: "balance-test-turn",
      status: "completed", ts: 110, balance_update: update(47.25, 110),
    }));
    assert.match(chip(client), /API <\/span><span[^>]*>\$47\.25<\/span>/);
  } finally {
    window.removeEventListener(BALANCE_UPDATE_EVENT, listener);
    useChatStore.getState().clearTurnCompletion("bot", "balance-test-turn");
    client.clear();
  }
});

test("completion during a first fetch does not cancel the only balance request", async (t) => {
  const client = new QueryClient();
  const cancelled = t.mock.method(client, "cancelQueries", async () => {});
  let resolve!: (value: ProviderUsage) => void;
  const pending = new Promise<ProviderUsage>((done) => { resolve = done; });
  const options = usageQueryOptions("bot", null, path);
  try {
    const fetch = client.fetchQuery({ ...options, queryFn: () => pending });
    assert.equal(client.getQueryData(options.queryKey), undefined);
    handleProviderBalanceEvent(client, new Map(), update(46, 121));
    assert.equal(cancelled.mock.callCount(), 0, "the event handler must not cancel an initial fetch");
    resolve(report(49, 100));
    await fetch;
    assert.equal(client.getQueryData<ProviderUsage>(options.queryKey)?.balance?.remaining_usd, 49,
      "the original fetch finishes instead of being abandoned pending");
    assert.equal(mergeRecentBalanceUpdates(client.getQueryData<ProviderUsage>(options.queryKey)!).balance?.remaining_usd, 46,
      "the chip still sees the committed balance over an older first response");
  } finally {
    forgetRecentBalanceUpdate(provider);
    client.clear();
  }
});

test("malformed, wrong-provider and older updates never replace the latest balance", () => {
  const client = new QueryClient();
  const key = usageQueryOptions("bot", null, path).queryKey;
  client.setQueryData(key, report(49));
  try {
    assert.equal(validBalanceUpdate({ provider, access_path_key: path, updated_at: 112 }), false,
      "missing balance is not a request to clear an anchor");
    assert.equal(validBalanceUpdate({ ...update(47, 112), balance: { remaining_usd: "999" } }), false);
    assert.equal(applyBalanceUpdate(client, update(47, 112)), true);
    assert.equal(applyBalanceUpdate(client, update(48, 111)), false);
    assert.equal(applyBalanceUpdate(client, { ...update(99, 113), provider: "other" }), true);
    assert.equal(client.getQueryData<ProviderUsage>(key)?.balance?.remaining_usd, 47);
    assert.equal(mergeProviderBalance(report(46, 115), update(48, 112)).balance?.remaining_usd, 46);
    assert.equal(mergeRecentBalanceUpdates(report(49, 100)).balance?.remaining_usd, 47,
      "an older HTTP aggregate cannot undo the pushed balance");
    assert.equal(mergeRecentBalanceUpdates(report(45, 115)).balance?.remaining_usd, 45,
      "a newer authoritative report supersedes the pushed balance");
    assert.equal(applyBalanceUpdate(client, { provider, access_path_key: path, balance: null, updated_at: 120 }), true);
    assert.equal(client.getQueryData<ProviderUsage>(key)?.balance, null,
      "an explicit null clears the balance without inventing a zero");
  } finally {
    client.clear();
  }
});

test("a same-second manual reset supersedes an earlier turn update", () => {
  const client = new QueryClient();
  try {
    applyBalanceUpdate(client, update(41, 170.25));
    const anchored = {
      ...report(80, 170),
      balance: { ...report(80, 170).balance!, as_of: 170.5, updated_at: undefined },
    };
    assert.equal(mergeRecentBalanceUpdates(anchored).balance?.remaining_usd, 80);
    forgetRecentBalanceUpdate(provider);
    assert.equal(mergeRecentBalanceUpdates({ ...report(30, 170), balance: null }).balance, null,
      "deleting an anchor cannot resurrect earlier pushed credit");
  } finally {
    client.clear();
  }
});

test("a balance fetch error reports unavailable instead of telling users to set another anchor", () => {
  const client = new QueryClient();
  const key = usageQueryOptions("bot", null, path).queryKey;
  client.setQueryData(key, {
    ...report(40, 200), balance: null, status: "error",
    error: "API key changed after the balance was confirmed; confirm it again",
  });
  try {
    assert.match(chip(client), /API: unavailable/);
    assert.doesNotMatch(chip(client), /API: set balance/);
    const details = renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(ProviderUsageDetails, {
        selectedBot: "bot", model: `model@${path}`, accessPath: path, withIcon: true,
      })));
    assert.match(details, /API key changed after the balance was confirmed/);
    assert.doesNotMatch(details, /Set your API balance/);
  } finally {
    client.clear();
  }
});

test("native provider refresh respects a newer manual update and path identity", async () => {
  const client = new QueryClient();
  const key = usageQueryOptions("bot", null, path).queryKey;
  client.setQueryData(key, report(39));
  try {
    const refresh = { ...update(39, 120), refresh: true };
    await refreshBalanceProvider(client, refresh, async () => ({ ...report(100, 130), access_path_key: "other-path" }));
    assert.equal(client.getQueryData<ProviderUsage>(key)?.balance?.remaining_usd, 39);
    applyBalanceUpdate(client, update(37, 140));
    await refreshBalanceProvider(client, refresh, async () => report(100, 130));
    assert.equal(client.getQueryData<ProviderUsage>(key)?.balance?.remaining_usd, 37);
  } finally {
    client.clear();
  }
});
