import assert from "node:assert/strict";
import test from "node:test";
import { changeLabel, decisionMessage } from "./guidanceModel";

test("labels each guidance change kind", () => {
  assert.equal(changeLabel("added"), "New preference");
  assert.equal(changeLabel("reworded"), "Reworded");
  assert.equal(changeLabel("retired"), "Retire");
  assert.equal(changeLabel("evidence_changed"), "Support changed for");
  assert.equal(changeLabel("changed"), "Changed");
  assert.equal(changeLabel("removed"), "Remove");
});

test("a stale decision never claims a change", () => {
  assert.match(decisionMessage("stale"), /set aside\. Nothing changed/);
  assert.match(decisionMessage("approved"), /updated/);
  assert.match(decisionMessage("rejected"), /Nothing changed/);
});
