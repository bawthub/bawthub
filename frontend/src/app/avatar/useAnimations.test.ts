import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { animationClipsKey } from "./useAnimations";

test("clip key changes when clips arrive after the rig is ready", () => {
  assert.equal(animationClipsKey(undefined), animationClipsKey([]));
  assert.notEqual(animationClipsKey([]), animationClipsKey([{ name: "idle", path: "/a/idle.fbx" }]));
  assert.notEqual(animationClipsKey([{ name: "idle", path: "/a.fbx" }]), animationClipsKey([{ name: "idle", path: "/b.fbx" }]));
});

test("clip loader effect re-runs on clip-list changes", () => {
  const source = readFileSync(new URL("./useAnimations.ts", import.meta.url), "utf8");
  assert.match(source, /loadAnimationClips\(\);\s*return cleanup;\s*\}, \[meshMapVersion, setupDone, modelType, clipsKey\]\);/);
});
