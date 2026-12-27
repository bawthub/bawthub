// The app's event stream dropping and coming back: it redials by itself, tells the server where it
// left off, and asks the app to reload only when the server can't prove nothing was missed.
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { afterEach, before, beforeEach, mock } from "node:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";

class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static all: FakeEventSource[] = [];
  readyState: number = FakeEventSource.CONNECTING;
  onerror: ((event: unknown) => void) | null = null;
  private listeners = new Map<string, (event: { data: string }) => void>();
  constructor(readonly url: string) { FakeEventSource.all.push(this); }
  addEventListener(type: string, listener: (event: { data: string }) => void) { this.listeners.set(type, listener); }
  close() { this.readyState = FakeEventSource.CLOSED; }
  receive(type: string, data: object) {
    if (type === "hello") this.readyState = FakeEventSource.OPEN;
    this.listeners.get(type)?.({ data: JSON.stringify(data) });
  }
  fail() { this.onerror?.({ type: "error" }); }
}

let useUnifiedEventStream: typeof import("./useUnifiedEventStream").useUnifiedEventStream;
let useChatStore: typeof import("./useChatStore").useChatStore;
before(async () => {
  Object.assign(globalThis, { EventSource: FakeEventSource, location: new URL("https://example.test/"), CustomEvent: win.CustomEvent, Event: win.Event });
  ({ useUnifiedEventStream } = await import("./useUnifiedEventStream"));
  ({ useChatStore } = await import("./useChatStore"));
});

function Stream({ user }: { user: string }) {
  useUnifiedEventStream({ botIds: ["sample"], userId: user, enabled: true });
  return null;
}

let root: Root;
let resyncs: string[] = [];
const onResync = (event: unknown) => { resyncs.push((event as CustomEvent<{ reason: string }>).detail.reason); };
const wait = (ms: number) => act(async () => mock.timers.tick(ms));
const status = () => useChatStore.getState().sseStatus;
const stream = () => {
  const source = FakeEventSource.all.at(-1);
  assert.ok(source);
  return source;
};
const resume = (source: FakeEventSource) =>
  JSON.parse(new URL(source.url, "https://example.test").searchParams.get("resume") ?? "null") as unknown;
const reply = (delta: string, offset: number, id: string) => ({
  _type: "text_delta", bot_id: "sample", turn_id: "turn-1", trigger_message_id: "ask-1",
  delta, text_offset: offset, ts: 1, cursor: ["events", id],
});
const heard = () => useChatStore.getState().getBotState("sample").partialResponseByUserMsgId["ask-1"];

let runs = 0;
beforeEach(async () => {
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 });
  FakeEventSource.all = [];
  resyncs = [];
  win.addEventListener("app:resync", onResync);
  root = createRoot(document.createElement("div"));
  // The connection outlives a remount on purpose; another user gets a new one.
  const user = `user-${runs++}`;
  await act(async () => root.render(<Stream user={user} />));
  stream().receive("hello", { positions: { events: "5-0" }, boot_id: "boot-1" });
  resyncs = [];
});
afterEach(async () => {
  await act(async () => root.unmount());
  win.removeEventListener("app:resync", onResync);
  mock.timers.reset();
});

test("a drop redials after a second, resumes at the last event, and a reply carries on without a reload", async () => {
  const first = stream();
  await act(async () => first.receive("event", reply("Hello ", 0, "7-0")));
  assert.equal(heard(), "Hello ");
  assert.equal(status(), "connected");

  await act(async () => first.fail());
  assert.equal(first.readyState, FakeEventSource.CLOSED);
  assert.equal(status(), "reconnecting");
  await wait(999);
  assert.equal(FakeEventSource.all.length, 1);
  await wait(1);
  assert.equal(FakeEventSource.all.length, 2);
  const second = stream();
  assert.deepEqual(resume(second), { events: "7-0" });

  await act(async () => {
    second.receive("hello", { boot_id: "boot-1", replay_verdict: true });
    second.receive("event", reply("Hello ", 0, "7-0")); // replayed
    second.receive("event", reply("again", 6, "8-0"));
    second.receive("since_replay", { covered: true });
  });
  assert.equal(status(), "connected");
  assert.equal(heard(), "Hello again");
  assert.deepEqual(resyncs, []);
});

test("a gap the server can't cover reloads once", async () => {
  await act(async () => stream().fail());
  await wait(1_000);
  await act(async () => {
    stream().receive("hello", { boot_id: "boot-1", replay_verdict: true });
    stream().receive("since_replay", { covered: false });
  });
  assert.deepEqual(resyncs, ["reconnect"]);
});

test("while the server stays down each try waits longer, and one success resets the wait", async () => {
  await act(async () => stream().fail());
  for (const [tries, delay] of [[2, 1_000], [3, 2_000], [4, 4_000]] as const) {
    await wait(delay - 1);
    assert.equal(FakeEventSource.all.length, tries - 1);
    await wait(1);
    assert.equal(FakeEventSource.all.length, tries);
    await act(async () => stream().fail());
  }
  await wait(8_000);
  await act(async () => stream().receive("hello", { boot_id: "boot-1" }));
  assert.equal(status(), "connected");
  await act(async () => stream().fail());
  await wait(1_000);
  assert.equal(FakeEventSource.all.length, 6);
});

test("a stream that goes quiet while looking open is redialled", async () => {
  const quiet = stream();
  await wait(5 * 60_000); // no heartbeat
  assert.equal(quiet.readyState, FakeEventSource.CLOSED);
  await wait(1_000);
  assert.equal(FakeEventSource.all.length, 2);
});

test("a stream that stayed up clears the outage notice on an idle page", async () => {
  const { enterServerOutage, isServerOutage } = await import("../notifications/serverOutage");
  const live = stream();
  for (const fromApp of [false, true]) {
    enterServerOutage("/api/tasks/board", fromApp);
    assert.equal(isServerOutage(), true);
    await act(async () => live.receive("heartbeat", {}));
    assert.equal(isServerOutage(), false);
  }
  assert.deepEqual(resyncs, []);
});
