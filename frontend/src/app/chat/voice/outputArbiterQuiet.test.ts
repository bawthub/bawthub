/** TASK-4111: the speech queue says nothing when nothing changed. */
import assert from "node:assert/strict";
import test from "node:test";
import { rig } from "./outputArbiterRig";

test("a turn change with nothing to read announces nothing", () => {
  const r = rig();
  let announced = 0;
  r.arbiter.subscribe(() => { announced++; });
  r.arbiter.turnCame(); // a window going alone, seconds after every page load
  assert.equal(announced, 0);
});
