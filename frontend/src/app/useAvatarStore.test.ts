import assert from "node:assert/strict";
import { test } from "node:test";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { DEFAULT_AVATAR_MODEL, useAvatarStore } from "./useAvatarStore";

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

test("a failed animation read is not an empty list, and the next good one clears it", async (t) => {
  useAvatarStore.setState({ animationsLoaded: false, animationClips: [] });
  let ok = false;
  t.mock.method(globalThis, "fetch", async () => ok ? Response.json([]) : new Response("", { status: 503 }));
  await useAvatarStore.getState().fetchAnimations();
  assert.equal(useAvatarStore.getState().animationsFailed, true);
  assert.equal(useAvatarStore.getState().animationsLoaded, false);
  ok = true;
  await useAvatarStore.getState().fetchAnimations();
  assert.equal(useAvatarStore.getState().animationsFailed, false);
  assert.equal(useAvatarStore.getState().animationsLoaded, true);
});

test("a forced look finds an avatar added after the list loaded; a refused rename keeps the name", async (t) => {
  let models = [{ name: "One", path: "/models/one.vrm", hasPhoto: false }];
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    if (init?.method === "PATCH") return Response.json({ error: "Invalid name" }, { status: 400 });
    calls++;
    return Response.json(models);
  });
  const store = useAvatarStore.getState();
  await store.fetchModels();
  models = [...models, { name: "Two", path: "/models/two.vrm", hasPhoto: false }];
  await store.fetchModels();
  assert.equal(calls, 1);
  await store.fetchModels(true);
  assert.deepEqual(useAvatarStore.getState().availableModels.map((m) => m.name), ["One", "Two"]);

  assert.equal(await store.renameModel("/models/one.vrm", "???"), null);
  assert.equal(useAvatarStore.getState().availableModels[0].name, "One");
  assert.equal(useNotificationStore.getState().notifications[0]?.message, "Invalid name");
});

test("deleting the only avatar leaves the default one listed", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({}));
  useAvatarStore.setState({ availableModels: [{ name: "Only", path: "/models/only.vrm", hasPhoto: false }] });
  assert.equal(await useAvatarStore.getState().deleteModel("/models/only.vrm"), true);
  assert.deepEqual(useAvatarStore.getState().availableModels.map((m) => m.path), [DEFAULT_AVATAR_MODEL]);
});
