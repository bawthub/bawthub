import assert from "node:assert/strict";
import test from "node:test";
import type { PageInput } from "@/lib/pageHandoff";
import { FIELD_REST, pointerInput, typedInput } from "./pageInput";

const target = { getBoundingClientRect: () => ({ left: 100, top: 50, width: 200, height: 400 }) } as unknown as HTMLElement;
const at = (clientX: number, clientY: number, pointerType: "touch" | "mouse" = "touch", pointerId = 1) => ({ clientX, clientY, pointerType, pointerId, button: 0, currentTarget: target });

function hand(full: boolean) {
  const sent: PageInput[] = [];
  return { sent, types: () => sent.map(({ type }) => type).join(" "), hand: pointerInput((event) => sent.push(event), full) };
}

test("a tap reaches the page where it was made, as shares of the picture", () => {
  for (const full of [false, true]) {
    const { sent, hand: h } = hand(full);
    h.down(at(200, 150));
    assert.equal(sent.length, 0, "not before it can't be the start of a scroll");
    h.up(at(200, 150));
    assert.deepEqual(sent, [{ type: "down", x: 0.5, y: 0.25 }, { type: "up", x: 0.5, y: 0.25 }]);
  }
});

test("scrolling the chat over the picture sends the page nothing", () => {
  const { sent, hand: h } = hand(false);
  h.down(at(200, 150));
  h.move(at(202, 170));
  h.cancel(at(202, 170));
  assert.deepEqual(sent, []);
});

test("a scroll the browser is slow to take never becomes a press, and a tap that slips still is one", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { sent, types, hand: h } = hand(false);
  h.down(at(200, 150));
  h.move(at(201, 160));
  t.mock.timers.tick(1000);
  h.cancel(at(201, 160));
  assert.deepEqual(sent, []);
  h.down(at(200, 150));
  h.move(at(201, 160));
  h.up(at(201, 160));
  assert.equal(types(), "down up");
});

test("a slider is dragged from where it was touched, and let go outside the picture's edge", () => {
  const { sent, types, hand: h } = hand(false);
  h.down(at(120, 150));
  h.move(at(140, 151));
  h.move(at(180, 152));
  h.up(at(900, 152));
  assert.equal(types(), "down move move up");
  assert.deepEqual(sent[0], { type: "down", x: 0.1, y: 0.25 });
  assert.equal((sent[3] as { x: number }).x, 0.9999);
});

test("press and hold holds; a finger the browser takes away lets go", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { types, hand: h } = hand(false);
  h.down(at(200, 150));
  t.mock.timers.tick(250);
  assert.equal(types(), "down");
  h.cancel(at(200, 150));
  assert.equal(types(), "down up");
  h.down(at(200, 150));
  h.leave();
  t.mock.timers.tick(250);
  assert.equal(types(), "down up", "nothing after the picture went away");
});

test("a mouse presses at once; another button does nothing", () => {
  const { types, hand: h } = hand(false);
  h.down({ ...at(200, 150, "mouse"), button: 2 });
  h.move(at(210, 150, "mouse"));
  assert.equal(types(), "");
  h.down(at(200, 150, "mouse"));
  assert.equal(types(), "down");
});

test("two fingers scroll the page in full screen, without pressing on it", () => {
  const { sent, types, hand: h } = hand(true);
  h.down(at(200, 300));
  h.down(at(250, 300, "touch", 2));
  h.move(at(200, 220));
  h.move(at(250, 220, "touch", 2));
  h.up(at(200, 220));
  h.up(at(250, 220, "touch", 2));
  assert.equal(types(), "wheel wheel");
  assert.equal(sent.reduce((sum, event) => sum + (event as { dy: number }).dy, 0).toFixed(2), "0.20");
});

test("typing is what changed in the field: words a keyboard rewrites, deletes and paste", () => {
  const sent: PageInput[] = [];
  const typed = typedInput((event) => sent.push(event));
  const field = { value: "" } as HTMLInputElement;
  typed.rest(field);
  const write = (value: string, composing = false) => {
    sent.length = 0;
    field.value = value;
    typed.sync(field, composing);
    return sent.map((event) => event.type === "text" ? event.text : event.type === "key" ? `<${event.key}>` : "?").join("");
  };
  assert.equal(write(`${FIELD_REST}te`, true), "te");
  assert.equal(write(`${FIELD_REST}teh`, true), "h");
  assert.equal(write(`${FIELD_REST}the `), "<Backspace><Backspace>he ");
  assert.equal(write(`${FIELD_REST}the 👍`), "👍");
  assert.equal(write(`${FIELD_REST}the `), "<Backspace>");
  assert.equal(write(""), "<Backspace>".repeat(5));
  assert.equal(field.value, FIELD_REST, "there is always something left to delete");
  assert.equal(write(""), "<Backspace>");
  write(FIELD_REST + "x".repeat(1200));
  assert.deepEqual(sent.map((event) => event.type === "text" && event.text.length), [500, 500, 200]);
});

test("only keys the page takes are its own; the rest stay typing or the app's", () => {
  const sent: PageInput[] = [];
  const typed = typedInput((event) => sent.push(event));
  assert.deepEqual(["Enter", "Tab", "Escape", "a", "Backspace", "F5"].map((key) => typed.key(key)), [true, true, false, false, false, false]);
  assert.deepEqual(sent, [{ type: "key", key: "Enter" }, { type: "key", key: "Tab" }]);
});
