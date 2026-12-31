import assert from "node:assert/strict";
import { test } from "node:test";
import { legacyRedirectTarget } from "./catalog";
import { DEFAULT_NAVIGATION_PAYLOAD } from "./home";
import { activeMainSection, DEFAULT_MAIN_MENU, isMainMenuItemActive, resolveMainMenu } from "./main";
import { asAvatarTab, normalizeSections } from "./sections";
import { parseNavigationTarget } from "./targets";
import type { MainMenuConfig, MainMenuEntryConfig, MainMenuItemConfig } from "./types";

const d = (id: string, destinationKey: string, extra: Partial<MainMenuItemConfig> = {}): MainMenuItemConfig =>
  ({ id, target: { kind: "DESTINATION", destinationKey }, ...extra });
const ids = (entries: MainMenuEntryConfig[] = []) => entries.map((entry) => entry.id);
const find = (menu: MainMenuConfig, id: string) => menu.items.find((entry) => entry.id === id) as MainMenuItemConfig;

test("saved favorites and shortcuts with retired keys resolve to the new pages", () => {
  assert.deepEqual(parseNavigationTarget({ kind: "DESTINATION", destinationKey: "settings.system" }),
    { kind: "DESTINATION", destinationKey: "ops.system" });
  assert.deepEqual(parseNavigationTarget({ kind: "DESTINATION", destinationKey: "tools.approvals", search: "?tab=rules", hash: "#x" }),
    { kind: "DESTINATION", destinationKey: "ops.approvals", search: "?tab=rules", hash: "#x" });
});

test("TASK-4968: every Studio and Playground address lands on its Media page", () => {
  for (const [from, to] of [["/studio", "/media"], ["/studio/image", "/media/image"], ["/studio/video", "/media/video"],
    ["/studio/media", "/media/saved"], ["/tools/media", "/media/saved"], ["/bots/playground", "/media/playground"], ["/chat/playground", "/media/playground"]]) {
    assert.equal(legacyRedirectTarget(from!, "?open=pg_1&pgItem=pg_2", "#x"), `${to}?open=pg_1&pgItem=pg_2#x`, from);
  }
});

test("old URLs redirect with their query and hash", () => {
  assert.equal(legacyRedirectTarget("/tools"), "/ops");
  assert.equal(legacyRedirectTarget("/tools/settings/quotas", "?provider=x", "#top"), "/ops/limits?provider=x#top");
  assert.equal(legacyRedirectTarget("/tasks/retro", "?from=2026-11-02&to=2026-11-08&roles=coder&taskModal=TASK-1", "#x"),
    "/tasks/usage?from=2026-11-02&to=2026-11-08&roles=coder&taskModal=TASK-1#x");
  assert.equal(legacyRedirectTarget("/ops/usage", "", "#balance-sample"), "/ops/limits#balance-sample");
  assert.equal(legacyRedirectTarget("/tools/ops", "?job=7"), "/ops/approvals?tab=operations&job=7");
  assert.equal(legacyRedirectTarget("/tools/settings/profile/"), "/settings/you");
  assert.equal(legacyRedirectTarget("/tools/avatar/bones"), "/avatar");
  assert.equal(legacyRedirectTarget("/avatar/bones"), "/avatar");
  assert.equal(legacyRedirectTarget("/settings/tuning", "?bot=a", "#memory"), "/bots/tuning?bot=a#memory");
  assert.equal(legacyRedirectTarget("/tools/settings/tuning"), "/bots/tuning");
  // TASK-4663: a guessed /tools address drops the prefix, never lands on Ops.
  assert.equal(legacyRedirectTarget("/tools/settings/phone-app", "?a=1", "#b"), "/settings/phone-app?a=1#b");
  assert.equal(legacyRedirectTarget("/tools/no-such-page"), "/no-such-page");
  assert.equal(legacyRedirectTarget("/tools//example.com"), "/example.com");
  assert.equal(legacyRedirectTarget("/Docker"), null);
  assert.equal(legacyRedirectTarget("/unraid"), "/ops/services");
});

test("the section bar and lit section follow the URL", () => {
  const main = resolveMainMenu(DEFAULT_NAVIGATION_PAYLOAD);
  const section = (path: string) => activeMainSection(path, main)?.id;
  assert.equal(section("/bots/prompts"), "main-bots");
  assert.equal(section("/bots/skills"), "main-bots");
  assert.equal(section("/bots/tuning"), "main-bots");
  assert.equal(section("/settings/models"), "main-tools-settings");
  assert.equal(section("/ops/turn-logs"), "main-chat");
  assert.equal(section("/voice/voices"), "main-tools-settings");
  assert.equal(section("/voice/voices/mixer"), "main-tools-settings");
  assert.equal(section("/avatar/animations"), "main-tools-settings");
  assert.equal(section("/avatar"), "main-chat");
  assert.equal(section("/chat/some-bot"), "main-chat");
  assert.equal(section("/bots"), "main-bots");
  assert.equal(section("/users"), "main-tools-settings");
  assert.equal(section("/media/image"), "main-studio");
  assert.equal(section("/"), "main-home");
  const tabs = (path: string) => activeMainSection(path, main)!.children.map((entry) => entry.label);
  assert.deepEqual(tabs("/bots/skills"), ["Bots", "Campus", "Tags", "Tuning", "Prompts", "Memory", "Skills"]);
  // TASK-3485: Voices is a Settings page, beside the mixer and avatar settings.
  assert.deepEqual(tabs("/voice/voices").slice(-3), ["Voices", "Voice mixer", "Avatar settings"]);
  const lit = (path: string) => activeMainSection(path, main)!.children.find((entry) => entry.kind === "LINK" && isMainMenuItemActive(path, entry))?.label;
  assert.equal(lit("/avatar/animations"), "Avatar settings");
});

test("a saved Animations link becomes the Avatar tab", () => {
  const menu: MainMenuConfig = {
    items: [
      d("main-chat", "chat", { children: [d("viewer", "avatar", { label: "Viewer", matchExact: true }), d("anim", "avatar.animations")] }),
      d("main-ops", "ops", { children: [d("anim2", "avatar.animations", { label: "Clips", matchExact: true, activePath: "/avatar/animations" })] }),
      d("main-bots", "bots", { children: [d("tags", "bots.tags")] }),
    ],
  };
  const out = asAvatarTab(menu);
  assert.deepEqual(find(out, "main-chat").children, [
    d("viewer", "avatar", { label: "Viewer", matchExact: true }),
    d("anim", "avatar.animations", { label: "Avatar", activePath: "/avatar" }),
  ]);
  assert.deepEqual(find(out, "main-ops").children, [d("anim2", "avatar.animations", { label: "Clips", activePath: "/avatar" })],
    "an admin label is kept; old exact/narrow matching is replaced");
  assert.equal(find(out, "main-bots"), menu.items[2]);
  assert.equal(asAvatarTab(out), out);
  assert.equal(asAvatarTab(DEFAULT_MAIN_MENU), DEFAULT_MAIN_MENU);
});

test("normalizeSections: flattens groups in place, moves misfiled pages, keeps flags, drops duplicates", () => {
  const menu: MainMenuConfig = {
    items: [
      d("main-chat", "chat", { children: [
        { id: "g", kind: "GROUP", label: "G", hidden: true, children: [d("hist", "chat.history"), d("logs", "ops.turn-logs", { label: "My logs" })] },
        d("voices", "voice.voices"),
      ] }),
      d("main-bots", "bots", { children: [d("campus", "bots.campus")] }),
      d("main-ops", "ops", { hidden: true, children: [d("raw", "ops.raw"), d("bots-index", "bots"), d("campus-dup", "bots.campus"), d("studio-img", "studio.image")] }),
      { id: "top-group", kind: "GROUP", label: "Top", children: [d("top-mem", "bots.memory")] },
    ],
  };
  const out = normalizeSections(menu);
  const kids = (id: string) => (find(out, id).children ?? []).map((entry) => `${entry.id}${entry.hidden ? "(h)" : ""}`);
  assert.deepEqual(kids("main-chat"), ["hist(h)", "logs(h)", "voices"], "Settings isn't in the bar, so Voices stays");
  assert.deepEqual(kids("main-ops"), ["raw", "studio-img"], "Studio isn't in the bar, so its page stays");
  assert.deepEqual(kids("main-bots"), ["bots-index(h)", "campus"], "own-page link leads; duplicate Campus dropped");
  assert.equal((find(out, "main-bots").children![0] as MainMenuItemConfig).matchExact, true);
  assert.equal((find(out, "main-chat").children![1] as MainMenuItemConfig).label, "My logs");
  assert.deepEqual(out.items.at(-1), menu.items.at(-1), "top-level groups are left alone");
  assert.deepEqual(normalizeSections(out), out);
  assert.equal(normalizeSections(DEFAULT_MAIN_MENU), DEFAULT_MAIN_MENU, "already-normal input is returned as-is");
});

test("normalizeSections: links to one page with different params or queries are distinct", () => {
  const bot = (id: string, botId: string, extra: Partial<MainMenuItemConfig> = {}): MainMenuItemConfig =>
    ({ id, target: { kind: "DESTINATION", destinationKey: "chat.bot", params: { bot: botId } }, ...extra });
  const menu: MainMenuConfig = {
    items: [
      d("main-chat", "chat", { children: [bot("chat-c", "review-c"), d("hist", "chat.history", { target: { kind: "DESTINATION", destinationKey: "chat.history", search: "?bot=a" } })] }),
      d("main-settings", "settings", { children: [
        d("nav", "settings.navigation"),
        bot("chat-a", "review-a"), bot("chat-b", "review-b"), bot("chat-a-dup", "review-a"),
        d("hist-b", "chat.history", { target: { kind: "DESTINATION", destinationKey: "chat.history", search: "?bot=b" } }),
      ] }),
    ],
  };
  const out = normalizeSections(menu);
  assert.deepEqual(ids(find(out, "main-chat").children), ["chat-c", "hist", "chat-a", "chat-b", "hist-b"], "only the true duplicate is dropped");
  assert.deepEqual(ids(find(out, "main-settings").children), ["nav"]);
});

test("a top-level page pin never shadows its section's root, visible or hidden", () => {
  for (const hidden of [false, true]) {
    const menu: MainMenuConfig = {
      items: [
        d("pinned-prompts", "bots.prompts", { hidden }),
        d("main-bots", "bots", { children: [d("campus", "bots.campus")] }),
        d("main-settings", "settings", { children: [d("nav", "settings.navigation"), d("memory", "bots.memory")] }),
      ],
    };
    const out = normalizeSections(menu);
    assert.deepEqual(ids(find(out, "main-bots").children), ["campus", "memory"], `hidden=${hidden}`);
    assert.equal(find(out, "pinned-prompts").children, undefined);
    const resolved = resolveMainMenu({ ...DEFAULT_NAVIGATION_PAYLOAD, main: out });
    const section = activeMainSection("/bots/campus", resolved);
    assert.equal(section?.id, "main-bots", `hidden=${hidden}`);
    assert.deepEqual(section!.children.map((entry) => entry.id), ["campus", "memory"]);
  }
});

test("turn logs: default menu lists it in Chat, not Ops (TASK-3485)", () => {
  const chat = DEFAULT_MAIN_MENU.items.find((entry) => entry.id === "main-chat") as MainMenuItemConfig;
  const ops = DEFAULT_MAIN_MENU.items.find((entry) => entry.id === "main-ops") as MainMenuItemConfig;
  assert.ok(!JSON.stringify(ops).includes("ops.turn-logs"));
  // Position follows the synced reference menu (TASK-2936); only membership is product policy.
  assert.ok(chat.children!.some((entry) => entry.id === "main-tools-turn-logs"));
  const sections = resolveMainMenu({ ...DEFAULT_NAVIGATION_PAYLOAD, main: DEFAULT_MAIN_MENU });
  assert.equal(activeMainSection("/ops/turn-logs", sections)?.id, "main-chat");
});

test("Repos pages: Changes lights only on /repos, Files on /repos/files", () => {
  const menu = resolveMainMenu({ ...DEFAULT_NAVIGATION_PAYLOAD, main: DEFAULT_MAIN_MENU });
  const repos = activeMainSection("/repos/files", menu);
  assert.equal(repos?.id, "main-repos");
  const [changes, files] = repos!.children!;
  assert.equal(isMainMenuItemActive("/repos/files", changes as never), false);
  assert.equal(isMainMenuItemActive("/repos/files", files as never), true);
  assert.equal(isMainMenuItemActive("/repos", changes as never), true);
});
