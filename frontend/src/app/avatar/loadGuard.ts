/**
 * TASK-3889: remember a model load that is still running, so a page the browser
 * killed part-way (out of memory) doesn't start the same load again on return.
 *
 * The mark is written when a load starts and removed when the model has held
 * for a moment, when the viewer closes, or when the page is left normally. A
 * killed page runs none of those, so a mark still there means the load died.
 *
 * Phones also drop pages the user has switched away from, without a word to the
 * page. That is no crash, so the mark only stands while the page is on screen.
 *
 * Quitting the desktop app gives the page no word either, so there the mark
 * lasts only as long as the app's window: a killed page comes back in the same
 * window and finds it, a new launch doesn't.
 */
import { DESKTOP_AVATAR } from "@/lib/desktopMode";

const KEY = "bawthub-avatar-loading";
const store = (): Storage => (DESKTOP_AVATAR ? sessionStorage : localStorage);
/** Memory peaks while the first frames upload, so "shown" isn't yet "safe". */
export const LOAD_SETTLE_MS = 10_000;
/** An old mark is a stale story: the model or the device may have changed. */
const MARK_MAX_AGE_MS = 60 * 60 * 1000;
/** This page's own mark is a load in progress, not one that died. */
const PAGE_ID = Math.random().toString(36).slice(2);

interface LoadMark { path: string; at: number; page: string }

function readMark(): LoadMark | null {
  try {
    const mark = JSON.parse(store().getItem(KEY) ?? "null") as LoadMark | null;
    return mark && typeof mark.path === "string" && typeof mark.at === "number" ? mark : null;
  } catch {
    return null;
  }
}

/** The model whose load killed the page last time, or null. */
export function diedLoading(now = Date.now(), page = PAGE_ID): string | null {
  const mark = readMark();
  if (!mark || mark.page === page || now - mark.at > MARK_MAX_AGE_MS) return null;
  return mark.path;
}

/** Mark a load as running. Returns what to call once it is over. */
export function beginLoad(path: string, now = Date.now(), page = PAGE_ID): () => void {
  const write = (at: number) => {
    try {
      store().setItem(KEY, JSON.stringify({ path, at, page } satisfies LoadMark));
    } catch { /* storage blocked: no guard */ }
  };
  const clear = () => {
    const mark = readMark();
    // Another tab or a newer load may have replaced the mark; leave theirs.
    if (mark?.page === page && mark.path === path) store().removeItem(KEY);
  };
  const onVisibility = () => {
    if (document.hidden) clear();
    else if (!readMark()) write(Date.now());
  };
  const end = () => {
    window.removeEventListener("pagehide", end);
    document.removeEventListener("visibilitychange", onVisibility);
    clear();
  };
  if (!document.hidden) write(now);
  window.addEventListener("pagehide", end);
  document.addEventListener("visibilitychange", onVisibility);
  return end;
}
