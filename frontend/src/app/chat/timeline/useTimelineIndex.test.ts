import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { fetchTimelineIndex, fetchTimelinePrompts, timelineDetailQuery } from "./timelineApi";
import { timelineIndexQuery } from "./useTimelineIndex";

test("same-scope panes dedupe one cold request; cached reopen makes none", async () => {
  const original = globalThis.fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const urls: string[] = [];
  globalThis.fetch = (async (input) => {
    urls.push(String(input));
    return new Response(JSON.stringify({ days: [], sessions: [], version: "v1" }), { status: 200 });
  }) as typeof fetch;
  try {
    const args = ["operator", "snark", null, "America/New_York", { kind: "all" as const }] as const;
    const query = timelineIndexQuery(...args);
    await Promise.all([client.fetchQuery(query), client.fetchQuery(query)]);
    await client.fetchQuery(timelineIndexQuery(...args));
    assert.equal(urls.length, 1);
    await client.fetchQuery(timelineIndexQuery("other", args[1], args[2], args[3], args[4]));
    await client.fetchQuery(timelineIndexQuery(args[0], args[1], "thread", args[3], args[4]));
    assert.equal(urls.length, 3);
    assert.match(urls[1], /userId=other/);
    assert.match(urls[2], /session_id=thread/);
    const seven = timelineIndexQuery("operator", "snark", null, "UTC", { kind: "recent", days: 7 });
    await client.fetchQuery(seven);
    assert.equal(seven.queryKey[5], "custom");
    assert.match(urls[3], /mode=custom/);
    assert.match(urls[3], /from_date=\d{4}-\d{2}-\d{2}/);
    assert.match(urls[3], /to_date=\d{4}-\d{2}-\d{2}/);
    assert.equal(urls.length, 4);
  } finally {
    globalThis.fetch = original;
    client.clear();
  }
});

test("explicit whole-day pages pin exact epochs and cache scope across midnight", async () => {
  const original = globalThis.fetch, now = Date.now;
  const urls: URL[] = [];
  globalThis.fetch = (async (input) => {
    urls.push(new URL(String(input), "http://test"));
    return new Response(JSON.stringify({ days: [], sessions: [], version: "v1" }));
  }) as typeof fetch;
  try {
    const page = { before_date: "2026-11-08", from_utc: 1793682000.125, to_utc: 1794286800.5 };
    const args = ["viewer", "synthetic", null, "America/New_York", { kind: "recent" as const, days: 7 as const }] as const;
    Date.now = () => Date.parse("2026-11-09T23:59:00Z");
    const first = timelineIndexQuery(...args, undefined, page);
    Date.now = () => Date.parse("2026-11-11T06:01:00Z");
    const later = timelineIndexQuery(...args, undefined, page);
    assert.deepEqual(first.queryKey, later.queryKey);
    await later.queryFn({ signal: new AbortController().signal });
    assert.equal(urls.length, 1);
    assert.equal(urls[0].searchParams.get("before_date"), page.before_date);
    assert.equal(urls[0].searchParams.get("from_utc"), String(page.from_utc));
    assert.equal(urls[0].searchParams.get("to_utc"), String(page.to_utc));
    assert.equal(urls[0].searchParams.has("from_date"), false);
    assert.notDeepEqual(first.queryKey, timelineIndexQuery("other", args[1], args[2], args[3], args[4], undefined, page).queryKey);
    assert.notDeepEqual(first.queryKey, timelineIndexQuery(...args).queryKey);
  } finally { Date.now = now; globalThis.fetch = original; }
});

test("combined brief cache dedupes, carries revisions and day/thread/timezone/account scope", async () => {
  const original = globalThis.fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const urls: string[] = [];
  globalThis.fetch = (async (input) => {
    urls.push(String(input));
    return new Response(JSON.stringify({ prompts: [], truncated: false, summaries: [], summaries_truncated: false }));
  }) as typeof fetch;
  try {
    const index = { version: "summary-v1", from_utc: 10, to_utc: 20 };
    const query = timelineDetailQuery("viewer", "synthetic", null, "UTC", "2026-11-01", index);
    await Promise.all([client.fetchQuery(query), client.fetchQuery(query)]);
    await client.fetchQuery(query);
    assert.equal(urls.length, 1);
    assert.equal(new URL(urls[0], "http://test").searchParams.has("session_id"), false);
    for (const changed of [
      timelineDetailQuery("viewer", "synthetic", null, "UTC", "2026-11-01", { ...index, version: "summary-v2" }),
      timelineDetailQuery("other", "synthetic", null, "UTC", "2026-11-01", index),
      timelineDetailQuery("viewer", "synthetic", "thread", "UTC", "2026-11-01", index),
      timelineDetailQuery("viewer", "synthetic", null, "America/New_York", "2026-11-01", index),
      timelineDetailQuery("viewer", "synthetic", null, "UTC", "2026-11-01", { ...index, to_utc: 30 }),
    ]) await client.fetchQuery(changed);
    assert.equal(urls.length, 6);
    assert.equal(query.staleTime, 60_000);
    await client.invalidateQueries({ queryKey: ["chat-timeline-detail", "viewer", "synthetic"] });
    await client.fetchQuery(query);
    assert.equal(urls.length, 7);
  } finally { globalThis.fetch = original; client.clear(); }
});

test("custom clock bounds participate in the shared key and reach index/detail requests", async () => {
  const original = globalThis.fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const urls: string[] = [];
  globalThis.fetch = (async (input) => {
    urls.push(String(input));
    return new Response(JSON.stringify({ days: [], sessions: [], version: "v1", prompts: [], truncated: false }));
  }) as typeof fetch;
  try {
    const range = { kind: "custom" as const, from: "2026-09-01", to: "2026-09-02", fromTime: "09:15", toTime: "17:30" };
    const query = timelineIndexQuery("viewer", "synthetic", null, "America/New_York", range);
    await Promise.all([client.fetchQuery(query), client.fetchQuery(query)]);
    assert.equal(urls.length, 1);
    const first = new URL(urls[0], "http://test");
    assert.equal(first.searchParams.get("from_time"), "09:15");
    assert.equal(first.searchParams.get("to_time"), "17:30");
    await client.fetchQuery(timelineIndexQuery("viewer", "synthetic", null, "America/New_York", { ...range, fromTime: "10:15" }));
    assert.equal(urls.length, 2);
    await fetchTimelinePrompts("viewer", "synthetic", "thread", "America/New_York", "2026-09-01", undefined, { from_utc: 10, to_utc: 20 });
    assert.equal(new URL(urls[2], "http://test").searchParams.get("from_utc"), "10");
    assert.equal(new URL(urls[2], "http://test").searchParams.get("to_utc"), "20");
  } finally {
    globalThis.fetch = original;
    client.clear();
  }
});

test("superseded detail reads abort; a settled detail fetch uses one request", async () => {
  const original = globalThis.fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const requests: { url: string; signal?: AbortSignal }[] = [];
  globalThis.fetch = ((input, init) => {
    const signal = init?.signal ?? undefined;
    requests.push({ url: String(input), signal });
    return new Promise<Response>((resolve, reject) => {
      if (signal?.aborted) return reject(new DOMException("Aborted", "AbortError"));
      signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      // A settled dwell, unlike an abandoned one, returns one bounded response.
      if (String(input).includes("date=2026-10-06")) resolve(new Response(JSON.stringify({ prompts: [], truncated: false })));
    });
  }) as typeof fetch;
  try {
    const key = ["chat-timeline-detail", "operator", "snark", "thread", "UTC"];
    const stale = client.fetchQuery({ queryKey: [...key, "2026-10-05"], queryFn: ({ signal }) =>
      fetchTimelinePrompts("operator", "snark", "thread", "UTC", "2026-10-05", signal) });
    assert.equal(requests.length, 1);
    await client.cancelQueries({ queryKey: [...key, "2026-10-05"] });
    await stale.catch(() => undefined);
    assert.equal(requests[0].signal?.aborted, true);
    const settled = await client.fetchQuery({ queryKey: [...key, "2026-10-06"], queryFn: ({ signal }) =>
      fetchTimelinePrompts("operator", "snark", "thread", "UTC", "2026-10-06", signal) });
    assert.deepEqual(settled, { prompts: [], truncated: false });
    assert.equal(requests.length, 2);
  } finally {
    globalThis.fetch = original;
    client.clear();
  }
});

test("superseded index reads pass AbortSignal to the browser fetch", async () => {
  const original = globalThis.fetch;
  const controller = new AbortController();
  let receivedSignal: AbortSignal | undefined;
  globalThis.fetch = ((_input, init) => {
    receivedSignal = init?.signal ?? undefined;
    return new Promise<Response>((_resolve, reject) => {
      receivedSignal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    });
  }) as typeof fetch;
  try {
    const pending = fetchTimelineIndex("operator", "snark", null, "UTC", "recent", "2026-09-06", null, controller.signal);
    assert.equal(receivedSignal, controller.signal);
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
  } finally {
    globalThis.fetch = original;
  }
});
