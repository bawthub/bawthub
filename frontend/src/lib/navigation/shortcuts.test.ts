import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_NAVIGATION_PAYLOAD } from "./home";
import {
  encodePlatformShortcutChords,
  isReservedShortcut,
  isShortcutHelpTrigger,
  isShortcutTypingTarget,
  normalizeNavigationShortcuts,
  normalizeStoredShortcutChord,
  normalizeShortcutChord,
  parsePlatformShortcutInput,
  platformShortcutChords,
  resolveNavigationShortcut,
  shortcutConflict,
  shortcutDisplayLabel,
  shortcutEditorText,
  shortcutMapping,
  shortcutRuntimeChord,
  shortcutStrokeFromEvent,
  validateNavigationShortcuts,
} from "./shortcuts";
import type { NavigationShortcut } from "./types";

const event = (overrides: Partial<Parameters<typeof shortcutStrokeFromEvent>[0]> = {}) => ({
  code: "KeyK",
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...overrides,
});

test("shortcut capture uses physical event.code for Option and digit keys", () => {
  assert.equal(shortcutStrokeFromEvent(event({ code: "Digit1", altKey: true }), "mac"), "alt+Digit1");
  assert.equal(shortcutStrokeFromEvent(event({ code: "KeyT", metaKey: true, shiftKey: true }), "mac"), "mod+shift+KeyT");
  assert.equal(shortcutStrokeFromEvent(event({ code: "KeyT", ctrlKey: true }), "other"), "mod+KeyT");
});

test("shortcut normalization and labels support chords and sequences", () => {
  assert.equal(normalizeShortcutChord("alt+1"), "alt+Digit1");
  assert.equal(normalizeShortcutChord("g c"), "KeyG KeyC");
  assert.equal(normalizeShortcutChord("mod+shift+t"), "mod+shift+KeyT");
  assert.equal(shortcutDisplayLabel("KeyG KeyC", "other"), "G  then  C");
  assert.equal(shortcutDisplayLabel("mod+shift+KeyT", "mac"), "⌘ShiftT");
});

test("positional capture maps the space-side key on both platforms without changing legacy chords", () => {
  assert.equal(shortcutStrokeFromEvent(event({ altKey: true }), "other", "positional"), "posalt+KeyK");
  assert.equal(shortcutStrokeFromEvent(event({ metaKey: true }), "mac", "positional"), "posalt+KeyK");
  assert.equal(shortcutStrokeFromEvent(event({ ctrlKey: true }), "other"), "mod+KeyK");
  assert.equal(shortcutStrokeFromEvent(event({ metaKey: true }), "mac"), "mod+KeyK");
  assert.equal(shortcutRuntimeChord("posalt+KeyA", "mac"), "mod+KeyA");
  assert.equal(shortcutRuntimeChord("posalt+KeyA", "other"), "alt+KeyA");
  assert.equal(shortcutRuntimeChord("mod+KeyA", "mac"), "mod+KeyA");
  assert.equal(shortcutRuntimeChord("mod+KeyA", "other"), "mod+KeyA");
  assert.equal(shortcutMapping("alt+KeyA"), "semantic");
  assert.equal(shortcutMapping("posalt+KeyA"), "positional");
  assert.equal(shortcutDisplayLabel("posalt+KeyA", "mac"), "⌘A");
  assert.equal(shortcutDisplayLabel("posalt+KeyA", "other"), "Alt+A");
  assert.equal(shortcutDisplayLabel("alt+KeyA", "mac"), "⌥A");
});

test("the three positional modifier locations, physical key codes and sequence order round-trip", () => {
  const positions = [
    ["ctrlKey", "posctrl", "Ctrl", "Ctrl"],
    ["metaKey", "posmeta", "⌥", "Win"],
    ["altKey", "posalt", "⌘", "Alt"],
  ] as const;
  for (const [winKey, token, macLabel, winLabel] of positions) {
    const macKey = token === "posalt" ? "metaKey" : token === "posmeta" ? "altKey" : "ctrlKey";
    const macStroke = shortcutStrokeFromEvent(event({ code: "Digit2", [macKey]: true }), "mac", "positional");
    const winStroke = shortcutStrokeFromEvent(event({ code: "Digit2", [winKey]: true }), "other", "positional");
    assert.equal(macStroke, `${token}+Digit2`);
    assert.equal(winStroke, macStroke);
    assert.equal(shortcutDisplayLabel(macStroke!, "mac"), `${macLabel}2`);
    assert.equal(shortcutDisplayLabel(winStroke!, "other"), `${winLabel}+2`);
  }
  assert.equal(shortcutRuntimeChord("posctrl+posalt+shift+KeyA", "mac"), "mod+ctrl+shift+KeyA");
  assert.equal(shortcutRuntimeChord("posctrl+posalt+shift+KeyA", "other"), "mod+alt+shift+KeyA");
  assert.equal(shortcutRuntimeChord("KeyG posalt+KeyC", "mac"), "KeyG mod+KeyC");
  assert.equal(normalizeShortcutChord("posalt+KeyA mod+KeyB"), null);
  assert.equal(normalizeShortcutChord("posalt+mod+KeyA"), null);
});

test("cross-mode collisions and protected keys are checked on either platform", () => {
  assert.equal(shortcutConflict("posalt+KeyA", "mod+KeyA"), true); // Mac
  assert.equal(shortcutConflict("posalt+KeyA", "alt+KeyA"), true); // Windows
  assert.equal(shortcutConflict("posalt+KeyA", "ctrl+KeyA"), false);
  assert.equal(shortcutConflict("KeyG posalt+KeyC", "KeyG mod+KeyC"), true);
  assert.equal(shortcutConflict("KeyG", "KeyG posalt+KeyC"), true);
  assert.equal(isReservedShortcut("posalt+KeyK"), true); // Mac Spotlight
  assert.equal(isReservedShortcut("posalt+KeyW"), true); // Mac browser close
  assert.equal(isReservedShortcut("posalt+KeyA"), false);

  const target = { kind: "DESTINATION" as const, destinationKey: "home" };
  const semantic: NavigationShortcut = { id: "semantic", chord: "mod+KeyA", target, enabled: true, source: "USER" };
  const positional: NavigationShortcut = { ...semantic, id: "positional", chord: "posalt+KeyA" };
  assert.equal(validateNavigationShortcuts([semantic, positional], DEFAULT_NAVIGATION_PAYLOAD).ok, false);
  assert.equal(validateNavigationShortcuts([positional], {
    ...DEFAULT_NAVIGATION_PAYLOAD,
    shortcuts: [{ ...semantic, source: "GLOBAL" }],
  }).ok, false);
  const validated = validateNavigationShortcuts([positional], DEFAULT_NAVIGATION_PAYLOAD);
  assert.equal(validated.ok, true);
  assert.deepEqual(normalizeNavigationShortcuts(JSON.parse(JSON.stringify(validated.shortcuts))), [positional]);
  assert.equal(validateNavigationShortcuts([
    { ...semantic, id: "short", chord: "KeyG" },
    { ...positional, chord: "KeyG posalt+KeyC" },
  ], DEFAULT_NAVIGATION_PAYLOAD).ok, false);
});

test("independent Mac and Windows bindings round-trip without migrating legacy chords", () => {
  const mac = parsePlatformShortcutInput("Cmd+Option+G", "mac");
  const win = parsePlatformShortcutInput("Alt+G", "other");
  assert.equal(mac, "mod+alt+KeyG");
  assert.equal(win, "alt+KeyG");
  assert.equal(parsePlatformShortcutInput("Ctrl+G", "other"), "mod+KeyG");
  assert.equal(parsePlatformShortcutInput("Win+G", "other"), "meta+KeyG");
  assert.equal(shortcutEditorText(mac!, "mac"), "Cmd+Option+G");
  assert.equal(shortcutEditorText(win!, "other"), "Alt+G");
  const pair = encodePlatformShortcutChords(mac!, win!)!;
  assert.equal(pair, "mac:mod+alt+KeyG|win:alt+KeyG");
  const recordedOnWindows = shortcutStrokeFromEvent(event({ code: "KeyG", altKey: true }), "other", "positional")!;
  assert.equal(shortcutRuntimeChord(recordedOnWindows, "mac"), "mod+KeyG");
  const recordedOnMac = shortcutStrokeFromEvent(event({ code: "KeyG", metaKey: true }), "mac", "positional")!;
  assert.equal(shortcutRuntimeChord(recordedOnMac, "other"), "alt+KeyG");
  assert.deepEqual(platformShortcutChords(pair), { mac: mac!, other: win! });
  assert.deepEqual(platformShortcutChords("alt+Digit1"), { mac: "alt+Digit1", other: "alt+Digit1" });
  assert.equal(shortcutRuntimeChord(pair, "mac"), mac);
  assert.equal(shortcutRuntimeChord(pair, "other"), win);
  assert.equal(shortcutDisplayLabel(pair, "mac"), "⌘⌥G");
  assert.equal(shortcutDisplayLabel(pair, "other"), "Alt+G");
  const shortcut: NavigationShortcut = { id: "dual", chord: pair, target: { kind: "DESTINATION", destinationKey: "home" }, enabled: true, source: "USER" };
  assert.deepEqual(normalizeNavigationShortcuts(JSON.parse(JSON.stringify([shortcut]))), [shortcut]);
  assert.equal(validateNavigationShortcuts([shortcut], DEFAULT_NAVIGATION_PAYLOAD).ok, true);
  assert.equal(normalizeStoredShortcutChord("mac:foo+KeyG|win:"), null);
  assert.equal(encodePlatformShortcutChords("posalt+KeyG", "alt+KeyG"), null);
});

test("dual-platform conflict and reserved checks stay platform-specific", () => {
  const pair = encodePlatformShortcutChords("mod+alt+KeyG", "alt+KeyG")!;
  assert.equal(shortcutConflict(pair, "mod+alt+KeyG"), true); // Mac
  assert.equal(shortcutConflict(pair, "alt+KeyG"), true); // Windows
  assert.equal(shortcutConflict(pair, "alt+KeyF"), false);
  assert.equal(isReservedShortcut(encodePlatformShortcutChords("mod+Digit1", "alt+Digit1")!), true);
  assert.equal(isReservedShortcut(encodePlatformShortcutChords("alt+Digit1", "alt+Digit1")!), false);
  assert.equal(shortcutConflict(encodePlatformShortcutChords("KeyG mod+alt+KeyG", "KeyG alt+KeyG")!, "KeyG mod+alt+KeyG"), true);
});

test("reserved shortcuts include app, browser, and OS bindings", () => {
  for (const chord of [
    "mod+KeyK", "ctrl+shift+KeyK", "BracketLeft", "BracketRight", "KeyS",
    "Escape", "mod+KeyW", "mod+KeyT", "mod+Digit1", "mod+Digit9",
  ]) {
    assert.equal(isReservedShortcut(chord), true, chord);
  }
  assert.equal(isReservedShortcut("alt+Digit1"), false);
  assert.equal(isReservedShortcut("KeyG KeyC"), false);
  assert.equal(isReservedShortcut("KeyG KeyS"), true);
});

test("help question mark is reserved outside typing without stealing input or Cmd+H", () => {
  assert.equal(isShortcutHelpTrigger(shortcutStrokeFromEvent(event({ code: "Slash", shiftKey: true }), "mac")!, false), true);
  assert.equal(isShortcutHelpTrigger("shift+Slash", true), false);
  assert.equal(isShortcutHelpTrigger("mod+KeyH", false), false);
  assert.equal(isReservedShortcut("shift+Slash"), true);
  for (const chord of [
    "mod+KeyH", // Cmd+H on Mac; Ctrl+H on Windows
    "posalt+KeyH", // legacy positional Mac Cmd+H
    "mac:mod+KeyH|win:alt+KeyG",
    "mac:alt+KeyG|win:mod+KeyH",
  ]) {
    assert.equal(isReservedShortcut(chord), true, chord);
    const shortcut: NavigationShortcut = {
      id: "help", chord, target: { kind: "DESTINATION", destinationKey: "home" }, enabled: true, source: "USER",
    };
    assert.equal(validateNavigationShortcuts([shortcut], DEFAULT_NAVIGATION_PAYLOAD).ok, false, chord);
  }
  assert.equal(isReservedShortcut("alt+KeyH"), false);
});

test("bare shortcuts stay out of editable fields while modifier chords may fire", () => {
  const input = { tagName: "INPUT", isContentEditable: false };
  assert.equal(isShortcutTypingTarget(input), true);
  assert.equal(isShortcutTypingTarget({ tagName: "DIV", isContentEditable: true }), true);
  assert.equal(isShortcutTypingTarget({ tagName: "BUTTON", isContentEditable: false }), false);
});

test("PATH shortcuts are user-scoped and preserve an internal link", () => {
  const user: NavigationShortcut = { id: "future", chord: "alt+KeyF", target: { kind: "PATH", path: "/future?tab=x" }, enabled: true, source: "USER" };
  assert.equal(validateNavigationShortcuts([user], DEFAULT_NAVIGATION_PAYLOAD).ok, true);
  assert.equal(resolveNavigationShortcut(user, DEFAULT_NAVIGATION_PAYLOAD)?.href, "/future?tab=x");
  assert.equal(validateNavigationShortcuts([{ ...user, source: "GLOBAL" }], DEFAULT_NAVIGATION_PAYLOAD).ok, false);
});

test("shortcut validation accepts bot targets and rejects reserved and ambiguous chords", () => {
  const valid: NavigationShortcut[] = [
    { id: "chat-snark", chord: "alt+Digit1", target: { kind: "DESTINATION", destinationKey: "chat.bot", params: { bot: "snark" } }, enabled: true, source: "USER" },
    { id: "go-ops", chord: "KeyG KeyO", target: { kind: "DESTINATION", destinationKey: "ops" }, enabled: true, source: "USER" },
  ];
  assert.deepEqual(validateNavigationShortcuts(valid, DEFAULT_NAVIGATION_PAYLOAD), { ok: true, errors: [], shortcuts: valid });
  assert.equal(resolveNavigationShortcut(valid[0]!, DEFAULT_NAVIGATION_PAYLOAD)?.href, "/chat/snark");

  const reserved = structuredClone(valid);
  reserved[0]!.chord = "mod+KeyK";
  assert.equal(validateNavigationShortcuts(reserved, DEFAULT_NAVIGATION_PAYLOAD).ok, false);

  const ambiguous: NavigationShortcut[] = [
    { id: "g", chord: "KeyG", target: { kind: "DESTINATION", destinationKey: "home" }, enabled: true, source: "USER" },
    { id: "gc", chord: "KeyG KeyC", target: { kind: "DESTINATION", destinationKey: "chat" }, enabled: true, source: "USER" },
  ];
  const result = validateNavigationShortcuts(ambiguous, DEFAULT_NAVIGATION_PAYLOAD);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes("sequence prefix")));
});

test("action shortcuts (TASK-1694) round-trip, resolve, and reject unknown actions", () => {
  const shortcut: NavigationShortcut = { id: "act", chord: "alt+KeyM", target: { kind: "ACTION", actionId: "message-bots" }, enabled: true, source: "USER" };
  assert.deepEqual(normalizeNavigationShortcuts(JSON.parse(JSON.stringify([shortcut]))), [shortcut]);
  assert.equal(validateNavigationShortcuts([shortcut], DEFAULT_NAVIGATION_PAYLOAD).ok, true);
  const resolved = resolveNavigationShortcut(shortcut, DEFAULT_NAVIGATION_PAYLOAD);
  assert.equal(resolved?.label, "Message bots");
  assert.equal(resolved?.href, "");
  assert.equal(resolved?.detail, "Send one message to several agent bots");
  const unknown = { ...shortcut, target: { kind: "ACTION", actionId: "nope" } };
  assert.deepEqual(normalizeNavigationShortcuts([unknown]), []);
  assert.equal(validateNavigationShortcuts([unknown], DEFAULT_NAVIGATION_PAYLOAD).ok, false);
  const page: NavigationShortcut = { ...shortcut, id: "page", target: { kind: "DESTINATION", destinationKey: "home" } };
  assert.equal(resolveNavigationShortcut(page, DEFAULT_NAVIGATION_PAYLOAD)?.detail, resolveNavigationShortcut(page, DEFAULT_NAVIGATION_PAYLOAD)?.href);
});

test("a shortcut may bind only one platform", () => {
  const winOnly = encodePlatformShortcutChords("", "alt+Digit2")!;
  const macOnly = encodePlatformShortcutChords("mod+alt+KeyG", " ")!;
  assert.equal(winOnly, "mac:|win:alt+Digit2");
  assert.equal(macOnly, "mac:mod+alt+KeyG|win:");
  assert.equal(encodePlatformShortcutChords("", ""), null);
  assert.equal(encodePlatformShortcutChords("foo+KeyG", "alt+KeyG"), null);
  assert.equal(normalizeStoredShortcutChord(winOnly), winOnly);
  assert.equal(normalizeStoredShortcutChord("mac:|win:"), null);
  assert.equal(shortcutRuntimeChord(winOnly, "mac"), "");
  assert.equal(shortcutRuntimeChord(winOnly, "other"), "alt+Digit2");
  assert.equal(shortcutDisplayLabel(winOnly, "mac"), "—");
  assert.equal(shortcutDisplayLabel(winOnly, "other"), "Alt+2");
  assert.deepEqual(platformShortcutChords(macOnly), { mac: "mod+alt+KeyG", other: "" });
  // Blank sides never conflict with each other.
  assert.equal(shortcutConflict(winOnly, macOnly), false);
  assert.equal(shortcutConflict(winOnly, "mac:mod+KeyJ|win:alt+Digit2"), true);
  const one: NavigationShortcut = { id: "w", chord: winOnly, target: { kind: "DESTINATION", destinationKey: "home" }, enabled: true, source: "USER" };
  const two: NavigationShortcut = { ...one, id: "m", chord: macOnly };
  assert.deepEqual(normalizeNavigationShortcuts(JSON.parse(JSON.stringify([one, two]))), [one, two]);
  assert.equal(validateNavigationShortcuts([one, two], DEFAULT_NAVIGATION_PAYLOAD).ok, true);
});

