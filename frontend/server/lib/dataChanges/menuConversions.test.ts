import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_NAVIGATION_PAYLOAD } from "@/lib/navigation/home";
import { activeMainSection, DEFAULT_MAIN_MENU, resolveMainMenu } from "@/lib/navigation/main";
import { sectionedMenu } from "@/lib/navigation/sections";
import { parseNavigationTarget } from "@/lib/navigation/targets";
import { destinationKeyOf as keyOf, isMainMenuGroup } from "@/lib/navigation/types";
import type { MainMenuConfig, MainMenuEntryConfig, MainMenuItemConfig } from "@/lib/navigation/types";
import { currentSeenKeys, withUnseenDefaults } from "@/lib/navigation/unseenDefaults";
import { CHAT_MODES_MIGRATION_SEEN_KEY, chatModesLayout } from "./chatModes";
import { TASK_2174_MAIN_MENU } from "./layout2174";
import { addReposPages, applyFinalLayout, applyLayoutMoves, LAYOUT_MIGRATION_SEEN_KEY, migrateMainMenu, migrateSavedMenu, migrateSeenKeys } from "./menuConversions";
import { convertedSnapshot } from "./savedMenus";

/** What the last release that recorded layouts in seenKeys wrote on a save. */
const SAVED_SEEN = [LAYOUT_MIGRATION_SEEN_KEY, CHAT_MODES_MIGRATION_SEEN_KEY, ...currentSeenKeys()];

const d = (id: string, destinationKey: string, extra: Partial<MainMenuItemConfig> = {}): MainMenuItemConfig =>
  ({ id, target: { kind: "DESTINATION", destinationKey }, ...extra });

/** A saved main menu in the pre-TASK-2174 shape (the live one, trimmed). */
function legacyMenu(toolsExtra: Partial<MainMenuItemConfig> = {}): MainMenuConfig {
  return {
    items: [
      d("main-home", "home", { matchExact: true }),
      d("main-chat", "chat"),
      d("main-tools", "tools", {
        ...toolsExtra,
        children: [
          d("main-tools-menu", "tools", { label: "Menu", matchExact: true }),
          d("main-tools-turn-logs", "tools.turn-logs"),
          d("main-tools-chat", "tools.chat", { label: "Chat" }),
          d("main-tools-memory", "tools.memory", { hidden: true }),
          d("main-tools-tts", "tools.tts"),
          d("main-tools-bots", "tools.bots"),
          d("main-tools-avatar", "tools.avatar", { activePath: "/tools/avatar" }),
          { id: "custom-link", target: { kind: "CUSTOM", customId: "c1" } },
          d("main-tools-settings", "settings", {
            label: "Prefs",
            children: [
              { id: "main-settings-group-personal", kind: "GROUP", label: "Personal", children: [d("main-settings-profile", "settings.profile")] },
              { id: "main-settings-group-ops", kind: "GROUP", label: "Operations", hidden: true, children: [d("main-settings-system", "settings.system")] },
            ],
          }),
        ],
      }),
      d("main-voice", "voice"),
      d("main-avatar", "avatar"),
    ],
  };
}

const ids = (entries: MainMenuEntryConfig[] = []) => entries.map((entry) => entry.id);
const find = (menu: MainMenuConfig, id: string) => menu.items.find((entry) => entry.id === id) as MainMenuItemConfig;

test("Tools children move to their sections with their overrides; Bots, Ops and Settings close the bar", () => {
  const menu = migrateMainMenu(legacyMenu());
  assert.deepEqual(ids(menu.items), ["main-home", "main-chat", "main-voice", "main-avatar", "main-bots", "main-ops", "main-tools-settings"]);
  assert.deepEqual(ids(find(menu, "main-bots").children), ["main-tools-bots", "main-tools-memory"]);
  assert.equal((find(menu, "main-bots").children![0] as MainMenuItemConfig).matchExact, true);
  assert.equal((find(menu, "main-bots").children![1] as MainMenuItemConfig).hidden, true);
  assert.deepEqual(ids(find(menu, "main-ops").children), ["main-tools-turn-logs", "custom-link", "main-settings-system"]);
  // A hidden Settings group hides its members once flattened.
  assert.equal((find(menu, "main-ops").children![2] as MainMenuItemConfig).hidden, true);
  const settings = find(menu, "main-tools-settings");
  assert.equal(settings.label, "Prefs");
  assert.deepEqual(ids(settings.children), ["main-settings-profile"]);
  assert.ok(!settings.children!.some(isMainMenuGroup));
  // Sections without a submenu gain their index link, then the moved pages.
  // Chat's defaults are now groups, so no index link is seeded here; the final
  // layout supplies Conversation as Chat's own page.
  assert.deepEqual(ids(find(menu, "main-chat").children), ["main-tools-chat"]);
  assert.equal(find(menu, "main-chat").children![0]!.label, "Chat");
  assert.deepEqual(ids(find(menu, "main-voice").children), ["main-tools-tts"]);
  const animations = find(menu, "main-avatar").children![1] as MainMenuItemConfig;
  assert.equal(keyOf(animations), "avatar.animations");
  assert.equal(animations.activePath, undefined);
});

test("migration is idempotent", () => {
  const once = migrateMainMenu(legacyMenu());
  assert.deepEqual(migrateMainMenu(once), once);
  assert.deepEqual(migrateMainMenu(DEFAULT_MAIN_MENU), DEFAULT_MAIN_MENU);
});

test("a hidden Tools hides Bots, Ops and Settings", () => {
  const menu = migrateMainMenu(legacyMenu({ hidden: true }));
  for (const id of ["main-bots", "main-ops", "main-tools-settings"]) assert.equal(find(menu, id).hidden, true);
});

test("removed items stay removed; never-shown pages are offered once", () => {
  const legacySeen = ["home", "chat", "voice", "avatar", "tools", "tools.raw", "tools.campus", "tools.chat", "tools.memory"];
  const seen = migrateSeenKeys("main", legacySeen);
  // Raw API was in Tools by default and the admin removed it: stays seen, so stays gone.
  assert.ok(seen.includes("ops.raw"));
  // Campus was launcher-only, so its new menu place is unseen.
  assert.ok(!seen.includes("bots.campus"));
  const merged = withUnseenDefaults("main", migrateSavedMenu("main", legacyMenu()), DEFAULT_MAIN_MENU, seen);
  const all = (entries: MainMenuEntryConfig[]): MainMenuEntryConfig[] => entries.flatMap((entry) => [entry, ...all(entry.children ?? [])]);
  const keys = all(merged.items).map(keyOf);
  assert.ok(!keys.includes("ops.raw"));
  assert.ok(keys.includes("bots.campus"));
  // The hidden Memory link is still exactly one hidden link.
  const memory = all(merged.items).filter((entry) => keyOf(entry) === "bots.memory");
  assert.equal(memory.length, 1);
  assert.equal((memory[0] as MainMenuItemConfig).hidden, true);
});

const allOf = (entries: MainMenuEntryConfig[] = []): MainMenuEntryConfig[] => entries.flatMap((entry) => [entry, ...allOf(entry.children ?? [])]);
const byId = (menu: MainMenuConfig, id: string) => allOf(menu.items).find((entry) => entry.id === id) as MainMenuItemConfig | undefined;

test("a hidden Tools or hidden Settings keeps the pages that move out of it hidden", () => {
  const menu = migrateMainMenu(legacyMenu({ hidden: true }));
  for (const id of ["main-tools-chat", "main-tools-tts", "main-tools-avatar"]) assert.equal(byId(menu, id)?.hidden, true, id);
  const legacy = legacyMenu();
  const settings = (legacy.items[2]!.children!.at(-1)) as MainMenuItemConfig;
  settings.hidden = true;
  settings.children!.push(d("main-settings-quotas", "settings.quotas"));
  const migrated = migrateMainMenu(legacy);
  assert.equal(byId(migrated, "main-settings-quotas")?.hidden, true);
  assert.equal(find(migrated, "main-tools-settings").hidden, true);
});

test("pages whose section was removed from the bar are kept under Ops", () => {
  const legacy = legacyMenu();
  legacy.items = legacy.items.filter((entry) => entry.id !== "main-avatar");
  const menu = migrateMainMenu(legacy);
  assert.ok(ids(find(menu, "main-ops").children).includes("main-tools-avatar"));
  assert.ok(!menu.items.some((entry) => entry.id === "main-avatar"));
});

test("a removed Bots link is not re-seeded (round trip through seen keys)", () => {
  const legacy = legacyMenu();
  legacy.items[2]!.children = legacy.items[2]!.children!.filter((entry) => entry.id !== "main-tools-bots");
  const legacySeen = ["home", "chat", "voice", "avatar", "tools", "tools.bots", "tools.memory"];
  const merged = withUnseenDefaults("main", migrateSavedMenu("main", legacy, legacySeen), DEFAULT_MAIN_MENU,
    migrateSeenKeys("main", legacySeen));
  assert.ok(!allOf(find(merged, "main-bots").children).some((entry) => keyOf(entry) === "bots"));
});

test("Tuning moves to /bots/tuning: saved rows rename, and a removed Tuning stays removed", () => {
  const saved = structuredClone(DEFAULT_MAIN_MENU);
  const bots = find(saved, "main-bots");
  bots.children = bots.children!.map((entry) => keyOf(entry) === "bots.tuning"
    ? { ...entry, target: { kind: "DESTINATION" as const, destinationKey: "settings.tuning" } } : entry);
  const seen = ["settings.tuning", "bots", "bots.tags"];
  assert.deepEqual(migrateSeenKeys("main", seen), ["bots.tuning", "bots", "bots.tags"]);
  const kept = migrateSavedMenu("main", saved, [...seen, LAYOUT_MIGRATION_SEEN_KEY]);
  assert.ok(allOf(find(kept, "main-bots").children).some((entry) => keyOf(entry) === "bots.tuning"));
  assert.ok(!JSON.stringify(kept).includes("settings.tuning"));
  bots.children = bots.children!.filter((entry) => keyOf(entry) !== "settings.tuning");
  const merged = withUnseenDefaults("main", migrateSavedMenu("main", saved, seen), DEFAULT_MAIN_MENU, migrateSeenKeys("main", seen));
  assert.ok(!allOf(merged.items).some((entry) => keyOf(entry) === "bots.tuning"), "the admin's removal sticks");
  assert.deepEqual(parseNavigationTarget({ kind: "DESTINATION", destinationKey: "settings.tuning" }),
    { kind: "DESTINATION", destinationKey: "bots.tuning" });
});

test("converting a pre-2174 snapshot (no seen keys) does not re-seed a removed Bots link", () => {
  const legacy = legacyMenu();
  legacy.items[2]!.children = legacy.items[2]!.children!.filter((entry) => entry.id !== "main-tools-bots");
  const restored = migrateSavedMenu("main", legacy);
  assert.ok(!allOf(find(restored, "main-bots").children).some((entry) => keyOf(entry) === "bots"));
  // A snapshot that kept the link still has it.
  assert.ok(allOf(find(migrateSavedMenu("main", legacyMenu()), "main-bots").children).some((entry) => keyOf(entry) === "bots"));
  // A stored revision treats a snapshot without seenKeys the same way.
  const revision = convertedSnapshot("main", { main: legacy, customDestinations: [] })!;
  assert.ok(!allOf(find(revision.main as typeof restored, "main-bots").children).some((entry) => keyOf(entry) === "bots"));
});

// Final layout: Voice and Avatar fold into Chat; the context pages move to Settings.
function postToolsMenu(extra: { voice?: Partial<MainMenuItemConfig> } = {}): MainMenuConfig {
  return {
    items: [
      d("main-home", "home"),
      d("main-chat", "chat", { children: [d("main-chat-conversation", "chat", { matchExact: true }), d("main-tools-chat", "chat.history", { label: "Chat" })] }),
      d("main-voice", "voice", { ...extra.voice, children: [d("main-voice-talk", "voice", { matchExact: true }), d("main-tools-tts", "voice.voices")] }),
      d("main-avatar", "avatar", {
        children: [
          d("main-avatar-viewer", "avatar", { label: "Viewer", matchExact: true }),
          d("main-tools-avatar", "avatar.animations", { label: "My animations", children: [d("nested", "ops.raw")] }),
        ],
      }),
      d("main-studio", "studio", { children: [d("main-studio-image", "studio.image")] }),
      d("main-bots", "bots", {
        children: [d("main-tools-bots", "bots", { matchExact: true }), d("main-tools-prompts", "bots.prompts", { hidden: true }), d("main-tools-memory", "bots.memory"), d("main-bots-campus", "bots.campus")],
      }),
      d("main-tools-settings", "settings", {
        children: [d("main-settings-profile", "settings.profile"), d("main-settings-models", "settings.models"), d("main-settings-context", "settings.context")],
      }),
    ],
  };
}

const groupsOf = (entry: MainMenuItemConfig) => (entry.children ?? []).map((child) =>
  isMainMenuGroup(child) ? `${child.label}: ${child.children.map((member) => member.label ?? member.id).join(", ")}` : `link ${child.id}`);

test("final layout: Chat holds Chat, Voice and Avatar; Settings holds AI and Context; Bots keeps Bots and Campus", () => {
  const menu = applyFinalLayout(postToolsMenu());
  assert.deepEqual(ids(menu.items), ["main-home", "main-chat", "main-studio", "main-bots", "main-tools-settings"]);
  assert.deepEqual(groupsOf(find(menu, "main-chat")), [
    "Chat: Conversation, main-tools-chat",
    "Voice: main-tools-tts",
    "Avatar: Viewer, My animations",
    // A saved Talk link to the retired voice page (TASK-2428) is not
    // regrouped; its key no longer resolves, so the menu drops it when read.
    "link main-voice-talk",
    // A link nested under one of those pages, in no group itself, is kept.
    "link nested",
  ]);
  assert.deepEqual(groupsOf(find(menu, "main-bots")), ["link main-tools-bots", "link main-bots-campus"]);
  assert.deepEqual(groupsOf(find(menu, "main-tools-settings")), [
    "link main-settings-profile",
    "AI: main-settings-models",
    "Context: main-tools-prompts, main-settings-context, main-tools-memory",
  ]);
  const context = find(menu, "main-tools-settings").children!.at(-1)!;
  assert.ok(isMainMenuGroup(context));
  assert.equal(context.children[0]!.hidden, true);
});

test("final layout runs once, hides pages of a hidden section, and keeps removed pages removed", () => {
  const once = applyFinalLayout(postToolsMenu());
  assert.deepEqual(applyFinalLayout(once), once);
  assert.deepEqual(migrateSavedMenu("main", once), chatModesLayout(addReposPages(sectionedMenu(once))));
  const hidden = applyFinalLayout(postToolsMenu({ voice: { hidden: true } }));
  const voice = find(hidden, "main-chat").children!.find((child) => child.id === "main-chat-group-voice")!;
  assert.ok(isMainMenuGroup(voice) && voice.children.every((page) => page.hidden));
  // Skills and Tags were not in the saved menu, so the Context group doesn't gain them.
  assert.ok(!JSON.stringify(once).includes("bots.skills"));
  const merged = withUnseenDefaults("main", once, DEFAULT_MAIN_MENU, migrateSeenKeys("main", ["bots.skills", "bots.tags", ...[...JSON.stringify(DEFAULT_MAIN_MENU).matchAll(/"destinationKey":"([^"]+)"/g)].map((m) => m[1]!)]));
  assert.ok(!JSON.stringify(merged).includes("bots.skills"));
  assert.equal((JSON.stringify(merged).match(/"kind":"GROUP"/g) ?? []).length, 5);
});

test("a pre-2174 menu reaches the flat, URL-owned layout through every migration", () => {
  const menu = migrateSavedMenu("main", legacyMenu());
  assert.ok(!ids(menu.items).includes("main-voice") && !ids(menu.items).includes("main-avatar"));
  assert.ok(!JSON.stringify(menu).includes('"kind":"GROUP"'), "no groups survive inside sections");
  const keys = (id: string) => (find(menu, id).children ?? []).map(keyOf);
  // TASK-3485: Chat keeps the ways to chat; voice setup moves to Settings.
  assert.ok(keys("main-chat").includes("avatar") && !keys("main-chat").includes("voice.voices"));
  assert.ok(keys("main-tools-settings").includes("voice.voices") && keys("main-tools-settings").includes("voice.mixer"));
  assert.ok(keys("main-bots").includes("bots.memory"));
  assert.ok(!JSON.stringify(find(menu, "main-tools-settings")).includes("bots.memory"));
  assert.ok(keys("main-chat").includes("ops.turn-logs") && !keys("main-ops").includes("ops.turn-logs"));
  assert.deepEqual(migrateSavedMenu("main", menu), menu);
});

test("a page filed under another section still lights the section owning its URL", () => {
  // A row-only menu (no normalisation): Prompts sits under Settings.
  const payload = { ...DEFAULT_NAVIGATION_PAYLOAD, main: structuredClone(TASK_2174_MAIN_MENU) };
  assert.equal(activeMainSection("/bots/prompts", resolveMainMenu(payload))?.id, "main-bots");
  // Without the owning section in the bar, the rows decide.
  const noBots = { ...payload, main: { items: payload.main.items.filter((entry) => entry.id !== "main-bots") } };
  assert.equal(activeMainSection("/bots/prompts", resolveMainMenu(noBots))?.id, "main-tools-settings");
});

test("final layout: pages leaving a hidden Bots stay hidden in Settings", () => {
  const base = postToolsMenu();
  const menu = applyFinalLayout({ ...base, items: base.items.map((entry) => entry.id === "main-bots" ? { ...entry, hidden: true } : entry) });
  const context = (find(menu, "main-tools-settings").children ?? []).find((entry) => entry.id === "main-settings-group-context");
  assert.ok(context && isMainMenuGroup(context));
  const hidden = Object.fromEntries(context.children.map((page) => [page.id, Boolean(page.hidden)]));
  assert.deepEqual(hidden, { "main-tools-prompts": true, "main-settings-context": false, "main-tools-memory": true });
});

test("final layout: a saved page labelled like its group gets its own name", () => {
  const base = postToolsMenu();
  const items = base.items.map((entry): MainMenuEntryConfig => entry.id === "main-chat"
    ? { ...entry, children: [d("main-tools-chat", "chat.history", { label: "Chat" })] } as MainMenuItemConfig
    : entry);
  const menu = applyFinalLayout({ ...base, items });
  const group = find(menu, "main-chat").children!.find((entry) => entry.id === "main-chat-group-chat");
  assert.ok(group && isMainMenuGroup(group));
  assert.deepEqual(group.children.map((page) => page.label ?? null).filter((label) => label === "Chat"), []);
  assert.equal(group.children.filter((page) => !isMainMenuGroup(page) && page.target?.kind === "DESTINATION" && page.target.destinationKey === "chat.history").length, 1);
});

test("final layout: a saved id ending in -index is a normal saved link", () => {
  const base = postToolsMenu();
  const items = base.items.map((entry): MainMenuEntryConfig => {
    if (entry.id === "main-voice") return { ...(entry as MainMenuItemConfig), children: [...(entry as MainMenuItemConfig).children!, d("user-shortcut-index", "ops.raw", { label: "Saved raw shortcut" })] };
    if (entry.id === "main-bots") return { ...(entry as MainMenuItemConfig), children: (entry as MainMenuItemConfig).children!.map((page) => page.id === "main-tools-prompts" ? { ...page, id: "my-prompts-index", label: "My prompts" } : page) };
    return entry;
  });
  const menu = applyFinalLayout({ ...base, items });
  const chat = find(menu, "main-chat");
  assert.ok(chat.children!.some((entry) => entry.id === "user-shortcut-index" && entry.label === "Saved raw shortcut"));
  const context = find(menu, "main-tools-settings").children!.find((entry) => entry.id === "main-settings-group-context");
  assert.ok(context && isMainMenuGroup(context) && context.children.some((page) => page.id === "my-prompts-index" && page.label === "My prompts"));
});

test("turn logs: an already-laid-out saved menu moves its row after History, once", () => {
  const before = structuredClone(TASK_2174_MAIN_MENU);
  const chat = before.items.find((entry) => entry.id === "main-chat") as MainMenuItemConfig;
  const group = chat.children!.find(isMainMenuGroup)!;
  group.children = group.children.filter((entry) => entry.id !== "main-tools-turn-logs");
  const ops = before.items.find((entry) => entry.id === "main-ops") as MainMenuItemConfig;
  ops.children = [...ops.children!, d("main-tools-turn-logs", "ops.turn-logs", { label: "My logs", hidden: true })];
  const after = applyLayoutMoves(before);
  const movedGroup = (after.items.find((entry) => entry.id === "main-chat") as MainMenuItemConfig).children!.find(isMainMenuGroup)!;
  assert.deepEqual(movedGroup.children.map((entry) => entry.id), ["main-chat-conversation", "main-chat-history", "main-tools-turn-logs"]);
  assert.equal((movedGroup.children[2] as MainMenuItemConfig).label, "My logs");
  assert.equal(movedGroup.children[2].hidden, true);
  assert.ok(!JSON.stringify(after.items.find((entry) => entry.id === "main-ops")).includes("ops.turn-logs"));
  assert.deepEqual(applyLayoutMoves(after), after);
  assert.ok(JSON.stringify(before).includes("My logs") && ops.children!.some((entry) => entry.id === "main-tools-turn-logs"), "input not mutated");
});

test("bot-specific pages: Tags and Defaults & tuning move to Bots in a laid-out saved menu", () => {
  const before = structuredClone(TASK_2174_MAIN_MENU);
  const bots = before.items.find((entry) => entry.id === "main-bots") as MainMenuItemConfig;
  const moving = bots.children!.filter((entry) => !isMainMenuGroup(entry) && ["main-bots-tags", "main-settings-tuning"].includes(entry.id));
  bots.children = bots.children!.filter((entry) => !moving.includes(entry));
  const settings = before.items.find((entry) => entry.id === "main-tools-settings") as MainMenuItemConfig;
  const [ai, context] = settings.children!.filter(isMainMenuGroup);
  ai.children.push({ ...(moving.find((entry) => entry.id === "main-settings-tuning") as MainMenuItemConfig), label: "Tuning" });
  context.children.push(moving.find((entry) => entry.id === "main-bots-tags") as MainMenuItemConfig);
  const after = applyLayoutMoves(before);
  const ids = (id: string) => ((after.items.find((entry) => entry.id === id) as MainMenuItemConfig).children ?? []).map((entry) => entry.id);
  assert.deepEqual(ids("main-bots"), ["main-tools-bots", "main-bots-campus", "main-bots-playground", "main-bots-tags", "main-settings-tuning"]);
  assert.ok(!JSON.stringify(after.items.find((entry) => entry.id === "main-tools-settings")).match(/settings\.tuning|bots\.tags/));
  assert.equal(JSON.stringify(after).includes('"Tuning"'), true);
  assert.deepEqual(applyLayoutMoves(after), after);
});

test("playground: a saved Chat › Playground row moves to Media, keeping its label", () => {
  const before = structuredClone(TASK_2174_MAIN_MENU);
  const bots = before.items.find((entry) => entry.id === "main-bots") as MainMenuItemConfig;
  bots.children = bots.children!.filter((entry) => entry.id !== "main-bots-playground");
  const chatGroup = (before.items.find((entry) => entry.id === "main-chat") as MainMenuItemConfig).children!.find(isMainMenuGroup)!;
  chatGroup.children = [...chatGroup.children, d("main-chat-playground", "chat.playground", { label: "Gifts" })];
  const after = migrateSavedMenu("main", before);
  const botsAfter = after.items.find((entry) => entry.id === "main-bots") as MainMenuItemConfig;
  assert.deepEqual(botsAfter.children!.map(keyOf), [
    "bots", "bots.campus", "bots.tags", "bots.tuning",
    "bots.prompts", "bots.memory", "bots.skills",
  ]);
  const playground = find(after, "main-studio").children!.find((entry) => keyOf(entry) === "bots.playground") as MainMenuItemConfig;
  assert.equal(playground.label, "Gifts");
  assert.ok(!JSON.stringify(after.items.find((entry) => entry.id === "main-chat")).includes("playground"));
  assert.deepEqual(migrateSavedMenu("main", after), after);
});

test("layout moves keep inherited hidden state", () => {
  const base = structuredClone(TASK_2174_MAIN_MENU);
  const chat = base.items.find((entry) => entry.id === "main-chat") as MainMenuItemConfig;
  const chatGroup = chat.children!.find(isMainMenuGroup)!;
  chatGroup.children = chatGroup.children.filter((entry) => entry.id !== "main-tools-turn-logs");
  const ops = base.items.find((entry) => entry.id === "main-ops") as MainMenuItemConfig;
  const turnLogs = d("main-tools-turn-logs", "ops.turn-logs");
  const findMoved = (menu: MainMenuConfig) => ((menu.items.find((entry) => entry.id === "main-chat") as MainMenuItemConfig).children!.find(isMainMenuGroup)!)
    .children.find((entry) => entry.id === "main-tools-turn-logs")!;

  const hiddenOps = structuredClone(base);
  Object.assign(hiddenOps.items.find((entry) => entry.id === "main-ops")!, { hidden: true, children: [...ops.children!, turnLogs] });
  assert.equal(findMoved(applyLayoutMoves(hiddenOps)).hidden, true);

  const hiddenRow = structuredClone(base);
  Object.assign(hiddenRow.items.find((entry) => entry.id === "main-ops")!, {
    children: [...ops.children!, { ...turnLogs, hidden: true, children: [d("nested-raw", "ops.raw", { label: "Nested" })] }],
  });
  const after = applyLayoutMoves(hiddenRow);
  assert.equal(findMoved(after).hidden, true);
  const nested = (after.items.find((entry) => entry.id === "main-ops") as MainMenuItemConfig).children!.find((entry) => entry.id === "nested-raw")!;
  assert.equal(nested.hidden, true);
});

test("layout moves are one-time: the admin's order inside a section sticks once saved", () => {
  const saved = structuredClone(DEFAULT_MAIN_MENU);
  const bots = saved.items.find((entry) => entry.id === "main-bots") as MainMenuItemConfig;
  bots.children = [...bots.children!].reverse();
  const after = migrateSavedMenu("main", saved, SAVED_SEEN);
  assert.deepEqual(after, saved, "a saved, already-normal menu reads back unchanged");
  // TASK-2168: pages follow their URL, so a cross-section move does not stick.
  const tags = bots.children.find((entry) => entry.id === "main-bots-tags")!;
  bots.children = bots.children.filter((entry) => entry !== tags);
  const ops = saved.items.find((entry) => entry.id === "main-ops") as MainMenuItemConfig;
  ops.children = [...ops.children!, tags];
  const moved = migrateSavedMenu("main", saved, SAVED_SEEN);
  assert.equal(find(moved, "main-bots").children!.at(-1)!.id, "main-bots-tags");
  assert.ok(!find(moved, "main-ops").children!.some((entry) => entry.id === "main-bots-tags"));
});

test("converting a revision saved after the layout moves keeps the admin's arrangement", () => {
  const saved = structuredClone(DEFAULT_MAIN_MENU);
  const bots = saved.items.find((entry) => entry.id === "main-bots") as MainMenuItemConfig;
  bots.children = [...bots.children!].reverse();
  const botIds = (menu: unknown) => ((menu as typeof saved).items.find((entry) => entry.id === "main-bots") as MainMenuItemConfig)
    .children!.map((entry) => entry.id);

  const revision = convertedSnapshot("main", { main: saved, customDestinations: [], seenKeys: SAVED_SEEN })!;
  assert.ok(!("seenKeys" in revision), "a converted revision needs no record of old layouts");
  assert.deepEqual(botIds(revision.main), ids(bots.children), "Bots keeps the admin's order");
});

// TASK-2168: Repos gained Changes and Files pages.
const childlessRepos = (): MainMenuConfig => {
  const menu = structuredClone(DEFAULT_MAIN_MENU);
  const repos = find(menu, "main-repos");
  delete repos.children;
  return menu;
};

test("a saved childless Repos entry gets Changes and Files until saved having seen Files", () => {
  const seenBefore = SAVED_SEEN.filter((key) => key !== "repos.files");
  const out = migrateSavedMenu("main", childlessRepos(), seenBefore);
  assert.deepEqual(ids(find(out, "main-repos").children), ["main-repos-changes", "main-repos-files"]);
  assert.equal((find(out, "main-repos").children![0] as MainMenuItemConfig).matchExact, true);
  assert.deepEqual(migrateSavedMenu("main", out, seenBefore), out, "idempotent");
  // Once saved having seen Files, an admin who emptied Repos keeps it empty.
  const kept = migrateSavedMenu("main", childlessRepos(), SAVED_SEEN);
  assert.equal(find(kept, "main-repos").children, undefined);
});

test("a Files link pinned to the top bar stays; Repos gets only Changes", () => {
  const menu = childlessRepos();
  menu.items.push({ id: "pin-files", target: { kind: "DESTINATION", destinationKey: "repos.files" } });
  const out = addReposPages(menu, []);
  assert.deepEqual(ids(find(out, "main-repos").children), ["main-repos-changes"]);
  assert.ok(out.items.some((entry) => entry.id === "pin-files"));
});
