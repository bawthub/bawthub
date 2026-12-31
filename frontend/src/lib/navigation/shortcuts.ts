import { actionIconRef, findAppAction, isAppActionId } from "@/lib/appActions";
import { isRecord } from "./types";
import { parseNavigationTarget, resolveNavigationTarget } from "./targets";
import type { NavigationPayload, NavigationShortcut, ShortcutTarget } from "./types";

export const SHORTCUT_SEQUENCE_TIMEOUT_MS = 1_000;
export const MAX_NAV_SHORTCUTS = 100;

/**
 * Built-in action shortcuts (TASK-2928), shown as "Default" rows. A user row whose
 * keys clash on either platform, or any row bound to the same action, replaces the default.
 */
export const DEFAULT_ACTION_SHORTCUTS: readonly NavigationShortcut[] = [
  { id: "default:next-active-bot", chord: "alt+ArrowDown", target: { kind: "ACTION", actionId: "next-active-bot" }, enabled: true, source: "GLOBAL" },
  { id: "default:previous-active-bot", chord: "alt+ArrowUp", target: { kind: "ACTION", actionId: "previous-active-bot" }, enabled: true, source: "GLOBAL" },
  { id: "default:stop-playback", chord: "mod+Period", target: { kind: "ACTION", actionId: "stop-playback" }, enabled: true, source: "GLOBAL" },
  { id: "default:limits", chord: "alt+KeyL", target: { kind: "ACTION", actionId: "limits" }, enabled: true, source: "GLOBAL" },
];

/** True for a built-in default row (editable: saving makes the user's own row). */
export function isBuiltInDefault(shortcut: Pick<NavigationShortcut, "id" | "source">): boolean {
  return shortcut.source === "GLOBAL" && DEFAULT_ACTION_SHORTCUTS.some((entry) => entry.id === shortcut.id);
}

/** Stored shortcuts plus each built-in default nothing has replaced. */
export function withDefaultActionShortcuts(shortcuts: readonly NavigationShortcut[]): NavigationShortcut[] {
  const actions = new Set(shortcuts.flatMap((shortcut) => shortcut.target.kind === "ACTION" ? [shortcut.target.actionId] : []));
  const defaults = DEFAULT_ACTION_SHORTCUTS.filter((shortcut) =>
    !shortcuts.some((saved) => shortcutConflict(saved.chord, shortcut.chord)) && !(shortcut.target.kind === "ACTION" && actions.has(shortcut.target.actionId)));
  return [...shortcuts, ...defaults].sort((left, right) => left.chord.localeCompare(right.chord));
}

export type ShortcutPlatform = "mac" | "other";
export type ShortcutMapping = "semantic" | "positional";

// Positional tokens name the Windows key locations: Ctrl (outer), Meta (middle), Alt (space-side).
// On a Mac those same locations are Control, Option, and Command respectively.
const POSITIONAL_MODIFIERS = ["posctrl", "posmeta", "posalt"] as const;
const PLATFORMS: ShortcutPlatform[] = ["mac", "other"];

export interface ShortcutKeyboardEventLike {
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

export interface ResolvedNavigationShortcut extends NavigationShortcut {
  label: string;
  /** Empty for an action shortcut. */
  href: string;
  /** Where it goes (the href) or what it does (the action's description). */
  detail: string;
  icon: string;
  external: boolean;
}

const MODIFIER_ORDER = ["mod", "ctrl", "meta", "alt", ...POSITIONAL_MODIFIERS, "shift"] as const;
const MODIFIER_CODES = new Set([
  "AltLeft", "AltRight", "ControlLeft", "ControlRight",
  "MetaLeft", "MetaRight", "ShiftLeft", "ShiftRight",
]);
const CODE_ALIASES: Record<string, string> = {
  esc: "Escape",
  escape: "Escape",
  tab: "Tab",
  space: "Space",
  "[": "BracketLeft",
  "]": "BracketRight",
  ".": "Period",
  arrowup: "ArrowUp",
  arrowdown: "ArrowDown",
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
};

export function detectShortcutPlatform(): ShortcutPlatform {
  const browserNavigator = (globalThis as {
    navigator?: { platform?: string; userAgent?: string };
  }).navigator;
  if (!browserNavigator) return "other";
  return /Mac|iPhone|iPad|iPod/i.test(browserNavigator.platform || browserNavigator.userAgent || "") ? "mac" : "other";
}

export function shortcutStrokeFromEvent(
  event: ShortcutKeyboardEventLike,
  platform: ShortcutPlatform = detectShortcutPlatform(),
  mapping: ShortcutMapping = "semantic",
): string | null {
  if (!event.code || MODIFIER_CODES.has(event.code)) return null;
  const modifiers = new Set<string>();
  if (mapping === "positional") {
    if (event.ctrlKey) modifiers.add("posctrl");
    if (platform === "mac") {
      if (event.altKey) modifiers.add("posmeta");
      if (event.metaKey) modifiers.add("posalt");
    } else {
      if (event.metaKey) modifiers.add("posmeta");
      if (event.altKey) modifiers.add("posalt");
    }
  } else {
    if (platform === "mac") {
      if (event.metaKey) modifiers.add("mod");
      if (event.ctrlKey) modifiers.add("ctrl");
    } else {
      if (event.ctrlKey) modifiers.add("mod");
      if (event.metaKey) modifiers.add("meta");
    }
    if (event.altKey) modifiers.add("alt");
  }
  if (event.shiftKey) modifiers.add("shift");
  return [...MODIFIER_ORDER.filter((modifier) => modifiers.has(modifier)), normalizeCode(event.code)].join("+");
}

export function normalizeShortcutChord(rawChord: string): string | null {
  const rawStrokes = rawChord.trim().split(/\s+/).filter(Boolean);
  if (rawStrokes.length < 1 || rawStrokes.length > 2) return null;
  const strokes: string[] = [];
  for (const rawStroke of rawStrokes) {
    const parts = rawStroke.split("+").map((part) => part.trim()).filter(Boolean);
    if (parts.length === 0) return null;
    const rawCode = parts.at(-1)!;
    const code = normalizeCode(rawCode);
    if (!code || MODIFIER_CODES.has(code)) return null;
    const modifiers = new Set<string>();
    for (const part of parts.slice(0, -1)) {
      const modifier = normalizeModifier(part);
      if (!modifier) return null;
      modifiers.add(modifier);
    }
    if ([...modifiers].some((modifier) => POSITIONAL_MODIFIERS.includes(modifier as typeof POSITIONAL_MODIFIERS[number]))
      && [...modifiers].some((modifier) => ["mod", "ctrl", "meta", "alt"].includes(modifier))) return null;
    strokes.push([...MODIFIER_ORDER.filter((modifier) => modifiers.has(modifier)), code].join("+"));
  }
  const tokens = strokes.flatMap((stroke) => stroke.split("+").slice(0, -1));
  if (tokens.some((part) => POSITIONAL_MODIFIERS.includes(part as typeof POSITIONAL_MODIFIERS[number]))
    && tokens.some((part) => ["mod", "ctrl", "meta", "alt"].includes(part))) return null;
  return strokes.join(" ");
}

export function shortcutMapping(chord: string): ShortcutMapping {
  return chord.split(/[ +]/).some((part) => POSITIONAL_MODIFIERS.includes(part as typeof POSITIONAL_MODIFIERS[number]))
    ? "positional" : "semantic";
}

// One DB chord holds both platform-specific bindings; either side may be empty (no shortcut on that platform).
// Legacy chords remain valid and keep their old meaning.
const PLATFORM_PAIR = /^mac:([^|]*)\|win:([^|]*)$/;

export function platformShortcutChords(chord: string): { mac: string; other: string } {
  const match = PLATFORM_PAIR.exec(chord);
  return match ? { mac: match[1]!, other: match[2]! } : {
    mac: projectLegacyChord(chord, "mac"), other: projectLegacyChord(chord, "other"),
  };
}

/** Either binding may be blank (no shortcut on that platform), but not both. */
export function encodePlatformShortcutChords(mac: string, windows: string): string | null {
  const side = (raw: string): string | null => {
    if (!raw.trim()) return "";
    const normalized = normalizeShortcutChord(raw);
    return normalized && shortcutMapping(normalized) === "semantic" && !normalized.includes("|") ? normalized : null;
  };
  const normalizedMac = side(mac);
  const normalizedWindows = side(windows);
  if (normalizedMac === null || normalizedWindows === null || (!normalizedMac && !normalizedWindows)) return null;
  return `mac:${normalizedMac}|win:${normalizedWindows}`;
}

export function parsePlatformShortcutInput(input: string, platform: ShortcutPlatform): string | null {
  const mapped = platform === "other"
    ? input.replace(/\bctrl(?=\+)/gi, "mod").replace(/\bwin(?=\+)/gi, "meta")
    : input;
  return normalizeShortcutChord(mapped);
}

export function shortcutEditorText(chord: string, platform: ShortcutPlatform): string {
  return chord.split(" ").map((stroke) => stroke.split("+").map((part) => {
    if (part === "mod") return platform === "mac" ? "Cmd" : "Ctrl";
    if (part === "alt") return platform === "mac" ? "Option" : "Alt";
    if (part === "meta") return "Win";
    if (part === "ctrl") return "Ctrl";
    if (part === "shift") return "Shift";
    return displayCode(part);
  }).join("+")).join(" ");
}

export function normalizeStoredShortcutChord(raw: string): string | null {
  if (raw.startsWith("mac:") || raw.includes("|")) {
    const pair = PLATFORM_PAIR.exec(raw);
    return pair ? encodePlatformShortcutChords(pair[1]!, pair[2]!) : null;
  }
  return normalizeShortcutChord(raw);
}

/** Empty when the shortcut has no binding on this platform. */
export function shortcutRuntimeChord(chord: string, platform: ShortcutPlatform): string {
  return platformShortcutChords(chord)[platform];
}

// Old positional tokens are supported for backward compatibility; new bindings use explicit pairs.
function projectLegacyChord(chord: string, platform: ShortcutPlatform): string {
  if (shortcutMapping(chord) === "semantic") return chord;
  const replacements: Record<typeof POSITIONAL_MODIFIERS[number], string> = platform === "mac"
    ? { posctrl: "ctrl", posmeta: "alt", posalt: "mod" }
    : { posctrl: "mod", posmeta: "meta", posalt: "alt" };
  const projected = chord.split(" ").map((stroke) => stroke.split("+").map((part) =>
    part in replacements ? replacements[part as typeof POSITIONAL_MODIFIERS[number]] : part
  ).join("+")).join(" ");
  return normalizeShortcutChord(projected) ?? projected;
}

export function shortcutConflict(chord: string, otherChord: string): boolean {
  return PLATFORMS.some((platform) => {
    const left = shortcutRuntimeChord(chord, platform);
    const right = shortcutRuntimeChord(otherChord, platform);
    if (!left || !right) return false;
    return left === right || left.startsWith(`${right} `) || right.startsWith(`${left} `);
  });
}

export function isReservedShortcut(rawChord: string): boolean {
  const chord = normalizeStoredShortcutChord(rawChord);
  if (!chord) return true;
  return PLATFORMS.some((platform) => shortcutRuntimeChord(chord, platform).split(" ").filter(Boolean).some(isReservedStroke));
}

export function shortcutDisplayLabel(rawChord: string, platform: ShortcutPlatform = detectShortcutPlatform()): string {
  const projected = shortcutRuntimeChord(rawChord, platform);
  if (!projected) return "—";
  const chord = normalizeShortcutChord(projected) ?? projected;
  return chord.split(" ").map((stroke) => stroke.split("+").map((part) => {
    if (part === "mod") return platform === "mac" ? "⌘" : "Ctrl";
    if (part === "ctrl") return "Ctrl";
    if (part === "meta") return platform === "mac" ? "⌘" : "Win";
    if (part === "alt") return platform === "mac" ? "⌥" : "Alt";
    if (part === "posctrl") return "Ctrl";
    if (part === "posmeta") return platform === "mac" ? "⌥" : "Win";
    if (part === "posalt") return platform === "mac" ? "⌘" : "Alt";
    if (part === "shift") return "Shift";
    return displayCode(part);
  }).join(platform === "mac" ? "" : "+")).join("  then  ");
}

/** How the enabled shortcut for an app action reads on this platform; null when it has none. */
export function actionShortcutLabel(
  shortcuts: readonly NavigationShortcut[], actionId: string, platform: ShortcutPlatform = detectShortcutPlatform(),
): string | null {
  const bound = shortcuts.find((shortcut) => shortcut.enabled && shortcut.target.kind === "ACTION"
    && shortcut.target.actionId === actionId && shortcutRuntimeChord(shortcut.chord, platform) !== "");
  return bound ? shortcutDisplayLabel(bound.chord, platform) : null;
}

export function isShortcutHelpTrigger(stroke: string, typingTarget: boolean): boolean {
  return stroke === "shift+Slash" && !typingTarget;
}

export function shortcutHasCommandModifier(stroke: string): boolean {
  const modifiers = stroke.split("+").slice(0, -1);
  return modifiers.some((modifier) => modifier !== "shift");
}

export function isShortcutTypingTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const element = target as { tagName?: unknown; isContentEditable?: unknown };
  const tag = typeof element.tagName === "string" ? element.tagName.toLowerCase() : "";
  return tag === "input" || tag === "textarea" || tag === "select" || element.isContentEditable === true;
}

export function resolveNavigationShortcut(
  shortcut: NavigationShortcut,
  payload: Pick<NavigationPayload, "catalog" | "customDestinations">,
): ResolvedNavigationShortcut | null {
  if (shortcut.target.kind === "ACTION") {
    const action = findAppAction(shortcut.target.actionId);
    return action ? { ...shortcut, label: action.label, href: "", detail: action.description, icon: actionIconRef(action), external: false } : null;
  }
  const resolved = resolveNavigationTarget(shortcut.target, payload);
  return resolved ? { ...shortcut, label: resolved.label, href: resolved.href, detail: resolved.href, icon: resolved.icon, external: resolved.external } : null;
}

/** Shortcut target parser: an app action, or any navigation target (paths allowed). */
export function parseShortcutTarget(value: unknown): ShortcutTarget | null {
  if (isRecord(value) && value.kind === "ACTION") {
    return isAppActionId(value.actionId) ? { kind: "ACTION", actionId: value.actionId } : null;
  }
  return parseNavigationTarget(value, { allowPath: true });
}

export function normalizeNavigationShortcuts(raw: unknown): NavigationShortcut[] {
  if (!Array.isArray(raw)) return [];
  const shortcuts: NavigationShortcut[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id.trim() : "";
    const chord = typeof record.chord === "string" ? normalizeStoredShortcutChord(record.chord) : null;
    const target = parseShortcutTarget(record.target);
    if (!id || !chord || !target || (record.source === "GLOBAL" && target.kind === "PATH") || seen.has(chord)) continue;
    seen.add(chord);
    shortcuts.push({
      id,
      chord,
      target,
      enabled: record.enabled !== false,
      source: record.source === "GLOBAL" ? "GLOBAL" : "USER",
    });
    if (shortcuts.length >= MAX_NAV_SHORTCUTS) break;
  }
  return shortcuts;
}

export function validateNavigationShortcuts(
  raw: unknown,
  payload: Pick<NavigationPayload, "catalog" | "customDestinations"> & Partial<Pick<NavigationPayload, "shortcuts">>,
): { ok: boolean; errors: string[]; shortcuts: NavigationShortcut[] } {
  if (!Array.isArray(raw)) return { ok: false, errors: ["shortcuts must be an array"], shortcuts: [] };
  if (raw.length > MAX_NAV_SHORTCUTS) return { ok: false, errors: [`shortcuts must contain at most ${MAX_NAV_SHORTCUTS} items`], shortcuts: [] };
  const shortcuts = normalizeNavigationShortcuts(raw);
  const errors: string[] = [];
  if (shortcuts.length !== raw.length) errors.push("shortcuts contain invalid or duplicate entries");
  for (const shortcut of shortcuts) {
    if (isReservedShortcut(shortcut.chord)) errors.push(`${shortcut.chord} is reserved`);
    if (!resolveNavigationShortcut(shortcut, payload)) errors.push(`${shortcut.chord} has an unavailable target`);
    if (shortcuts.some((other) => other.id !== shortcut.id && shortcutConflict(shortcut.chord, other.chord))
      || payload.shortcuts?.some((other) =>
        other.source === "GLOBAL" && other.chord !== shortcut.chord && shortcutConflict(shortcut.chord, other.chord))) {
      errors.push(`${shortcut.chord} conflicts with another shortcut or sequence prefix on Mac or Windows`);
    }
  }
  return { ok: errors.length === 0, errors, shortcuts };
}

function normalizeModifier(value: string): typeof MODIFIER_ORDER[number] | null {
  const lower = value.toLowerCase();
  if (lower === "cmd" || lower === "command" || lower === "mod") return "mod";
  if (lower === "control" || lower === "ctrl") return "ctrl";
  if (lower === "meta") return "meta";
  if (lower === "option" || lower === "opt" || lower === "alt") return "alt";
  if (POSITIONAL_MODIFIERS.includes(lower as typeof POSITIONAL_MODIFIERS[number])) return lower as typeof POSITIONAL_MODIFIERS[number];
  if (lower === "shift") return "shift";
  return null;
}

function normalizeCode(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  if (CODE_ALIASES[lower]) return CODE_ALIASES[lower];
  if (/^[a-z]$/i.test(trimmed)) return `Key${trimmed.toUpperCase()}`;
  if (/^[0-9]$/.test(trimmed)) return `Digit${trimmed}`;
  if (/^key[a-z]$/i.test(trimmed)) return `Key${trimmed.slice(-1).toUpperCase()}`;
  if (/^digit[0-9]$/i.test(trimmed)) return `Digit${trimmed.slice(-1)}`;
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function isReservedStroke(stroke: string): boolean {
  const parts = stroke.split("+");
  const code = parts.at(-1)!;
  const modifiers = new Set(parts.slice(0, -1));
  if (code === "Escape") return true;
  if (modifiers.size === 0 && ["BracketLeft", "BracketRight", "KeyS"].includes(code)) return true;
  if (["mod+KeyK", "ctrl+shift+KeyK", "shift+Slash"].includes(stroke)) return true;
  if (modifiers.has("mod") && ["KeyH", "KeyW", "KeyT", "KeyN", "KeyL", "KeyR", "KeyQ", "Tab"].includes(code)) return true;
  if (modifiers.has("mod") && /^Digit[1-9]$/.test(code)) return true;
  return false;
}

function displayCode(code: string): string {
  if (/^Key[A-Z]$/.test(code)) return code.slice(-1);
  if (/^Digit[0-9]$/.test(code)) return code.slice(-1);
  const labels: Record<string, string> = {
    Escape: "Esc",
    Space: "Space",
    Tab: "Tab",
    BracketLeft: "[",
    BracketRight: "]",
    Period: ".",
    ArrowUp: "↑",
    ArrowDown: "↓",
    ArrowLeft: "←",
    ArrowRight: "→",
  };
  return labels[code] ?? code;
}
