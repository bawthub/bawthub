import assert from "node:assert/strict";
import { test } from "node:test";
import { persistablePresetId, shouldAdoptCreatedPreset } from "./presetIds";

const request = { modelPath: "models/a.vrm", tempId: "temp_1" };

test("delayed POST: adopts the server id while the temp preset is still selected", () => {
  assert.equal(shouldAdoptCreatedPreset({ modelPath: "models/a.vrm", activePresetId: "temp_1" }, request), true);
});

test("delayed POST: ignores the server id after the user picked another preset", () => {
  assert.equal(shouldAdoptCreatedPreset({ modelPath: "models/a.vrm", activePresetId: "p_other" }, request), false);
  assert.equal(shouldAdoptCreatedPreset({ modelPath: "models/a.vrm", activePresetId: null }, request), false);
});

test("delayed POST: ignores the server id after a model switch", () => {
  assert.equal(shouldAdoptCreatedPreset({ modelPath: "models/b.vrm", activePresetId: "temp_1" }, request), false);
});

test("a temporary preset id is never saved; real ids and none pass through", () => {
  assert.equal(persistablePresetId("temp_1797444816533"), null);
  assert.equal(persistablePresetId("cmxqb9hnx000y0mqninv3v0va"), "cmxqb9hnx000y0mqninv3v0va");
  assert.equal(persistablePresetId(null), null);
  assert.equal(persistablePresetId(undefined), null);
});
