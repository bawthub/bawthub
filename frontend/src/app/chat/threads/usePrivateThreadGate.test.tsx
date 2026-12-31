/** TASK-4096: which tab may show a private conversation, and which one ends it. */
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { createRoot } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { enterPrivateThread, lockPrivateThread, PAGE, RELOAD_WAIT_MS, tabIsInPrivateThread, tabsInPrivateThread } from "./privateTab";
import { checkThread, usePrivateThreadGate } from "./usePrivateThreadGate";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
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

const ID = "00000000-0000-4000-8000-000000004096", OTHER = "00000000-0000-4000-8000-000000000002";
let isPrivate = true, status = 200, delay = 0, openOnServer = false, lookStatus = 200;
let calls: string[] = [];
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  calls.push(`${init?.method ?? "GET"} ${String(url).split("?")[0]}`);
  if (String(url).includes("/presence")) {
    assert.equal(JSON.parse(String(init?.body)).state, "look");
    return Response.json({ ended: false, open: openOnServer }, { status: lookStatus });
  }
  if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
  return Response.json({ id: ID, bot_id: "scout", status: "archived", started_at: "2026-01-01T00:00:00Z",
    session_metadata: { private: isPrivate } }, { status });
}) as typeof fetch;
const READ = `GET /api/chat/sessions/${ID}`, LOOK = `POST /api/chat/sessions/${ID}/presence`;
const settle = (ms = 20) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
beforeEach(() => {
  calls = []; isPrivate = true; status = 200; delay = 0; openOnServer = false; lookStatus = 200;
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
    go: async (id: string | null) => { thread = id; await act(async () => unlisted()); await settle(); },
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

test("a new tab after the old one closed never opens it, and leaves ending it to the app", async () => {
  const pane = await open();
  assert.deepEqual(calls, [READ, LOOK]);
  assert.equal(pane.at(), `/chat/scout/${ID}`, "a reloading tab gets time to come back first");
  await settle(RELOAD_WAIT_MS + 50);
  assert.deepEqual(calls.slice(0, 3), [READ, LOOK, LOOK]);
  assert.ok(!calls.some((c) => c.startsWith("DELETE")));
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
  await pane.go(OTHER);
  assert.deepEqual([...new Set(pane.gates.slice(before))], ["open"]);
  assert.deepEqual(calls, [READ, `GET /api/chat/sessions/${OTHER}`]);
  await pane.close();
});

test("going Back to a conversation removed since the last visit says so once", async () => {
  isPrivate = false;
  useNotificationStore.getState().clear();
  const pane = await open();
  await pane.go(null);
  status = 404;
  // Away and Back again before the first look has answered.
  delay = 60;
  await pane.go(ID);
  await pane.go(null);
  await pane.go(ID);
  await settle(120);
  assert.equal(pane.at(), "/chat/scout");
  const notices = useNotificationStore.getState().notifications.map((n) => n.message);
  assert.equal(notices.length, 1);
  assert.match(notices[0] ?? "", /was removed/);
  assert.deepEqual([...new Set(pane.gates.slice(pane.gates.indexOf("open")))], ["open"]);
  await pane.close();
});

test("an outage leaves a pane that is already showing up", async () => {
  isPrivate = false;
  useNotificationStore.getState().clear();
  const pane = await open();
  status = 503;
  await pane.go(OTHER);
  assert.equal(pane.gates.at(-1), "open");
  assert.ok(!pane.gates.includes("failed"));
  assert.equal(pane.at(), `/chat/scout/${ID}`);
  assert.equal(useNotificationStore.getState().notifications.length, 0);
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

test("an address whose conversation was removed goes to the main chat and says so", async () => {
  for (status of [404, 410]) {
    calls = [];
    useNotificationStore.getState().clear();
    const pane = await open();
    assert.equal(pane.at(), "/chat/scout");
    assert.deepEqual(calls, [READ]);
    assert.match(useNotificationStore.getState().notifications[0]?.message ?? "", /was removed/);
    await pane.close();
  }
});

test("before the user is known, a conversation the server can't find isn't called removed", async () => {
  status = 404;
  assert.equal(await checkThread("scout", null, ID), "open");
});

test("a new tab joins one open in another browser, or one that comes back from a reload", async () => {
  openOnServer = true;
  const pane = await open();
  assert.equal(pane.gates.at(-1), "open");
  assert.deepEqual(calls, [READ, LOOK]);
  await pane.close();
  win.sessionStorage.clear();
  openOnServer = false;
  const early = await open();
  assert.equal(early.gates.at(-1), "checking");
  const back = lockPrivateThread(ID);
  await settle(RELOAD_WAIT_MS + 50);
  assert.equal(early.gates.at(-1), "open");
  await early.close();
  await back();
});

test("it stays closed when the app can't say who has it open", async () => {
  lookStatus = 503;
  assert.equal(await checkThread("scout", "sample-user", ID), "failed");
});

test("a tab letting go sees only the others", async () => {
  const mine = lockPrivateThread(ID), other = lockPrivateThread(ID);
  await settle();
  await mine();
  assert.deepEqual(Object.keys(await tabsInPrivateThread(ID)), [PAGE]); // both locks are this page's here
  await other();
  assert.deepEqual(await tabsInPrivateThread(ID), {});
});
