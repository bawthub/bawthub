/** TASK-4096: which tab may show a private conversation, and which one ends it. */
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { createRoot } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { endUnlessOpen, enterPrivateThread, lockPrivateThread, RELOAD_WAIT_MS, tabIsInPrivateThread } from "./privateTab";
import { holdPrivateThread } from "./usePrivateThreadEnd";
import { usePrivateThreadGate } from "./usePrivateThreadGate";
import { useThreadStore } from "./useThreadStore";

const locks = globalThis.navigator.locks;
const win = new Window({ url: "http://localhost/chat" });
Object.defineProperty(win.navigator, "locks", { configurable: true, value: locks });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  navigator: { configurable: true, value: win.navigator },
  CustomEvent: { configurable: true, value: win.CustomEvent },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
after(() => win.happyDOM.abort());

const ID = "00000000-0000-4000-8000-000000004096";
let isPrivate = true, status = 200;
let calls: string[] = [];
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  calls.push(`${init?.method ?? "GET"} ${String(url).split("?")[0]}`);
  return Response.json({ id: ID, bot_id: "scout", status: "archived", started_at: "2026-01-01T00:00:00Z",
    session_metadata: { private: isPrivate } }, { status });
}) as typeof fetch;
const READ = `GET /api/chat/sessions/${ID}`, END = `DELETE /api/chat/sessions/${ID}`;
const settle = (ms = 20) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
beforeEach(() => {
  calls = []; isPrivate = true; status = 200;
  win.sessionStorage.clear();
  useThreadStore.setState({ threadsByBot: {}, loadedBots: {} });
});

/** Opens the address; returns every gate state it rendered and where it ended up. */
async function open(initial: string | null = ID) {
  const gates: string[] = [];
  let at = "", retry = () => {}, thread = initial, unlisted = () => {};
  function Pane() {
    const [, redraw] = React.useState(0);
    unlisted = () => redraw((n) => n + 1);
    at = useLocation().pathname;
    const result = usePrivateThreadGate("scout", "sample-user", at === "/chat/scout" ? null : thread);
    retry = result.retry;
    gates.push(result.gate);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<MemoryRouter initialEntries={[`/chat/scout/${ID}`]}><Pane /></MemoryRouter>));
  await settle();
  return {
    gates, at: () => at, retry: async () => { await act(async () => retry()); await settle(); },
    go: async (id: string) => { thread = id; await act(async () => unlisted()); await settle(); },
    close: () => act(async () => root.unmount()),
  };
}

test("a reload of the same tab shows it at once", async () => {
  enterPrivateThread(ID);
  const pane = await open();
  assert.deepEqual([...new Set(pane.gates)], ["open"]);
  assert.deepEqual(calls, []);
  await pane.close();
});

test("a new tab after the old one closed ends it without ever opening it", async () => {
  const pane = await open();
  assert.deepEqual(calls, [READ], "a reloading tab gets time to come back first");
  await settle(RELOAD_WAIT_MS + 50);
  assert.deepEqual(calls.slice(0, 2), [READ, END]);
  assert.equal(pane.at(), "/chat/scout");
  assert.equal(pane.gates[0], "checking");
  assert.ok(!pane.gates.slice(0, pane.gates.lastIndexOf("checking")).includes("open"));
  assert.equal(tabIsInPrivateThread(ID), false);
  await pane.close();
});

test("a new tab joins one another tab still has open", async () => {
  const letGo = lockPrivateThread(ID);
  const pane = await open();
  assert.equal(pane.gates.at(-1), "open");
  assert.deepEqual(calls, [READ]);
  assert.equal(tabIsInPrivateThread(ID), true);
  await pane.close();
  await letGo();
});

test("an ordinary thread opens after one look, or none when the list has it", async () => {
  isPrivate = false;
  const pane = await open();
  assert.equal(pane.gates.at(-1), "open");
  assert.deepEqual(calls, [READ]);
  // Moving on to a thread the list doesn't have yet never takes the pane down.
  const before = pane.gates.length;
  await pane.go("00000000-0000-4000-8000-000000000002");
  assert.deepEqual([...new Set(pane.gates.slice(before))], ["open"]);
  assert.deepEqual(calls, [READ]);
  await pane.close();
});

test("when the server can't say, it stays closed until it can", async () => {
  status = 503;
  const pane = await open();
  assert.equal(pane.gates.at(-1), "failed");
  assert.ok(!pane.gates.includes("open"));
  status = 200;
  isPrivate = false;
  await pane.retry();
  assert.equal(pane.gates.at(-1), "open");
  await pane.close();
});

test("leaving in one tab ends it only when no other tab has it open", async () => {
  let ended = 0;
  const end = () => { void endUnlessOpen(ID, async () => { ended += 1; return true; }, 5); };
  const other = lockPrivateThread(ID);
  enterPrivateThread(ID);
  holdPrivateThread(ID, end, 5)();
  await settle();
  assert.equal(ended, 0);
  assert.equal(tabIsInPrivateThread(ID), false);
  await other();
  holdPrivateThread(ID, end, 5)();
  await settle();
  assert.equal(ended, 1);
});

test("a tab that opens it while another is ending it doesn't join", async () => {
  let finish = () => {};
  const ending = endUnlessOpen(ID, () => new Promise((resolve) => { finish = () => resolve(true); }), 5);
  await settle();
  assert.equal(await endUnlessOpen(ID, async () => assert.fail("ended twice"), 5), true);
  finish();
  assert.equal(await ending, true);
});

test("a new tab opened while another reloads joins it", async () => {
  await lockPrivateThread(ID)(); // the reload drops the lock
  const opened = endUnlessOpen(ID, async () => assert.fail("ended mid-reload"), 40);
  await settle(10);
  const back = lockPrivateThread(ID);
  assert.equal(await opened, "elsewhere");
  await back();
});

test("leaving while another tab is already reloading leaves it the conversation", async () => {
  let ended = 0;
  await lockPrivateThread(ID)(); // the other tab's lock is gone before this one leaves
  holdPrivateThread(ID, () => { void endUnlessOpen(ID, async () => { ended += 1; return true; }, 60); }, 5)();
  await settle(30);
  const back = lockPrivateThread(ID);
  await settle(80);
  assert.equal(ended, 0);
  await back();
});
