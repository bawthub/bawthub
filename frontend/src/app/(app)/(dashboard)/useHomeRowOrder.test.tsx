/** TASK-4883: Home sorts its bots once per visit, from what the server says now. */
import { mountTest } from "@/lib/testing/mountTest";
import assert from "node:assert/strict";
import test, { afterEach, before, beforeEach, mock } from "node:test";
import { act, useEffect } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { create } from "zustand";
import { emitAppEvent } from "@/lib/appEvents";
import { saveLastKnown } from "@/lib/lastKnown";
import { useRunningTurnsKnown } from "@/lib/runningTurnsKnown";
import { until } from "@/lib/testing/until";
import { useAppStore } from "@/lib/useAppStore";
import { GATHER_MS } from "@/lib/useSteadyOrder";

const BOTS = ["pinned", "ada", "ben", "cy"].map((slug) => ({ slug, name: slug }));
const useBusy = create(() => ({ ids: new Set<string>() }));
const prefs = { get: (key: string, fallback: unknown) => (/pin/i.test(key) ? ["pinned"] : fallback), set() {} };

mock.module("@/lib/useBots", { namedExports: { useBotsToDraw: () => ({ bots: BOTS, isLoading: false }) } });
mock.module("@/lib/preferences", { namedExports: { usePreferences: () => prefs } });
mock.module("@/app/chat/stream/useStreamingBotIds", { namedExports: { useStreamingBotIds: () => useBusy((s) => s.ids) } });

let useHomeRowOrder: typeof import("./useHomeRowOrder").useHomeRowOrder;
before(async () => { ({ useHomeRowOrder } = await import("./useHomeRowOrder")); });

/** Most recent first. */
const turns = (...slugs: string[]) => ({
  turns: slugs.map((bot_id, i) => ({ bot_id, created_at: new Date(Date.UTC(2026, 0, 1, 12, -i)).toISOString() })),
});

const originalFetch = globalThis.fetch;
let answers: Array<(body: unknown) => void> = [];
let client: QueryClient;
/** The activity read the row was last drawn with. */
let drawnRead = 0;
/** Every order the row was drawn in. */
let drawn: string[] = [];
const useHeld = create(() => ({ held: false }));
const Row = () => {
  const { sortedBots, activityReadAt } = useHomeRowOrder(useHeld((s) => s.held));
  const order = sortedBots.map((bot) => bot.slug).join(" ");
  useEffect(() => { drawn.push(order); }, [order]);
  useEffect(() => { drawnRead = activityReadAt; }, [activityReadAt]);
  return <p>{order}</p>;
};
const activityAsked = () => until(() => answers.length > 0);
const open = async () => {
  const { host } = await mountTest(<QueryClientProvider client={client}><Row /></QueryClientProvider>);
  await activityAsked();
  return () => host.textContent;
};
const activityArrives = async (...slugs: string[]) => {
  const before = drawnRead;
  answers.shift()!(turns(...slugs));
  await until(() => drawnRead !== before);
};
const turnsArrive = async (...working: string[]) => {
  await act(async () => {
    useBusy.setState({ ids: new Set(working) });
    useRunningTurnsKnown.setState({ known: true, readAt: Date.now() });
  });
};
const working = (...slugs: string[]) => act(async () => { useBusy.setState({ ids: new Set(slugs) }); });

/** Longer than the wait that gathers starts into one move. */
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, GATHER_MS + 100)); });
const hold = (held: boolean) => act(async () => { useHeld.setState({ held }); });

beforeEach(() => {
  drawn = [];
  useHeld.setState({ held: false });
  localStorage.clear();
  answers = [];
  drawnRead = 0;
  client = new QueryClient();
  globalThis.fetch = (() => new Promise((resolve) => { answers.push((body) => resolve(Response.json(body))); })) as typeof fetch;
  useAppStore.setState({ selectedUser: "ann" });
  useRunningTurnsKnown.setState({ known: false, readAt: 0 });
  useBusy.setState({ ids: new Set() });
  saveLastKnown("ann", "bot-activity", turns("ada", "ben", "cy"));
});
afterEach(() => { client.clear(); globalThis.fetch = originalFetch; });

test("a working bot goes behind the pins once both reads are in, whichever is first", async () => {
  const row = await open();
  assert.equal(row(), "pinned ada ben cy", "last time's order shows at once");
  await activityArrives("ben", "cy", "ada");
  assert.equal(row(), "pinned ada ben cy", "no move until the working bots are known");
  await turnsArrive("cy");
  assert.equal(row(), "pinned cy ben ada");
});

test("running turns read first wait for the activity", async () => {
  const row = await open();
  await turnsArrive("cy");
  assert.equal(row(), "pinned ada ben cy");
  await activityArrives("ben", "cy", "ada");
  assert.equal(row(), "pinned cy ben ada");
});

/** Home open and sorted, nobody working: pinned ada ben cy. */
const openSorted = async () => {
  const row = await open();
  await activityArrives("ada", "ben", "cy");
  await turnsArrive();
  return row;
};

test("a bot that starts while Home is open moves up behind the pins and those already working", async () => {
  const row = await openSorted();
  await working("cy");
  await until(() => row() === "pinned cy ada ben");
  assert.equal(row(), "pinned cy ada ben");
  await working("cy", "ben");
  await until(() => row() === "pinned cy ben ada");
  assert.equal(row(), "pinned cy ben ada");
});

test("finishing moves nothing, until a starting bot takes a place ahead", async () => {
  const row = await openSorted();
  await working("cy");
  await until(() => row() === "pinned cy ada ben");
  await working();
  await settle();
  assert.equal(row(), "pinned cy ada ben");
  await working("cy");
  await settle();
  assert.equal(row(), "pinned cy ada ben", "already in front, so starting again moves nothing");
  await working();
  await working("ben");
  await until(() => row() === "pinned ben cy ada");
  assert.equal(row(), "pinned ben cy ada");
});

test("starts close together become one move", async () => {
  const row = await openSorted();
  drawn = [];
  await working("cy");
  await working("cy", "ben");
  await until(() => row() === "pinned ben cy ada");
  await settle();
  assert.deepEqual(drawn, ["pinned ben cy ada"]);
});

test("a start waits while the row is in use, and one that ended meanwhile never moves", async () => {
  const row = await openSorted();
  await hold(true);
  await working("cy", "ben");
  await settle();
  assert.equal(row(), "pinned ada ben cy");
  await working("cy");
  await hold(false);
  await until(() => row() === "pinned cy ada ben");
  assert.equal(row(), "pinned cy ada ben");
});

test("a return sorts the row at once", async () => {
  const row = await openSorted();
  await hold(true);
  await working("cy");
  await act(async () => { emitAppEvent("app:returned", { rereading: false }); });
  assert.equal(row(), "pinned cy ada ben");
});

test("a return that reads the lists again waits for both", async () => {
  const row = await open();
  await activityArrives("ada", "ben", "cy");
  await turnsArrive();
  await act(async () => {
    emitAppEvent("app:resync", { reason: "wake", gapMs: 60_000 });
    emitAppEvent("app:returned", { rereading: true });
  });
  await activityAsked();
  await turnsArrive("ben");
  await settle();
  assert.equal(row(), "pinned ada ben cy", "not moved twice: the sort is still coming");
  await activityArrives("cy", "ada", "ben");
  assert.equal(row(), "pinned ben cy ada");
});

for (const drawnLater of [0, 50]) {
  test(`a read in the same millisecond as the return counts, with the page drawn ${drawnLater} ms later`, async (t) => {
    const row = await open();
    await activityArrives("ada", "ben", "cy");
    await turnsArrive();
    let now = Date.now() + 1;
    const clock = t.mock.method(Date, "now", () => now);
    await act(async () => {
      useBusy.setState({ ids: new Set(["ben"]) }); // leaves a redraw pending, so React holds the return until then
      emitAppEvent("app:resync", { reason: "wake", gapMs: 60_000 });
      emitAppEvent("app:returned", { rereading: true });
      useRunningTurnsKnown.setState({ known: true, readAt: now });
      now += drawnLater;
    });
    clock.mock.restore();
    await activityAsked();
    await activityArrives("cy", "ada", "ben");
    assert.equal(row(), "pinned ben cy ada");
  });
}
