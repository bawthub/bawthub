import assert from "node:assert/strict";
import { test } from "node:test";
import { resetStyleControls, keepLocked, keepLockedControls, keepLockedStyle, loadLocks, lockKey, lockedDiffers, saveLocks, type LookState } from "./styleLocks";

const look = (over: Partial<LookState["materialOverrides"]> = {}, mesh: Record<string, boolean> = {}, morph: Record<string, number> = {}): LookState => ({
  meshVisibility: mesh,
  morphOverrides: morph,
  materialOverrides: { materialVisibility: {}, colorTints: {}, shininess: 30, ...over },
});

const current = look(
  { shininess: 80, styleControls: { blush: 0.7, "glow:off": 1, freckles: 0.2 }, modelControls: { Hat: 1, Coat: 2 }, colorTints: { "Body::Skirt": "#ff0000" }, materialVisibility: { "Body::Skirt": false } },
  { Jacket: false, Hair: true },
  { "Face::Smile": 0.5 },
);
const evening = look(
  { shininess: 10, styleControls: { blush: 0.1, freckles: 0.9 }, modelControls: { Coat: 0 }, colorTints: { "Body::Skirt": "#000000", "Body::Top": "#111111" } },
  { Jacket: true, Hair: false },
  {},
);

test("no locks: the preset applies unchanged", () => {
  assert.deepEqual(keepLocked(evening, current, new Set()), evening);
});

test("each locked setting keeps its value; everything else follows the preset", () => {
  const locks = new Set([lockKey.style("blush"), lockKey.style("glow"), lockKey.ctrl("Hat"), lockKey.mat("Body::Skirt"), lockKey.mesh("Jacket"), lockKey.morph("Face::Smile"), lockKey.shininess()]);
  const out = keepLocked(evening, current, locks);
  assert.equal(out.materialOverrides.shininess, 80);
  assert.deepEqual(out.materialOverrides.styleControls, { blush: 0.7, "glow:off": 1, freckles: 0.9 });
  assert.deepEqual(out.materialOverrides.modelControls, { Coat: 0, Hat: 1 });
  assert.deepEqual(out.materialOverrides.colorTints, { "Body::Skirt": "#ff0000", "Body::Top": "#111111" });
  assert.deepEqual(out.materialOverrides.materialVisibility, { "Body::Skirt": false });
  assert.deepEqual(out.meshVisibility, { Jacket: false, Hair: false });
  assert.deepEqual(out.morphOverrides, { "Face::Smile": 0.5 });
  assert.equal(lockedDiffers(current, evening, locks), true);
});

test("a locked setting that is at its default stays default (absent) after applying", () => {
  const out = keepLocked(evening, look(), new Set([lockKey.style("freckles"), lockKey.ctrl("Coat")]));
  assert.equal(out.materialOverrides.styleControls?.freckles, undefined);
  assert.deepEqual(out.materialOverrides.modelControls, {});
});

test("keepLocked does not mutate the preset", () => {
  const before = JSON.stringify(evening);
  keepLocked(evening, current, new Set([lockKey.style("blush"), lockKey.mesh("Jacket")]));
  assert.equal(JSON.stringify(evening), before);
});

test("lockedDiffers is false when locked values already match the preset", () => {
  assert.equal(lockedDiffers(current, evening, new Set([lockKey.ctrl("Missing")])), false);
});

test("group resets keep only locked entries", () => {
  const locks = new Set([lockKey.style("glow"), lockKey.ctrl("Hat")]);
  assert.deepEqual(keepLockedStyle(current.materialOverrides.styleControls, locks), { "glow:off": 1 });
  assert.deepEqual(keepLockedControls(current.materialOverrides.modelControls, locks), { Hat: 1 });
  assert.equal(keepLockedStyle(current.materialOverrides.styleControls, new Set()), undefined);
});

test("locks persist per model", () => {
  const mem = new Map<string, string>();
  const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) };
  saveLocks("a.vrm", new Set(["style:blush"]), storage);
  assert.deepEqual([...loadLocks("a.vrm", storage)], ["style:blush"]);
  assert.equal(loadLocks("b.vrm", storage).size, 0);
  saveLocks("a.vrm", new Set(), storage);
  assert.equal(mem.size, 0);
});

test("resetStyleControls clears only the given controls and keeps locked ones", () => {
  const values = { a: 0.2, "a:off": 1, b: 0.7, c: 0.4 };
  assert.deepEqual(resetStyleControls(values, [{ id: "a" }, { id: "c" }], new Set(["style:c"])), { b: 0.7, c: 0.4 });
  assert.equal(resetStyleControls({ a: 1 }, [{ id: "a" }], undefined), undefined);
});
