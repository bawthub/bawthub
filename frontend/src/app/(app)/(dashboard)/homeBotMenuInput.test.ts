import { strict as assert } from "node:assert";
import { mock, test } from "node:test";
import { LongPressGesture, LONG_PRESS_DELAY_MS } from "@/app/(app)/longPress";
import { isContextMenuKey } from "./homeBotMenuPlacement";

// TASK-1668: the Home tile opens its menu from the keyboard, a mouse
// right-click (native contextmenu) or a touch hold; a swipe never does.

test("keyboard: Menu key and Shift+F10 open the menu; plain F10 and Enter don't", () => {
  assert.equal(isContextMenuKey({ key: "ContextMenu", shiftKey: false }), true);
  assert.equal(isContextMenuKey({ key: "F10", shiftKey: true }), true);
  assert.equal(isContextMenuKey({ key: "F10", shiftKey: false }), false);
  assert.equal(isContextMenuKey({ key: "Enter", shiftKey: false }), false);
});

const tile = {} as EventTarget;
const press = (extra: Partial<{ pointerType: string; clientX: number; clientY: number }> = {}) => ({
  pointerId: 1, pointerType: "touch", button: 0, clientX: 10, clientY: 10, currentTarget: tile, ...extra,
});

test("touch hold opens the menu and swallows the following tap", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const opened: unknown[] = [];
    const g = new LongPressGesture((el) => opened.push(el));
    g.down(press());
    mock.timers.tick(LONG_PRESS_DELAY_MS);
    assert.deepEqual(opened, [tile]);
    assert.equal(g.up({ pointerId: 1 }), true);
    assert.equal(g.consumeClick(), true, "the click after a hold must not open chat");
    assert.equal(g.consumeClick(), false, "the next tap is an ordinary tap");
  } finally { mock.timers.reset(); }
});

test("a horizontal swipe cancels the hold, so the strip scrolls and no menu opens", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const opened: unknown[] = [];
    const g = new LongPressGesture((el) => opened.push(el));
    g.down(press());
    g.move(press({ clientX: 40 }));
    mock.timers.tick(LONG_PRESS_DELAY_MS * 2);
    assert.equal(opened.length, 0);
    assert.equal(g.consumeClick(), false);
  } finally { mock.timers.reset(); }
});

test("a mouse press never arms the hold; right-click owns the mouse path", () => {
  const g = new LongPressGesture(() => assert.fail("mouse must not hold-open"));
  assert.equal(g.down(press({ pointerType: "mouse" })), false);
  assert.equal(g.active, false);
});
