import assert from "node:assert/strict";
import test from "node:test";
import { relayWindowFrame } from "@/app/chat/stream/windowRelays";
import { avatarToFollow, parseAvatarModelChanged } from "./avatarModelLive";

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
  let seen: unknown = null;
  target.addEventListener("app:avatar-model-changed", (e) => { seen = parseAvatarModelChanged((e as CustomEvent).detail); });
  try {
    assert.equal(relayWindowFrame({ _type: "avatar_model_changed", modelPath: "/models/B.vrm" } as { _type: string }), true);
    assert.deepEqual(seen, { scope: "default", modelPath: "/models/B.vrm" });
    assert.equal(parseAvatarModelChanged({ _type: "avatar_model_changed" }), null);
  } finally {
    Object.assign(globalThis, { window: original });
  }
});

test("a frame for one bot's pin or its avatar for now names the bot", () => {
  const frame = (more: object) => parseAvatarModelChanged({ _type: "avatar_model_changed", modelPath: "/models/B.vrm", ...more });
  assert.deepEqual(frame({ scope: "pin", bot: "a" }), { scope: "pin", bot: "a", modelPath: "/models/B.vrm" });
  assert.deepEqual(frame({ scope: "pin", bot: "a", modelPath: null }), { scope: "pin", bot: "a", modelPath: null });
  assert.deepEqual(frame({ scope: "now", bot: "a" }), { scope: "now", bot: "a", modelPath: "/models/B.vrm" });
  assert.equal(frame({ scope: "now" }), null, "never taken for the default");
  assert.equal(frame({ scope: "later", bot: "a" }), null);
});
