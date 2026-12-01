/**
 * TASK-1569: the drill-down query layer, driven through the same TanStack
 * observers the hooks subscribe with (useInfiniteQuery/useQuery are thin
 * wrappers over InfiniteQueryObserver/QueryObserver).
 */

import assert from "node:assert/strict";
import test from "node:test";
import { InfiniteQueryObserver, QueryClient, QueryObserver, focusManager, onlineManager } from "@tanstack/react-query";
import { EvidenceRefusedError, EvidenceTransientError, EvidenceUnavailableError, fetchEvidencePage } from "./recallEvidenceApi";
import {
  EVIDENCE_FRESHNESS,
  citedSpeakers,
  evidenceListOptions,
  evidenceListState,
  evidenceSummaryOptions,
  newViewNonce,
} from "./recallEvidenceQueries";

const HANDLE = "handle-0123456789abcdef";
const WHO = { handle: HANDLE, botId: "bot-x", userId: "u" };

function page(offset: number, entries: string[], counts: { total?: number; withheld?: number } = {}) {
  return {
    source: "messages", recorded: 4, withheld_now: counts.withheld ?? 1, total: counts.total ?? 3, offset, limit: 2, omitted: 0,
    entries: entries.map((id) => ({ source: "messages", id, source_bot: "bot-a", session_id: "s1", available: true, snippet: `text ${id}` })),
  };
}

type Reply = Response | Promise<Response> | (() => Response | Promise<Response>);

/** Route fetch through a queue of replies; records each request's URL and signal. */
function mockFetch(replies: Reply[]) {
  const original = globalThis.fetch;
  const requests: { url: URL; signal?: AbortSignal | null }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: new URL(String(input), "http://x"), signal: init?.signal });
    const next = replies.shift();
    if (!next) throw new Error("unexpected fetch");
    return typeof next === "function" ? next() : next;
  }) as typeof fetch;
  return { requests, restore: () => { globalThis.fetch = original; } };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

/** A client wired to focus and online events, as QueryClientProvider does. */
function mountedClient(): QueryClient {
  const client = new QueryClient();
  client.mount();
  return client;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function settled<R extends { fetchStatus: string }>(observer: { getCurrentResult(): R }): Promise<R> {
  for (let i = 0; i < 50; i += 1) {
    await tick();
    const result = observer.getCurrentResult();
    if (result.fetchStatus === "idle") return result;
  }
  throw new Error("query never settled");
}

function listObserver(client: QueryClient, view: string, source = "messages") {
  return new InfiniteQueryObserver(client, evidenceListOptions({ ...WHO, view, source }));
}

function stateOf(observer: ReturnType<typeof listObserver>) {
  const result = observer.getCurrentResult();
  return evidenceListState(result.data?.pages, result.isError ? result.error : null, result.isFetchNextPageError);
}

function rowIds(observer: ReturnType<typeof listObserver>): string[] | string {
  const state = stateOf(observer);
  return state.kind === "rows" ? state.rows.map((row) => row.id) : state.kind;
}

test("every view reads under its own key: full identity plus its nonce, nothing seeded or kept", () => {
  const a = newViewNonce();
  const b = newViewNonce();
  assert.notEqual(a, b);
  const list = evidenceListOptions({ ...WHO, view: a, source: "messages" });
  assert.deepEqual(list.queryKey, ["recall-evidence", HANDLE, "messages", "bot-x", "u", a]);
  assert.notDeepEqual(list.queryKey, evidenceListOptions({ ...WHO, view: b, source: "messages" }).queryKey);
  assert.deepEqual(evidenceSummaryOptions({ ...WHO, view: a }).queryKey, ["recall-evidence-summary", HANDLE, "bot-x", "u", a]);
  assert.deepEqual(EVIDENCE_FRESHNESS, { staleTime: 0, gcTime: 0, retry: false, refetchOnWindowFocus: true, refetchOnReconnect: true });
  for (const options of [list, evidenceSummaryOptions({ ...WHO, view: a })] as Record<string, unknown>[]) {
    assert.equal(options.initialData, undefined);
    assert.equal(options.placeholderData, undefined);
    assert.equal(options.gcTime, 0);
  }
  assert.equal(evidenceListOptions({ ...WHO, userId: "", view: a, source: "messages" }).enabled, false, "no user, no read");
});

test("a read that lands in the same tick as a sibling's still shows (no clock in the gate)", async () => {
  const client = mountedClient();
  const realNow = Date.now;
  Date.now = () => 1_700_000_000_000;
  const net = mockFetch([Response.json(page(0, ["m1", "m2"])), Response.json(page(0, ["m1", "m2"]))]);
  try {
    const sibling = listObserver(client, newViewNonce());
    const mine = listObserver(client, newViewNonce());
    const stops = [sibling.subscribe(() => {}), mine.subscribe(() => {})];
    await settled(mine);
    await settled(sibling);
    assert.deepEqual(rowIds(mine), ["m1", "m2"]);
    assert.equal(net.requests.length, 2, "each view made its own read");
    stops.forEach((stop) => stop());
  } finally {
    Date.now = realNow;
    net.restore();
    client.clear();
    client.unmount();
  }
});

test("a sibling's cached rows never show; offline the view waits for its own read", async () => {
  const client = mountedClient();
  // Back online, this view's paused read and the sibling's reconnect re-read
  // both go out; both get the fresh rows.
  const net = mockFetch([Response.json(page(0, ["sibling-row"])), Response.json(page(0, ["fresh-row"])), Response.json(page(0, ["fresh-row"]))]);
  try {
    const sibling = listObserver(client, newViewNonce());
    const stopSibling = sibling.subscribe(() => {});
    await settled(sibling);
    assert.deepEqual(rowIds(sibling), ["sibling-row"]);
    onlineManager.setOnline(false);
    const mine = listObserver(client, newViewNonce());
    const stopMine = mine.subscribe(() => {});
    await tick();
    assert.equal(mine.getCurrentResult().fetchStatus, "paused");
    assert.equal(rowIds(mine), "empty", "loading, not the sibling's rows");
    onlineManager.setOnline(true);
    await settled(mine);
    assert.deepEqual(rowIds(mine), ["fresh-row"], "its own read, once online");
    stopSibling();
    stopMine();
  } finally {
    onlineManager.setOnline(true);
    net.restore();
    client.clear();
    client.unmount();
  }
});

test("after a key change or remount a late answer to the old read is never shown", async () => {
  const client = mountedClient();
  const late = deferred<Response>();
  const net = mockFetch([() => late.promise, Response.json(page(0, ["fresh"]))]);
  try {
    const observer = listObserver(client, newViewNonce());
    const stop = observer.subscribe(() => {});
    await tick();
    const oldSignal = net.requests[0].signal;
    // Remount (or another chip): a new view nonce, so a new key.
    observer.setOptions(evidenceListOptions({ ...WHO, view: newViewNonce(), source: "messages" }));
    await settled(observer);
    assert.deepEqual(rowIds(observer), ["fresh"]);
    assert.equal(oldSignal?.aborted, true, "the old read is cancelled once nothing shows it");
    late.resolve(Response.json(page(0, ["stale"])));
    await tick();
    assert.deepEqual(rowIds(observer), ["fresh"]);
    stop();
    await tick();
    assert.equal(client.getQueryCache().getAll().length, 0, "gcTime 0: nothing outlives its view");
  } finally {
    net.restore();
    client.clear();
    client.unmount();
  }
});

test("a refused Show more drops every page shown so far: 404, 403 and 401 alike", async () => {
  for (const status of [404, 403, 401]) {
    const client = mountedClient();
    const net = mockFetch([Response.json(page(0, ["m1", "m2"])), new Response("{}", { status })]);
    try {
      const observer = listObserver(client, newViewNonce());
      const stop = observer.subscribe(() => {});
      await settled(observer);
      const result = await observer.fetchNextPage();
      assert.equal(result.data?.pages.length, 1, "TanStack still holds the earlier page");
      assert.equal(result.error instanceof (status === 404 ? EvidenceUnavailableError : EvidenceRefusedError), true);
      assert.equal(rowIds(observer), "failed", `HTTP ${status}`);
      stop();
    } finally {
      net.restore();
      client.clear();
    client.unmount();
    }
  }
});

test("only a transient Show more failure keeps the rows; a failed reload hides them", async () => {
  const client = mountedClient();
  const net = mockFetch([
    Response.json(page(0, ["m1", "m2"])),
    new Response("{}", { status: 502 }),
    () => { throw new TypeError("network down"); },
  ]);
  try {
    const observer = listObserver(client, newViewNonce());
    const stop = observer.subscribe(() => {});
    await settled(observer);
    const more = await observer.fetchNextPage();
    assert.equal(more.error instanceof EvidenceTransientError, true);
    assert.deepEqual(rowIds(observer), ["m1", "m2"], "kept after a 502 on Show more");
    const reload = await observer.refetch();
    assert.equal(reload.error instanceof EvidenceTransientError, true);
    assert.equal(reload.data?.pages.length, 1, "TanStack still holds the old rows");
    assert.equal(rowIds(observer), "failed", "never shown after a failed reload");
    stop();
  } finally {
    net.restore();
    client.clear();
    client.unmount();
  }
});

test("focus and reconnect re-read; a refused re-read hides what was shown", async () => {
  const client = mountedClient();
  const net = mockFetch([
    Response.json(page(0, ["m1"])),
    Response.json(page(0, ["m1-again"])),
    new Response("{}", { status: 403 }),
  ]);
  try {
    const observer = listObserver(client, newViewNonce());
    const stop = observer.subscribe(() => {});
    await settled(observer);
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await settled(observer);
    assert.deepEqual(rowIds(observer), ["m1-again"]);
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
    await settled(observer);
    assert.equal(net.requests.length, 3);
    assert.equal(rowIds(observer), "failed");
    stop();
  } finally {
    focusManager.setFocused(undefined);
    onlineManager.setOnline(true);
    net.restore();
    client.clear();
    client.unmount();
  }
});

test("pages read under different counts show none of their rows", async () => {
  const client = mountedClient();
  const net = mockFetch([
    Response.json(page(0, ["m1", "m2"])),
    // bot-a went private between reads: the next page counts it withheld.
    Response.json(page(2, [], { total: 1, withheld: 3 })),
  ]);
  try {
    const observer = listObserver(client, newViewNonce());
    const stop = observer.subscribe(() => {});
    await settled(observer);
    await observer.fetchNextPage();
    // The reset to a fresh first page is EvidenceList's effect, covered mounted
    // in RecallEvidence.mounted.test.tsx.
    assert.equal(rowIds(observer), "changed");
    stop();
  } finally {
    net.restore();
    client.clear();
    client.unmount();
  }
});

test("speakers come from this view's summary and go when its re-read fails", async () => {
  const client = mountedClient();
  const summary = { sources: {}, omitted: 0, cited: [{ source: "messages", id: "m1", speaker: "user", source_bot: "bot-a" }] };
  const net = mockFetch([Response.json(summary), new Response("{}", { status: 403 })]);
  try {
    const observer = new QueryObserver(client, evidenceSummaryOptions({ ...WHO, view: newViewNonce() }));
    const stop = observer.subscribe(() => {});
    let result = await settled(observer);
    assert.equal(citedSpeakers(result.data, result.isError).get("messages:m1"), "user");
    assert.deepEqual([...net.requests[0].url.searchParams.keys()], ["handle", "bot_id", "user_id"]);
    result = await observer.refetch();
    assert.ok(result.data, "TanStack still holds the old summary");
    assert.equal(citedSpeakers(result.data, result.isError).size, 0);
    stop();
  } finally {
    net.restore();
    client.clear();
    client.unmount();
  }
});

test("network failures and 5xx are transient; every 4xx is a refusal", async () => {
  for (const [status, kind] of [[404, EvidenceUnavailableError], [403, EvidenceRefusedError], [401, EvidenceRefusedError],
    [400, EvidenceRefusedError], [502, EvidenceTransientError]] as const) {
    const net = mockFetch([new Response("{}", { status })]);
    try {
      const error = await fetchEvidencePage({ ...WHO, source: "messages" }).catch((caught: unknown) => caught);
      assert.ok(error instanceof kind, `HTTP ${status}`);
    } finally {
      net.restore();
    }
  }
  const net = mockFetch([() => { throw new TypeError("network down"); }]);
  try {
    assert.ok(await fetchEvidencePage({ ...WHO, source: "messages" }).catch((caught: unknown) => caught) instanceof EvidenceTransientError);
  } finally {
    net.restore();
  }
});
