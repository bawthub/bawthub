import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { revealField } from "./revealField";

const win = new Window();
Object.assign(globalThis, { document: win.document, getComputedStyle: win.getComputedStyle.bind(win) });

/** A page `room` tall, scrolled to 0, with a field at `at`. */
function page(at: number, room: number, fieldHeight = 40) {
  document.body.innerHTML = `<div id="shell"><div data-typing-fold=""></div>
    <main style="overflow-y: auto"><input><div data-pinned-bar="" style="position: sticky"></div></main></div>`;
  const [shell, bar, scroller, field, pinned] = ["#shell", "[data-typing-fold]", "main", "input", "[data-pinned-bar]"]
    .map((selector) => document.querySelector<HTMLElement>(selector)!);
  const place = (el: HTMLElement, top: () => number, height: number) => {
    el.getBoundingClientRect = () => ({ top: top(), bottom: top() + height, height, left: 0, right: 390, width: 390 }) as DOMRect;
  };
  place(shell, () => 0, room);
  place(scroller, () => 0, room);
  place(bar, () => 0, 100);
  place(pinned, () => room - 60, 60);
  place(field, () => at - scroller.scrollTop, fieldHeight);
  Object.defineProperties(scroller, { scrollHeight: { value: 3000 }, clientHeight: { value: room } });
  return { shell, scroller, field, pinned };
}

test("a field behind the keyboard ends up between the top bars and the pinned buttons", () => {
  const f = page(700, 416);
  revealField(f.field, f.shell);
  const { top, bottom } = f.field.getBoundingClientRect();
  assert.ok(top >= 100 && bottom <= 356, `${top}-${bottom}`);
});

test("a field under the bars or the pinned buttons counts as hidden", () => {
  for (const at of [60, 340]) {
    const f = page(at, 416);
    f.scroller.scrollTop = 0;
    revealField(f.field, f.shell);
    assert.notEqual(f.scroller.scrollTop, 0, `field at ${at}`);
  }
});

test("a field that can be seen stays where it is", () => {
  const f = page(200, 416);
  revealField(f.field, f.shell);
  assert.equal(f.scroller.scrollTop, 0);
});

test("folded bars and buttons that scroll with the page take no room", () => {
  const f = page(10, 110);
  document.documentElement.dataset.typingShort = "page";
  f.pinned.style.position = "static";
  try {
    revealField(f.field, f.shell);
    assert.equal(f.scroller.scrollTop, 0);
  } finally { delete document.documentElement.dataset.typingShort; }
});

test("a field taller than the room follows the tapped line, not its own top", () => {
  const seen = page(-150, 416, 600);
  revealField(seen.field, seen.shell, 400);
  assert.equal(seen.scroller.scrollTop, 0, "the tapped line at 250 can be seen, so nothing moves");

  const hidden = page(50, 416, 600);
  revealField(hidden.field, hidden.shell, 500);
  const line = hidden.field.getBoundingClientRect().top + 500;
  assert.ok(line >= 114 && line <= 342, `the line tapped at 550 is at ${line}`);

  const typed = page(-150, 416, 600);
  revealField(typed.field, typed.shell, null);
  assert.equal(typed.scroller.scrollTop, 0, "typed in since: another keyboard height leaves it alone");

  const gone = page(900, 416, 600);
  revealField(gone.field, gone.shell, null);
  assert.ok(gone.field.getBoundingClientRect().top < 356, "unless none of it can be seen");
});
