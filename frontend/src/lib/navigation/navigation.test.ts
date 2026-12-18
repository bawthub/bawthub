import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDestinationHref,
  destinationByKey,
  findNavigationDestination,
  NAVIGATION_CATALOG,
} from "./catalog";
import { DEFAULT_HOME_MENU, DEFAULT_NAVIGATION_PAYLOAD, resolveHomeRows, resolveHomeTile } from "./home";
import { closestActivePage, findMainMenuItem, isMainMenuItemActive, resolveMainMenu } from "./main";
import { resolveToolsMenu } from "./tools";
import { isMainMenuGroup, type MainMenuEntryConfig, type ResolvedMainMenuItem } from "./types";
import { validateMenuSave } from "./validation";

test("navigation catalog has stable unique keys", () => {
  const keys = NAVIGATION_CATALOG.map((entry) => entry.key);
  assert.equal(new Set(keys).size, keys.length);
  assert.ok(destinationByKey("settings.navigation")?.locked);
});

test("parameterized bot destinations require and encode the bot slug", () => {
  const chatBot = destinationByKey("chat.bot");
  assert.ok(chatBot);
  assert.equal(buildDestinationHref(chatBot, {}), null);
  assert.equal(buildDestinationHref(chatBot, { bot: "Snark & Co" }), "/chat/Snark%20%26%20Co");
});

test("catalog pathname matching prefers specific routes and resolves aliases", () => {
  assert.equal(findNavigationDestination("/chat/snark")?.key, "chat.bot");
  assert.equal(findNavigationDestination("/chat/snark/threads")?.key, "chat.bot");
  assert.equal(findNavigationDestination("/settings/navigation")?.key, "settings.navigation");
  assert.equal(findNavigationDestination("/ops/approvals?tab=operations")?.key, "ops.approvals");
  assert.equal(findNavigationDestination("/tools/approvals")?.aliasTo, "/ops/approvals");
  assert.equal(findNavigationDestination("/agents/projects")?.key, "tasks.projects");
  assert.equal(destinationByKey("tasks.next"), undefined);
  assert.equal(findNavigationDestination("/tasks/next", NAVIGATION_CATALOG, true), undefined);
});

test("catalog metadata owns document titles and page chrome", () => {
  assert.equal(findNavigationDestination("/settings/navigation")?.title, "Navigation");
  assert.deepEqual(findNavigationDestination("/ops/services")?.chrome, {
    botControls: true,
    bookmark: true,
    autoHideBotBar: true,
    pageOwnedSubNav: false,
  });
  assert.equal(findNavigationDestination("/bots/memory")?.chrome.pageOwnedSubNav, false);
  assert.equal(findNavigationDestination("/avatar")?.chrome.bookmark, false);
  assert.equal(findNavigationDestination("/repos")?.chrome.botControls, true);
  for (const route of ["/repos", "/tools", "/tasks", "/avatar", "/studio"]) {
    assert.equal(findNavigationDestination(route)?.chrome.autoHideBotBar, true, route);
  }
  assert.equal(findNavigationDestination("/chat/snark")?.chrome.autoHideBotBar, false);
});

// The default menus come from productDefaults.generated.ts, which the nightly
// defaults sync rewrites from the reference install. These tests check that
// every configured default entry resolves, not which entries the sync chose.
const configuredKey = (entry: { target?: { kind: string; destinationKey?: string } }) =>
  entry.target?.kind === "DESTINATION" ? entry.target.destinationKey : undefined;

test("default Home menu: every configured tile resolves (TASK-2896)", () => {
  const rows = resolveHomeRows(DEFAULT_NAVIGATION_PAYLOAD);
  assert.equal(rows.length, DEFAULT_HOME_MENU.rows.length);
  DEFAULT_HOME_MENU.rows.forEach((row, index) => {
    assert.deepEqual(
      rows[index]?.resolvedItems.map((tile) => tile.destinationKey),
      row.items.map(configuredKey),
    );
  });
});

test("default main menu: every configured section and link resolves (TASK-2168)", () => {
  const main = resolveMainMenu(DEFAULT_NAVIGATION_PAYLOAD);
  const configured = DEFAULT_NAVIGATION_PAYLOAD.main.items;
  assert.equal(main.length, configured.length);
  configured.forEach((item, index) => {
    const resolved = main[index];
    assert.ok(resolved, item.id);
    const children = "children" in item ? item.children ?? [] : [];
    if (resolved.kind !== "LINK" && children.length) {
      assert.equal(resolved.children.length, children.length, item.id);
    }
  });
  assert.equal(findMainMenuItem(main, "settings.navigation")?.href, "/settings/navigation");
});

test("saved top-level Tasks launchers open Board while Relay and active states stay intact", () => {
  // The persisted NavMenuItem rows still target `tasks`, including the Relay child.
  const savedMain = structuredClone(DEFAULT_NAVIGATION_PAYLOAD.main);
  const savedHome = structuredClone(DEFAULT_NAVIGATION_PAYLOAD.home);
  const savedTasksRow = savedMain.items.find((entry) => entry.id === "main-tasks");
  const savedRelay = savedTasksRow && !isMainMenuGroup(savedTasksRow) ? savedTasksRow.children?.find((entry) => entry.id === "main-tasks-relay") : undefined;
  assert.ok(savedRelay && !isMainMenuGroup(savedRelay));
  savedRelay.target = { kind: "DESTINATION", destinationKey: "tasks" };
  const payload = { ...DEFAULT_NAVIGATION_PAYLOAD, main: savedMain, home: savedHome };
  const main = resolveMainMenu(payload);
  const tasks = main.find((item) => item.id === "main-tasks");
  assert.ok(tasks && tasks.kind === "LINK");
  assert.equal(tasks.href, "/tasks/board");
  assert.equal(tasks.label, "Tasks");
  for (const path of ["/tasks", "/tasks/projects", "/tasks/all", "/tasks/board", "/tasks/board/other"]) {
    assert.equal(isMainMenuItemActive(path, tasks), true, path);
  }
  const relay = tasks.children.find((item) => item.id === "main-tasks-relay");
  assert.ok(relay && relay.kind === "LINK");
  // Relay has its own page; bare /tasks opens the Board (TASK-3399).
  assert.equal(relay.href, "/tasks/relay");
  assert.equal(isMainMenuItemActive("/tasks/relay", relay), true);
  assert.equal(isMainMenuItemActive("/tasks", relay), false);
  assert.equal(findNavigationDestination("/relay")?.aliasTo, "/tasks/relay");
  assert.equal(isMainMenuItemActive("/tasks/board", relay), false);
  const homeTasks = resolveHomeRows(payload)[0]?.resolvedItems.find((tile) => tile.id === "home-tasks");
  assert.equal(homeTasks?.href, "/tasks/board");
  assert.equal(homeTasks?.label, "Tasks");
  assert.equal(homeTasks?.emoji, "🤖");

  // Only the default Tasks target is remapped, not deliberate custom destinations.
  const savedTasks = savedMain.items.find((item) => item.id === "main-tasks");
  assert.ok(savedTasks && !isMainMenuGroup(savedTasks));
  savedTasks.target = { kind: "DESTINATION", destinationKey: "tasks.projects" };
  const retargeted = resolveMainMenu(payload).find((item) => item.id === "main-tasks");
  assert.ok(retargeted && retargeted.kind === "LINK");
  assert.equal(retargeted.href, "/tasks/projects");
});

test("default Tools launcher keeps its pages under their new names", () => {
  const tools = resolveToolsMenu(DEFAULT_NAVIGATION_PAYLOAD);
  assert.deepEqual(tools.map((item) => item.label), [
    "Schedules", "Turn logs", "Chat", "Memory", "Media", "Voices", "Bots", "Tags", "Skills", "Models",
    "Approvals & Ops", "Prompts", "Services", "Animations", "Integrations", "Settings", "Users", "Raw API",
  ]);
  assert.deepEqual(tools.map((item) => item.emoji), [
    "🗓️", "🧾", "💬", "🧠", "🖼️", "🔊", "🤖", "🏷️", "📚", "🎛️",
    "🛡️", "📜", "🐳", "🧑‍🎤", "🧩", "⚙️", "🪪", "🔌",
  ]);
});

test("catalog includes audited routes and query-preserving aliases", () => {
  for (const key of [
    "voice.voices", "users", "ops.raw", "avatar.animations", "avatar.bones",
    "bots.tuning", "settings.context", "studio.image", "studio.video",
  ]) {
    assert.ok(destinationByKey(key), `${key} should exist`);
  }
  assert.deepEqual(destinationByKey("ops.services")?.aliases, [
    { from: "/tools/docker" },
    { from: "/docker" },
    { from: "/unraid" },
  ]);
  assert.deepEqual(destinationByKey("ops.approvals")?.aliases, [
    { from: "/tools/approvals" },
    { from: "/tools/operations", to: "/ops/approvals?tab=operations" },
    { from: "/tools/ops", to: "/ops/approvals?tab=operations" },
    { from: "/tools/approval-policies", to: "/ops/approvals?tab=rules" },
  ]);
  const ops = findNavigationDestination("/tools/ops");
  assert.equal(ops?.key, "ops.approvals");
  assert.equal(ops?.aliasTo, "/ops/approvals?tab=operations");
  assert.equal(destinationByKey("tools")?.aliases, undefined);
});

test("Home overrides do not change stable animation identity", () => {
  const tile = resolveHomeTile({
    id: "renamed",
    target: { kind: "DESTINATION", destinationKey: "studio" },
    label: "Make stuff",
  }, DEFAULT_NAVIGATION_PAYLOAD);
  assert.equal(tile?.label, "Make stuff");
  assert.equal(tile?.animationKey, "studio");
});

test("navigation validation rejects missing bot params and unsafe custom links", () => {
  const home = structuredClone(DEFAULT_HOME_MENU);
  home.rows[0]!.items.push({
    id: "missing-bot",
    target: { kind: "DESTINATION", destinationKey: "chat.bot" },
  });
  const result = validateMenuSave("home", {
    expectedVersion: 1,
    home,
    customDestinations: [{
      id: "bad-link",
      kind: "EXTERNAL",
      label: "Bad",
      description: "",
      path: null,
      url: "javascript:alert(1)",
      icon: "lucide:ExternalLink",
      emoji: "🔗",
      tone: "cyan",
      launcherStyle: "slate",
    }],
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes("missing-bot has an invalid target")));
  assert.ok(result.errors.some((error) => error.includes("http or https")));
});

test("all admin menus reject PATH targets", () => {
  for (const menuKey of ["home", "main", "tools"] as const) {
    const menu = structuredClone(DEFAULT_NAVIGATION_PAYLOAD[menuKey]);
    if ("rows" in menu) menu.rows[0]!.items.push({ id: "path-test", target: { kind: "PATH", path: "/custom" } });
    else menu.items.push({ id: "path-test", target: { kind: "PATH", path: "/custom" } });
    const result = validateMenuSave(menuKey, { expectedVersion: 1, [menuKey]: menu, customDestinations: [] });
    assert.equal(result.ok, false, menuKey);
    assert.ok(result.errors.some((error) => error.includes("path-test has an invalid target")), menuKey);
  }
});

test("valid Home save accepts custom links and bot tiles", () => {
  const home = structuredClone(DEFAULT_HOME_MENU);
  home.rows[0]!.items.push(
    { id: "snark", target: { kind: "DESTINATION", destinationKey: "chat.bot", params: { bot: "snark" } } },
    { id: "grafana", target: { kind: "CUSTOM", customId: "custom-grafana" } },
  );
  const result = validateMenuSave("home", {
    expectedVersion: 1,
    home,
    customDestinations: [{
      id: "custom-grafana",
      kind: "EXTERNAL",
      label: "Grafana",
      description: "Metrics",
      path: null,
      url: "https://grafana.example.test",
      icon: "lucide:ExternalLink",
      emoji: "📊",
      tone: "cyan",
      launcherStyle: "slate",
    }],
  });
  assert.deepEqual(result, { ok: true, errors: [] });
});

test("main validation protects the navigation admin entry", () => {
  const main = structuredClone(DEFAULT_NAVIGATION_PAYLOAD.main);
  const isNavigation = (entry: MainMenuEntryConfig) =>
    !isMainMenuGroup(entry) && entry.target.kind === "DESTINATION" && entry.target.destinationKey === "settings.navigation";
  const drop = (entries: MainMenuEntryConfig[]): MainMenuEntryConfig[] =>
    entries.filter((entry) => !isNavigation(entry))
      .map((entry) => (entry.children ? { ...entry, children: drop(entry.children) } as MainMenuEntryConfig : entry));
  main.items = drop(main.items);

  const result = validateMenuSave("main", {
    expectedVersion: 1,
    main,
    customDestinations: [],
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.includes("main must contain exactly one settings.navigation item"));
});

test("main validation accepts the seeded three-level menu", () => {
  const result = validateMenuSave("main", {
    expectedVersion: 1,
    main: structuredClone(DEFAULT_NAVIGATION_PAYLOAD.main),
    customDestinations: [],
  });
  assert.deepEqual(result, { ok: true, errors: [] });
});

test("Tools validation accepts the seed and rejects unknown launcher tones", () => {
  const tools = structuredClone(DEFAULT_NAVIGATION_PAYLOAD.tools);
  assert.deepEqual(validateMenuSave("tools", { expectedVersion: 1, tools, customDestinations: [] }), { ok: true, errors: [] });
  tools.items[0]!.tone = "ultraviolet" as typeof tools.items[0]["tone"];
  const invalid = validateMenuSave("tools", { expectedVersion: 1, tools, customDestinations: [] });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errors.some((error) => error.includes("invalid launcher tone")));
});

test("a dropdown checks only the page the route is on", () => {
  const link = (id: string, href: string, activePath: string, matchExact = false) =>
    ({ kind: "LINK", id, label: id, href, activePath, matchExact, external: false, children: [] }) as unknown as ResolvedMainMenuItem;
  // The Avatar tab (Animations, lit on every /avatar view) beside the exact Viewer link.
  const viewer = link("Viewer", "/avatar", "/avatar", true);
  const avatarTab = link("Avatar", "/avatar/animations", "/avatar");
  const pages = [viewer, avatarTab];
  assert.equal(closestActivePage("/avatar", pages)?.id, "Viewer");
  assert.equal(closestActivePage("/avatar/animations", pages)?.id, "Avatar");
  assert.equal(closestActivePage("/avatar/bones", pages)?.id, "Avatar");
  assert.equal(closestActivePage("/chat", pages), undefined);
});
