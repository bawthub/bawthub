import assert from "node:assert/strict";
import { test } from "node:test";
import { stopPlaybackForCall } from "./stopPlaybackForCall";
import { useVoicePlaybackStore } from "./voicePlaybackStore";

test("stops every active streaming and read-aloud player, leaves idle ones alone", () => {
  const stopped: string[] = [];
  const player = (name: string, active: boolean) => ({ active, stop: () => stopped.push(name) });
  useVoicePlaybackStore.setState({
    stream: { alpha: { ...player("alpha-stream", true), prime: () => {}, status: "idle" as never, error: null, speaking: false, getAnalyser: () => null, getSpokenText: () => null } },
    bubble: { alpha: player("alpha-bubble", true), beta: player("beta-bubble", false) },
  });
  stopPlaybackForCall();
  assert.deepEqual(stopped.sort(), ["alpha-bubble", "alpha-stream"]);
});
