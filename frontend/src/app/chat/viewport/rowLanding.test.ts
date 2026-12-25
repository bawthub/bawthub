import assert from "node:assert/strict";
import test from "node:test";
import { rowLanding } from "./rowLanding";

const box = (top: number, bottom: number, clientHeight = 0) =>
  ({ clientHeight, getBoundingClientRect: () => ({ top, bottom }) }) as unknown as HTMLElement;

test("a row that fits is centered", () => {
  assert.deepEqual(rowLanding(box(0, 400, 400), box(500, 600)), { tall: false, delta: 350, height: 100 });
});

test("a row too tall to center lands on its start, just below the top", () => {
  assert.deepEqual(rowLanding(box(50, 450, 400), box(500, 2500)), { tall: true, delta: 434, height: 2000 });
});
