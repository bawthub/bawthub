import { strict as assert } from "node:assert";
import { test } from "node:test";
import { HOME_BOT_MENU_GUTTER, HOME_BOT_MENU_WIDTH, placeHomeBotMenu } from "./homeBotMenuPlacement";

const tile = (left: number, top: number) => ({ left, top, right: left + 96, bottom: top + 110, width: 96 });

test("desktop: opens centered below the tile", () => {
  const p = placeHomeBotMenu(tile(500, 100), 160, { width: 1280, height: 800 });
  assert.equal(p.width, HOME_BOT_MENU_WIDTH);
  assert.equal(p.left, 500 + 48 - HOME_BOT_MENU_WIDTH / 2);
  assert.equal(p.top, 216);
});

test("narrow phone: menu stays inside the viewport at either edge", () => {
  const viewport = { width: 320, height: 640 };
  const leftEdge = placeHomeBotMenu(tile(0, 100), 160, viewport);
  assert.equal(leftEdge.left, HOME_BOT_MENU_GUTTER);
  const rightEdge = placeHomeBotMenu(tile(260, 100), 160, viewport);
  assert.equal(rightEdge.left + rightEdge.width, 320 - HOME_BOT_MENU_GUTTER);
  const tiny = placeHomeBotMenu(tile(0, 100), 160, { width: 240, height: 640 });
  assert.equal(tiny.width, 240 - HOME_BOT_MENU_GUTTER * 2);
});

test("flips above when there is no room below, and never leaves the screen", () => {
  const p = placeHomeBotMenu(tile(100, 500), 160, { width: 390, height: 700 });
  assert.equal(p.top, 500 - 6 - 160);
  const cramped = placeHomeBotMenu(tile(100, 40), 600, { width: 390, height: 640 });
  assert.ok(cramped.top >= HOME_BOT_MENU_GUTTER && cramped.top + 600 <= 640 - HOME_BOT_MENU_GUTTER + 1);
});
