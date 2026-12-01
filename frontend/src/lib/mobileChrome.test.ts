import assert from "node:assert/strict";
import test from "node:test";
import { chromeOffset } from "./mobileChrome";

test("the chrome moves 1:1 with the scroll, with no threshold to cross", () => {
  for (const scrollTop of [0, 1, 2, 5, 37.5, 164]) {
    assert.equal(chromeOffset(scrollTop, 1000, 165), scrollTop);
  }
});

test("the chrome stops once it has moved its own height", () => {
  assert.equal(chromeOffset(165, 1000, 165), 165);
  assert.equal(chromeOffset(900, 1000, 165), 165);
});

test("rubber-banding past either end does not move the chrome", () => {
  // iOS reports negative scrollTop when pulled past the top…
  assert.equal(chromeOffset(-40, 1000, 165), 0);
  // …and past the scroll range when pulled past the bottom of a short list.
  assert.equal(chromeOffset(80, 40, 165), 40);
});

test("a list that cannot scroll leaves the chrome in place", () => {
  assert.equal(chromeOffset(0, 0, 165), 0);
  assert.equal(chromeOffset(12, -5, 165), 0);
});

test("no chrome to move means no offset", () => {
  assert.equal(chromeOffset(300, 1000, 0), 0);
  assert.equal(chromeOffset(300, 1000, -10), 0);
});
