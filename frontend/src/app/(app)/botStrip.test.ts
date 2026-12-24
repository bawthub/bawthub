import assert from "node:assert/strict";
import test from "node:test";
import { botStripFaces, botStripNeighbour, botStripRoom, botStripWidth } from "./botStrip";

const at = (running: number, viewport: number, beside: "menu" | "jobs" | null = null) =>
  botStripFaces(running, botStripRoom(viewport, beside));

test("the strip alone shows eleven bots on a phone, then counts the rest", () => {
  assert.deepEqual(at(0, 390), { faces: 0, more: 0 });
  assert.deepEqual(at(11, 390), { faces: 11, more: 0 });
  assert.deepEqual(at(12, 390), { faces: 12, more: 0 });
  assert.deepEqual(at(16, 390), { faces: 11, more: 5 });
  assert.deepEqual(at(20, 1440), { faces: 20, more: 0 });
  assert.deepEqual(at(25, 1440), { faces: 19, more: 6 });
});

test("sharing a row, the strip never passes half of a phone", () => {
  assert.deepEqual(at(11, 390, "jobs"), { faces: 5, more: 6 });
  assert.deepEqual(at(11, 390, "menu"), { faces: 2, more: 9 });
  for (const width of [360, 390, 430]) for (const beside of ["jobs", "menu"] as const) for (let n = 0; n < 40; n++) {
    const { faces, more } = at(n, width, beside);
    assert.equal(faces + more, n);
    assert.ok(botStripWidth(faces + (more ? 1 : 0)) <= width / 2);
  }
});

test("a menu beside the strip outranks the jobs row", () => {
  assert.equal(botStripNeighbour({ minimized: true, neighbours: { menu: 0, jobs: 0 } }), null);
  assert.equal(botStripNeighbour({ minimized: true, neighbours: { menu: 0, jobs: 1 } }), "jobs");
  assert.equal(botStripNeighbour({ minimized: true, neighbours: { menu: 1, jobs: 1 } }), "menu");
});
