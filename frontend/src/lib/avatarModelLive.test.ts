import assert from "node:assert/strict";
import test from "node:test";
import { relayWindowFrame } from "@/app/chat/stream/windowRelays";
import { AVATAR_MODEL_CHANGED_WINDOW_EVENT, avatarToFollow, parseAvatarModelChanged } from "./avatarModelLive";

const models = [{ path: "/models/A.vrm" }, { path: "/models/B.vrm" }];

test("an open viewer follows a newly saved avatar once", () => {
  assert.equal(avatarToFollow("/models/B.vrm", "/models/A.vrm", models, true), "/models/B.vrm");
  assert.equal(avatarToFollow("/models/B.vrm", "/models/B.vrm", models, true), null);
  assert.equal(avatarToFollow("", "/models/A.vrm", models, true), null);
});

test("an avatar this install doesn't have is not followed", () => {
  assert.equal(avatarToFollow("/models/C.vrm", "/models/A.vrm", models, true), null);
  assert.equal(avatarToFollow("/models/C.vrm", "/models/A.vrm", models, false), "/models/C.vrm", "the real list isn't in yet");
});

test("the server's frame reaches the page as a window event", () => {
  const target = new EventTarget();
  const original = globalThis.window;
  Object.assign(globalThis, { window: target });
  let seen: string | null = null;
  target.addEventListener(AVATAR_MODEL_CHANGED_WINDOW_EVENT, (e) => { seen = parseAvatarModelChanged((e as CustomEvent).detail); });
  try {
    assert.equal(relayWindowFrame({ _type: "avatar_model_changed", modelPath: "/models/B.vrm" } as { _type: string }), true);
    assert.equal(seen, "/models/B.vrm");
    assert.equal(parseAvatarModelChanged({ _type: "avatar_model_changed" }), null);
  } finally {
    Object.assign(globalThis, { window: original });
  }
});
