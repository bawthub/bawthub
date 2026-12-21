import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// TASK-2237 avatar settings/admin regressions.
const read = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8");

test("pending avatar settings are flushed (saved), not dropped, on switch and unmount", () => {
  const viewer = read("AvatarViewer.tsx");
  const flush = viewer.slice(viewer.indexOf("const flushPendingSave"), viewer.indexOf("const flushPendingSave") + 400);
  assert.match(flush, /pending\?\.\(\)/);
  assert.match(viewer, /useEffect\(\(\) => \(\) => flushPendingSave\(\), \[flushPendingSave\]\)/);
  const sw = viewer.slice(viewer.indexOf("const handleModelSwitch"), viewer.indexOf("const handleModelDeleted"));
  assert.match(sw, /flushPendingSave\(\)/);
  assert.match(viewer, /pendingSaveRef\.current = save;\s*saveTimerRef\.current = setTimeout\(save, 400\)/);
});

test("bone mapping Reset restores morph targets and model deselect clears the view", () => {
  const admin = read("BoneMappingAdmin.tsx");
  const reset = admin.slice(admin.indexOf("const handleReset"), admin.indexOf("setDirty(false)", admin.indexOf("const handleReset")));
  assert.match(reset, /setMorphTargets\(savedMapping\.morphTargets\)/);
  assert.match(reset, /setMorphTargets\(autoDetectMorphTargets\(boneData\)\)/);
  assert.match(admin, /queueMicrotask\(\(\) => loadModel\(selectedModel\)\)/);
  assert.doesNotMatch(admin, /if \(selectedModel\) queueMicrotask/);
});

test("a failed animation trigger save shows the error and restores the server row", () => {
  const triggers = read("AnimationTriggersAdmin.tsx");
  const save = triggers.slice(triggers.indexOf("const scheduleSave"), triggers.indexOf("const update = useCallback"));
  assert.match(save, /setError\(`\$\{trigger\.name\}: /);
  assert.match(save, /row\.id === trigger\.id \? serverRow : row/);
  assert.doesNotMatch(save, /will retry on next change/);
});

test("model dropdown ignores mousedown on its own trigger so the button can close it", () => {
  const toolbar = read("AvatarToolbar.tsx");
  assert.match(toolbar, /if \(triggerRef\?\.current\?\.contains\(target\)\) return;/);
  assert.match(toolbar, /ref=\{modelPickerTriggerRef\}/);
  assert.match(toolbar, /triggerRef=\{modelPickerTriggerRef\}/);
});

test("deleting the only avatar model falls back to the default list", () => {
  const store = read("useAvatarStore.ts");
  assert.match(store, /nextModels\.length > 0 \? nextModels : FALLBACK_MODELS/);
});

// TASK-3658: a missing or unloadable model falls back for this load only.
// Only an explicit pick (handleModelSwitch) may write the synced avatar choice.
const fallbackSource = read("AvatarViewer.tsx");

test("only the explicit model switch writes the synced avatar choice", () => {
  const writes = [...fallbackSource.matchAll(/setSelectedAvatarModel\(/g)].map((m) => m.index ?? 0);
  assert.equal(writes.length, 1, "setSelectedAvatarModel is called from exactly one place");
  const switchStart = fallbackSource.indexOf("const handleModelSwitch = useCallback(");
  const switchEnd = fallbackSource.indexOf("const handleModelDeleted = useCallback(");
  assert.ok(switchStart > 0 && switchEnd > switchStart, "handleModelSwitch is found");
  assert.ok(writes[0] > switchStart && writes[0] < switchEnd, "the one write is inside handleModelSwitch");
});

test("the missing-model and load-error fallbacks only change the model shown", () => {
  for (const marker of ["not found in available models", "failed to load, resetting to default"]) {
    const at = fallbackSource.indexOf(marker);
    assert.ok(at > 0, marker);
    const block = fallbackSource.slice(at, at + 900);
    assert.match(block, /setModelPath\(fallback\)/);
    assert.doesNotMatch(block, /setSelectedAvatarModel|prefs\.set\("avatar-model-path"/);
  }
});
