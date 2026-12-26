import { withArtifactPopup } from "@/lib/artifactPopupUrl";
import { isTaskRef, normalizeTaskRef } from "@/lib/taskLink";

/**
 * URL state for the shared task popup (TASK-1616 F9).
 *
 * While the popup is open, the current page's URL carries
 * `?taskModal=<TASK-N|cuid>`, so a reload reopens it and Back closes it.
 * It is its own parameter because `?task=` already means something else on
 * three surfaces: the projects page highlight, the repos task lens and the
 * chat pane's task binding.
 *
 * Each history entry the popup pushes records how many popup entries sit
 * on top of the page (`taskModalDepth`), so closing can step back past
 * all of them to the page the popup was opened from.
 */
export const TASK_MODAL_PARAM = "taskModal";

const DEPTH_KEY = "taskModalDepth";

// Any plain id token, not only TASK-N or a cuid: imported or seeded tasks can
// carry other ids (e.g. "demo-task-13"), and the popup pushes whatever id it
// was opened with. Rejecting one here closed the popup on its first open.
const PLAIN_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

/** The task ref in the URL, or null when absent or not a task ref. */
export function readTaskModalParam(search: string): string | null {
  const raw = new URLSearchParams(search).get(TASK_MODAL_PARAM)?.trim();
  return raw && (isTaskRef(raw) || PLAIN_ID_RE.test(raw)) ? normalizeTaskRef(raw) : null;
}

/** The page's own query: `search` without the task popup or a Playground item over it. */
export function pageSearch(search: string): string {
  return withArtifactPopup(withTaskModalParam(search, null), null);
}

/** `search` with `ref` opened on top of everything, including an open Playground item. */
export function withTaskOnTop(search: string, ref: string): string {
  return withTaskModalParam(withTaskModalParam(search, null), ref);
}

/** `search` with the popup param set to `ref`, or removed when `ref` is null. */
export function withTaskModalParam(search: string, ref: string | null): string {
  const params = new URLSearchParams(search);
  if (ref) params.set(TASK_MODAL_PARAM, ref);
  else params.delete(TASK_MODAL_PARAM);
  const next = params.toString();
  return next ? `?${next}` : "";
}

/** How many popup history entries this entry sits on (0 when none). */
export function taskModalDepth(state: unknown): number {
  if (!state || typeof state !== "object") return 0;
  const depth = (state as Record<string, unknown>)[DEPTH_KEY];
  return typeof depth === "number" && Number.isInteger(depth) && depth > 0 ? depth : 0;
}

/** History state for an entry `depth` popup entries deep, keeping the page's own state. */
export function withTaskModalDepth(state: unknown, depth: number): Record<string, unknown> {
  const base = state && typeof state === "object" ? (state as Record<string, unknown>) : {};
  return { ...base, [DEPTH_KEY]: depth };
}

/**
 * The router's position in browser history: React Router keeps `idx` in
 * `history.state` and carries it across replace navigations, so it survives
 * a page rewriting its own query string while the popup is open. Null when
 * unavailable (no window, or a history entry the router did not write).
 */
export function browserHistoryIndex(): number | null {
  if (typeof window === "undefined") return null;
  const idx = (window.history.state as { idx?: unknown } | null)?.idx;
  return typeof idx === "number" && Number.isInteger(idx) && idx >= 0 ? idx : null;
}

/** The page entry a popup opened over: its history index and URL. */
export interface TaskModalOpening {
  index: number;
  pathname: string;
  search: string;
}

const OPENINGS_KEY = "bawthub.taskModalOpenings";
const MAX_SAVED_OPENINGS = 20;

type OpeningStore = Pick<Storage, "getItem" | "setItem">;

function sessionStore(): OpeningStore | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function readOpenings(store: OpeningStore): Array<[string, TaskModalOpening]> {
  try {
    const parsed: unknown = JSON.parse(store.getItem(OPENINGS_KEY) ?? "[]");
    return Array.isArray(parsed) ? (parsed as Array<[string, TaskModalOpening]>) : [];
  } catch {
    return [];
  }
}

/**
 * Remember, per history entry (React Router's `location.key`, which survives
 * a reload but changes on every push or replace), which entry the open popup
 * steps back to. A reload loses the in-memory record and a page's own replace
 * has already dropped the depth from `location.state`, so this is what lets
 * close still return to the page after both (TASK-1616 F9 r2). Keys are unique
 * per entry, so an old record can never answer for another entry.
 */
export function saveTaskModalOpening(key: string, opening: TaskModalOpening, store: OpeningStore | null = sessionStore()): void {
  if (!store || !key || key === "default") return;
  const rest = readOpenings(store).filter(([savedKey]) => savedKey !== key);
  const next = [...rest, [key, opening] as [string, TaskModalOpening]].slice(-MAX_SAVED_OPENINGS);
  try {
    store.setItem(OPENINGS_KEY, JSON.stringify(next));
  } catch {
    // Storage full or blocked: close falls back to the depth.
  }
}

/** The saved opening for this entry, when it is a page at or below `currentIndex`. */
export function loadTaskModalOpening(key: string, currentIndex: number | null, store: OpeningStore | null = sessionStore()): TaskModalOpening | null {
  if (!store || !key || key === "default" || currentIndex === null) return null;
  const found = readOpenings(store).find(([savedKey]) => savedKey === key)?.[1];
  if (!found || typeof found.index !== "number" || !Number.isInteger(found.index)) return null;
  if (found.index < 0 || found.index > currentIndex) return null;
  if (typeof found.pathname !== "string" || typeof found.search !== "string") return null;
  return { index: found.index, pathname: found.pathname, search: found.search };
}

/**
 * How many entries closing the popup steps back. The history index the
 * popup opened on is the authority: the depth in `location.state` is lost
 * when a page replaces its URL without carrying state (TASK-1616 F9 r1).
 * The depth is the fallback when no index is known. 0 means strip the param
 * in place.
 */
export function taskModalCloseSteps(baseIndex: number | null, currentIndex: number | null, stateDepth: number): number {
  if (baseIndex !== null && currentIndex !== null) return Math.max(0, currentIndex - baseIndex);
  return stateDepth;
}

/**
 * The query the opening entry should carry after closing, when the page
 * rewrote its own query while the popup was open; null when it did not, or
 * when the popup is closing on another page.
 */
export function pageRewriteOnClose(
  opening: { pathname: string; search: string },
  closing: { pathname: string; search: string },
): string | null {
  if (opening.pathname !== closing.pathname) return null;
  const search = pageSearch(closing.search);
  return search === pageSearch(opening.search) ? null : search;
}

type HistoryWrites = Pick<History, "pushState" | "replaceState">;

/**
 * Calls `onWrite` right after each pushState and replaceState on `history`,
 * until the returned function stops it. This is the fallback for browsers
 * without the Navigation API's currententrychange. Stopping puts a method
 * back only while it is still this wrapper, so a wrapper added later is
 * never removed. A wrapper left under one stays inert.
 */
export function observeHistoryWrites(history: HistoryWrites, onWrite: () => void): () => void {
  let active = true;
  const wrap = (name: keyof HistoryWrites) => {
    const original = history[name];
    const wrapper = function (this: unknown, ...args: Parameters<History["pushState"]>) {
      original.apply(this, args);
      if (active) onWrite();
    };
    history[name] = wrapper;
    return () => {
      if (history[name] === wrapper) history[name] = original;
    };
  };
  const restores = [wrap("pushState"), wrap("replaceState")];
  return () => {
    active = false;
    for (const restore of restores) restore();
  };
}

/** Whether the URL ref names the open task (`shortId` is known once it loads). */
export function taskModalRefMatches(
  urlRef: string | null,
  openId: string | null,
  loaded: { id: string; shortId: string } | null,
): boolean {
  if (!urlRef || !openId) return false;
  if (normalizeTaskRef(urlRef) === normalizeTaskRef(openId)) return true;
  return loaded !== null && loaded.id === openId && normalizeTaskRef(loaded.shortId) === normalizeTaskRef(urlRef);
}
