import assert from "node:assert/strict";
import test, { afterEach, mock } from "node:test";
import React, { act, createRef } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import { MemoryRouter } from "react-router-dom";
import type { CompanionMemoryStatus, CompanionMoment } from "@/lib/api-types";
import type { CompanionMemoryData } from "../_lib/companionMemory";
import type { MemoryListHandle } from "./MemoryList";

const window = new Window({ url: "http://localhost/bots/memory" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  CSS: { configurable: true, value: { escape: (s: string) => s } },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const NOW = new Date(2026, 11, 26, 9).getTime();
const memory = (id: string, what: string, more: Partial<CompanionMoment> = {}) => ({
  id, what, kind: "life", status: "active", told_at: "2026-12-20T12:00:00Z", follow_up_after: null, user_edited: false,
  source_count: 1, old_versions: [], retired_at: null, retired_by: null, retired_why: null, ...more,
}) as unknown as CompanionMoment;

let rows: CompanionMoment[] = [];
let sent: unknown[][] = [];
let refuse: string | null = null;
const answer = (id: string, ...call: unknown[]) => (change: Partial<CompanionMoment>) => {
  sent.push([id, ...call]);
  if (refuse) return Promise.reject(new Error(refuse));
  return Promise.resolve({ ...rows.find((m) => m.id === id)!, ...change });
};
mock.module("@/app/tools/api", { namedExports: { toolsApi: {
  updateCompanionMoment: (_bot: string, id: string, patch: Partial<CompanionMoment>) => answer(id, "patch", patch)(patch),
  forgetCompanionMoment: (_bot: string, id: string) => answer(id, "forget")({ status: "retired", retired_by: "user" }),
  restoreCompanionMoment: (_bot: string, id: string, muted = false) => answer(id, "restore", muted)({ status: muted ? "muted" : "active" }),
  revertCompanionMoment: (_bot: string, id: string) => answer(id, "revert")({ what: "Before", old_versions: [] }),
  deleteCompanionMomentForever: async (_bot: string, id: string) => { sent.push([id, "delete"]); },
  getCompanionSources: async () => ({ messages: [
    { id: "m1", session_id: "s1", role: "user", content: "we got a puppy", timestamp: "2026-12-20T12:00:00Z" },
  ] }),
} } });

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });
let cleanup = async () => {};
afterEach(async () => { await cleanup(); sent = []; refuse = null; });

async function mount(start: CompanionMoment[], status: Partial<CompanionMemoryStatus> = {}) {
  rows = start;
  const [{ createRoot }, { default: MemoryList }, { mergeMemories }] = await Promise.all([
    import("react-dom/client"), import("./MemoryList"), import("../_lib/companionMemory"),
  ]);
  const host = window.document.createElement("div");
  window.document.body.append(host);
  const root = createRoot(host as unknown as Element);
  const client = new QueryClient();
  const handle = createRef<MemoryListHandle>();
  const render = () => root.render(
    <QueryClientProvider client={client}><MemoryRouter>
      <MemoryList ref={handle} botId="helper" botName="Helper" canSave now={NOW}
        data={{ memories: rows, status: { on: true, can_update: true, in_mind: [], updates: [], ...status }, ts: 0, seen: {}, rev: 1 } as unknown as CompanionMemoryData}
        show={({ memories = [], deleted }) => { rows = mergeMemories(rows, memories, deleted); render(); }} />
    </MemoryRouter></QueryClientProvider>);
  cleanup = async () => { await act(async () => root.unmount()); client.clear(); host.remove(); };
  await act(async () => render());
  const row = (id: string) => host.querySelector(`[data-memory="${id}"]`);
  const press = async (label: string, within: { querySelectorAll: typeof host.querySelectorAll } = host) => {
    const button = [...within.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
    assert.ok(button, `no "${label}" button`);
    await act(async () => (button as unknown as HTMLButtonElement).click());
    await settle();
  };
  const box = () => host.querySelector("textarea") as unknown as HTMLTextAreaElement | null;
  const type = (text: string) => act(async () => {
    const el = box()!;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, text);
    el.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
  });
  return { host, row, press, box, type, handle, render: () => act(async () => render()) };
}

test("muting one memory keeps the unsaved wording on another, and Undo puts it back", async () => {
  const { host, row, press, box, type } = await mount([memory("a", "Got a puppy"), memory("b", "New job")]);
  await press("Edit", row("a")!);
  await type("Got a puppy named Rex");
  await press("Mute", row("b")!);
  assert.deepEqual(sent, [["b", "patch", { status: "muted" }]]);
  assert.equal(box()?.value, "Got a puppy named Rex");
  assert.match(host.textContent, /Muted\. Helper still knows it but won’t bring it up\./);
  assert.match(host.querySelector('[role="radiogroup"]')!.textContent, /Remembered1Muted1Forgotten0/);
  await press("Undo");
  assert.deepEqual(sent[1], ["b", "patch", { status: "active" }]);
  assert.ok(row("b"));
  await press("Save");
  assert.deepEqual(sent[2], ["a", "patch", { what: "Got a puppy named Rex" }]);
  assert.ok(box() === null);
});

test("saving untouched wording closes the box and sends nothing", async () => {
  const { press, box } = await mount([memory("a", "Got a puppy")]);
  await press("Edit");
  await press("Save");
  assert.deepEqual(sent, []);
  assert.ok(box() === null);
});

test("undoing Forget returns a muted memory to muted", async () => {
  const { press } = await mount([memory("a", "Got a puppy", { status: "muted" })]);
  await press("Muted1");
  await press("Forget");
  await press("Undo");
  assert.deepEqual(sent, [["a", "forget"], ["a", "restore", true]]);
});

test("a forgotten memory is in the Forgotten list at once, while Undo waits on the tab it left", async () => {
  const { host, row, press } = await mount([memory("a", "Got a puppy")]);
  await press("Forget");
  assert.ok(row("a") === null);
  await press("Forgotten1");
  assert.match(row("a")!.textContent, /Got a puppy.*Restore/);
  await press("Remembered0");
  assert.match(host.textContent, /Forgotten\. It’s in the Forgotten list/);
  await press("Undo");
  assert.deepEqual(sent, [["a", "forget"], ["a", "restore", false]]);
});

test("wording being typed stays put when an update forgets the memory, and saving brings it back", async () => {
  const { host, row, press, box, type, render } = await mount([memory("a", "Got a puppy")], { in_mind: ["a"] });
  await press("Edit");
  await type("Got a puppy named Rex");
  rows = [{ ...rows[0], status: "retired", retired_by: "bot" }];
  await render();
  assert.equal(box()?.value, "Got a puppy named Rex");
  assert.match(host.textContent, /forgotten while you were editing\. Saving brings it back/);
  await press("Forgotten1");
  assert.ok(box() === null);
  assert.match(row("a")!.textContent, /Restore/);
  await press("Remembered0");
  await press("Save");
  assert.deepEqual(sent, [["a", "restore", false], ["a", "patch", { what: "Got a puppy named Rex" }]]);
  assert.ok(box() === null);
});

test("a refused change says why on its row and leaves the memory alone", async () => {
  const { row, press } = await mount([memory("a", "Got a puppy"), memory("b", "New job")]);
  refuse = "The bot is off.";
  await press("Forget", row("b")!);
  assert.equal(row("b")!.querySelector('[role="alert"]')?.textContent, "The bot is off.");
  assert.ok(row("a")!.querySelector('[role="alert"]') === null);
  assert.equal(rows.find((m) => m.id === "b")!.status, "active");
});

test("delete for good asks first", async () => {
  const { host, press } = await mount([memory("a", "Old plan", { status: "retired", retired_by: "bot", retired_why: "The trip is over." })]);
  await press("Forgotten1");
  assert.match(host.textContent, /Helper let this go: the trip is over\./);
  await press("Delete for good");
  assert.deepEqual(sent, []);
  await press("Keep");
  await press("Delete for good");
  await press("Delete for good");
  assert.deepEqual(sent, [["a", "delete"]]);
  assert.match(host.textContent, /Nothing forgotten\./);
});

test("the messages behind a memory open with a link to the exact one", async () => {
  const { host, press } = await mount([memory("a", "Got a puppy"), memory("b", "Older", { source_count: 0 })]);
  await press("1 message");
  assert.match(host.textContent, /You.*we got a puppy/);
  assert.equal([...host.querySelectorAll("a")].find((a) => /Open in chat/.test(a.textContent))?.getAttribute("href"), "/chat/helper/s1?message=m1");
  assert.match(host.textContent, /Saved before messages were linked/);
});

test("opening a changed memory from the status box clears the search and shows its old wording", async () => {
  const changed = memory("a", "After", { old_versions: [{ what: "Before", until: "2026-12-26T08:04:00Z", told_at: "2026-12-19T12:00:00Z", by: "bot" }] as never });
  const { host, row, press, handle } = await mount([changed, memory("b", "Other")], {
    updates: [{ id: "u", run_id: "r", at: "2026-12-26T08:04:00Z", status: "done", messages_read: 3, added: [], revised: ["a"], retired: [], discarded: false }] as never,
  });
  await press("Muted0");
  assert.ok(row("a") === null);
  await act(async () => handle.current!.open("a"));
  assert.match(row("a")!.textContent, /Until .*Before/);
  await press("Use this wording");
  assert.deepEqual(sent, [["a", "revert"]]);
  assert.match(host.textContent, /Before/);
});

test("memories always in mind are listed apart from the ones looked up", async () => {
  const { host } = await mount([memory("a", "Got a puppy"), memory("b", "New job")], { in_mind: ["b"] });
  const at = ["Always in mind", "New job", "Looked up when needed", "Got a puppy"].map((t) => host.textContent.indexOf(t));
  assert.ok(at.every((n, i) => n >= 0 && (i === 0 || n > at[i - 1])), String(at));
});

test("an empty list promises a nightly update only from a bot that gets one", async () => {
  const works = await mount([]);
  assert.match(works.host.textContent, /No memories yet\. They show up here after the first nightly update\. To save/);
  for (const status of [{ can_update: false }, { on: false }]) {
    await cleanup();
    const { host } = await mount([], status);
    assert.match(host.textContent, /No memories yet\.$/, JSON.stringify(status));
  }
});
