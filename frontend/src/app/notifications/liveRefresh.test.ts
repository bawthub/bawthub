import { strict as assert } from "node:assert";
import { test } from "node:test";
import { installLiveRefresh, onSystemEvent, OPS_RELEASE_WINDOW_EVENT, STATE_CHANGED_WINDOW_EVENT, stateTopicsOf } from "./liveRefresh";
import { relayWindowFrame } from "../chat/stream/windowRelays";
import { APP_RESYNC_EVENT } from "../chat/stream/appResync";
import { SYSTEM_EVENT_WINDOW_EVENT } from "./systemEvents";

// The router reads the global window when a handler subscribes; give it a bare EventTarget.
const win = new EventTarget();
(globalThis as { window?: unknown }).window = win;

const receipt = (kind: string, id = "1") => ({ id, kind, source: "ops", summary: "s", tone: "info", created_at: "2026-11-06T00:00:00Z" });
const emit = (kind: string, id?: string) => win.dispatchEvent(new CustomEvent(SYSTEM_EVENT_WINDOW_EVENT, { detail: receipt(kind, id) }));
// A reconnect's random delay (onAppResync spread) is its own test's business.
Math.random = () => 0;
const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

test("TASK-2107: onSystemEvent routes by kind, supports *, and unsubscribes", () => {
  const seen: string[] = [];
  const offOps = onSystemEvent(["ops_job"], (e) => seen.push(`ops:${e.id}`));
  const offAll = onSystemEvent(["*"], (e) => seen.push(`all:${e.kind}`));
  emit("ops_job", "7");
  emit("approval");
  assert.deepEqual(seen, ["ops:7", "all:ops_job", "all:approval"]);
  offOps();
  offAll();
  emit("ops_job");
  assert.equal(seen.length, 3, "no handlers after unsubscribe");
});

test("TASK-2107: a throwing handler does not starve the others; malformed frames are ignored", () => {
  let n = 0;
  const offBad = onSystemEvent(["approval"], () => { throw new Error("boom"); });
  const offGood = onSystemEvent(["approval"], () => { n += 1; });
  emit("approval");
  win.dispatchEvent(new CustomEvent(SYSTEM_EVENT_WINDOW_EVENT, { detail: { kind: "approval" } }));
  assert.equal(n, 1);
  offBad();
  offGood();
});

test("TASK-2107: ops_release_transition frames relay to the release window event", () => {
  let detail: unknown = null;
  const on = (e: Event) => { detail = (e as CustomEvent).detail; };
  win.addEventListener(OPS_RELEASE_WINDOW_EVENT, on);
  const frame = { _type: "ops_release_transition", release_id: "r1", state: "deploying" };
  assert.equal(relayWindowFrame(frame), true);
  assert.deepEqual(detail, frame);
  win.removeEventListener(OPS_RELEASE_WINDOW_EVENT, on);
});

const resync = (reason = "wake") => win.dispatchEvent(new CustomEvent(APP_RESYNC_EVENT, { detail: { reason, gapMs: 0 } }));

test("TASK-2107: installLiveRefresh coalesces a burst into one refresh", async () => {
  let n = 0;
  const handle = installLiveRefresh(() => { n += 1; }, { systemKinds: ["ops_job"], windowEvents: ["app:turn-complete"], delayMs: 1 },
    { win, isVisible: () => true });
  emit("ops_job");
  emit("ops_job");
  win.dispatchEvent(new Event("app:turn-complete"));
  resync();
  handle.trigger();
  await tick();
  assert.equal(n, 1);
  emit("approval");
  await tick();
  assert.equal(n, 1, "other kinds do not refresh");
  handle.dispose();
  emit("ops_job");
  resync();
  await tick();
  assert.equal(n, 1, "disposed");
});

test("TASK-1184: every app:resync refreshes by default; resync:false opts out", async () => {
  let n = 0;
  let m = 0;
  const on = installLiveRefresh(() => { n += 1; }, { delayMs: 1 }, { win, isVisible: () => true });
  const off = installLiveRefresh(() => { m += 1; }, { delayMs: 1, resync: false }, { win, isVisible: () => true });
  for (const reason of ["connect", "reconnect", "wake", "online"]) {
    resync(reason);
    await tick(25);
  }
  assert.equal(n, 4, "one refresh per resync");
  assert.equal(m, 0, "opted out, and nothing was pending");
  win.dispatchEvent(new Event("visibilitychange"));
  win.dispatchEvent(new Event("app:sse-connected"));
  await tick();
  assert.equal(n, 4, "raw wake/connect events are not resyncs");
  on.dispose();
  off.dispose();
});

test("TASK-2107: a hidden tab makes no refresh until it resyncs visible, then exactly one", async () => {
  let visible = false;
  let n = 0;
  const handle = installLiveRefresh(() => { n += 1; }, { systemKinds: ["ops_job"], delayMs: 1, resync: false }, { win, isVisible: () => visible });
  emit("ops_job");
  handle.trigger();
  await tick();
  assert.equal(n, 0, "hidden: deferred");
  resync("reconnect");
  await tick();
  assert.equal(n, 0, "a resync while still hidden keeps it pending");
  visible = true;
  resync();
  resync();
  await tick();
  assert.equal(n, 1, "one catch-up refresh on return");
  resync();
  await tick();
  assert.equal(n, 1, "resync:false does not refresh without a pending change");
  handle.dispose();
});

test("TASK-2107 r2: a refresh queued while visible waits if the tab hides before it fires", async () => {
  let visible = true;
  let n = 0;
  const handle = installLiveRefresh(() => { n += 1; }, { systemKinds: ["ops_job"], delayMs: 10, resync: false }, { win, isVisible: () => visible });
  emit("ops_job");
  visible = false;
  await tick(20);
  assert.equal(n, 0, "no refresh in a hidden tab");
  visible = true;
  resync();
  await tick(20);
  assert.equal(n, 1, "one catch-up on return");
  handle.dispose();
});

test("TASK-1184: the return resync coalesces with a pending catch-up", async () => {
  let visible = false;
  let n = 0;
  const handle = installLiveRefresh(() => { n += 1; }, { systemKinds: ["ops_job"], delayMs: 5 }, { win, isVisible: () => visible });
  emit("ops_job");
  visible = true;
  resync();
  await tick(20);
  assert.equal(n, 1, "pending event and wake resync make one refresh");
  resync();
  await tick(20);
  assert.equal(n, 2, "a plain resync still refreshes");
  handle.dispose();
});

test("TASK-2107: accept filters window events by detail", async () => {
  let n = 0;
  const handle = installLiveRefresh(() => { n += 1; }, {
    windowEvents: ["app:turn-complete"], delayMs: 1,
    accept: (d) => (d as { bot_id?: string } | null)?.bot_id === "nova",
  }, { win, isVisible: () => true });
  win.dispatchEvent(new CustomEvent("app:turn-complete", { detail: { bot_id: "al" } }));
  await tick();
  assert.equal(n, 0);
  win.dispatchEvent(new CustomEvent("app:turn-complete", { detail: { bot_id: "nova" } }));
  await tick();
  assert.equal(n, 1);
  handle.dispose();
});

test("TASK-2109: state_changed frames relay to the window and refresh only matching topics", async () => {
  let n = 0;
  const handle = installLiveRefresh(() => { n += 1; }, { stateTopics: ["queue_hold", "media"], delayMs: 1 },
    { win, isVisible: () => true });
  const state = (...topics: string[]) => relayWindowFrame({ _type: "state_changed", topics } as { _type: unknown });
  assert.equal(state("gpu", "schedules"), true);
  await tick();
  assert.equal(n, 0, "unrelated topics do not refresh");
  state("gpu", "media");
  state("queue_hold");
  await tick();
  assert.equal(n, 1, "matching topics coalesce into one refresh");
  win.dispatchEvent(new CustomEvent(STATE_CHANGED_WINDOW_EVENT, { detail: { topics: "media" } }));
  win.dispatchEvent(new CustomEvent(STATE_CHANGED_WINDOW_EVENT, { detail: null }));
  await tick();
  assert.equal(n, 1, "malformed frames are ignored");
  handle.dispose();
  state("media");
  await tick();
  assert.equal(n, 1, "disposed");
});

test("TASK-2109: stateTopicsOf keeps only string topics", () => {
  assert.deepEqual(stateTopicsOf({ topics: ["gpu", 3, null, "media"] }), ["gpu", "media"]);
  assert.deepEqual(stateTopicsOf(undefined), []);
});
