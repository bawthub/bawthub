/**
 * TASK-1380: the board's URL params, and the saved board a bare /tasks/board
 * opens on. The URL is the board's state (a filtered board is linkable); the
 * user's last view, time filter and filters are also saved to their server
 * preferences, so any way back to the board (the menu, a new tab, the phone)
 * opens it as they left it. A link that carries board params wins. The search
 * is never saved.
 */

import type { TaskRowFilters } from "@/lib/taskRowFilters";
import { DEFAULT_BOARD_VIEW } from "@/lib/taskBoard";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

export type BoardParamKey = "q" | "view" | "updated" | "lane" | keyof TaskRowFilters;

/** Each board URL param's default: the URL carries only what differs. */
export const BOARD_PARAM_DEFAULTS: Record<BoardParamKey, string> = {
  q: "",
  view: DEFAULT_BOARD_VIEW,
  updated: "default",
  project: "all",
  bot: "all",
  priority: "all",
  waiting: "all",
  label: "",
  lane: "",
};

/** The params that are saved: not the search, and not the waiting and label filters, which are a passing look. */
export const SAVED_BOARD_PARAMS = ["view", "updated", "project", "bot", "priority"] as const satisfies readonly BoardParamKey[];
type SavedKey = (typeof SAVED_BOARD_PARAMS)[number];

/** A saved board: its non-default params, the way the URL carries them. */
export type BoardPrefs = Partial<Record<SavedKey, string>>;

/** The server preference key. */
export const BOARD_PREFS_KEY = ACCOUNT_PREF_KEYS.boardView;

/** This browser's copy, read before the server preferences load (per user). */
export function localBoardPrefsKey(user: string): string {
  return `bawthub-board-prefs:${user}`;
}

/** A stored value as BoardPrefs: only the saved keys' non-default strings. Null when it isn't an object. */
export function readBoardPrefs(value: unknown): BoardPrefs | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const prefs: BoardPrefs = {};
  for (const key of SAVED_BOARD_PARAMS) {
    const v = (value as Record<string, unknown>)[key];
    if (typeof v === "string" && v && v !== BOARD_PARAM_DEFAULTS[key]) prefs[key] = v;
  }
  return prefs;
}

/** The saved params a URL carries. */
export function boardPrefsOf(params: URLSearchParams): BoardPrefs {
  return readBoardPrefs(Object.fromEntries(SAVED_BOARD_PARAMS.map((k) => [k, params.get(k)]))) ?? {};
}

function samePrefs(a: BoardPrefs, b: BoardPrefs): boolean {
  return SAVED_BOARD_PARAMS.every((k) => (a[k] ?? "") === (b[k] ?? ""));
}

/** `params` with `changes` applied; a param at its default is dropped. */
export function withBoardParams(params: URLSearchParams, changes: Partial<Record<BoardParamKey, string>>): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const [key, value] of Object.entries(changes)) {
    if (value && value !== BOARD_PARAM_DEFAULTS[key as BoardParamKey]) next.set(key, value);
    else next.delete(key);
  }
  return next;
}

/** The board change to save, or null when `changes` touch only the search. */
export function boardPrefsToSave(next: URLSearchParams, changes: Partial<Record<BoardParamKey, string>>): BoardPrefs | null {
  return SAVED_BOARD_PARAMS.some((k) => k in changes) ? boardPrefsOf(next) : null;
}

/**
 * The URL to open the board on, or null to keep the URL as it is. `server` is
 * the server-saved board (undefined while the preferences load, null when none
 * is saved); `local` is this browser's copy. The server wins once loaded.
 *
 * The saved board fills a URL with no saved params. A URL that already shows a
 * saved board (this browser's copy, say, before the server answered) moves to
 * the newer server one. Any other URL is a link someone opened on purpose, and
 * it wins, including one that spells out a default (?view=kanban): the board
 * never writes a default into the URL, so only a link carries one.
 */
export function hydrateBoardParams(
  url: URLSearchParams,
  server: BoardPrefs | null | undefined,
  local: BoardPrefs | null,
): URLSearchParams | null {
  const target = server ?? local;
  if (!target) return null;
  const current = boardPrefsOf(url);
  const spelledDefault = SAVED_BOARD_PARAMS.some((k) => url.has(k) && current[k] === undefined);
  const ours = !spelledDefault && (Object.keys(current).length === 0
    || [server, local].some((saved) => saved && samePrefs(saved, current)));
  if (!ours || samePrefs(current, target)) return null;
  return withBoardParams(url, Object.fromEntries(SAVED_BOARD_PARAMS.map((k) => [k, target[k] ?? ""])));
}
