import assert from "node:assert/strict";
import test from "node:test";

import {
  AppStillDownError, HeldSenderChangedError, chatPostFailedBeforeAppReached, failedBeforeAppReached, heldSendCount, holdSend,
  registerHeldSender, repaintHeldSends, resetHeldSendsForTest, uploadsFailedBeforeAppReached,
  type HeldSend, type HeldSender, type HeldStore,
} from "./appDownHold";
import type { onAppResync } from "./appResync";
import { SteerRequestError } from "./steerRequest";
import { AppUnreachableError, responseFailure } from "./streamFailure";

const lookup = (detail: string) => new SteerRequestError(null, `Could not verify the active turn: ${detail}`, "lookup");
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };

/** A fake app:resync source: `fire()` announces the app is back. */
function resyncSource() {
  const source = { fire: () => {}, listening: 0 };
  const listen: typeof onAppResync = (handler) => {
    source.listening++;
    source.fire = () => handler({ reason: "reconnect" } as Parameters<typeof handler>[0]);
    return () => { source.listening--; };
  };
  return { source, listen };
}

/** An in-memory stand-in for IndexedDB that outlives a "reload". */
function memoryStore(rows = new Map<string, HeldSend>()): HeldStore & { rows: Map<string, HeldSend> } {
  return {
    rows,
    load: async () => [...rows.values()].map((row) => ({ ...row })),
    get: async (id) => (rows.has(id) ? { ...rows.get(id)! } : undefined),
    put: async (entry) => { rows.set(entry.messageId, { ...entry }); },
    remove: async (id) => { rows.delete(id); },
  };
}

let clock = 0;
const entry = (text: string, botId = "b"): HeldSend => ({
  messageId: text, userId: "u", botId, sessionId: null, text, timestamp: "t",
  images: [], attachments: [], heldAt: ++clock,
});

function sender(resend: HeldSender["resend"], log: string[] = []): HeldSender {
  return {
    userId: "u", resend, showHeld: (e) => log.push(`held:${e.text}`),
    clearHeld: (e) => log.push(`cleared:${e.text}`), showUncertain: (e) => log.push(`uncertain:${e.text}`),
  };
}

test("holds a lookup the restarting app answered with 502/503/504 or not at all", () => {
  for (const detail of ["turn-state lookup failed: HTTP 502", "turn-state lookup failed: HTTP 503",
    "turn-state lookup failed: HTTP 504", "turn-state lookup failed: Failed to fetch"]) {
    assert.equal(failedBeforeAppReached(lookup(detail)), true, detail);
  }
});

test("does not hold other failures", () => {
  assert.equal(failedBeforeAppReached(lookup("turn-state lookup failed: HTTP 401")), false);
  assert.equal(failedBeforeAppReached(lookup("multiple active turns found; refusing to guess which run to steer")), false);
  assert.equal(failedBeforeAppReached(new SteerRequestError(502, "turn-state lookup failed: HTTP 502")), false);
  assert.equal(failedBeforeAppReached(new Error("turn-state lookup failed: HTTP 502")), false);
});

test("a chat POST is held only when the web server says it never reached the app", async () => {
  const unreachable = await responseFailure(new Response(JSON.stringify({ error: "app_unreachable" }), { status: 503 }));
  assert.ok(unreachable instanceof AppUnreachableError);
  assert.equal(chatPostFailedBeforeAppReached(unreachable), true);
  // A gateway error or dropped connection may follow delivery: never replayed.
  for (const response of [new Response("Bad Gateway", { status: 502 }), new Response("", { status: 504 }),
    new Response("LLM Error: {}", { status: 502 }), new Response("{}", { status: 500 })]) {
    assert.equal(chatPostFailedBeforeAppReached(await responseFailure(response)), false, String(response.status));
  }
  assert.equal(chatPostFailedBeforeAppReached(new TypeError("Failed to fetch")), false);
});

test("image uploads that all failed on an unreachable app are held", () => {
  assert.equal(uploadsFailedBeforeAppReached([{ error: "app_unreachable" }, { error: "Failed to fetch" }]), true);
  assert.equal(uploadsFailedBeforeAppReached([{ error: "Chat upload failed (502)" }]), true);
  assert.equal(uploadsFailedBeforeAppReached([{ error: "app_unreachable" }, { error: "File too large" }]), false);
  assert.equal(uploadsFailedBeforeAppReached([]), false);
});

test("sends held messages in order, one at a time, when the app is back", async () => {
  const { source, listen } = resyncSource();
  const store = memoryStore();
  resetHeldSendsForTest({ store, listen });
  const sent: string[] = [];
  let inFlight = 0;
  let up = false;
  registerHeldSender("b", sender(async (e) => {
    if (!up) throw new AppStillDownError();
    inFlight++;
    assert.equal(inFlight, 1);
    await Promise.resolve();
    sent.push(e.text);
    inFlight--;
  }));
  await settle();
  await holdSend(entry("one"));
  await holdSend(entry("two"));
  assert.equal(heldSendCount(), 2);
  assert.equal(store.rows.size, 2);
  up = true;
  source.fire();
  await settle();
  assert.deepEqual(sent, ["one", "two"]);
  assert.equal(heldSendCount(), 0);
  assert.equal(store.rows.size, 0);
  assert.equal(source.listening, 0);
});

test("a retry that hits the outage again stays first and waits for the next resync", async () => {
  const { source, listen } = resyncSource();
  resetHeldSendsForTest({ store: memoryStore(), listen });
  const sent: string[] = [];
  let down = true;
  registerHeldSender("b", sender(async (e) => {
    if (e.text === "one" && down) { down = false; throw new AppStillDownError(); }
    sent.push(e.text);
  }));
  await settle();
  await holdSend(entry("one"));
  await holdSend(entry("two"));
  source.fire();
  await settle();
  assert.deepEqual(sent, []);
  assert.equal(heldSendCount(), 2);
  source.fire();
  await settle();
  assert.deepEqual(sent, ["one", "two"]);
});

test("held messages survive a reload: the new page shows them and sends each once, in order", async () => {
  const store = memoryStore();
  resetHeldSendsForTest({ store, listen: resyncSource().listen });
  registerHeldSender("b", sender(async () => { throw new AppStillDownError(); }));
  await settle();
  await holdSend(entry("one"));
  await holdSend(entry("two"));
  await holdSend(entry("other", "c"));

  // Reload: memory is gone, the store remains, and the app is back.
  resetHeldSendsForTest({ store, listen: resyncSource().listen });
  const sent: string[] = [];
  const log: string[] = [];
  registerHeldSender("b", sender(async (e) => { sent.push(e.messageId); }, log));
  await settle();
  assert.deepEqual(log, ["held:one", "held:two", "cleared:one", "cleared:two"]);
  assert.deepEqual(sent, ["one", "two"]);
  // Another bot's message waits for its own chat.
  assert.deepEqual([...store.rows.keys()], ["other"]);
});

test("a history load that replaced the transcript gets every held message painted again", async () => {
  resetHeldSendsForTest({ store: memoryStore(), listen: resyncSource().listen });
  const log: string[] = [];
  registerHeldSender("b", sender(async () => { throw new AppStillDownError(); }, log));
  await settle();
  await holdSend(entry("one"));
  await holdSend(entry("two"));
  await holdSend(entry("other", "c"));
  log.length = 0;
  repaintHeldSends("b");
  assert.deepEqual(log, ["held:one", "held:two"]);
  repaintHeldSends("nobody"); // no open chat: nothing to paint
  assert.deepEqual(log, ["held:one", "held:two"]);
});

test("a re-send a reload cut off is shown, never sent again", async () => {
  const store = memoryStore();
  const { source, listen } = resyncSource();
  resetHeldSendsForTest({ store, listen });
  registerHeldSender("b", sender(() => new Promise<void>(() => {}))); // reload mid-send
  await holdSend(entry("one"));
  source.fire();
  await settle();
  assert.equal(store.rows.get("one")?.inflight, true);

  resetHeldSendsForTest({ store, listen: resyncSource().listen });
  const sent: string[] = [];
  const log: string[] = [];
  registerHeldSender("b", sender(async (e) => { sent.push(e.text); }, log));
  await settle();
  assert.deepEqual(log, ["held:one", "uncertain:one"]);
  assert.deepEqual(sent, []);
  assert.equal(store.rows.size, 0);
});

test("nothing is sent while the page is reloading onto a new build", async () => {
  const store = memoryStore();
  const { source, listen } = resyncSource();
  let reloading = true;
  resetHeldSendsForTest({ store, listen, reloading: async () => reloading });
  const sent: string[] = [];
  registerHeldSender("b", sender(async (e) => { sent.push(e.text); }));
  await holdSend(entry("one"));
  source.fire();
  await settle();
  assert.deepEqual(sent, []);
  assert.equal(store.rows.get("one")?.inflight, undefined);
  reloading = false;
  source.fire();
  await settle();
  assert.deepEqual(sent, ["one"]);
});

test("two pages sharing the saved queue send each held message once", async () => {
  const store = memoryStore();
  // A fake Web Lock: a later request queues until the holder finishes.
  const tails = new Map<string, Promise<unknown>>();
  const withLock = <T,>(name: string, work: () => Promise<T>): Promise<T | null> => {
    const run = (tails.get(name) ?? Promise.resolve()).catch(() => {}).then(work);
    tails.set(name, run);
    return run;
  };
  const sent: string[] = [];
  const pageA = resyncSource();
  resetHeldSendsForTest({ store, listen: pageA.listen, withLock });
  await holdSend(entry("one"));
  let release: () => void = () => {};
  registerHeldSender("b", sender(async (e) => { sent.push(`A:${e.text}`); await new Promise<void>((r) => { release = r; }); }));
  pageA.source.fire();
  await settle();
  assert.deepEqual(sent, ["A:one"]);

  // A second module instance: fresh memory, same store and locks. It loads
  // row one (mid-send in A) and holds its own row two.
  // A query string gives a second module instance (a second page); a variable keeps tsc from resolving it.
  const secondPage: string = "./appDownHold.ts?page=b";
  const b = await import(secondPage) as typeof import("./appDownHold");
  const pageB = resyncSource();
  b.resetHeldSendsForTest({ store, listen: pageB.listen, withLock });
  const logB: string[] = [];
  b.registerHeldSender("b", sender(async (e) => { sent.push(`B:${e.text}`); }, logB));
  await b.holdSend(entry("two"));
  pageB.source.fire();
  await settle();
  assert.deepEqual(sent, ["A:one"], "B waits while A sends one");
  release();
  await settle();
  assert.deepEqual(sent, ["A:one", "B:two"], "B finds one gone and sends its own");
  assert.ok(logB.includes("cleared:one"));
  assert.equal(store.rows.size, 0);
});

test("a held message whose chat switched away is kept for its own chat", async () => {
  const { source, listen } = resyncSource();
  const store = memoryStore();
  resetHeldSendsForTest({ store, listen });
  registerHeldSender("b", sender(async () => { throw new HeldSenderChangedError(); }));
  await holdSend(entry("one"));
  source.fire();
  await settle();
  assert.equal(store.rows.get("one")?.inflight, undefined);
  assert.equal(heldSendCount(), 1);
});

test("reopening the chat mid-send hands the rest of the queue to the new chat", async () => {
  const { source, listen } = resyncSource();
  resetHeldSendsForTest({ store: memoryStore(), listen });
  await holdSend(entry("one"));
  await holdSend(entry("two"));
  const sent: string[] = [];
  const log: string[] = [];
  let release: () => void = () => {};
  const unregisterA = registerHeldSender("b", sender(async (e) => {
    sent.push(`A:${e.text}`);
    await new Promise<void>((r) => { release = r; });
  }, log));
  source.fire();
  await settle();
  // Switch away and back while "one" is still sending.
  unregisterA();
  registerHeldSender("b", sender(async (e) => { sent.push(`A2:${e.text}`); }, log));
  await settle();
  release();
  await settle();
  assert.deepEqual(sent, ["A:one", "A2:two"]);
  assert.ok(log.includes("cleared:one"), "the reopened chat's repainted notice is cleared");
  assert.equal(heldSendCount(), 0);
});
