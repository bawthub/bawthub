import assert from "node:assert/strict";
import { test } from "node:test";
import { useNotificationStore } from "../../lib/notifications/useNotificationStore";
import { setDictating } from "../dictation/dictationTapGuard";
import { refuseMissedMicTap, sayCallBlocked } from "./callTapNotice";

const shown = () => useNotificationStore.getState().notifications.map((n) => n.message);

test("a refused call tap says why, one notice at a time", () => {
  assert.equal(refuseMissedMicTap("test", "harbor"), false);
  assert.deepEqual(shown(), []);

  setDictating("listening");
  assert.equal(refuseMissedMicTap("test", "harbor"), true);
  assert.equal(refuseMissedMicTap("test", "harbor"), true);
  assert.deepEqual(shown(), ["Dictation is on. Tap the mic to stop it, then call."]);

  // The pre-call card covers the mic and words it its own way.
  assert.equal(refuseMissedMicTap("test", "harbor", "Dictation is on. Tap Text instead."), true);
  assert.deepEqual(shown(), ["Dictation is on. Tap Text instead."]);

  setDictating("idle");
  assert.equal(refuseMissedMicTap("test", "harbor", "Dictation is on. Tap Text instead."), true);
  assert.deepEqual(shown(), ["Tap again to call."]);

  sayCallBlocked("End the side chat before starting a call.");
  assert.deepEqual(shown(), ["End the side chat before starting a call."]);
});
