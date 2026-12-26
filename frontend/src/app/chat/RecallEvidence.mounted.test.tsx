/**
 * TASK-1574: the recall drill-down mounted for real (happy-dom, createRoot,
 * StrictMode), so its effects run. RecallEvidence.test.tsx renders through
 * SSR, which never runs effects; these cover what only a mounted view does:
 * the count-change reset effect, Show more, Retry, reconnect, sibling
 * isolation and aborting a read when the handle changes.
 */

import { win } from "./RecallEvidence.mounted.dom";
import assert from "node:assert/strict";
import test, { after } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { createRoot } from "react-dom/client";
import { CoverageChips, EvidenceList } from "./RecallEvidence";
import { RecallResultView } from "./RecallToolBody";
import { ChatPaneBotContext } from "./chatPaneBot";
import { useAppStore } from "@/lib/useAppStore";
import { parseRecallResult } from "./recallResult";
import type { ToolActivityCall } from "./activity/agentActivity";

const HANDLE = "handle-0123456789abcdef";
const OTHER_HANDLE = "handle-fedcba9876543210";
const COVERAGE = [{ source: "messages", status: "ok", records: 3 }] as const;

useAppStore.setState({ selectedUser: "u" });
after(() => win.happyDOM.abort());

function page(offset: number, ids: string[], counts: { total?: number; withheld?: number } = {}) {
  return {
    source: "messages", recorded: 4, withheld_now: counts.withheld ?? 1, total: counts.total ?? 3, offset, limit: 2, omitted: 0,
    entries: ids.map((id) => ({ source: "messages", id, source_bot: "bot-a", session_id: "s1", available: true, snippet: `text ${id}` })),
  };
}

type Request = { url: URL; signal?: AbortSignal | null };
type Reply = Response | ((request: Request) => Response | Promise<Response>);

/**
 * Answer recall evidence reads from a queue. StrictMode mounts, unmounts and
 * remounts, so a view may start a read and abort it at once; an aborted read
 * never takes a reply from the queue, and only live reads are kept in
 * `requests`. Other reads (bot profiles for the chips) get a 404.
 *
 * React Query turns a thrown fetch into an ordinary query error, so a read
 * with no reply left would pass silently; `restore` fails the test instead.
 */
function mockFetch(replies: Reply[]) {
  const original = globalThis.fetch;
  const requests: Request[] = [];
  const unanswered: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = { url: new URL(String(input), "http://x"), signal: init?.signal };
    if (!request.url.pathname.endsWith("/v1/recall/evidence")) return new Response("{}", { status: 404 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (request.signal?.aborted) throw new DOMException("aborted", "AbortError");
    requests.push(request);
    const next = replies.shift();
    if (!next) {
      unanswered.push(request.url.search);
      throw new Error(`unexpected fetch ${request.url.search}`);
    }
    return typeof next === "function" ? next(request) : next;
  }) as typeof fetch;
  return {
    requests,
    restore: () => {
      globalThis.fetch = original;
      assert.deepEqual(unanswered, [], "every live read got a deliberate reply");
    },
  };
}

const network = (): Reply => () => { throw new TypeError("fetch failed"); };

async function flush(rounds = 8) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }
}

async function mount(node: React.ReactNode) {
  // Defaults only reach the chips' bot-profile reads (evidence reads set their
  // own); without gcTime 0 their 5-minute timers keep the test process alive.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const view = (child: React.ReactNode) => (
    <React.StrictMode>
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ChatPaneBotContext.Provider value="bot-x">{child}</ChatPaneBotContext.Provider>
        </MemoryRouter>
      </QueryClientProvider>
    </React.StrictMode>
  );
  await act(async () => root.render(view(node)));
  await flush();
  return {
    host,
    client,
    rerender: async (next: React.ReactNode) => { await act(async () => root.render(view(next))); await flush(); },
    unmount: async () => { await act(async () => root.unmount()); host.remove(); client.clear(); },
  };
}

function button(scope: ParentNode, text: RegExp): HTMLButtonElement {
  const found = [...scope.querySelectorAll<HTMLButtonElement>("button")].find((b) => text.test(b.textContent ?? ""));
  assert.ok(found, `no button matching ${text}`);
  return found;
}

async function click(target: HTMLElement) {
  await act(async () => target.click());
  await flush();
}

function rows(scope: ParentNode): string[] {
  return [...scope.querySelectorAll("[data-evidence-entry]")].map((row) => row.getAttribute("data-evidence-entry")!.replace("messages:", ""));
}

const panel = (scope: ParentNode) => scope.querySelector<HTMLElement>('[role="region"]');

async function openList(scope: ParentNode) {
  await click(button(scope, /^Message · ok/));
  const opened = panel(scope);
  assert.ok(opened, "the chip opens its record list");
  return opened;
}

async function setOnline(online: boolean) {
  await act(async () => onlineManager.setOnline(online));
  await flush();
}

test("Show more: a 502 keeps the rows read so far; a 403 drops them", async () => {
  for (const [status, kept] of [[502, true], [403, false]] as const) {
    const net = mockFetch([Response.json(page(0, ["m1", "m2"])), new Response("{}", { status })]);
    const view = await mount(<CoverageChips coverage={[...COVERAGE]} handle={HANDLE} />);
    try {
      const list = await openList(view.host);
      assert.deepEqual(rows(list), ["m1", "m2"]);
      await click(button(list, /Show more \(1 left\)/));
      assert.equal(net.requests.at(-1)?.url.searchParams.get("offset"), "2");
      if (kept) {
        assert.deepEqual(rows(list), ["m1", "m2"], "a transient failure keeps what was read");
        assert.match(list.textContent ?? "", /Couldn't load more\./);
      } else {
        assert.deepEqual(rows(list), [], "a refusal drops every row shown so far");
        assert.match(list.textContent ?? "", /Couldn't load the record list\./);
      }
    } finally {
      await view.unmount();
      net.restore();
    }
  }
});

test("pages read under different counts: the mounted effect starts over from the first page", async () => {
  const net = mockFetch([
    Response.json(page(0, ["m1", "m2"])),
    // bot-a went private between reads: the next page counts it withheld.
    Response.json(page(2, [], { total: 1, withheld: 3 })),
    Response.json(page(0, ["m3"], { total: 1, withheld: 3 })),
  ]);
  const view = await mount(<CoverageChips coverage={[...COVERAGE]} handle={HANDLE} />);
  try {
    const list = await openList(view.host);
    await click(button(list, /Show more/));
    // No manual reset: only EvidenceList's own effect can make this read.
    assert.equal(net.requests.length, 3, "the reset re-read the first page");
    assert.equal(net.requests[2].url.searchParams.get("offset"), "0");
    assert.deepEqual(rows(list), ["m3"]);
    assert.match(list.textContent ?? "", /1 record read · 3 withheld/);
  } finally {
    await view.unmount();
    net.restore();
  }
});

test("a failed first read offers Retry, and Retry shows the rows", async () => {
  const net = mockFetch([new Response("{}", { status: 500 }), Response.json(page(0, ["m1"], { total: 1 }))]);
  const view = await mount(<CoverageChips coverage={[...COVERAGE]} handle={HANDLE} />);
  try {
    const list = await openList(view.host);
    assert.deepEqual(rows(list), []);
    await click(button(list, /^Retry$/));
    assert.deepEqual(rows(list), ["m1"]);
    assert.equal(net.requests.length, 2);
  } finally {
    await view.unmount();
    net.restore();
  }
});

test("with a constant clock, a failed read recovers when the network comes back", async () => {
  const realNow = Date.now;
  Date.now = () => 1_700_000_000_000;
  const net = mockFetch([network(), Response.json(page(0, ["m1"], { total: 1 }))]);
  const view = await mount(<CoverageChips coverage={[...COVERAGE]} handle={HANDLE} />);
  try {
    const list = await openList(view.host);
    assert.match(list.textContent ?? "", /Couldn't load the record list\./);
    await setOnline(false);
    await setOnline(true);
    assert.deepEqual(rows(list), ["m1"], "reconnect re-read and showed the rows");
  } finally {
    await setOnline(true);
    await view.unmount();
    Date.now = realNow;
    net.restore();
  }
});

test("offline, a newly opened sibling list never shows another view's rows and waits for its own read", async () => {
  const net = mockFetch([Response.json(page(0, ["m1", "m2"])), Response.json(page(0, ["m9"], { total: 1 }))]);
  const view = await mount(<>
    <div data-card="a"><CoverageChips coverage={[...COVERAGE]} handle={HANDLE} /></div>
    <div data-card="b"><CoverageChips coverage={[...COVERAGE]} handle={HANDLE} /></div>
  </>);
  const card = (name: string) => view.host.querySelector(`[data-card="${name}"]`)!;
  try {
    const a = await openList(card("a"));
    assert.deepEqual(rows(a), ["m1", "m2"]);
    await setOnline(false);
    const b = await openList(card("b"));
    assert.deepEqual(rows(b), [], "same handle, bot and user, but not this view's read");
    assert.match(b.textContent ?? "", /Loading records…/);
    assert.equal(net.requests.length, 1);
    // Close a so only b's paused read runs on reconnect (an open a re-reads too).
    await click(button(card("a"), /^Message · ok/));
    await setOnline(true);
    assert.deepEqual(rows(b), ["m9"], "the sibling shows its own read once online");
    assert.equal(net.requests.length, 2);
  } finally {
    await setOnline(true);
    await view.unmount();
    net.restore();
  }
});

test("speakers: each card shows only what it read; an offline sibling waits; a refused re-read removes a shown speaker", async () => {
  const packet = parseRecallResult({ status: "ok", handle: HANDLE, findings: [
    { source: "messages", id: "m1", quote: "We picked option B.", provenance: { source_bot: "bot-a", session_id: "s1" } },
  ] });
  assert.ok(packet);
  const call = { key: "k", name: "mcp__bawthub__context_recall", turnId: "t", messageId: "m", index: 1, iteration: 1,
    createdAt: "2026-10-26T22:00:00Z", status: "completed", arguments: {}, result: null } as ToolActivityCall;
  const card = <RecallResultView call={call} request={null} packet={packet} expanded={false} />;
  const summary = { sources: {}, omitted: 0, cited: [{ source: "messages", id: "m1", speaker: "user", source_bot: "bot-a" }] };
  // a's first read; then, on reconnect, a's re-read and b's own read, both refused.
  const net = mockFetch([Response.json(summary), new Response("{}", { status: 403 }), new Response("{}", { status: 403 })]);
  const speaker = (scope: ParentNode) => scope.querySelector("figcaption")?.textContent ?? "";
  const view = await mount(<div data-card="a">{card}</div>);
  try {
    const a = view.host.querySelector('[data-card="a"]')!;
    assert.match(speaker(a), /User/, "card a read its speaker");
    await setOnline(false);
    await view.rerender(<><div data-card="a">{card}</div><div data-card="b">{card}</div></>);
    const b = view.host.querySelector('[data-card="b"]')!;
    assert.match(b.textContent ?? "", /We picked option B\./);
    assert.doesNotMatch(speaker(b), /User/, "offline: no speaker card b did not read");
    assert.equal(net.requests.length, 1);
    await setOnline(true);
    assert.equal(net.requests.length, 3, "card b read for itself and card a re-read on reconnect");
    assert.doesNotMatch(speaker(b), /User/, "card b's summary read was refused");
    assert.match(a.textContent ?? "", /We picked option B\./);
    assert.doesNotMatch(speaker(a), /User/, "a refused re-read removes the speaker card a showed before");
  } finally {
    await setOnline(true);
    await view.unmount();
    net.restore();
  }
});

test("a handle change aborts the old read and ignores its late reply", async () => {
  let release!: (response: Response) => void;
  let oldRead!: Request;
  const net = mockFetch([
    (request) => { oldRead = request; return new Promise<Response>((resolve) => { release = resolve; }); },
    Response.json(page(0, ["new1"], { total: 1 })),
  ]);
  const view = await mount(<EvidenceList handle={HANDLE} source="messages" />);
  try {
    assert.equal(oldRead.url.searchParams.get("handle"), HANDLE);
    await view.rerender(<EvidenceList handle={OTHER_HANDLE} source="messages" />);
    assert.equal(oldRead.signal?.aborted, true, "the old handle's read was aborted");
    assert.equal(net.requests.at(-1)?.url.searchParams.get("handle"), OTHER_HANDLE);
    await act(async () => release(Response.json(page(0, ["late"], { total: 1 }))));
    await flush();
    assert.deepEqual(rows(view.host), ["new1"], "the late reply to the old handle never shows");
  } finally {
    await view.unmount();
    net.restore();
  }
});
