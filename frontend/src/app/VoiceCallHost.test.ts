import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = readFileSync(new URL("./VoiceCallHost.tsx", import.meta.url), "utf8");

// TASK-2428: the call voice is derived from the call's bot, not applied by an
// effect. While a call is up activeCallBot is pinned to callBot; after hangup
// it falls back to selectedBot, so a bot change mid-call takes effect then.
test("call voice follows the pinned call bot and the selected bot after hangup", () => {
  assert.ok(source.includes("const activeCallBot = callBot ?? selectedBot;"), "call pin falls back to selected bot");
  assert.match(source, /useChatVoiceControls\(activeCallBot, botVoice\(callBotRecord\)\.voice/, "voice comes from the call bot's per-bot voice");
  assert.ok(
    source.includes("realtimeVoiceArgs(callVoice.effectiveVoiceId, callVoice.voices)"),
    "call sends that same effective voice, resolved to realtime args",
  );
  assert.ok(!source.includes("prevSelectedBotRef"), "no separate bot-swap effect remains");
});

test("the host renders no UI; chat's composer and call bar are the call surface", () => {
  assert.match(source, /\n {2}return null;\n\}\n$/);
});
