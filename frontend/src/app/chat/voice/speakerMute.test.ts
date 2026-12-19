import assert from "node:assert/strict";
import test from "node:test";
import { useSpeakerMuteStore } from "./speakerMute";

test("TASK-3490: mutes and unmutes one bot without touching others", () => {
  const { setMuted } = useSpeakerMuteStore.getState();
  setMuted("alpha", true);
  setMuted("beta", true);
  setMuted("alpha", false);
  assert.deepEqual(useSpeakerMuteStore.getState().mutedByBot, { beta: true });
});
