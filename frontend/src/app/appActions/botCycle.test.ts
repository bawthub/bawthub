import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { cycleActiveBot, nextActiveBot, setBotCycleHandler } from "./botCycle";
import { appActionAvailableOn } from "@/lib/appActions";
import { DEFAULT_ACTION_SHORTCUTS, isBuiltInDefault, withDefaultActionShortcuts } from "@/lib/navigation/shortcuts";
import type { NavigationShortcut } from "@/lib/navigation/types";
import { backgroundScrollAction } from "../chat/viewport/scrollInput";

const order = ["alpha", "beta", "gamma", "delta"];
const activeSet = (...slugs: string[]) => (slug: string) => slugs.includes(slug);

test("steps to the next active bot in bar order, skipping idle ones", () => {
  assert.equal(nextActiveBot(order, activeSet("gamma", "alpha"), "alpha", 1), "gamma");
  assert.equal(nextActiveBot(order, activeSet("gamma", "alpha"), "gamma", -1), "alpha");
});

test("wraps at both ends", () => {
  assert.equal(nextActiveBot(order, activeSet("alpha", "delta"), "delta", 1), "alpha");
  assert.equal(nextActiveBot(order, activeSet("alpha", "delta"), "alpha", -1), "delta");
});

test("steps from an idle current bot by its bar position", () => {
  assert.equal(nextActiveBot(order, activeSet("delta"), "beta", 1), "delta");
  assert.equal(nextActiveBot(order, activeSet("alpha"), "beta", -1), "alpha");
});

test("with no current bot, starts from the first or last active bot", () => {
  assert.equal(nextActiveBot(order, activeSet("beta", "gamma"), null, 1), "beta");
  assert.equal(nextActiveBot(order, activeSet("beta", "gamma"), null, -1), "gamma");
});

test("does nothing when no other bot is active", () => {
  assert.equal(nextActiveBot(order, activeSet(), "alpha", 1), null);
  assert.equal(nextActiveBot(order, activeSet("alpha"), "alpha", 1), null);
  assert.equal(nextActiveBot([], activeSet("alpha"), null, 1), null);
});

test("runs the registered handler and stops after unregister", () => {
  const calls: number[] = [];
  const off = setBotCycleHandler((direction) => { calls.push(direction); return "beta"; });
  assert.equal(cycleActiveBot(1), "beta");
  cycleActiveBot(-1);
  off();
  assert.equal(cycleActiveBot(1), null);
  assert.deepEqual(calls, [1, -1]);
});

test("cycle shortcuts are live on chat routes only, keeping Alt+arrows free on /tasks", () => {
  assert.equal(appActionAvailableOn("next-active-bot", "/chat/alpha"), true);
  assert.equal(appActionAvailableOn("previous-active-bot", "/chat"), true);
  assert.equal(appActionAvailableOn("next-active-bot", "/tasks"), false);
  assert.equal(appActionAvailableOn("next-active-bot", "/chatter"), false);
  assert.equal(appActionAvailableOn("feedback", "/tasks"), true);
});

test("defaults bind Alt+arrows and yield to a user row on the chord or the action", () => {
  const defaults = withDefaultActionShortcuts([]);
  assert.deepEqual(defaults.map((shortcut) => shortcut.chord).sort(), ["alt+ArrowDown", "alt+ArrowUp", "alt+KeyL", "mod+Period"]);

  const rebound: NavigationShortcut = { id: "u1", chord: "alt+KeyJ", target: { kind: "ACTION", actionId: "next-active-bot" }, enabled: true, source: "USER" };
  const disabled: NavigationShortcut = { ...DEFAULT_ACTION_SHORTCUTS[1], id: "u2", enabled: false, source: "USER" };
  const merged = withDefaultActionShortcuts([rebound, disabled]);
  assert.deepEqual(merged.map((shortcut) => shortcut.id).sort(), ["default:limits", "default:stop-playback", "u1", "u2"]);

  // Saved for one platform, the user's key still wins over the default.
  const macOnly: NavigationShortcut = { id: "u3", chord: "mac:alt+KeyL|win:", target: { kind: "PATH", path: "/logs" }, enabled: true, source: "USER" };
  assert.ok(!withDefaultActionShortcuts([macOnly]).some((shortcut) => shortcut.id === "default:limits"));

  assert.equal(isBuiltInDefault(DEFAULT_ACTION_SHORTCUTS[0]), true);
  assert.equal(isBuiltInDefault(rebound), false);
  assert.equal(isBuiltInDefault({ id: "admin-row", source: "GLOBAL" }), false);
});

test("plain arrow keys still scroll the chat; Alt+arrows are left to shortcuts", () => {
  const win = new Window({ url: "http://localhost/chat" });
  const doc = win.document as unknown as Document;
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const key = (k: string, altKey = false) => ({ key: k, altKey, ctrlKey: false, metaKey: false, shiftKey: false, defaultPrevented: false, isComposing: false, repeat: false });
  assert.deepEqual(backgroundScrollAction(key("ArrowDown"), doc.body, container), { kind: "line", direction: 1 });
  assert.deepEqual(backgroundScrollAction(key("ArrowUp"), doc.body, container), { kind: "line", direction: -1 });
  assert.equal(backgroundScrollAction(key("ArrowDown", true), doc.body, container), null);
  win.close();
});
