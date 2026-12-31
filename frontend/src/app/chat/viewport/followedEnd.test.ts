import assert from "node:assert/strict";
import test from "node:test";

import { isAtFollowedEnd, queueBelowFollowedEnd, stripLimit } from "./followedEnd";
import { getChatScrollBottomDistance, resolveChatScrollSnapshot, type ChatScrollSnapshot } from "./scrollSnapshot";

const FOLLOWING: ChatScrollSnapshot = { mode: "following", isAtBottom: true, bottomDistance: 0 };
const LOCKED: ChatScrollSnapshot = { mode: "locked", isAtBottom: false, bottomDistance: 400 };
/** Pane 600, content 3000, 1000 of queue below the followed end: it rests at 1400. */
const at = (scrollTop: number, queueBelow = 1000) => ({ scrollTop, scrollHeight: 3000, clientHeight: 600, queueBelow });

test("a strip that fits its share leaves the true bottom as the followed end", () => {
  assert.equal(queueBelowFollowedEnd(200, 0, 3000, 600), 0);
  assert.equal(queueBelowFollowedEnd(0, 0, 3000, 600), 0);
  assert.equal(queueBelowFollowedEnd(1200, 0, 3000, 600), 1200 - stripLimit(600));
});

test("what Show more opened is always past the followed end", () => {
  assert.equal(queueBelowFollowedEnd(200, 700, 3000, 600), 700);
  assert.equal(queueBelowFollowedEnd(400, 700, 3000, 600), 780);
});

test("the strip leaves the reply the larger part of a tall chat and some of a short one", () => {
  assert.equal(stripLimit(900), 450);
  assert.equal(stripLimit(500), 320);
  assert.equal(stripLimit(300), 204);
  assert.equal(stripLimit(110), 55);
});

test("a short transcript never asks for a negative scroll position", () => {
  assert.equal(queueBelowFollowedEnd(500, 0, 550, 600), 0);
  assert.equal(queueBelowFollowedEnd(900, 300, 700, 600), 100);
});

test("scrolling past the followed end reads the queue, however small the move", () => {
  for (const top of [1410, 1450, 1900, 2400]) {
    assert.equal(resolveChatScrollSnapshot({ geometry: at(top), previousSnapshot: FOLLOWING, userIntent: true }).mode, "locked", `${top}`);
    assert.equal(resolveChatScrollSnapshot({ geometry: at(top), previousSnapshot: LOCKED, userIntent: true }).mode, "locked", `${top}`);
  }
});

test("coming back down to the followed end follows again", () => {
  assert.equal(resolveChatScrollSnapshot({ geometry: at(1350), previousSnapshot: LOCKED, userIntent: true }).mode, "following");
  assert.equal(isAtFollowedEnd(at(1400), 100), true);
  assert.equal(getChatScrollBottomDistance(at(1400)), 0);
});

test("the bottom of a queue that runs on is not the end: that reader is never pulled back", () => {
  assert.equal(isAtFollowedEnd(at(2400), 100), false);
  assert.equal(isAtFollowedEnd(at(1900), 100), false);
  assert.equal(isAtFollowedEnd(at(2400, 0), 100), true);
});
