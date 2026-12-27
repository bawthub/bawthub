import assert from "node:assert/strict";
import test from "node:test";

import { UNREACHABLE } from "@/lib/apiClient";
import {
  AppStillDownError, HeldSenderChangedError, HeldSendRefusedError, HeldSendUnconfirmedError, heldBotsKey, registerHeldStandIn, watchHeldSends, chatPostFailedBeforeAppReached, chatPostUnconfirmed, failedBeforeAppReached, heldSendCount, holdSend,
  registerHeldSender, repaintHeldSends, resetHeldSendsForTest, uploadsFailedBeforeAppReached,
  type HeldSend, type HeldSender, type HeldStore,
} from "./appDownHold";
import type { onAppResync } from "@/lib/appResync";
import { SteerRequestError } from "./steerRequest";
import { AppUnreachableError, responseFailure, SendUnconfirmedError } from "./streamFailure";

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
    clearHeld: (e) => log.push(`cleared:${e.text}`),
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

test("a dropped connection or a gateway error is unconfirmed; the app's own answer is not", async () => {
  assert.equal(chatPostUnconfirmed(new SendUnconfirmedError("Failed to fetch")), true);
  for (const [body, status, expected] of [["Bad Gateway", 502, true], ["", 504, true],
    ["LLM Error: {}", 502, false], ["{}", 500, false], ["", 401, false]] as const) {
    assert.equal(chatPostUnconfirmed(await responseFailure(new Response(body, { status }))), expected, `${status} ${body}`);
  }
});

test("a chat POST never reached the app only when the web server says it never reached the app", async () => {
  const unreachable = await responseFailure(new Response(JSON.stringify({ error: "app_unreachable" }), { status: 503 }));
  assert.ok(unreachable instanceof AppUnreachableError);
  assert.equal(chatPostFailedBeforeAppReached(unreachable), true);
  // A gateway error or dropped connection may follow delivery.
  for (const response of [new Response("Bad Gateway", { status: 502 }), new Response("", { status: 504 }),
    new Response("LLM Error: {}", { status: 502 }), new Response("{}", { status: 500 })]) {
    assert.equal(chatPostFailedBeforeAppReached(await responseFailure(response)), false, String(response.status));
  }
  assert.equal(chatPostFailedBeforeAppReached(new TypeError("Failed to fetch")), false);
});

test("image uploads that all failed on an unreachable app are held", () => {
  assert.equal(uploadsFailedBeforeAppReached([{ error: "app_unreachable" }, { error: UNREACHABLE }]), true);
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

for (const [arrived, sentTexts, left] of [[true, [], 0], [false, ["one"], 0], [null, [], 1]] as const) {
  test(`an unconfirmed send is looked up first: arrived=${arrived}`, async () => {
    const store = memoryStore();
    resetHeldSendsForTest({ store, listen: resyncSource().listen, arrived: async () => arrived });
    const sent: string[] = [];
    const log: string[] = [];
    registerHeldSender("b", sender(async (e) => { sent.push(e.text); }, log));
    await settle();
    await holdSend({ ...entry("one"), inflight: true }); // no resync needed
    await settle();
    assert.deepEqual(sent, sentTexts);
    assert.equal(store.rows.size, left);
    assert.equal(heldSendCount(), left);
    assert.deepEqual(log, left ? [] : ["cleared:one"]);
  });
}

test("a re-send whose connection drops is looked up before the next try", async () => {
  const store = memoryStore();
  const { source, listen } = resyncSource();
  let lookups = 0;
  resetHeldSendsForTest({ store, listen, arrived: async () => { lookups++; return true; } });
  let sends = 0;
  registerHeldSender("b", sender(async () => { sends++; throw new HeldSendUnconfirmedError(); }));
  await holdSend(entry("one"));
  source.fire();
  await settle();
  assert.deepEqual([sends, lookups, store.rows.get("one")?.inflight], [1, 0, true]);
  source.fire();
  await settle();
  assert.deepEqual([sends, lookups, store.rows.size], [1, 1, 0], "it had arrived: not sent twice");
});

test("a re-send a reload cut off is looked up, not sent blindly", async () => {
  const store = memoryStore();
  const { source, listen } = resyncSource();
  resetHeldSendsForTest({ store, listen });
  registerHeldSender("b", sender(() => new Promise<void>(() => {}))); // reload mid-send
  await holdSend(entry("one"));
  source.fire();
  await settle();
  assert.equal(store.rows.get("one")?.inflight, true);

  resetHeldSendsForTest({ store, listen: resyncSource().listen, arrived: async () => true });
  const sent: string[] = [];
  const log: string[] = [];
  registerHeldSender("b", sender(async (e) => { sent.push(e.text); }, log));
  await settle();
  assert.deepEqual(log, ["held:one", "cleared:one"]);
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

/** A fake Web Lock: a later request queues until the holder finishes. */
function sharedLock() {
  const tails = new Map<string, Promise<unknown>>();
  return <T,>(name: string, work: () => Promise<T>): Promise<T | null> => {
    const run = (tails.get(name) ?? Promise.resolve()).catch(() => {}).then(work);
    tails.set(name, run);
    return run;
  };
}

// Two tabs that both read the saved queue while it was empty, then each held a
// message: neither has loaded the other's. Tab B, with the newer one, goes first.
for (const trigger of ["opening its chat", "its own retry"] as const) {
  test(`a tab sends another tab's older message before its own, on ${trigger}`, async () => {
    const store = memoryStore();
    const withLock = sharedLock();
    resetHeldSendsForTest({ store, listen: resyncSource().listen, withLock });
    const otherPage: string = `./appDownHold.ts?page=order-${trigger === "its own retry" ? "retry" : "open"}`;
    const b = await import(otherPage) as typeof import("./appDownHold");
    b.resetHeldSendsForTest({ store, listen: resyncSource().listen, withLock, arrived: async () => false });
    const sent: string[] = [];
    const logB: string[] = [];
    watchHeldSends(() => {});
    b.watchHeldSends(() => {});
    await settle();
    const senderB = sender(async (e) => { sent.push(`B:${e.text}`); }, logB);
    if (trigger === "its own retry") b.registerHeldSender("b", senderB);
    await settle();

    await holdSend(entry("one"));
    await b.holdSend({ ...entry("two"), inflight: trigger === "its own retry" ? true : undefined });
    if (trigger === "opening its chat") b.registerHeldSender("b", senderB);
    await settle(); // no resync in either tab
    assert.deepEqual(sent, ["B:one", "B:two"]);
    assert.ok(logB.includes("held:one"), "B's open chat shows the message it picked up");
    assert.equal(store.rows.size, 0);

    // A still has its copy: it finds the row gone and sends nothing.
    registerHeldSender("b", sender(async (e) => { sent.push(`A:${e.text}`); }));
    await settle();
    assert.deepEqual(sent, ["B:one", "B:two"]);
    assert.equal(heldSendCount(), 0);
  });
}

test("two pages sharing the saved queue send each held message once", async () => {
  const store = memoryStore();
  const withLock = sharedLock();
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

/** A stand-in for a closed chat: sends into `sent`, or fails with what `fail` returns. */
const standIn = (sent: string[], refused: string[] = [], fail: (e: HeldSend) => Error | null = () => null) => ({
  ...sender(async (e) => { const error = fail(e); if (error) throw error; sent.push(e.text); }),
  onRefused: (e: HeldSend) => { refused.push(e.text); },
});

test("with the chat closed its stand-in sends, in order, when the app is back", async () => {
  const { source, listen } = resyncSource();
  resetHeldSendsForTest({ store: memoryStore(), listen });
  let changes = 0;
  const stop = watchHeldSends(() => { changes++; });
  const close = registerHeldSender("b", sender(async () => { throw new AppStillDownError(); }));
  await holdSend(entry("one"));
  await holdSend(entry("two"));
  assert.equal(heldBotsKey("u"), '["b"]');
  assert.equal(heldBotsKey("someone else"), "[]");
  const sent: string[] = [];
  registerHeldStandIn("b", standIn(sent));
  await settle();
  assert.deepEqual(sent, [], "the open chat goes first");
  close();
  source.fire();
  await settle();
  assert.deepEqual(sent, ["one", "two"]);
  assert.equal(heldBotsKey("u"), "[]");
  assert.ok(changes >= 4);
  assert.equal(source.listening, 1, "still watching for messages other tabs hold");
  stop();
  assert.equal(source.listening, 0);
});

test("opening the chat while its stand-in is sending hands it the rest", async () => {
  resetHeldSendsForTest({ store: memoryStore(), listen: resyncSource().listen });
  await holdSend(entry("one"));
  await holdSend(entry("two"));
  const sent: string[] = [];
  let release: () => void = () => {};
  registerHeldStandIn("b", { ...standIn(sent), resend: async (e) => { sent.push(`closed:${e.text}`); await new Promise<void>((r) => { release = r; }); } });
  await settle();
  registerHeldSender("b", sender(async (e) => { sent.push(`open:${e.text}`); }));
  await settle();
  release();
  await settle();
  assert.deepEqual(sent, ["closed:one", "open:two"]);
});

test("a message refused while its chat is closed is said once and kept, in order, for its chat", async () => {
  const store = memoryStore();
  const { source, listen } = resyncSource();
  resetHeldSendsForTest({ store, listen });
  await holdSend(entry("one"));
  await holdSend(entry("two"));
  const sent: string[] = [];
  const refused: string[] = [];
  registerHeldStandIn("b", standIn(sent, refused, (e) => (e.text === "one" ? new HeldSendRefusedError("no", true) : null)));
  await settle();
  source.fire();
  await settle();
  assert.deepEqual([sent, refused], [[], ["one"]], "the next message doesn't jump ahead");
  assert.equal(store.rows.get("one")?.inflight, undefined);

  // A reload elsewhere doesn't repeat the notice or the try; opening the chat sends both.
  resetHeldSendsForTest({ store, listen: resyncSource().listen });
  registerHeldStandIn("b", standIn(sent, refused));
  await settle();
  assert.deepEqual([sent, refused], [[], ["one"]]);
  registerHeldSender("b", sender(async (e) => { sent.push(e.text); }));
  await settle();
  assert.deepEqual(sent, ["one", "two"]);
  assert.equal(store.rows.size, 0);
});

test("a refusal that may have arrived is looked up before the chat sends it", async () => {
  const store = memoryStore();
  resetHeldSendsForTest({ store, listen: resyncSource().listen, arrived: async () => true });
  await holdSend(entry("one"));
  registerHeldStandIn("b", standIn([], [], () => new HeldSendRefusedError("HTTP 500", false)));
  await settle();
  assert.equal(store.rows.get("one")?.inflight, true);
  const sent: string[] = [];
  registerHeldSender("b", sender(async (e) => { sent.push(e.text); }));
  await settle();
  assert.deepEqual(sent, []);
  assert.equal(store.rows.size, 0);
});

test("a waiting message goes once the app answers, with no resync, and shows nothing until then", async () => {
  for (const inflight of [true, undefined]) {
    const store = memoryStore();
    const answers = [null, null, null, false];
    const waits: number[] = [];
    resetHeldSendsForTest({
      store, listen: resyncSource().listen, arrived: async () => (answers.length ? answers.shift()! : false),
      retryDelay: (attempt) => { waits.push(attempt); return 0; },
    });
    const log: string[] = [];
    registerHeldSender("b", sender(async (e) => { log.push(`sent:${e.text}`); }, log));
    await settle();
    await holdSend({ ...entry("one"), inflight });
    await settle(); await settle();
    assert.deepEqual(log, ["sent:one", "cleared:one"]);
    assert.deepEqual(waits, inflight ? [0, 1, 2] : [0, 1, 2, 3], "each wait is longer than the last");
    assert.equal(store.rows.size, 0);
  }
});

test("a waiting message that did arrive is found by a retry and not sent again", async () => {
  const store = memoryStore();
  const answers = [null, true, true];
  resetHeldSendsForTest({ store, listen: resyncSource().listen, arrived: async () => answers.shift()!, retryDelay: () => 0 });
  const log: string[] = [];
  registerHeldSender("b", sender(async (e) => { log.push(`sent:${e.text}`); }, log));
  await settle();
  await holdSend({ ...entry("one"), inflight: true });
  await settle();
  assert.deepEqual(log, ["cleared:one"]);
  assert.equal(store.rows.size, 0);
});

test("messages another tab held and left behind are found when the app is back", async () => {
  const store = memoryStore();
  const { source, listen } = resyncSource();
  resetHeldSendsForTest({ store, listen });
  const sent: string[] = [];
  let bots = "";
  watchHeldSends(() => {
    bots = heldBotsKey("u");
    if (bots === '["b"]') registerHeldStandIn("b", standIn(sent));
  });
  await settle();
  await store.put(entry("theirs"));
  await store.put(entry("theirs too"));
  source.fire();
  await settle();
  assert.deepEqual(sent, ["theirs", "theirs too"]);
  assert.equal(bots, "[]");
});
