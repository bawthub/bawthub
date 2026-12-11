"use client";

/**
 * TASK-3002: leaving a private conversation ends it for good.
 *
 * Every chat pane showing a private thread holds it open. A pane remounting
 * (split toggle, unfolding the phone) lets go and takes it back within the
 * same moment, so the end waits a grace period and only fires when no pane
 * holds the thread any more. Privacy is latched per thread id, so a list
 * refresh that briefly omits the thread doesn't count as leaving it.
 */
import { useEffect } from "react";
import { threadScopeKey, useThreadStore } from "./useThreadStore";

export const PRIVATE_END_GRACE_MS = 1500;

type End = () => void;
const holders = new Map<string, number>();
const latched = new Set<string>();
const pending = new Map<string, ReturnType<typeof setTimeout>>();

/** Hold a private thread open; the returned release ends it unless re-held in time. */
export function holdPrivateThread(threadId: string, end: End, graceMs = PRIVATE_END_GRACE_MS): () => void {
  clearTimeout(pending.get(threadId));
  pending.delete(threadId);
  holders.set(threadId, (holders.get(threadId) ?? 0) + 1);
  return () => {
    const left = (holders.get(threadId) ?? 1) - 1;
    if (left > 0) { holders.set(threadId, left); return; }
    holders.delete(threadId);
    pending.set(threadId, setTimeout(() => {
      pending.delete(threadId);
      if (!holders.has(threadId)) { latched.delete(threadId); end(); }
    }, graceMs));
  };
}

/** Whether the thread is private, latched once seen. Hides the earlier-session strip too. */
export function usePrivateThreadEnd(botId: string, userId: string | null, threadId: string | null): boolean {
  const scope = threadScopeKey(botId, userId);
  const seen = useThreadStore((s) => !!threadId && !!s.threadsByBot[scope]?.some((t) => t.id === threadId && t.private));
  if (seen && threadId) latched.add(threadId);
  const privateId = threadId && latched.has(threadId) ? threadId : null;
  const deleteThread = useThreadStore((s) => s.deleteThread);
  useEffect(() => {
    if (!privateId) return;
    return holdPrivateThread(privateId, () => { void deleteThread(botId, userId, privateId); });
  }, [privateId, botId, userId, deleteThread]);
  return !!privateId;
}
