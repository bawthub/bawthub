import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_NAVIGATION_PAYLOAD } from "./home";
import { DEFAULT_MAIN_MENU, resolveMainMenu } from "./main";
import { isMainMenuGroup, type MainMenuConfig, type MainMenuItemConfig, type ResolvedMainMenuItem } from "./types";
import { validateMenuSave } from "./validation";
import { pillLinkFor, sectionPillClick } from "@/app/_components/navSectionGesture";
import { deserializeMain, menuItemRows } from "../../../server/lib/navigation/menuRows";

function withShortcut(sectionId: string, shortcutId: string | undefined, patch?: (section: MainMenuItemConfig) => void): MainMenuConfig {
  const main = structuredClone(DEFAULT_MAIN_MENU);
  const section = main.items.find((entry) => entry.id === sectionId);
  assert.ok(section && !isMainMenuGroup(section));
  section.shortcutId = shortcutId;
  patch?.(section);
  return main;
}

function section(main: MainMenuConfig, id: string): ResolvedMainMenuItem {
  const found = resolveMainMenu({ ...DEFAULT_NAVIGATION_PAYLOAD, main }).find((entry) => entry.id === id);
  assert.ok(found && found.kind === "LINK");
  return found;
}

test("a section's shortcut defaults to its own destination", () => {
  const tasks = section(DEFAULT_MAIN_MENU, "main-tasks");
  assert.equal(tasks.shortcutHref, tasks.href);
});

test("a section's shortcut resolves to the chosen page, in a group or not", () => {
  const board = section(withShortcut("main-tasks", "main-tasks-board"), "main-tasks");
  assert.equal(board.shortcutHref, "/tasks/board");
  const history = section(withShortcut("main-chat", "main-tools-chat"), "main-chat");
  assert.notEqual(history.shortcutHref, history.href);
  assert.equal(history.shortcutHref, history.children.flatMap((c) => c.kind === "LINK" ? [c] : c.children).find((p) => p.id === "main-tools-chat")?.href);
});

test("a shortcut to a removed or hidden page falls back to the section's own destination", () => {
  const removed = section(withShortcut("main-tasks", "main-tasks-board", (s) => {
    s.children = s.children?.filter((child) => child.id !== "main-tasks-board");
  }), "main-tasks");
  assert.equal(removed.shortcutHref, removed.href);
  const hidden = section(withShortcut("main-tasks", "main-tasks-board", (s) => {
    for (const child of s.children ?? []) if (child.id === "main-tasks-board") child.hidden = true;
  }), "main-tasks");
  assert.equal(hidden.shortcutHref, hidden.href);
});

test("validation accepts a well-formed shortcut id and rejects a malformed one", () => {
  const save = (main: MainMenuConfig) => validateMenuSave("main", { expectedVersion: 1, main, customDestinations: [] });
  assert.deepEqual(save(withShortcut("main-tasks", "main-tasks-board")).errors, []);
  assert.ok(save(withShortcut("main-tasks", "not a valid id!")).errors.some((error) => /shortcut/i.test(error)));
});

test("the shortcut survives a save and reload through the menu rows", () => {
  const rows = menuItemRows("main", withShortcut("main-tasks", "main-tasks-board"));
  const reloaded = deserializeMain(rows as never);
  const tasks = reloaded.items.find((entry) => entry.id === "main-tasks");
  assert.ok(tasks && !isMainMenuGroup(tasks));
  assert.equal(tasks.shortcutId, "main-tasks-board");
});

test("touch tap toggles the panel; a hold has already gone to the shortcut; mouse follows the link", () => {
  assert.equal(sectionPillClick({ pointerType: "touch", holdFired: false }), "toggle");
  assert.equal(sectionPillClick({ pointerType: "pen", holdFired: false }), "toggle");
  assert.equal(sectionPillClick({ pointerType: "touch", holdFired: true }), "drop");
  assert.equal(sectionPillClick({ pointerType: "mouse", holdFired: false }), "follow");
  // Keyboard activation (Enter on the link) has no pointer.
  assert.equal(sectionPillClick({ pointerType: null, holdFired: false }), "follow");
});

test("only the pill itself drives the gesture, not a portaled page link (TASK-2319 review)", () => {
  const pill = { closest: (selector: string) => selector === "a" ? pill : null } as unknown as Element;
  const pageLink = { closest: (selector: string) => selector === "a" ? pageLink : null } as unknown as Element;
  // The wrapper holds the pill in the DOM; the panel is portaled to body.
  const wrapper = { contains: (node: Node | null) => node === (pill as unknown as Node) };
  assert.ok(pillLinkFor(wrapper, pill) === pill);
  assert.ok(pillLinkFor(wrapper, pageLink) === null);
  assert.ok(pillLinkFor(null, pill) === null);
});
