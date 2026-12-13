import assert from "node:assert/strict";
import { test } from "node:test";
import { Spring } from "./CreatureMotion";

// Speech beats kick the nod spring every ~0.3 s; at a slow frame rate the
// old Euler step grew without bound and turned the head right round.
for (const dt of [1 / 120, 1 / 60, 1 / 10, 0.25]) {
  test(`Spring stays bounded under repeated kicks at dt=${dt}`, () => {
    const s = new Spring(9);
    let max = 0;
    let sinceKick = 0;
    for (let t = 0; t < 30; t += dt) {
      sinceKick += dt;
      if (sinceKick >= 0.3) { s.kick(1.08); sinceKick = 0; }
      max = Math.max(max, Math.abs(s.step(dt)));
    }
    assert.ok(max < 0.2, `max ${max}`);
  });
}

test("Spring settles back to rest", () => {
  const s = new Spring(9);
  s.kick(1);
  for (let i = 0; i < 120; i++) s.step(1 / 60);
  assert.ok(Math.abs(s.x) < 1e-3);
});
