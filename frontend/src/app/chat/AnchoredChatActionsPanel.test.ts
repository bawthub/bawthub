import assert from "node:assert/strict";
import test from "node:test";
import { chatActionsMenuColumns, chatActionsMenuPosition } from "./AnchoredChatActionsPanel";

const viewport = { left: 0, top: 0, width: 375, height: 812, layoutHeight: 812 };

test("a 375px non-touch chat menu stays inside the viewport when its trigger is leftmost", () => {
  const position = chatActionsMenuPosition({ left: 55, right: 91, top: 730 }, viewport);
  assert.equal(position.left, 12);
  assert.equal(position.left + position.width, 332);
  assert.equal(position.bottom, 90);
  assert.equal(position.maxHeight, 710);
});

test("right-edge and split-pane triggers also clamp to the visible viewport", () => {
  const desktop = { ...viewport, width: 1440, height: 900, layoutHeight: 900 };
  assert.equal(chatActionsMenuPosition({ left: 1350, right: 1386, top: 800 }, desktop).left, 1066);
  assert.equal(chatActionsMenuPosition({ left: 475, right: 511, top: 800 }, desktop).left, 191);
  const shifted = { ...viewport, left: 100, width: 350 };
  assert.equal(chatActionsMenuPosition({ left: 110, right: 146, top: 730 }, shifted).left, 112);
});

test("inline submenus need room: columns follow viewport width and usable height", () => {
  const desktop = { left: 0, top: 0, width: 1280, height: 800, layoutHeight: 800 };
  assert.equal(chatActionsMenuColumns({ top: 740 }, desktop, 4), 4);
  assert.equal(chatActionsMenuColumns({ top: 740 }, { ...desktop, width: 1000 }, 4), 3);
  assert.equal(chatActionsMenuColumns({ top: 740 }, { ...desktop, width: 800 }, 4), 1); // two columns: too cramped
  assert.equal(chatActionsMenuColumns({ top: 740 }, { ...desktop, width: 600 }, 4), 1);
  assert.equal(chatActionsMenuColumns({ top: 400 }, desktop, 4), 1); // short window keeps the drill-in
  assert.equal(chatActionsMenuColumns({ top: 740 }, desktop, 3), 3);
  assert.equal(chatActionsMenuColumns({ top: 740 }, desktop, 2), 1);
  const wide = chatActionsMenuPosition({ left: 1200, right: 1236, top: 740 }, desktop, 4);
  assert.equal(wide.width, 560);
  assert.ok(wide.left >= 12 && wide.left + wide.width <= 1268);
  // TASK-2659: the wide menu centers on the composer column, not the trigger.
  const centered = chatActionsMenuPosition({ left: 1000, right: 1036, top: 740 }, desktop, 3, { left: 250, right: 1018 });
  assert.equal(centered.left + centered.width / 2, 634);
});

test("on a phone the menu centers on the composer and sits above its top row", () => {
  const phone = { left: 0, top: 0, width: 390, height: 844, layoutHeight: 844 };
  const composer = { left: 8, right: 382, top: 750 };
  const position = chatActionsMenuPosition({ left: 259, right: 295, top: 793 }, phone, 1, composer);
  assert.equal(position.width, 366);
  assert.equal(position.left + position.width / 2, 195);
  assert.equal(position.bottom, 844 - 750 + 8); // above the composer, not the trigger row
  assert.equal(position.maxHeight, 750 - 8 - 12);
});
