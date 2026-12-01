import assert from "node:assert/strict";
import test from "node:test";
import type { LocalVideoGpuStatus } from "../_lib/mediaApi";
import { canRestoreVoice, ownerLabel } from "./GpuHandoffPanel";

const status = (fields: Partial<LocalVideoGpuStatus>) =>
  ({ owner: "voice", phase: "idle", pending_target: null, ...fields }) as LocalVideoGpuStatus;

test("asleep TTS reads as voice with TTS asleep, and offers no switch back", () => {
  const asleep = status({ owner: "asleep" });
  assert.equal(ownerLabel(asleep), "Voice (Moshi). Text-to-speech asleep, wakes on next use");
  assert.equal(canRestoreVoice(asleep), false);
});

test("TTS sleep, wake and restart phases name what is happening and offer no switch", () => {
  assert.match(ownerLabel(status({ phase: "tts_sleeping" })), /going to sleep/);
  assert.match(ownerLabel(status({ owner: "asleep", phase: "tts_waking" })), /Waking/);
  assert.match(ownerLabel(status({ phase: "tts_restarting" })), /Restarting/);
  for (const phase of ["tts_sleeping", "tts_waking", "tts_restarting"] as const) {
    assert.equal(canRestoreVoice(status({ owner: "asleep", phase })), false);
  }
  assert.equal(canRestoreVoice(status({ owner: "video" })), true);
});
