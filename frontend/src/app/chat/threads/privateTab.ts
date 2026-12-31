/**
 * TASK-4096: which private conversations this browser tab is in.
 *
 * The tab keeps their ids in sessionStorage, which survives a reload and ends
 * with the tab. While one is on screen the tab also holds a shared browser
 * lock on it, which the browser drops when the tab closes, so any other tab
 * can tell whether somebody still has it open.
 *
 * Browsers offer locks only on https and localhost. Without them a tab can't
 * see the others, and goes by which pages the app knows of (`privatePresence`).
 */
import { randomUuid } from "@/lib/randomUuid";
import { notePrivateSession } from "./privateSessions";

const KEY = "bawthub:private-threads";
/** This page load, and a count that orders what it says and does: a slow "open"
 *  may reach the app after the "left" that followed it. */
export const PAGE = randomUuid();
let count = 0;
export const nextSeq = (): number => ++count;
/** Names the page holding it, and its count on coming in, so others can tell the app. */
const lockPrefix = (threadId: string) => `${KEY}:${threadId}:`;

function read(): string[] {
  try {
    const ids: unknown = JSON.parse(window.sessionStorage.getItem(KEY) ?? "[]");
    return Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [];
  } catch { return []; }
}

function write(ids: string[]): void {
  try {
    if (ids.length) window.sessionStorage.setItem(KEY, JSON.stringify(ids));
    else window.sessionStorage.removeItem(KEY);
  } catch { /* Storage is off: a reload then ends the conversation. */ }
}

export const tabIsInPrivateThread = (threadId: string): boolean => read().includes(threadId);

export function enterPrivateThread(threadId: string): void {
  notePrivateSession({ private: true, session_id: threadId });
  if (!tabIsInPrivateThread(threadId)) write([...read(), threadId]);
}

export function leavePrivateThread(threadId: string): void {
  write(read().filter((id) => id !== threadId));
}

/** Show other tabs it is open here; the returned call resolves once let go. */
export function lockPrivateThread(threadId: string): () => Promise<void> {
  const locks = globalThis.navigator?.locks;
  if (!locks) return async () => {};
  let letGo = () => {};
  const held = new Promise<void>((resolve) => { letGo = resolve; });
  const done = locks.request(`${lockPrefix(threadId)}${PAGE}:${nextSeq()}`, { mode: "shared" }, () => held).catch(() => {});
  return async () => { letGo(); await done; };
}

/** How long a tab gets to come back from a reload, which drops its lock. */
export const RELOAD_WAIT_MS = 5000;

/** The tabs of this browser that have it open, each with its count on coming in.
 *  Call it with this tab's own lock let go. */
export async function tabsInPrivateThread(threadId: string): Promise<Record<string, number>> {
  const prefix = lockPrefix(threadId), tabs: Record<string, number> = {};
  try {
    for (const { name } of (await globalThis.navigator?.locks?.query())?.held ?? []) {
      if (!name?.startsWith(prefix)) continue;
      const [page, cameIn] = name.slice(prefix.length).split(":");
      tabs[page] = Number(cameIn);
    }
  } catch { /* As without locks. */ }
  return tabs;
}
