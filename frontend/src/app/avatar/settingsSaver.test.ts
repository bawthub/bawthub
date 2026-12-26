import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { DEFAULT_MATERIAL_OVERRIDES, type AvatarSettingsChange, type AvatarSettingsFields } from "@/lib/avatarSettings";
import { createSettingsSaver } from "./settingsSaver";

const at = (patch: Partial<AvatarSettingsFields> = {}): AvatarSettingsFields => ({
  meshVisibility: {}, morphOverrides: {}, materialOverrides: DEFAULT_MATERIAL_OVERRIDES,
  sceneSettings: {}, armSpaceOffset: 0, activePresetId: null, ...patch,
});

function setup(t: TestContext, results: boolean[] = []) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent: AvatarSettingsChange[] = [];
  const saver = createSettingsSaver(async (change) => { sent.push(change); return results.shift() ?? true; });
  return { saver, sent, wait: async () => { t.mock.timers.tick(400); await saver.flush(); } };
}

test("saves only edits, once, a moment after the last one", async (t) => {
  const { saver, sent, wait } = setup(t);
  saver.changed(at({ meshVisibility: { Hat: true } }), false); // loaded
  await wait();
  assert.deepEqual(sent, []);
  saver.changed(at({ meshVisibility: { Hat: true }, armSpaceOffset: 1 }), true);
  t.mock.timers.tick(399);
  saver.changed(at({ meshVisibility: { Hat: true }, armSpaceOffset: 2 }), true);
  t.mock.timers.tick(399);
  assert.deepEqual(sent, []);
  await wait();
  assert.deepEqual(sent, [{ armSpaceOffset: 2 }]);
});

test("switching away saves the pending edit; deleting the model drops it", async (t) => {
  const { saver, sent, wait } = setup(t);
  saver.changed(at(), false);
  saver.changed(at({ armSpaceOffset: 1 }), true);
  await saver.flush();
  assert.deepEqual(sent, [{ armSpaceOffset: 1 }]);
  saver.changed(at({ armSpaceOffset: 2 }), true);
  saver.drop();
  await wait();
  assert.equal(sent.length, 1);
});

test("a failed save goes out again with the next edit, a preset pick included", async (t) => {
  const { saver, sent, wait } = setup(t, [false, false]);
  saver.changed(at(), false);
  saver.changed(at({ armSpaceOffset: 1 }), true);
  await wait();
  saver.presetPicked();
  saver.changed(at({ armSpaceOffset: 1, sceneSettings: { fov: 20 } }), false); // not an edit, but the last one is still owed
  await wait();
  saver.changed(at({ armSpaceOffset: 1, sceneSettings: { fov: 40 } }), true);
  await wait();
  const look = { meshVisibility: {}, morphOverrides: {}, materialOverrides: DEFAULT_MATERIAL_OVERRIDES };
  assert.deepEqual(sent, [
    { armSpaceOffset: 1 },
    { armSpaceOffset: 1, ...look, merge: { sceneSettings: { fov: 20 } } },
    { armSpaceOffset: 1, ...look, merge: { sceneSettings: { fov: 40 } } },
  ]);
  saver.changed(at({ armSpaceOffset: 1, sceneSettings: { fov: 41 } }), true);
  await wait();
  assert.deepEqual(sent[3], { merge: { sceneSettings: { fov: 41 } } });
});

test("an edit already queued when a preset is picked again saves only itself", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent: AvatarSettingsChange[] = [];
  let finishFirst = () => {};
  const first = new Promise<boolean>((resolve) => { finishFirst = () => resolve(true); });
  const saver = createSettingsSaver((change) => {
    sent.push(change);
    return sent.length === 1 ? first : Promise.resolve(true);
  });
  saver.changed(at({ activePresetId: "p" }), false);
  saver.changed(at({ activePresetId: "p", armSpaceOffset: 1 }), true);
  t.mock.timers.tick(400); // in flight
  saver.changed(at({ activePresetId: "p", armSpaceOffset: 2 }), true);
  t.mock.timers.tick(400); // queued behind it
  saver.presetPicked();
  saver.changed(at({ activePresetId: "p", armSpaceOffset: 2, meshVisibility: { Hat: true } }), true);
  finishFirst();
  await saver.flush();
  assert.deepEqual(sent, [
    { armSpaceOffset: 1 },
    { armSpaceOffset: 2 },
    { meshVisibility: { Hat: true }, morphOverrides: {}, materialOverrides: DEFAULT_MATERIAL_OVERRIDES },
  ]);
});
