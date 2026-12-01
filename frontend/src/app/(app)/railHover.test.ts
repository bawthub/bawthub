import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { CARD_LEAVE_CLOSE_MS, RAIL_HOVER_OPEN_MS, RAIL_LEAVE_CLOSE_MS, RailHover } from "./railHover";

// TASK-1591: a card opened by right-click on a board fleet card (or Home tile,
// task badge) stays a React child of its rail item, so the rail item's
// mouseenter/leave fire when the pointer enters/leaves the card. They used to
// re-anchor it to the rail after 300ms and close it on leave.

let events: string[];
let hover: RailHover;

beforeEach(() => {
  mock.timers.enable({ apis: ["setTimeout"] });
  events = [];
  hover = new RailHover({
    openAtRail: () => { events.push("openAtRail"); },
    close: () => { events.push("close"); },
  });
});
afterEach(() => mock.timers.reset());

/** Pointer enters the portalled card: React delivers the rail item's enter, then the card's. */
function enterCard() {
  hover.itemEnter();
  hover.cardEnter();
}
/** Pointer leaves the card to the page: the card's leave, then the rail item's. */
function leaveCard() {
  hover.cardLeave();
  hover.itemLeave();
}

test("an anchored card stays put when the pointer moves onto it", () => {
  hover.setAnchoredOpen(true);
  enterCard();
  mock.timers.tick(1000);
  assert.deepEqual(events, [], "no re-anchor to the rail, no close");
});

test("an anchored card isn't closed by the pointer leaving it", () => {
  hover.setAnchoredOpen(true);
  enterCard();
  leaveCard();
  mock.timers.tick(1000);
  assert.deepEqual(events, []);
});

test("a rail hover pending when the card opens anchored doesn't move it", () => {
  hover.itemEnter();
  hover.setAnchoredOpen(true);
  mock.timers.tick(RAIL_HOVER_OPEN_MS);
  assert.deepEqual(events, []);
});

test("rail hover opens the card beside the rail after the delay", () => {
  hover.itemEnter();
  mock.timers.tick(RAIL_HOVER_OPEN_MS - 1);
  assert.deepEqual(events, []);
  mock.timers.tick(1);
  assert.deepEqual(events, ["openAtRail"]);
});

test("leaving the rail before the delay never opens; after it closes on the grace period", () => {
  hover.itemEnter();
  hover.itemLeave();
  mock.timers.tick(1000);
  assert.deepEqual(events, ["close"], "never opens");

  events.length = 0;
  hover.itemEnter();
  mock.timers.tick(RAIL_HOVER_OPEN_MS);
  hover.itemLeave();
  mock.timers.tick(RAIL_LEAVE_CLOSE_MS - 1);
  assert.deepEqual(events, ["openAtRail"]);
  mock.timers.tick(1);
  assert.deepEqual(events, ["openAtRail", "close"]);
});

test("moving from the rail onto its hover card keeps it open; leaving the card closes it", () => {
  hover.itemEnter();
  mock.timers.tick(RAIL_HOVER_OPEN_MS);
  hover.itemLeave();
  hover.cardEnter();
  mock.timers.tick(1000);
  assert.deepEqual(events, ["openAtRail"]);
  hover.cardLeave();
  mock.timers.tick(CARD_LEAVE_CLOSE_MS);
  assert.deepEqual(events, ["openAtRail", "close"]);
});

test("touch devices get no hover card", () => {
  hover.setTouch(true);
  hover.itemEnter();
  mock.timers.tick(1000);
  assert.deepEqual(events, []);
});

test("cancel drops pending open and close timers", () => {
  hover.itemEnter();
  hover.cancel();
  hover.cardLeave();
  hover.cancel();
  mock.timers.tick(1000);
  assert.deepEqual(events, []);
});
