import assert from "node:assert/strict";
import test from "node:test";
import { placeFocused } from "@/lib/taskFocus";
import { pushOverlayEscape } from "@/lib/ui/overlayStack";
import { listenTopmostEscape } from "@/lib/ui/topmostEscape";
import { focusChipState, focusListEntries, focusOpForSlot, focusStep, optimisticFocusRank } from "./focusChipState";

test("an open unfocused task gets the Focus chip, only where it can be edited", () => {
  for (const status of ["QUEUED", "IN_PROGRESS", "BLOCKED", "BUG", "REVIEW"]) {
    assert.deepEqual(focusChipState(status, null, true), { kind: "focus" }, status);
    assert.deepEqual(focusChipState(status, undefined, true), { kind: "focus" }, status);
    assert.deepEqual(focusChipState(status, null, false), { kind: "none" }, status);
  }
});

test("a focused task shows its rank, with the menu only where it can be edited", () => {
  assert.deepEqual(focusChipState("QUEUED", 3, true), { kind: "rank", rank: 3, menu: true });
  assert.deepEqual(focusChipState("IN_PROGRESS", 1, false), { kind: "rank", rank: 1, menu: false });
});

test("finished tasks get no focus control", () => {
  for (const status of ["COMPLETED", "FAILED", "CANCELLED", "DELETED"]) {
    assert.deepEqual(focusChipState(status, null, true), { kind: "none" }, status);
    // A stale rank on a finished task (the server clears it) still shows nothing.
    assert.deepEqual(focusChipState(status, 2, true), { kind: "none" }, status);
  }
});

test("optimisticFocusRank prefers the board's placement, else what is knowable", () => {
  assert.equal(optimisticFocusRank(4, 2, { on: true, placement: "bottom" }), 4);
  assert.equal(optimisticFocusRank(null, 2, { on: false }), null);
  assert.equal(optimisticFocusRank(undefined, 3, { on: true, placement: "top" }), 1);
  assert.equal(optimisticFocusRank(undefined, 3, { on: false }), null);
  // Without the board the bottom is unknown: keep the current rank until the server answers.
  assert.equal(optimisticFocusRank(undefined, 3, { on: true, placement: "bottom" }), 3);
  assert.equal(optimisticFocusRank(undefined, null, { on: true }), null);
});

test("focusOpForSlot anchors to a neighbour and skips moves that change nothing", () => {
  const order = ["a", "b", "c", "d"];
  // c is at 2; the order without it is a, b, d.
  assert.deepEqual(focusOpForSlot(order, "c", 0), { on: true, placement: "before", anchorId: "a" });
  assert.deepEqual(focusOpForSlot(order, "c", 1), { on: true, placement: "after", anchorId: "a" });
  assert.equal(focusOpForSlot(order, "c", 2), null);
  assert.deepEqual(focusOpForSlot(order, "c", 3), { on: true, placement: "after", anchorId: "d" });
  assert.equal(focusOpForSlot(order, "c", 4), null);
  // Unfocused: every slot is a move.
  assert.deepEqual(focusOpForSlot(order, "x", 4), { on: true, placement: "after", anchorId: "d" });
  assert.deepEqual(focusOpForSlot([], "x", 0), { on: true });
  // The op lands the task where the slot said (the server's own placement).
  for (let slot = 0; slot <= 3; slot++) {
    const op = focusOpForSlot(order, "c", slot);
    if (op) assert.equal(placeFocused(order, "c", op)!.indexOf("c"), slot);
  }
});

test("focusListEntries hides the gaps beside the open task", () => {
  const { entries, slotAfterLast } = focusListEntries(["a", "b", "c", "d"], "b");
  assert.deepEqual(entries.map((e) => [e.id, e.current, e.slotBefore]), [
    ["a", false, 0], ["b", true, null], ["c", false, null], ["d", false, 2],
  ]);
  assert.equal(slotAfterLast, 3);
  assert.equal(focusListEntries(["a", "b"], "b").slotAfterLast, null);
  const unfocused = focusListEntries(["a", "b"], "x");
  assert.deepEqual(unfocused.entries.map((e) => e.slotBefore), [0, 1]);
  assert.equal(unfocused.slotAfterLast, 2);
});

test("focusStep moves one place and stops at the ends", () => {
  assert.deepEqual(focusStep(["a", "b", "c"], "b", -1), { on: true, placement: "before", anchorId: "a" });
  assert.deepEqual(focusStep(["a", "b", "c"], "b", 1), { on: true, placement: "after", anchorId: "c" });
  assert.equal(focusStep(["a", "b", "c"], "a", -1), null);
  assert.equal(focusStep(["a", "b", "c"], "c", 1), null);
  assert.equal(focusStep(["a", "b"], "x", 1), null);
});

test("Escape on the open focus list closes only the list, not the task popup under it", () => {
  // The list claims Escape in the capture phase (listenTopmostEscape). Node's
  // EventTarget has no capture phase, so registering it first models that.
  const win = new EventTarget();
  const closed: string[] = [];
  const escape = () => Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" });
  const stopList = listenTopmostEscape(win, () => closed.push("list"));
  win.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Escape") closed.push("task popup"); });
  // Below sm the list is a ViewportOverlay sheet, which also listens for Escape.
  const stopSheet = pushOverlayEscape(win, () => closed.push("sheet"));
  win.dispatchEvent(escape());
  assert.deepEqual(closed, ["list"]);
  // With the list closed, Escape reaches the popup again.
  stopList();
  stopSheet();
  win.dispatchEvent(escape());
  assert.deepEqual(closed, ["list", "task popup"]);
});
