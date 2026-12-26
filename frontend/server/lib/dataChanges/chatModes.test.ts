import assert from "node:assert/strict";
import { test } from "node:test";
import { chatModesLayout } from "./chatModes";
import { DEFAULT_MAIN_MENU } from "@/lib/navigation/main";
import { TASK_2174_MAIN_MENU } from "./layout2174";
import { migrateSavedMenu } from "./menuConversions";
import { CHAT_MODES_MIGRATION_SEEN_KEY } from "./chatModes";
import { isMainMenuGroup } from "@/lib/navigation/types";
import type { MainMenuConfig, MainMenuEntryConfig } from "@/lib/navigation/types";

const keyOf = (entry: MainMenuEntryConfig) => !isMainMenuGroup(entry) && entry.target.kind === "DESTINATION" ? entry.target.destinationKey : entry.id;
const kids = (menu: MainMenuConfig, id: string) => {
  const entry = menu.items.find((item) => item.id === id)!;
  return (isMainMenuGroup(entry) ? entry.children : entry.children ?? []).map(keyOf);
};

test("default menu: Chat has the ways to chat and review views; setup lives in Settings", () => {
  assert.deepEqual(kids(DEFAULT_MAIN_MENU, "main-chat").filter((key) => key !== "chat.history" && key !== "ops.turn-logs").sort(), ["avatar", "chat"]);
  assert.ok(kids(DEFAULT_MAIN_MENU, "main-chat").includes("ops.turn-logs"));
  const settings = kids(DEFAULT_MAIN_MENU, "main-tools-settings");
  assert.equal(settings[settings.indexOf("voice.voices") + 1], "voice.mixer");
  assert.ok(settings.includes("avatar.animations"));
  assert.ok(!kids(DEFAULT_MAIN_MENU, "main-ops").includes("ops.turn-logs"));
});

test("saved menus migrate once, idempotently, and keep an admin's later arrangement", () => {
  const once = migrateSavedMenu("main", structuredClone(TASK_2174_MAIN_MENU));
  assert.deepEqual(migrateSavedMenu("main", once), once);
  assert.deepEqual(chatModesLayout(once), once);
  const labels = JSON.stringify(once);
  assert.ok(labels.includes('"label":"Text"') && !labels.includes('"label":"Viewer"') && labels.includes('"label":"Avatar settings"'));
  // An admin who moves Voices back to Chat after saving keeps it there.
  const custom = structuredClone(once);
  assert.deepEqual(migrateSavedMenu("main", custom, [CHAT_MODES_MIGRATION_SEEN_KEY]).items.length, custom.items.length);
});

test("pages stay put when their destination section isn't in the bar", () => {
  const menu: MainMenuConfig = { items: [
    { id: "c", target: { kind: "DESTINATION", destinationKey: "chat" }, children: [{ id: "v", target: { kind: "DESTINATION", destinationKey: "voice.voices" } }] },
  ] };
  const out = chatModesLayout(menu);
  assert.deepEqual(kids(out, "c"), ["voice.voices", "ops.turn-logs"]);
});
