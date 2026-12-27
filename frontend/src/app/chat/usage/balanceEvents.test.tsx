import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { QueryObserver } from "@tanstack/react-query";
import { ProviderQuota, turnCompletedInWindow } from "../ProviderQuota";
import { ProviderUsageDetails } from "../ContextPill";
import { useChatStore } from "../useChatStore";
import { usageQueryOptions, type ProviderUsage } from "../useUsage";
import { dispatchUnifiedEvent } from "../useUnifiedEventStream";
import { handleProviderBalanceEvent } from "./useProviderBalanceEvents";
import { applyBalanceUpdate, forgetRecentBalanceUpdate, applyPushedUsage, mergeProviderBalance, mergeRecentBalanceUpdates, validBalanceUpdate, type BalanceUpdate } from "./balanceEvents";
import { onAppEvent } from "@/lib/appEvents";
import { useAppStore } from "@/lib/useAppStore";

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
  const off = onAppEvent("app:usage-balance-update", (detail) => { applyBalanceUpdate(client, detail); });
  try {
    dispatchUnifiedEvent(JSON.stringify({
      _type: "turn_complete", bot_id: "bot", user_id: "user", turn_id: "balance-test-turn",
      status: "completed", ts: 110, balance_update: update(47.25, 110),
    }));
    assert.match(chip(client), /API <\/span><span[^>]*>\$47\.25<\/span>/);
  } finally {
    off();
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
    handleProviderBalanceEvent(client, update(46, 121));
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

for (const manual of [false, true]) {
  test(`TASK-4458: credit the server leaves out for a member is no failure (entered by hand: ${manual})`, () => {
    const client = new QueryClient();
    const details = () => renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(ProviderUsageDetails, {
        selectedBot: "bot", model: `model@${path}`, accessPath: path, withIcon: true,
      })));
    const signedInAs = (isAdmin: boolean) =>
      client.setQueryData(["admin-access", useAppStore.getInitialState().selectedUser], { isAdmin });
    client.setQueryData(usageQueryOptions("bot", null, path).queryKey, {
      ...report(40, 200), balance: null, spend: null, manual_balance_supported: manual,
    });
    try {
      signedInAs(false);
      assert.doesNotMatch(chip(client), /unavailable|·<\/span><\/button>/);
      assert.match(details(), /Only an admin can see this balance/);
      assert.doesNotMatch(details(), /Refresh balance|Manage balance|type="number"/);
      signedInAs(true);
      assert.doesNotMatch(details(), /Only an admin/);
      assert.match(details(), /Manage balance/);
      if (!manual) assert.match(chip(client), /API: unavailable/, "an admin still sees a real failure");
    } finally {
      client.clear();
    }
  });
}

test("TASK-3179: a refresh update never fetches; the server's push carries the credit", async (t) => {
  const client = new QueryClient();
  const key = usageQueryOptions("bot", null, path).queryKey;
  client.setQueryData(key, report(39));
  const fetched = t.mock.method(globalThis, "fetch", async () => { throw new Error("no fetch at turn end"); });
  try {
    handleProviderBalanceEvent(client, { ...update(39, 120), balance: null, refresh: true });
    await new Promise((done) => setTimeout(done, 400));
    assert.equal(fetched.mock.callCount(), 0);
    assert.equal(client.getQueryData<ProviderUsage>(key)?.balance?.remaining_usd, 39);
    assert.equal(applyPushedUsage(client, { access_path_key: path, report: { ...report(31, 150), access_path_key: "other-path" } }), false,
      "a report attested for another route is refused");
    assert.equal(applyPushedUsage(client, { access_path_key: path, report: report(31, 150) }), true);
    assert.equal(client.getQueryData<ProviderUsage>(key)?.balance?.remaining_usd, 31, "every cached view of the provider updates");
    assert.equal(client.getQueryData<ProviderUsage>(usageQueryOptions(null, null, path).queryKey)?.balance?.remaining_usd, 31,
      "a footer that mounts later reads the pushed report without a request");
  } finally {
    forgetRecentBalanceUpdate(provider);
    client.clear();
  }
});

test("TASK-3179: an older push never replaces a newer turn_complete balance", () => {
  const client = new QueryClient();
  const key = usageQueryOptions("bot", null, path).queryKey;
  client.setQueryData(key, report(40, 100));
  try {
    applyBalanceUpdate(client, update(35, 200));
    applyPushedUsage(client, { access_path_key: path, report: report(38, 150) });
    assert.equal(mergeRecentBalanceUpdates(client.getQueryData<ProviderUsage>(key)!).balance?.remaining_usd, 35);
  } finally {
    forgetRecentBalanceUpdate(provider);
    client.clear();
  }
});

test("a clear and a save in the same second end on the later one in every cached view, whatever order the pushes land in", () => {
  const cleared = { ...report(0, 200), balance: null, balance_updated_at: 200.1 };
  const saved = { ...report(80, 200), balance: { ...report(80).balance!, as_of: 200, updated_at: 200.4 }, balance_updated_at: 200.4 };
  const clearedLast = { ...cleared, balance_updated_at: 200.7 };
  // `seeded`: the view read the newer balance itself, so no push or save was seen here.
  for (const [newer, older, shows, seeded] of [
    [saved, cleared, 80, false], [saved, cleared, 80, true], [clearedLast, saved, undefined, false], [clearedLast, saved, undefined, true],
  ] as const) {
    const client = new QueryClient();
    const botKey = usageQueryOptions("bot", null, path).queryKey;
    const pathKey = usageQueryOptions(null, null, path).queryKey;
    const push = (sent: ProviderUsage) => applyPushedUsage(client, { access_path_key: path, report: sent });
    try {
      client.setQueryData(botKey, seeded ? newer : report(40, 100));
      if (seeded) client.setQueryData(pathKey, newer);
      else push(newer);
      push(older);
      for (const key of [botKey, pathKey]) assert.equal(client.getQueryData<ProviderUsage>(key)?.balance?.remaining_usd, shows);
      if (seeded) continue;
      client.removeQueries({ queryKey: pathKey });
      push(older);
      assert.equal(client.getQueryData<ProviderUsage>(pathKey)?.balance?.remaining_usd, shows, "a view that starts from the late push");
    } finally {
      forgetRecentBalanceUpdate(provider);
      client.clear();
    }
  }
});

test("TASK-4128: a pushed balance applies when only the frame names its path, as the server sends it", () => {
  const client = new QueryClient();
  const key = usageQueryOptions("bot", null, path).queryKey;
  client.setQueryData(key, report(40, 100));
  try {
    assert.equal(applyPushedUsage(client, { access_path_key: path, report: { ...report(39, 200), access_path_key: null } }), true);
    assert.equal(client.getQueryData<ProviderUsage>(key)?.balance?.remaining_usd, 39);
    // A report that names a different path is still refused.
    assert.equal(applyPushedUsage(client, { access_path_key: path, report: { ...report(1, 300), access_path_key: "other-api" } }), false);
    assert.equal(client.getQueryData<ProviderUsage>(key)?.balance?.remaining_usd, 39);
  } finally {
    forgetRecentBalanceUpdate(provider);
    client.clear();
  }
});

test("TASK-3179: pushed subscription windows reach every view of that subscription", () => {
  const client = new QueryClient();
  const subPath = "openai-oauth";
  const windows = (pct: number, fetched: number): ProviderUsage => ({
    provider: "openai_chatgpt", display_name: "ChatGPT", backend: null, kind: "subscription_windows",
    available: true, status: "ok", error: null, fetched_at: fetched, cached: false,
    limits: [{ id: "five_hour", label: "5h", used_pct: pct } as ProviderUsage["limits"][number]],
  });
  const botKey = usageQueryOptions("bot", null, subPath).queryKey;
  client.setQueryData(botKey, windows(10, 100));
  try {
    assert.equal(applyPushedUsage(client, { access_path_key: subPath, report: windows(42, 200) }), true);
    assert.equal(client.getQueryData<ProviderUsage>(botKey)?.limits[0]?.used_pct, 42);
    // An overlapping read or a replay lands late: it never rolls the windows back.
    applyPushedUsage(client, { access_path_key: subPath, report: windows(15, 150) });
    assert.equal(client.getQueryData<ProviderUsage>(botKey)?.limits[0]?.used_pct, 42);
    assert.equal(client.getQueryData<ProviderUsage>(usageQueryOptions(null, null, subPath).queryKey)?.limits[0]?.used_pct, 42);
  } finally {
    client.clear();
  }
});

test("TASK-3179: a turn that finished in this window waits for the push, even on a cold route", async (t) => {
  const store = useChatStore.getState();
  assert.equal(turnCompletedInWindow(useChatStore.getState(), "bot-w", "um-w"), false, "loaded with the page: may read");
  store.setTurnMessageMapping("bot-w", "turn-w", "um-w");
  store.recordTurnCompletion({ turnId: "turn-w", botId: "bot-w", userId: "user", status: "completed", ts: 1 });
  const client = new QueryClient();
  const fetched = t.mock.method(globalThis, "fetch", async () => { throw new Error("no usage read at turn end"); });
  try {
    const completedHere = turnCompletedInWindow(useChatStore.getState(), "bot-w", "um-w");
    assert.equal(completedHere, true);
    // The hook's gate: read only when the turn neither runs nor finished here.
    const base = usageQueryOptions("bot-w", null, "cold-path");
    const observer = new QueryObserver(client, { ...base, enabled: base.enabled && !completedHere });
    const off = observer.subscribe(() => {});
    await new Promise((done) => setTimeout(done, 50));
    assert.equal(fetched.mock.callCount(), 0, "a cold route does not GET before provider_usage");
    applyPushedUsage(client, { access_path_key: "cold-path", report: { ...report(12, 300), access_path_key: "cold-path" } });
    assert.equal(observer.getCurrentResult().data?.balance?.remaining_usd, 12, "the push fills the waiting view");
    off();
  } finally {
    store.clearTurnCompletion("bot-w", "turn-w");
    store.clearTurnMessageMapping("bot-w", "turn-w");
    forgetRecentBalanceUpdate(provider);
    client.clear();
  }
});

test("TASK-3179: a resync read that resolves after a newer push never rolls the quota back", async () => {
  const client = new QueryClient();
  const subPath = "openai-oauth";
  const windows = (pct: number, fetched: number): ProviderUsage => ({
    provider: "openai_chatgpt", display_name: "ChatGPT", backend: null, kind: "subscription_windows",
    available: true, status: "ok", error: null, fetched_at: fetched, cached: false,
    limits: [{ id: "five_hour", label: "5h", used_pct: pct } as ProviderUsage["limits"][number]],
  });
  let resolve!: (value: ProviderUsage) => void;
  const base = usageQueryOptions("bot", null, subPath);
  const observer = new QueryObserver(client, {
    ...base, enabled: false, queryFn: () => new Promise<ProviderUsage>((done) => { resolve = done; }),
  });
  const off = observer.subscribe(() => {});
  try {
    const query = client.getQueryCache().find({ queryKey: base.queryKey })!;
    const read = query.fetch();
    applyPushedUsage(client, { access_path_key: subPath, report: windows(42, 200) });
    resolve(windows(15, 150));
    await read;
    assert.equal(observer.getCurrentResult().data?.limits[0]?.used_pct, 42);
  } finally {
    off();
    client.clear();
  }
});
