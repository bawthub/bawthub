import assert from "node:assert/strict";
import test from "node:test";
import { gateDialogCopy, gateTrapsBack } from "./UserGate";

test("the gate holds Back only while it blocks, not during the check on every load (TASK-1616 F9 r2)", () => {
  assert.equal(gateTrapsBack("checking"), false, "a reload must not add a history entry");
  assert.equal(gateTrapsBack("pick"), true);
  assert.equal(gateTrapsBack("error"), true);
  assert.equal(gateTrapsBack("ready"), false);
});

test("picker copy appears only when the gate is really asking for a user (TASK-1564)", () => {
  assert.equal(gateDialogCopy({ phase: "pick", discarded: false }).title, "Who are you?");
  assert.match(gateDialogCopy({ phase: "pick", discarded: true }).description, /no longer available/);
  const error = gateDialogCopy({ phase: "error", reason: "network" });
  assert.doesNotMatch(`${error.title} ${error.description}`, /who are you|pick a user/i, "a connection failure is not a logout");
});

test("a signed-in identity no user matches is reported as that, not as a picker (TASK-1564)", () => {
  const copy = gateDialogCopy({ phase: "error", reason: "identity" });
  assert.doesNotMatch(`${copy.title} ${copy.description}`, /who are you|pick a user/i);
  assert.match(copy.description, /signed in/);
});
