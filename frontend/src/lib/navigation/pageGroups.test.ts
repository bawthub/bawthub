import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_NAVIGATION_PAYLOAD } from "./home";
import { DEFAULT_MAIN_MENU, resolveMainMenu } from "./main";
import { pageGroupEntriesFor, pageGroupsFor } from "./pageGroups";
import type { MainMenuItemConfig, NavigationPayload, ResolvedMainMenuItem } from "./types";
import { withUnseenDefaults } from "./unseenDefaults";

const SETTINGS_ID = "main-tools-settings";

function settings(edit: (children: MainMenuItemConfig[]) => MainMenuItemConfig[] = (children) => children, payload: Partial<NavigationPayload> = {}) {
  const main = structuredClone(DEFAULT_MAIN_MENU);
  const section = main.items.find((entry) => entry.id === SETTINGS_ID) as MainMenuItemConfig;
  section.children = edit(section.children as MainMenuItemConfig[]);
  return resolveMainMenu({ ...DEFAULT_NAVIGATION_PAYLOAD, ...payload, main }).find((entry) => entry.id === SETTINGS_ID) as ResolvedMainMenuItem;
}
const shape = (section: ResolvedMainMenuItem) => pageGroupsFor(section)?.map((group) => [group.label, ...group.pages.map((page) => page.label)]) ?? null;

test("the default Settings pages sit under six headings, each page once", () => {
  assert.deepEqual(shape(settings()), [
    ["Personal", "You", "Guidance"],
    ["Bot setup", "Models", "Context", "Bot secrets"],
    ["System", "Users", "Phone app", "Updates", "Name service"],
    ["Look & layout", "Appearance", "Navigation"],
    ["Voice & avatar", "Voices", "Voice mixer", "Avatar settings"],
    ["Connections", "Integrations", "Search", "MCP servers", "Computer access", "Host access", "Helper PCs"],
  ]);
});

test("a menu saved before newer pages existed is grouped once they are merged in", () => {
  const saved = structuredClone(DEFAULT_MAIN_MENU);
  const section = saved.items.find((entry) => entry.id === SETTINGS_ID) as MainMenuItemConfig;
  const old = ["settings.profile", "settings.appearance", "settings.navigation", "settings.integrations", "settings.models", "settings.context", "users", "voice.voices", "avatar.animations"];
  section.children = (section.children as MainMenuItemConfig[]).filter((child) => child.target.kind === "DESTINATION" && old.includes(child.target.destinationKey));
  const main = withUnseenDefaults("main", saved, DEFAULT_MAIN_MENU, old);
  const resolved = resolveMainMenu({ ...DEFAULT_NAVIGATION_PAYLOAD, main }).find((entry) => entry.id === SETTINGS_ID) as ResolvedMainMenuItem;
  assert.deepEqual(shape(resolved), shape(settings()));
});

test("renamed pages keep their name; hidden and unavailable pages and empty headings are left out", () => {
  const named = settings((children) => children.map((child) =>
    child.id === "main-settings-profile" ? { ...child, label: "Me" }
      : child.id === "main-settings-guidance" || child.id === "main-settings-navigation" || child.id === "main-settings-appearance" ? { ...child, hidden: true } : child));
  assert.deepEqual(shape(named)?.map(([label]) => label), ["Personal", "Bot setup", "System", "Voice & avatar", "Connections"]);
  assert.deepEqual(shape(named)?.[0], ["Personal", "Me"]);
  const noNames = settings(undefined, { catalog: DEFAULT_NAVIGATION_PAYLOAD.catalog.filter((page) => !page.requires) });
  assert.deepEqual(shape(noNames)?.find(([label]) => label === "System"), ["System", "Users", "Phone app", "Updates"]);
  assert.deepEqual(shape(noNames)?.find(([label]) => label === "Voice & avatar"), ["Voice & avatar", "Avatar settings"]);
});

test("a rearranged list, an added link and other sections keep the plain list", () => {
  assert.equal(shape(settings((children) => [children[1]!, children[0]!, ...children.slice(2)])), null);
  assert.equal(shape(settings((children) => [...children, { id: "mine", target: { kind: "DESTINATION", destinationKey: "ops.raw" } }])), null);
  for (const entry of resolveMainMenu(DEFAULT_NAVIGATION_PAYLOAD)) {
    if (entry.kind === "LINK" && entry.id !== SETTINGS_ID) assert.equal(pageGroupsFor(entry), null);
  }
});

test("Settings' own row gets one drop-down per group, or the plain list once rearranged", () => {
  const section = settings();
  const entries = pageGroupEntriesFor(section)!;
  assert.deepEqual(entries.map((entry) => [entry.kind, entry.label]), ["Personal", "Bot setup", "System", "Look & layout", "Voice & avatar", "Connections"].map((label) => ["GROUP", label]));
  assert.deepEqual(entries.map((entry) => entry.children), pageGroupsFor(section)!.map((group) => group.pages));
  const ids = (pages: ReadonlyArray<{ id: string }>) => pages.map((page) => page.id).sort();
  assert.deepEqual(ids(entries.flatMap((entry) => entry.children)), ids(section.children), "every page once");
  assert.equal(pageGroupEntriesFor(settings((children) => [children[1]!, children[0]!, ...children.slice(2)])), null);
});
