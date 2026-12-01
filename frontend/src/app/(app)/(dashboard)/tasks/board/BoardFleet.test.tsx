import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { type ReactElement } from "react";
import assert from "node:assert/strict";
import { afterEach, before, beforeEach, mock, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { derivePalette } from "@/lib/botColorUtils";

// TASK-1540 (the user, mobile): press-and-hold on a fleet card opens the bot-bar
// action card, a sideways swipe pans the strip instead, a tap still filters
// the board, and the click after a hold doesn't toggle the filter.

const requests: { slug: string; el: unknown }[] = [];
let railMounted = true;
mock.module("@/app/(app)/botActionsRequest", {
  namedExports: {
    requestBotActions: (slug: string, el: unknown) => {
      requests.push({ slug, el });
      return railMounted;
    },
  },
});

let FleetCard: typeof import("./BoardFleet").FleetCard;
let BoardFleet: typeof import("./BoardFleet").BoardFleet;
before(async () => { ({ FleetCard, BoardFleet } = await import("./BoardFleet")); });

type Handlers = {
  onPointerDown: (e: unknown) => void;
  onPointerMove: (e: unknown) => void;
  onPointerUp: (e: unknown) => void;
  onPointerCancel: () => void;
  onClick: () => void;
  onContextMenu: (e: { currentTarget: unknown; preventDefault: () => void }) => void;
};

const el = { tagName: "BUTTON" };
const selects: (string | null)[] = [];

/** Render the card once (hooks run inside a real render) and keep its filter button's handlers. */
function renderCard(on = false): Handlers {
  let button: ReactElement<Handlers> | null = null;
  function Probe() {
    button = FleetCard({
      bot: { slug: "bot_a", name: "Bot A", avatar: "🤖", color: "sky" } as unknown as Parameters<typeof FleetCard>[0]["bot"],
      palette: derivePalette("#38bdf8"),
      working: false,
      count: 2,
      on,
      dimmed: false,
      onSelect: (slug) => selects.push(slug),
    }) as ReactElement<Handlers>;
    return null;
  }
  renderToStaticMarkup(<Probe />);
  assert.ok(button);
  // The card is a wrapper (TASK-1754): its first child is the filter button.
  const root = button as ReactElement<{ children: ReactElement<Handlers>[] }>;
  return root.props.children[0].props;
}

const touch = (over: Record<string, unknown> = {}) => ({
  pointerId: 7, pointerType: "touch", button: 0, clientX: 40, clientY: 120, currentTarget: el, ...over,
});
const contextMenu = () => {
  let prevented = false;
  return { event: { currentTarget: el, preventDefault: () => { prevented = true; } }, prevented: () => prevented };
};

beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
afterEach(() => {
  mock.timers.reset();
  requests.length = 0;
  selects.length = 0;
  railMounted = true;
});

test("hold opens the action card beside the pressed card; the click after it doesn't filter", () => {
  const card = renderCard();
  card.onPointerDown(touch());
  mock.timers.tick(499);
  assert.equal(requests.length, 0);
  mock.timers.tick(1);
  assert.deepEqual(requests, [{ slug: "bot_a", el }]);
  card.onPointerUp(touch());
  card.onClick(); // the browser's click after the hold
  assert.deepEqual(selects, [], "no ghost click");
});

test("a sideways swipe pans the strip and never opens the card", () => {
  const card = renderCard();
  card.onPointerDown(touch());
  card.onPointerMove(touch({ clientX: 52 }));
  mock.timers.tick(1000);
  card.onPointerCancel(); // the browser takes the pan
  assert.deepEqual(requests, []);
  assert.deepEqual(selects, []);
});

test("pointercancel before the hold completes never opens the card", () => {
  const card = renderCard();
  card.onPointerDown(touch());
  mock.timers.tick(200);
  card.onPointerCancel();
  mock.timers.tick(1000);
  assert.deepEqual(requests, []);
});

test("a tap still filters the board, and a tap on the selected card clears it", () => {
  const card = renderCard();
  card.onPointerDown(touch());
  mock.timers.tick(100);
  card.onPointerUp(touch());
  card.onClick();
  mock.timers.tick(1000);
  assert.deepEqual(selects, ["bot_a"]);
  assert.deepEqual(requests, []);

  const selected = renderCard(true);
  selected.onPointerDown(touch());
  selected.onPointerUp(touch());
  selected.onClick();
  assert.deepEqual(selects, ["bot_a", null]);
});

test("a tap after a hold is a normal tap again", () => {
  const card = renderCard();
  card.onPointerDown(touch());
  mock.timers.tick(500);
  card.onPointerUp(touch());
  card.onClick();
  card.onPointerDown(touch());
  card.onPointerUp(touch());
  card.onClick();
  assert.deepEqual(selects, ["bot_a"]);
});

test("Android's contextmenu during a hold is silenced; the hold opens the card once", () => {
  const card = renderCard();
  card.onPointerDown(touch());
  const menu = contextMenu();
  card.onContextMenu(menu.event);
  assert.equal(menu.prevented(), true);
  assert.deepEqual(requests, []);
  mock.timers.tick(500);
  assert.equal(requests.length, 1);
});

test("desktop right-click opens the card and suppresses the native menu", () => {
  const card = renderCard();
  card.onPointerDown(touch({ pointerType: "mouse", button: 2 }));
  const menu = contextMenu();
  card.onContextMenu(menu.event);
  assert.deepEqual(requests, [{ slug: "bot_a", el }]);
  assert.equal(menu.prevented(), true);
  mock.timers.tick(1000);
  assert.equal(requests.length, 1, "a mouse press never arms the hold");
});

test("with no bot list mounted, right-click keeps the native menu", () => {
  railMounted = false;
  const card = renderCard();
  const menu = contextMenu();
  card.onContextMenu(menu.event);
  assert.equal(requests.length, 1);
  assert.equal(menu.prevented(), false);
});

// TASK-1754: the task beside the bot.
function cardMarkup(working: boolean, current?: Parameters<typeof FleetCard>[0]["current"]): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
    <FleetCard
      bot={{ slug: "bot_a", name: "Bot A", avatar: "🤖", color: "sky" } as unknown as Parameters<typeof FleetCard>[0]["bot"]}
      palette={derivePalette("#38bdf8")}
      working={working}
      count={0}
      on={false}
      dimmed={false}
      onSelect={() => {}}
      current={current}
    />
    </QueryClientProvider>,
  );
}
const onTask = (running: boolean) => ({
  task: { id: "t1", shortId: "TASK-7", title: "Fix the thing", status: "IN_PROGRESS" },
  source: "delivery" as const, running, at: null,
});

test("a working bot shows its running turn's task in full", () => {
  const html = cardMarkup(true, onTask(true));
  assert.match(html, /TASK-7/);
  assert.match(html, /Fix the thing/);
  assert.match(html, /working on now/);
  assert.doesNotMatch(html, /opacity-55/);
});

test("an idle bot shows its last turn's task dimmed", () => {
  const html = cardMarkup(false, onTask(false));
  assert.match(html, /last worked on/);
  assert.match(html, /opacity-55/);
});

test("an unconfirmed turn is not shown as current work", () => {
  assert.doesNotMatch(cardMarkup(false, onTask(true)), /TASK-7/);
  assert.doesNotMatch(cardMarkup(false), /data-task-tag/);
});

test("TASK-2582: one executing contributor, separate from 39 cards owned by an idle bot", () => {
  const bots = [
    { slug: "owner", name: "Owner", avatar: "🤖", color: "sky" },
    { slug: "contributor", name: "Contributor", avatar: "🤖", color: "sky" },
  ] as unknown as Parameters<typeof BoardFleet>[0]["bots"];
  const markup = (executing: string[] | null, activityLoading = false) => renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <BoardFleet bots={bots} colorMap={{}} assigned={new Map([["owner", 39]])} selected={null}
        onSelect={() => {}} tasks={{ contributor: onTask(true) }} executing={executing} activityLoading={activityLoading} />
    </QueryClientProvider>,
  );
  const loading = markup(null, true);
  assert.match(loading, /Checking activity/);
  assert.doesNotMatch(loading, /Activity unavailable|0 executing|>Idle<|working on now/);
  assert.match(markup(["contributor"]), /1 executing.*Contributor.*Working.*working on now.*Owner.*Idle.*39 owned/);
  assert.match(markup([]), /0 executing/);
  const unknown = markup(null);
  assert.match(unknown, /Activity unavailable/);
  assert.doesNotMatch(unknown, /0 executing|>Idle<|working on now/);
});
