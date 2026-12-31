// TASK-4564: saved settings that name a bot follow a change of its ID.
import assert from "node:assert/strict";
import { test } from "node:test";
import { LOOK_AT_PREF_KEY } from "./lookAt";
import { ACCOUNT_PREF_KEYS as KEYS, timelineRangePrefKey } from "./prefKeys";
import { renamedPreferences } from "./renamedBotPreferences";

test("every kind of saved setting moves, and only what names the bot", () => {
  const changes = renamedPreferences({
    [KEYS.selectedBot]: "old",
    [KEYS.hiddenBots]: ["other"],
    [KEYS.botOrder]: ["a", "old", "older"],
    [KEYS.voiceSpeeds]: { old: 1.2, new: 0.9, a: 1 },
    [KEYS.avatarPins]: { old: "/models/old.vrm" },
    [KEYS.boardView]: { bot: "old", q: "old" },
    [LOOK_AT_PREF_KEY]: { items: [
      { title: "old", setBy: "old", link: "/chat/old?message=1" },
      { setBy: "a", link: "/chat/older" },
    ] },
    [timelineRangePrefKey("old")]: { kind: "recent", days: 30 },
    [KEYS.notificationPlacement]: "old",
  }, "old", "new");
  assert.deepEqual(changes, {
    [KEYS.selectedBot]: "new",
    [KEYS.botOrder]: ["a", "new", "older"],
    [KEYS.voiceSpeeds]: { new: 1.2, a: 1 },
    [KEYS.avatarPins]: { new: "/models/old.vrm" },
    [KEYS.boardView]: { bot: "new", q: "old" },
    [LOOK_AT_PREF_KEY]: { items: [
      { title: "old", setBy: "new", link: "/chat/new?message=1" },
      { setBy: "a", link: "/chat/older" },
    ] },
    [timelineRangePrefKey("old")]: undefined,
    [timelineRangePrefKey("new")]: { kind: "recent", days: 30 },
  });
  assert.deepEqual(renamedPreferences({ [KEYS.botOrder]: ["a"], [KEYS.voiceOverrides]: null }, "old", "new"), {});
});
