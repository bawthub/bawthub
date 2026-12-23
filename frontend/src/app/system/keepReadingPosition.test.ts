import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Window } from "happy-dom";
import { keepReadingPosition } from "./keepReadingPosition";

const window = new Window();
Object.assign(globalThis, { document: window.document, getComputedStyle: window.getComputedStyle.bind(window) });

const root = document.documentElement;
const room = (px: number) => root.style.setProperty("--ops-strip-offset", `${px}px`);
afterEach(() => { document.body.innerHTML = ""; room(0); });

function scroller(html: string, top: number): HTMLElement {
  document.body.innerHTML = `<section class="app-scroll-container">${html}</section>`;
  const el = document.querySelector<HTMLElement>("section")!;
  el.scrollTop = top;
  return el;
}

test("a page scrolled down keeps its place as the strip grows and goes (TASK-3752)", () => {
  const el = scroller("<div data-ops-page></div>", 400);
  keepReadingPosition(() => room(108));
  assert.equal(el.scrollTop, 508);
  // A shorter page clamps the position; the correction starts from before that.
  keepReadingPosition(() => { room(36); el.scrollTop = 450; });
  assert.equal(el.scrollTop, 436);
  keepReadingPosition(() => {});
  assert.equal(el.scrollTop, 436);
});

test("a page at its top moves with the strip, and chat never scrolls (TASK-3752)", () => {
  const top = scroller("<div data-ops-page></div>", 0);
  keepReadingPosition(() => room(108));
  assert.equal(top.scrollTop, 0);
  const chat = scroller("<div></div>", 400);
  keepReadingPosition(() => room(0));
  assert.equal(chat.scrollTop, 400);
});
