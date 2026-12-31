/**
 * TASK-4096: which private conversations this browser tab is in.
 *
 * The tab keeps their ids in sessionStorage, which survives a reload and ends
 * with the tab. While one is on screen the tab also holds a shared browser
 * lock on it, which the browser drops when the tab closes, so any other tab
 * can tell whether somebody still has it open.
 *
 * Browsers offer locks only on https and localhost. Without them a tab can't
 * see the others, and each one ends the conversation as if it were alone.
 */
import { notePrivateSession } from "./privateSessions";

const KEY = "bawthub:private-threads";
const lockName = (threadId: string) => `${KEY}:${threadId}`;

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
  const done = locks.request(lockName(threadId), { mode: "shared" }, () => held).catch(() => {});
  return async () => { letGo(); await done; };
}

/** How long a tab gets to come back from a reload, which drops its lock. */
export const RELOAD_WAIT_MS = 5000;

/** Run `end` unless a tab has it open, or a reloading one takes it back within `waitMs`.
 *  Resolves to what `end` did, or "elsewhere". */
export async function endUnlessOpen(
  threadId: string, end: () => Promise<boolean>, waitMs = RELOAD_WAIT_MS,
): Promise<boolean | "elsewhere"> {
  const locks = globalThis.navigator?.locks;
  if (!locks) return end();
  const name = lockName(threadId);
  const whenAlone = (run: () => Promise<boolean>) =>
    locks.request(name, { ifAvailable: true }, async (alone): Promise<boolean | "elsewhere"> => {
      if (alone) return run();
      // Taken by a tab that has it open, or by one ending it right now.
      return await locks.request(name, { mode: "shared", ifAvailable: true }, (open) => (open ? "elsewhere" : true));
    });
  if (await whenAlone(async () => false) === "elsewhere") return "elsewhere";
  // Wait without the lock, so a reloading tab can take it back.
  await new Promise((resolve) => setTimeout(resolve, waitMs));
  return await whenAlone(end);
}
