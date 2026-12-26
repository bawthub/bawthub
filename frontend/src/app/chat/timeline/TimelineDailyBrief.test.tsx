import assert from "node:assert/strict";
import test, { before } from "node:test";
import React, { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import type { TimelineIndex, TimelineStoredSummary } from "@/lib/timelineTypes";
import Excerpts from "./TimelineSummaryExcerpts";
import { timelineIndexQuery } from "./useTimelineIndex";

const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win }, document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator }, IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  Element: { configurable: true, value: win.Element }, Node: { configurable: true, value: win.Node },
});
let Picker: typeof import("./TimelineRangePicker").default;
let Brief: typeof import("./TimelineDailyBrief").default;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ({ default: Picker } = await import("./TimelineRangePicker"));
  ({ default: Brief } = await import("./TimelineDailyBrief"));
  ({ createRoot } = await import("react-dom/client"));
});
const index: TimelineIndex = {
  bot_id: "synthetic", user_id: "viewer", session_id: null, tz: "UTC", version: "summaries-v1",
  from_utc: 1, to_utc: 100,
  days: [{ date: "2026-11-08", first_message_id: "first", first_ts: 10, last_ts: 90,
    message_count: 3, user_prompt_count: 1, summary_count: 1, session_ids: ["s"],
    segments: [{ session_id: "s", first_message_id: "first", first_ts: 10, last_ts: 90,
      message_count: 3, user_prompt_count: 1, task_refs: ["TASK-1", "TASK-2"],
      task_anchors: [{ id: "exact", ts: 20, task_refs: ["TASK-1", "TASK-2"] }] }] }],
  sessions: [{ id: "s", title: "Source conversation", label_source: "title", first_message_id: "first",
    first_ts: 10, last_ts: 90, message_count: 3, status: "active" }],
  tasks: { "TASK-1": { shortId: "TASK-1", title: "Linked work", status: "COMPLETED" },
    "TASK-2": { shortId: "TASK-2", title: "Other work", status: "IN_PROGRESS" } },
};
const stored: TimelineStoredSummary = { id: "summary", session_id: "s", excerpt: "<script>not executed</script>\nSaved text",
  source_start_utc: null, source_end_utc: null, source_message_count: 3, coverage: "conversation", truncated: true };
const settle = async () => { await act(async () => { await new Promise<void>((r) => setTimeout(r, 0)); }); };

test("stored excerpts label unknown and wider coverage honestly and escape stored prose", () => {
  const html = renderToStaticMarkup(<Excerpts summaries={[stored]} day={index.days[0]} sessions={index.sessions} tz="UTC" onJump={() => {}} truncated />);
  assert.match(html, /Conversation summary/);
  assert.match(html, /Source dates unknown/);
  assert.doesNotMatch(html, /Day-source excerpt/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /Excerpt shortened/);
  assert.match(html, /More stored excerpts available/);
  const dated = renderToStaticMarkup(<Excerpts summaries={[{ ...stored, source_start_utc: 1, source_end_utc: 10 }]}
    day={index.days[0]} sessions={index.sessions} tz="America/New_York" onJump={() => {}} />);
  assert.match(dated, /Conversation-wide context; may cover other days or times/);
  assert.match(dated, /America\/New_York/);
});

test("calendar hover fetches nothing; explicit brief opens one combined request and cached reopen none", async () => {
  const original = globalThis.fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const range = { kind: "recent" as const, days: 7 as const };
  client.setQueryData(timelineIndexQuery("viewer", "synthetic", null, "UTC", range).queryKey, index);
  const calls: string[] = [], jumps: string[] = [];
  globalThis.fetch = (async (url) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ prompts: [], truncated: false, summaries: [stored], summaries_truncated: false }));
  }) as typeof fetch;
  const host = win.document.createElement("div"); win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  try {
    await act(async () => { root.render(<QueryClientProvider client={client}><Picker userId="viewer" botId="synthetic" sessionId={null}
      tz="UTC" today="2026-11-08" range={range} accent="cyan" onChange={() => {}} onJump={(id) => jumps.push(id)} onClose={() => {}} /></QueryClientProvider>); });
    const date = [...host.querySelectorAll("button")].find((b) => b.getAttribute("aria-label")?.includes("Nov 8") && b.getAttribute("aria-label")?.includes("3 messages"));
    assert.ok(date);
    act(() => { date.focus(); });
    assert.equal(calls.length, 0);
    const open = () => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Open activity brief"))!;
    assert.ok(open());
    act(() => open().click()); await settle(); await settle();
    assert.equal(calls.length, 1);
    assert.match(calls[0], /timeline\/detail/);
    assert.equal(new URL(calls[0], "http://test").searchParams.get("session_id"), null);
    assert.match(host.querySelector('[aria-label="2026-11-08 activity brief"]')!.textContent!, /Source dates unknown/);
    assert.match(host.textContent!, /statuses are current, not historical/);
    assert.equal(host.querySelectorAll('a[href="/tasks/tasks/TASK-1"]').length, 1);
    const linked = host.querySelector('button[aria-label="Jump to linked turn for TASK-1"]')!;
    act(() => (linked as unknown as HTMLButtonElement).click());
    assert.deepEqual(jumps, ["exact"]);
    act(() => [...host.querySelectorAll("button")].find((b) => b.textContent === "Close brief")!.click());
    act(() => date.focus());
    act(() => open().click()); await settle();
    assert.equal(calls.length, 1);
  } finally { act(() => root.unmount()); host.remove(); client.clear(); globalThis.fetch = original; }
});

test("missing summaries and service failure remain distinct; closing aborts an unsettled brief", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const original = globalThis.fetch;
  const host = win.document.createElement("div"); win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  let signal: AbortSignal | null | undefined;
  const render = () => act(() => root.render(<QueryClientProvider client={client}><Brief userId="viewer" botId="synthetic" sessionId={null}
    tz="UTC" day={index.days[0]} index={index} onJump={() => {}} onClose={() => {}} /></QueryClientProvider>));
  try {
    globalThis.fetch = (async () => new Response(JSON.stringify({ prompts: [], truncated: false, summaries: [] }))) as typeof fetch;
    render(); await settle(); await settle();
    assert.match(host.textContent!, /Summary unavailable/);
    act(() => root.render(null));
    client.clear();
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: "Offline" }), { status: 502 })) as typeof fetch;
    render(); await settle(); await settle();
    assert.match(host.querySelector('[role="alert"]')!.textContent!, /Stored summaries unavailable/);
    act(() => root.render(null));
    client.clear();
    globalThis.fetch = ((_url, init) => {
      signal = init?.signal;
      return new Promise<Response>((_resolve, reject) => signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true }));
    }) as typeof fetch;
    render(); await settle();
    assert.equal(signal?.aborted, false);
    act(() => root.render(null));
    assert.equal(signal?.aborted, true);
    // Await abort settlement before clearing the cache: Query's finally block
    // schedules GC, which would otherwise outlive removal and hold Node open.
    await settle();
  } finally { act(() => root.unmount()); host.remove(); client.clear(); globalThis.fetch = original; }
});

test("paged calendar identifies unloaded days and requires an explicit Earlier action", async () => {
  const original = globalThis.fetch;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const range = { kind: "recent" as const, days: 7 as const };
  const paged: TimelineIndex = { ...index, coverage: {
    from_date: "2026-11-02", to_date: "2026-11-08", mode: "custom", segments_complete: false,
    overview: [], overview_has_older: false, older_month: null, has_more: true,
    older_before_date: "2026-11-08", loaded_from_utc: Date.parse("2026-11-08T00:00:00Z") / 1000,
    loaded_to_utc: Date.parse("2026-11-09T00:00:00Z") / 1000,
  } };
  client.setQueryData(timelineIndexQuery("viewer", "synthetic", null, "UTC", range).queryKey, paged);
  let earlier = 0, calls = 0;
  globalThis.fetch = (async () => { calls++; throw new Error("Unexpected fetch"); }) as typeof fetch;
  const host = win.document.createElement("div"); win.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><Picker userId="viewer" botId="synthetic" sessionId={null}
      tz="UTC" today="2026-11-08" range={range} accent="cyan" onChange={() => {}} onJump={() => {}} onClose={() => {}}
      onEarlier={() => { earlier++; }} /></QueryClientProvider>));
    const day = [...host.querySelectorAll("button")].find((b) => b.getAttribute("aria-label")?.includes("Nov 7"))!;
    assert.ok(day);
    act(() => day.focus());
    assert.match(host.textContent!, /Activity not loaded/);
    assert.match(host.textContent!, /counts describe this page, not the entire range/);
    assert.equal(calls, 0); assert.equal(earlier, 0);
    act(() => [...host.querySelectorAll("button")].find((b) => b.textContent === "Earlier conversations")!.click());
    assert.equal(earlier, 1); assert.equal(calls, 0);
  } finally { act(() => root.unmount()); host.remove(); client.clear(); globalThis.fetch = original; }
});

test("stored source outside the index page retains its independently resolved jump", () => {
  const host = win.document.createElement("div"); win.document.body.append(host);
  const root = createRoot(host as unknown as Element), jumps: string[] = [];
  try {
    act(() => root.render(<Excerpts summaries={[{ ...stored, source_first_message_id: "owned-outside-page", session_id: "not-indexed" }]}
      day={index.days[0]} sessions={[]} tz="UTC" onJump={(id) => jumps.push(id)} />));
    const source = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Source conversation:"));
    assert.ok(source);
    act(() => source.click());
    assert.deepEqual(jumps, ["owned-outside-page"]);
  } finally { act(() => root.unmount()); host.remove(); }
});
