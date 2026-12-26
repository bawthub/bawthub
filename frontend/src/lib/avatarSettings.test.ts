import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_MATERIAL_OVERRIDES, applySettingsChange, parseSettingsChange, settingsChange, type AvatarSettingsFields,
} from "./avatarSettings";

const row: AvatarSettingsFields = {
  meshVisibility: { Dress: true, Hat: false },
  morphOverrides: { "Face::smile": 0.2 },
  materialOverrides: { ...DEFAULT_MATERIAL_OVERRIDES, colorTints: { "Dress::m": "#ffffff" }, modelControlsBase: "file" },
  sceneSettings: { fov: 30, bloom: { on: true, strength: 1 }, cameraPresets: [{ id: "a", name: "A" }, { id: "b", name: "B" }] },
  armSpaceOffset: 0,
  activePresetId: "p1",
};
const save = (saved: AvatarSettingsFields, base: AvatarSettingsFields, next: AvatarSettingsFields, whole = false): AvatarSettingsFields => {
  const change = settingsChange(base, next, whole);
  // Through JSON and the server's check, as a real save goes.
  const read = parseSettingsChange(JSON.parse(JSON.stringify({ modelPath: "/m.vrm", ...change })));
  assert.ok(typeof read !== "string", String(read));
  return { ...saved, ...applySettingsChange(saved, read) };
};

test("two pages opened on the same settings keep each other's edits", () => {
  const one = {
    ...row, meshVisibility: { ...row.meshVisibility, Hat: true },
    sceneSettings: { ...row.sceneSettings, fov: 45, cameraPresets: [{ id: "a", name: "Close" }, { id: "b", name: "B" }] },
  };
  const two = {
    ...row, meshVisibility: { ...row.meshVisibility, Dress: false }, morphOverrides: {}, armSpaceOffset: 3,
    sceneSettings: { ...row.sceneSettings, bloom: { on: true, strength: 2 }, cameraPresets: [{ id: "a", name: "A" }, { id: "c", name: "C" }] },
  };
  assert.deepEqual(save(save(row, row, one), row, two), {
    ...row,
    meshVisibility: { Dress: false, Hat: true },
    morphOverrides: {},
    armSpaceOffset: 3,
    sceneSettings: { fov: 45, bloom: { on: true, strength: 2 }, cameraPresets: [{ id: "a", name: "Close" }, { id: "c", name: "C" }] },
  });
});

test("nothing changed is no save, and any single edit round-trips", () => {
  assert.equal(settingsChange(row, structuredClone(row)), null);
  for (const edit of [
    { meshVisibility: { Dress: true } },
    { morphOverrides: { "Face::smile": 0.2, "Face::blink": 1 } },
    { materialOverrides: { ...row.materialOverrides, colorTints: {}, styleControls: { glow: 1 } } },
    { sceneSettings: {} },
    { armSpaceOffset: -2 },
    { activePresetId: null },
  ]) {
    const next = { ...row, ...edit };
    assert.deepEqual(save(row, row, next), next);
  }
});

test("a preset replaces the whole look, whether new or the one already on", () => {
  const otherPage = { ...row, meshVisibility: { Dress: false, Hat: true }, morphOverrides: { "Face::frown": 1 }, armSpaceOffset: 4 };
  const picked = { ...row, activePresetId: "p2" };
  assert.deepEqual(save(otherPage, row, picked), { ...picked, armSpaceOffset: 4 });
  assert.deepEqual(save(otherPage, row, row, true), { ...row, armSpaceOffset: 4 });
});

test("a look edit carries the menu base this page built on", () => {
  const change = settingsChange(row, { ...row, meshVisibility: { Dress: false, Hat: false } });
  assert.deepEqual(change, { merge: { meshVisibility: { Dress: false }, materialOverrides: { modelControlsBase: "file" } } });
  const first = applySettingsChange(null, change!);
  assert.deepEqual(first, { meshVisibility: { Dress: false }, materialOverrides: { ...DEFAULT_MATERIAL_OVERRIDES, modelControlsBase: "file" } });
});

test("a save the stored settings couldn't hold is refused", () => {
  for (const [body, problem] of [
    [null, /object/],
    [{ meshVisibility: { Dress: "yes" } }, /meshVisibility/],
    [{ materialOverrides: { shininess: "30" } }, /materialOverrides/],
    [{ armSpaceOffset: "1" }, /armSpaceOffset/],
    [{ merge: { morphOverrides: { smile: "big" } } }, /merge\.morphOverrides/],
    [{ merge: { sceneSettings: [] } }, /merge\.sceneSettings/],
  ] as const) assert.match(parseSettingsChange(body) as string, problem);
  assert.deepEqual(parseSettingsChange({ modelPath: "/m.vrm", activePresetId: null, merge: { morphOverrides: { smile: null } } }),
    { activePresetId: null, merge: { morphOverrides: { smile: null } } });
});
