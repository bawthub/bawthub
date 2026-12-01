// TASK-1356: named groups in the main menu — validation, resolution, active
// state, and how saved menus from before groups pick up the default groups.

import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_NAVIGATION_PAYLOAD } from "./home";
import {
  activeGroupMember,
  DEFAULT_MAIN_MENU,
  findMainMenuItem,
  groupTriggerLabel,
  isMainMenuEntryActive,
  resolveMainMenu,
} from "./main";
import {
  isMainMenuGroup,
  type MainMenuConfig,
  type MainMenuEntryConfig,
  type MainMenuGroupConfig,
  type MainMenuItemConfig,
  type ResolvedMainMenuGroup,
} from "./types";
import { currentSeenKeys, groupSeenKey, withUnseenDefaults } from "./unseenDefaults";
import { validateMenuSave } from "./validation";

const SETTINGS_GROUPS = ["main-settings-group-personal", "main-settings-group-ai", "main-settings-group-ops"];
const dest = (destinationKey: string) => ({ kind: "DESTINATION" as const, destinationKey });

function settingsOf(menu: MainMenuConfig): MainMenuItemConfig {
  return menu.items.find((item) => item.id === "main-tools-settings") as MainMenuItemConfig;
}

/**
 * The default menu has no groups since TASK-2174 (Settings is one flat row),
 * so these tests use a grouped admin menu shaped like the old Settings:
 * Personal, AI & Context and Ops groups, the last holding three Ops pages.
 */
const GROUPED_MENU: MainMenuConfig = (() => {
  const menu = structuredClone(DEFAULT_MAIN_MENU);
  const ops = menu.items.find((item) => item.id === "main-ops") as MainMenuItemConfig;
  // Start from Settings' pages as flat links (the default now groups some of them).
  settingsOf(menu).children = settingsOf(menu).children!.flatMap((child) => ("kind" in child && child.kind === "GROUP" ? child.children : [child]));
  const take = (id: string): MainMenuItemConfig => {
    for (const parent of [settingsOf(menu), ops, menu.items.find((item) => item.id === "main-bots") as MainMenuItemConfig]) {
      const index = parent.children!.findIndex((child) => child.id === id);
      if (index >= 0) return parent.children!.splice(index, 1)[0] as MainMenuItemConfig;
    }
    throw new Error(id);
  };
  const group = (id: string, label: string, icon: string, ids: string[]): MainMenuGroupConfig =>
    ({ id, kind: "GROUP", label, icon, tone: "violet", children: ids.map(take) });
  settingsOf(menu).children = [
    group("main-settings-group-personal", "Personal", "lucide:User", ["main-settings-profile", "main-settings-appearance", "main-settings-navigation"]),
    group("main-settings-group-ai", "AI & Context", "lucide:Cpu", ["main-settings-tuning", "main-settings-context", "main-settings-models"]),
    group("main-settings-group-ops", "Ops", "lucide:ShieldCheck", ["main-settings-quotas", "main-settings-integrations", "main-settings-automation", "main-settings-system"]),
  ];
  return menu;
})();

const GROUPED_PAYLOAD = { ...DEFAULT_NAVIGATION_PAYLOAD, main: GROUPED_MENU };
const groupedSeenKeys = () => [...currentSeenKeys(), ...SETTINGS_GROUPS.map(groupSeenKey)];

/** The grouped menu as saved before its groups existed: Settings pages flat, no group keys seen. */
function flatSavedMenu(): { saved: MainMenuConfig; seen: string[] } {
  const saved = structuredClone(GROUPED_MENU);
  const settings = settingsOf(saved);
  settings.children = settings.children!.flatMap((entry) => (isMainMenuGroup(entry) ? entry.children : [entry]));
  return { saved, seen: currentSeenKeys() };
}

function validate(main: MainMenuConfig) {
  return validateMenuSave("main", { expectedVersion: 1, main, customDestinations: [] });
}

function withSettingsChildren(children: MainMenuEntryConfig[]): MainMenuConfig {
  const main = structuredClone(GROUPED_MENU);
  settingsOf(main).children = children;
  return main;
}

function settingsGroup(id: string): MainMenuGroupConfig {
  return structuredClone(settingsOf(GROUPED_MENU).children!.find((entry) => entry.id === id)) as MainMenuGroupConfig;
}

// ── Validation ────────────────────────────────────────────────────────────

test("the default menu, a grouped menu and an old flat menu all validate", () => {
  assert.deepEqual(validate(structuredClone(DEFAULT_MAIN_MENU)), { ok: true, errors: [] });
  assert.deepEqual(validate(structuredClone(GROUPED_MENU)), { ok: true, errors: [] });
  assert.deepEqual(validate(flatSavedMenu().saved), { ok: true, errors: [] });
});

test("a group can't nest in a group, carry a target or route fields, or go without a label", () => {
  const personal = settingsGroup("main-settings-group-personal");
  const inner: MainMenuGroupConfig = { id: "inner", kind: "GROUP", label: "Inner", children: [{ id: "x", target: dest("ops.usage") }] };
  const nested = withSettingsChildren([{ ...personal, children: [...personal.children, inner as unknown as MainMenuItemConfig] }]);
  assert.ok(validate(nested).errors.includes("main group inner cannot be inside another group"));

  const routed = withSettingsChildren([{ ...personal, target: dest("settings"), activePath: "/x", matchExact: true } as unknown as MainMenuGroupConfig]);
  const errors = validate(routed).errors;
  assert.ok(errors.includes("main group main-settings-group-personal cannot have a target"));
  assert.ok(errors.includes("main group main-settings-group-personal cannot have activePath"));
  assert.ok(errors.includes("main group main-settings-group-personal cannot have matchExact"));

  assert.ok(validate(withSettingsChildren([{ ...personal, label: "  " }])).errors
    .includes("main group main-settings-group-personal needs a label under 80 characters"));
  assert.ok(validate(withSettingsChildren([{ ...personal, kind: "FOLDER" } as unknown as MainMenuGroupConfig])).errors
    .includes("main item main-settings-group-personal has an invalid kind"));
});

test("group ids share the item id space", () => {
  const personal = settingsGroup("main-settings-group-personal");
  const result = validate(withSettingsChildren([{ ...personal, id: "main-settings-profile" }]));
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes("main-settings-profile") && /duplicate|unique/i.test(error)), result.errors.join("; "));
});

test("groups add no link level, but members still count toward the depth limit", () => {
  // Settings is level 1 and its grouped pages level 2: a page under one is
  // level 3, the limit, so it can't have children of its own.
  assert.ok(validate(structuredClone(GROUPED_MENU)).ok);
  const personal = settingsGroup("main-settings-group-personal");
  personal.children[0] = {
    ...personal.children[0]!,
    children: [{ id: "too-deep", target: dest("bots.memory"), children: [{ id: "deepest", target: dest("bots.prompts") }] }],
  };
  const ops = settingsGroup("main-settings-group-ops");
  ops.children = ops.children.filter((child) => child.id !== "main-settings-quotas");
  const result = validate(withSettingsChildren([personal, settingsGroup("main-settings-group-ai"), ops]));
  assert.ok(result.errors.includes("main item too-deep exceeds the maximum menu depth of 3"), result.errors.join("; "));
});

test("Navigation settings can't be hidden behind a hidden group", () => {
  const personal = { ...settingsGroup("main-settings-group-personal"), hidden: true };
  const result = validate(withSettingsChildren([personal, settingsGroup("main-settings-group-ai"), settingsGroup("main-settings-group-ops")]));
  assert.ok(result.errors.includes("settings.navigation cannot be inside a hidden group or link"));
  // Any other group may be hidden.
  const ops = { ...settingsGroup("main-settings-group-ops"), hidden: true };
  assert.ok(validate(withSettingsChildren([settingsGroup("main-settings-group-personal"), settingsGroup("main-settings-group-ai"), ops])).ok);
});

test("Navigation settings can't be hidden behind its hidden parent link", () => {
  // main.ts drops a hidden link's whole subtree, so hiding Settings hides Navigation too.
  const main = structuredClone(GROUPED_MENU);
  settingsOf(main).hidden = true;
  assert.ok(validate(main).errors.includes("settings.navigation cannot be inside a hidden group or link"));
});

// ── Resolution and active state ───────────────────────────────────────────

test("hidden and empty groups disappear; hidden members drop out of a group", () => {
  const empty: MainMenuGroupConfig = { id: "empty", kind: "GROUP", label: "Empty", children: [] };
  const ai = { ...settingsGroup("main-settings-group-ai"), hidden: true };
  const ops = settingsGroup("main-settings-group-ops");
  ops.children[0] = { ...ops.children[0]!, hidden: true };
  const main = withSettingsChildren([settingsGroup("main-settings-group-personal"), empty, ai, ops]);
  const settings = findMainMenuItem(resolveMainMenu({ ...DEFAULT_NAVIGATION_PAYLOAD, main }), "settings")!;
  assert.deepEqual(settings.children.map((entry) => entry.id), ["main-settings-group-personal", "main-settings-group-ops"]);
  const resolvedOps = settings.children[1] as ResolvedMainMenuGroup;
  assert.deepEqual(resolvedOps.children.map((child) => child.label), ["Integrations", "System jobs", "System"]);
});

test("a group resolves its own appearance and falls back when unset", () => {
  const bare: MainMenuGroupConfig = { id: "bare", kind: "GROUP", label: "", tone: "nope" as never, children: [{ id: "m", target: dest("ops.usage") }] };
  const ops = settingsGroup("main-settings-group-ops");
  ops.children = ops.children.filter((child) => child.id !== "main-settings-quotas");
  const main = withSettingsChildren([settingsGroup("main-settings-group-personal"), settingsGroup("main-settings-group-ai"), ops, bare]);
  const settings = findMainMenuItem(resolveMainMenu({ ...DEFAULT_NAVIGATION_PAYLOAD, main }), "settings")!;
  const resolved = settings.children.at(-1) as ResolvedMainMenuGroup;
  assert.equal(resolved.kind, "GROUP");
  assert.equal(resolved.label, "Group");
  assert.equal(resolved.tone, "slate");
  assert.equal(resolved.icon, "lucide:LayoutGrid");
});

test("active state: the group is active on a member's route and names that page", () => {
  const settings = findMainMenuItem(resolveMainMenu(GROUPED_PAYLOAD), "settings")!;
  const [personal, ai] = settings.children as ResolvedMainMenuGroup[];
  const path = "/settings/appearance";
  assert.equal(activeGroupMember(path, personal!)?.label, "Appearance");
  assert.equal(isMainMenuEntryActive(path, personal!), true);
  assert.equal(isMainMenuEntryActive(path, ai!), false);
  assert.equal(groupTriggerLabel(personal!, activeGroupMember(path, personal!)), "Personal · Appearance");
  assert.equal(groupTriggerLabel(ai!, activeGroupMember(path, ai!)), "AI & Context");
  // A deeper route under a member still counts.
  assert.equal(activeGroupMember("/settings/models/abc", ai!)?.label, "Models");
});

test("every Settings page is found through its group", () => {
  const main = resolveMainMenu(GROUPED_PAYLOAD);
  for (const key of ["settings.profile", "settings.appearance", "settings.navigation", "settings.context",
    "settings.models", "settings.integrations"]) {
    assert.ok(findMainMenuItem(main, key)?.href.startsWith("/settings"), key);
  }
  for (const key of ["ops.usage", "ops.automation", "ops.system"]) assert.ok(findMainMenuItem(main, key)?.href.startsWith("/ops"), key);
});

// ── Unseen default groups ────────────────────────────────────────────────

test("a flat saved menu gets the three Settings groups around its pages, in order", () => {
  const { saved, seen } = flatSavedMenu();
  const before = structuredClone(saved);
  const merged = withUnseenDefaults("main", saved, GROUPED_MENU, seen);
  assert.deepEqual(saved, before, "input is not mutated");
  assert.deepEqual(settingsOf(merged).children, settingsOf(GROUPED_MENU).children);
});

test("wrapping keeps the admin's own member order, overrides and unrelated siblings", () => {
  const { saved, seen } = flatSavedMenu();
  const settings = settingsOf(saved);
  // The admin put a custom link first, renamed Appearance, and moved Quotas ahead of Integrations.
  const custom: MainMenuItemConfig = { id: "admin-link", target: dest("ops.raw"), label: "Raw" };
  const children = settings.children as MainMenuItemConfig[];
  children.find((child) => child.id === "main-settings-appearance")!.label = "Look";
  const quotas = children.findIndex((child) => child.id === "main-settings-quotas");
  const [q] = children.splice(quotas, 1);
  children.splice(children.findIndex((child) => child.id === "main-settings-integrations"), 0, q!);
  children.unshift(custom);

  const merged = settingsOf(withUnseenDefaults("main", saved, GROUPED_MENU, seen)).children!;
  assert.deepEqual(merged.map((entry) => entry.id), ["admin-link", ...SETTINGS_GROUPS]);
  const [, personal, , ops] = merged as MainMenuGroupConfig[];
  assert.equal(personal!.children.find((child) => child.id === "main-settings-appearance")?.label, "Look");
  assert.deepEqual(ops!.children.map((child) => child.id), [
    "main-settings-quotas", "main-settings-integrations", "main-settings-automation", "main-settings-system",
  ]);
});

test("a group matches saved pages by destination as well as id", () => {
  const { saved, seen } = flatSavedMenu();
  const children = settingsOf(saved).children as MainMenuItemConfig[];
  children.find((child) => child.id === "main-settings-models")!.id = "renamed-models";
  const merged = settingsOf(withUnseenDefaults("main", saved, GROUPED_MENU, seen)).children as MainMenuGroupConfig[];
  assert.ok(merged[1]!.children.some((child) => child.id === "renamed-models"));
});

test("a seen group is never re-added, and a group with no saved members is skipped", () => {
  // Saved and seen, then ungrouped by the admin: stays ungrouped.
  const { saved } = flatSavedMenu();
  assert.equal(withUnseenDefaults("main", saved, GROUPED_MENU, groupedSeenKeys()), saved);

  // Unseen, but the admin moved every Personal page elsewhere: no empty group appears.
  const { saved: moved, seen } = flatSavedMenu();
  const settings = settingsOf(moved);
  const personalIds = new Set(["main-settings-profile", "main-settings-appearance", "main-settings-navigation"]);
  const personalPages = settings.children!.filter((child) => personalIds.has(child.id));
  settings.children = settings.children!.filter((child) => !personalIds.has(child.id));
  (moved.items.find((item) => item.id === "main-bots") as MainMenuItemConfig).children!.push(...personalPages);
  const merged = withUnseenDefaults("main", moved, GROUPED_MENU, seen);
  assert.deepEqual(settingsOf(merged).children!.map((entry) => entry.id), ["main-settings-group-ai", "main-settings-group-ops"]);
  assert.ok(!JSON.stringify(merged).includes("main-settings-group-personal"));
});

test("a removed member is not brought back by its group", () => {
  const { saved, seen } = flatSavedMenu();
  const settings = settingsOf(saved);
  settings.children = settings.children!.filter((child) => child.id !== "main-settings-quotas");
  const merged = settingsOf(withUnseenDefaults("main", saved, GROUPED_MENU, seen)).children as MainMenuGroupConfig[];
  assert.deepEqual(merged[2]!.children.map((child) => child.id), ["main-settings-integrations", "main-settings-automation", "main-settings-system"]);
});

test("a new default page inside a group lands in that group after its predecessor", () => {
  const saved = structuredClone(GROUPED_MENU);
  const ai = settingsOf(saved).children!.find((entry) => entry.id === "main-settings-group-ai") as MainMenuGroupConfig;
  ai.children = ai.children.filter((child) => child.id !== "main-settings-context");
  const seen = currentSeenKeys().filter((key) => key !== "settings.context");
  const merged = settingsOf(withUnseenDefaults("main", saved, GROUPED_MENU, seen)).children as MainMenuGroupConfig[];
  assert.deepEqual(merged[1]!.children.map((child) => child.id), ["main-settings-tuning", "main-settings-context", "main-settings-models"]);
});

test("the default menu has no groups (TASK-2168: sections are flat)", () => {
  assert.deepEqual(currentSeenKeys().filter((key) => key.startsWith("group:")), []);
  assert.equal(groupSeenKey("x"), "group:x");
});
