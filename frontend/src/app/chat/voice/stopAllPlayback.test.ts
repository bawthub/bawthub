import assert from "node:assert/strict";
import { test } from "node:test";
import { runAppAction } from "../../appActions/appActionStore";
import { useVoiceCallControls } from "../../voiceCallControls";
import { actionShortcutLabel, DEFAULT_ACTION_SHORTCUTS, isReservedShortcut, parsePlatformShortcutInput, shortcutEditorText } from "@/lib/navigation/shortcuts";
import { setSharedPlaybackStop } from "./stopAllPlayback";
import { useVoicePlaybackStore } from "./voicePlaybackStore";

test("stop-playback empties the queue before stopping players, and leaves idle ones alone", () => {
  const log: string[] = [];
  const player = (name: string, active: boolean) => ({ active, stop: () => { log.push(name); } });
  useVoicePlaybackStore.setState({
    stream: { alpha: { ...player("alpha", true), prime: () => {}, status: "idle" as never, error: null, speaking: false, getAnalyser: () => null, getSpokenText: () => null } },
    bubble: { beta: player("beta", true), gamma: player("gamma", false) },
  });
  const off = setSharedPlaybackStop(() => { log.push("queue"); });
  runAppAction("stop-playback");
  assert.deepEqual(log, ["queue", "alpha", "beta"]);
  off();
  useVoicePlaybackStore.setState({ stream: {}, bubble: {} });
  runAppAction("stop-playback");
  assert.equal(log.length, 3);
});

test("in a call it stops speech only while the bot is heard", () => {
  let stops = 0;
  useVoiceCallControls.setState({ controls: { stopTalking: () => { stops += 1; return true; } } as never, botSentence: "" });
  runAppAction("stop-playback");
  assert.equal(stops, 0, "a reply still being written is left alone");
  useVoiceCallControls.setState({ botSentence: "Hello there." });
  runAppAction("stop-playback");
  assert.equal(stops, 1);
  useVoiceCallControls.setState({ controls: null, botSentence: "" });
});

test("the default key is free, reads as a period and can be typed back in settings", () => {
  const chord = "mod+Period";
  assert.equal(isReservedShortcut(chord), false);
  assert.equal(actionShortcutLabel(DEFAULT_ACTION_SHORTCUTS, "stop-playback", "other"), "Ctrl+.");
  assert.equal(actionShortcutLabel(DEFAULT_ACTION_SHORTCUTS, "stop-playback", "mac"), "\u2318.");
  assert.equal(actionShortcutLabel([], "stop-playback", "other"), null);
  for (const platform of ["mac", "other"] as const) assert.equal(parsePlatformShortcutInput(shortcutEditorText(chord, platform), platform), chord);
});
