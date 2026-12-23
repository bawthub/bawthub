import assert from "node:assert/strict";
import { test } from "node:test";
import { useAvatarStore } from "./useAvatarStore";

// TASK-3817: an install without animation files must not be asked for any.
test("only clips the server lists are ever offered", async (t) => {
  assert.deepEqual(useAvatarStore.getState().animationClips, []);

  let clips: { name: string; path: string }[] = [];
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; return Response.json(clips); });

  await useAvatarStore.getState().fetchAnimations();
  assert.deepEqual(useAvatarStore.getState().animationClips, []);
  assert.equal(useAvatarStore.getState().animationsLoaded, true, "an empty list is an answer, not a failure");
  await useAvatarStore.getState().fetchAnimations();
  assert.equal(calls, 1);

  useAvatarStore.setState({ animationsLoaded: false });
  clips = [{ name: "Bow", path: "/models/animations/bow.fbx" }, { name: "Idle", path: "/models/animations/idle.fbx" }];
  await useAvatarStore.getState().fetchAnimations();
  assert.deepEqual(useAvatarStore.getState().animationClips.map((c) => c.name), ["Idle", "Bow"]);
});
