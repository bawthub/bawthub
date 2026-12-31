/** TASK-5072: what a page tells the app about the private conversation it is in. */
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { locks } from "node:worker_threads";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { emitAppResync } from "@/lib/appResync";
import { enterPrivateThread } from "./privateTab";
import { PRIVATE_END_GRACE_MS, usePrivateThreadEnd } from "./usePrivateThreadEnd";
import { threadScopeKey, useThreadStore, type ThreadMeta } from "./useThreadStore";

Object.defineProperty(globalThis.navigator, "locks", { configurable: true, value: locks });
const BOT = "sample-bot", USER = "sam", SCOPE = threadScopeKey(BOT, USER);
let calls: { url: string; state: string; page: string; seq: number; others?: Record<string, number>; keepalive?: boolean }[] = [];
let ended = true, status = 200;
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  calls.push({ url: String(url), keepalive: init?.keepalive, ...JSON.parse(String(init?.body)) });
  return Response.json({ ended }, { status });
}) as typeof fetch;
const states = () => calls.map((c) => c.state);
const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const closePage = () => { win.dispatchEvent(new win.Event("pagehide")); };
const listed = () => useThreadStore.getState().threadsByBot[SCOPE]?.length;
const Pane = ({ id }: { id: string }) => { usePrivateThreadEnd(BOT, USER, id); return null; };

async function enter(id: string) {
  enterPrivateThread(id);
  useThreadStore.setState({ threadsByBot: { [SCOPE]: [{ id, private: true } as ThreadMeta] } });
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Pane id={id} />));
  return () => act(async () => root.unmount());
}
beforeEach(() => { calls = []; ended = true; status = 200; });

test("leaving tells the app in a request that outlives the page", async () => {
  const leave = await enter("p1");
  await leave();
  assert.deepEqual(states(), ["open"]);
  await wait(PRIVATE_END_GRACE_MS + 50);
  assert.deepEqual(states(), ["open", "left"]);
  assert.equal(new Set(calls.map((c) => c.page)).size, 1);
  assert.ok(calls.every((c) => c.keepalive && c.url === `/api/chat/sessions/p1/presence?bot_id=${BOT}&user=${USER}`));
  assert.equal(listed(), 0);
  closePage();
  assert.equal(calls.length, 2, "nothing more to say once it left");
});

test("a page that goes while in it, or just after leaving it, says it is closing", async () => {
  const leave = await enter("p2");
  closePage();
  assert.deepEqual(states(), ["open", "closing"]);
  await leave();
  closePage();
  assert.deepEqual(states(), ["open", "closing", "closing"]);
  await wait(PRIVATE_END_GRACE_MS + 50);
});

test("it says it is in again once it reconnects", async () => {
  const leave = await enter("p3");
  closePage();
  emitAppResync({ reason: "wake", gapMs: 0 });
  assert.deepEqual(states(), ["open", "closing", "open"]);
  await leave();
  await wait(PRIVATE_END_GRACE_MS + 50);
});

test("another page still in it keeps it in the list", async () => {
  ended = false;
  const leave = await enter("p4");
  await leave();
  await wait(PRIVATE_END_GRACE_MS + 50);
  assert.deepEqual(states(), ["open", "left"]);
  assert.equal(listed(), 1);
});

test("an open the app didn't get is said again until it did", async () => {
  status = 503;
  const leave = await enter("p5");
  assert.deepEqual(states(), ["open"]);
  status = 200;
  await wait(1100);
  assert.deepEqual(states(), ["open", "open"]);
  await wait(2100);
  assert.equal(calls.length, 2, "heard once is enough");
  await leave();
  await wait(PRIVATE_END_GRACE_MS + 50);
});

test("it stops saying it is in once it left", async () => {
  status = 503;
  const leave = await enter("p6");
  await leave();
  await wait(PRIVATE_END_GRACE_MS + 50);
  const left = calls.findIndex((c) => c.state === "left");
  assert.ok(left > 0);
  await wait(3000);
  assert.equal(calls.length, left + 1);
  assert.deepEqual(calls.map((c) => c.seq), calls.map((c) => c.seq).toSorted((a, b) => a - b));
});

test("leaving names the other tabs that still have it open", async () => {
  ended = false;
  let close = () => {};
  const other = locks.request("bawthub:private-threads:p7:other-page:4", { mode: "shared" },
    () => new Promise<void>((r) => { close = r; }));
  const leave = await enter("p7");
  await leave();
  await wait(PRIVATE_END_GRACE_MS + 50);
  assert.equal(calls.at(-1)?.state, "left");
  assert.deepEqual(calls.at(-1)?.others, { "other-page": 4 });
  close();
  await other;
});

test("closing stops it saying it is in until it is back", async () => {
  status = 503;
  const leave = await enter("p8");
  closePage();
  await wait(1100);
  assert.deepEqual(states(), ["open", "closing"]);
  status = 200;
  emitAppResync({ reason: "wake", gapMs: 0 });
  assert.deepEqual(states(), ["open", "closing", "open"]);
  await leave();
  await wait(PRIVATE_END_GRACE_MS + 50);
});
