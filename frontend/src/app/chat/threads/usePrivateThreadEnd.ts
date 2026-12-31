"use client";

/**
 * TASK-3002: leaving a private conversation ends it for good.
 *
 * Every chat pane showing a private thread holds it open. A pane remounting
 * (split toggle, unfolding the phone) lets go and takes it back within the
 * same moment, so the end waits a grace period and only fires when no pane
 * holds the thread any more. Privacy is latched per thread id, so a list
 * refresh that briefly omits the thread doesn't count as leaving it.
 *
 * Another tab may have the thread open too (TASK-4096): the last one out ends it.
 * The app counts them, so closing the tab ends it as well (`privatePresence`).
 *
 * A call with the bot speaks in the private thread while it is open (TASK-4030)
 * and ends with it.
 */
import { useEffect } from "react";
import { notify } from "@/lib/notifications/notify";
import { endCallInThread, showPrivateThread, useVoiceCallControls } from "../../voiceCallControls";
import { chatBoxKey, useChatUiStore } from "../useChatUiStore";
import { useChatStore } from "../useChatStore";
import { notePrivateSession } from "./privateSessions";
import { joinPrivateThread, quitPrivateThread } from "./privatePresence";
import { leavePrivateThread, lockPrivateThread, tabIsInPrivateThread } from "./privateTab";
import { threadScopeKey, useThreadStore } from "./useThreadStore";

export const PRIVATE_END_GRACE_MS = 1500;

type End = () => void;
const holders = new Map<string, number>();
const latched = new Set<string>();
const pending = new Map<string, ReturnType<typeof setTimeout>>();
const unlocks = new Map<string, () => Promise<void>>();

/** Hold a private thread open; the returned release ends it unless re-held in time. */
export function holdPrivateThread(threadId: string, end: End, graceMs = PRIVATE_END_GRACE_MS): () => void {
  clearTimeout(pending.get(threadId));
  pending.delete(threadId);
  holders.set(threadId, (holders.get(threadId) ?? 0) + 1);
  if (!unlocks.has(threadId)) unlocks.set(threadId, lockPrivateThread(threadId));
  return () => {
    const left = (holders.get(threadId) ?? 1) - 1;
    if (left > 0) { holders.set(threadId, left); return; }
    holders.delete(threadId);
    pending.set(threadId, setTimeout(() => {
      pending.delete(threadId);
      if (holders.has(threadId)) return;
      latched.delete(threadId);
      leavePrivateThread(threadId);
      const unlocked = unlocks.get(threadId)?.();
      unlocks.delete(threadId);
      void Promise.resolve(unlocked).then(end);
    }, graceMs));
  };
}

/** Whether the thread is private, latched once seen. Hides the earlier-session strip too. */
export function usePrivateThreadEnd(botId: string, userId: string | null, threadId: string | null): boolean {
  const scope = threadScopeKey(botId, userId);
  const seen = useThreadStore((s) => !!threadId && !!s.threadsByBot[scope]?.some((t) => t.id === threadId && t.private));
  if (threadId && (seen || tabIsInPrivateThread(threadId))) {
    latched.add(threadId);
    notePrivateSession({ private: true, session_id: threadId }); // so its message box is never saved
  }
  const privateId = threadId && latched.has(threadId) ? threadId : null;
  useEffect(() => {
    if (!privateId) return;
    joinPrivateThread(privateId, botId, userId);
    const hidden = showPrivateThread(botId, privateId);
    const release = holdPrivateThread(privateId, () => {
      if (endCallInThread(privateId)) notify.info("Your call ended with the private conversation.", { source: "voice" });
      // After the call, which leaves its unsent words in this box.
      useChatUiStore.getState().clearBox(chatBoxKey(botId, privateId));
      const chat = useChatStore.getState(); // Its messages leave this page too (TASK-5066).
      if (chat.getBotState(botId).historyThreadId === privateId) chat.clearMessages(botId);
      void quitPrivateThread(privateId);
    });
    return () => { hidden(); release(); };
  }, [privateId, botId, userId]);
  // Going private while on a call with this bot takes the call along.
  const onCall = useVoiceCallControls((s) => s.controls?.callBot === botId);
  useEffect(() => {
    if (privateId && onCall) useVoiceCallControls.setState({ callThread: privateId });
  }, [privateId, onCall]);
  return !!privateId;
}
