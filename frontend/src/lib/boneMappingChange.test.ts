import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyBoneMappingChange, boneMappingChange, keepLaterEdits, parseBoneMappingChange, type BoneMappingFields,
} from "./boneMappingChange";

const start: BoneMappingFields = { mapping: { Hips: "Root", Head: "Skull", Neck: "Neck1" }, morphTargets: { mouthOpen: "a", blink: "b" } };
/** Through JSON and the server's check, as a real save goes. */
const save = (row: BoneMappingFields | null, from: BoneMappingFields, next: BoneMappingFields) => {
  const read = parseBoneMappingChange(JSON.parse(JSON.stringify(boneMappingChange(from, next))));
  assert.ok(typeof read !== "string", String(read));
  return applyBoneMappingChange(row, read);
};

test("two windows keep each other's edits, whether or not anything was saved before", () => {
  const one = { mapping: { Hips: "Root", Head: "Skull2" }, morphTargets: start.morphTargets };
  const two = { mapping: { ...start.mapping, Hips: "Pelvis" }, morphTargets: { mouthOpen: "c" } };
  for (const row of [start, null, { mapping: {}, morphTargets: start.morphTargets }]) {
    assert.deepEqual(save(save(row, start, one), start, two), {
      mapping: { Hips: "Pelvis", Head: "Skull2" }, morphTargets: { mouthOpen: "c" },
    });
  }
});

test("saving a guess unchanged stores it, and clearing everything stores nothing", () => {
  assert.deepEqual(save(null, start, start), start);
  assert.deepEqual(save(start, start, { mapping: {}, morphTargets: {} }), { mapping: {}, morphTargets: {} });
});

test("an edit made while saving stays on top of what was stored", () => {
  assert.deepEqual(keepLaterEdits({ a: "other", b: "1" }, { a: "0", b: "1" }, { a: "0", b: "2" }), { a: "other", b: "2" });
});

test("a malformed save is refused", () => {
  assert.equal(typeof parseBoneMappingChange(null), "string");
  assert.equal(typeof parseBoneMappingChange({ mapping: { Hips: "Root" } }), "string", "a whole map, not a change");
  assert.equal(typeof parseBoneMappingChange({ start, merge: { mapping: { Hips: 3 } } }), "string");
  assert.equal(typeof parseBoneMappingChange({ start, merge: {}, allBoneNames: [1] }), "string");
});
