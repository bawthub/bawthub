/**
 * TASK-705: fire a MANUAL/CHAT link on each user turn's completion when the
 * pane has an explicit `?task=TASK-N` send binding (not history browsing).
 *
 * The core semantic — from al's design review — is SNAPSHOT AT SEND TIME.
 * A turn that was dispatched under a binding must link even if the user clears
 * the chip mid-turn; a turn dispatched after the chip clears must NOT link
 * even if the binding briefly reappears before turn_complete arrives. We do
 * that by:
 *   1. Subscribing to `lastStreamUserMsgId` transitions for the selected bot.
 *      When it goes to a non-null id, a new user turn just started — snapshot
 *      the (taskRef, sessionId, botId, triggerMessageId) tuple in a Map ref
 *      keyed by trigger_message_id.
 *   2. Subscribing to `app:turn-complete` — resolve turn_id → trigger message
 *      id via useChatStore's existing turnToMessageId map. If the tuple is in
 *      the pending Map, dispatch the link mutation and delete the entry.
 *
 * Failures are logged and swallowed — a link never blocks or user-visibly
 * fails a completed turn. The store's unique index absorbs duplicate PUTs, so
 * a resumed turn's second snapshot is a no-op.
 */
import { useEffect, useRef } from "react";
import { useAppStore } from "@/app/useAppStore";
import { useChatStore } from "../useChatStore";
import type { TurnCompleteEvent } from "../unifiedEventTypes";
import { useLinkTaskTurn } from "@/app/tasks/taskContext/useTaskConversationContext";
import { isCanonicalUuid } from "./canonicalIds";
import {
  dispatchAutoLinkForCompletedTurn,
  type PendingLink,
} from "./dispatchAutoLink";

export interface UseAutoLinkBoundTaskArgs {
  /** Currently selected bot from ChatUI. Bot mismatch skips the link. */
  selectedBot: string | null | undefined;
  /** The pane's displayed session, not an unrelated route pane's thread. */
  sessionId: string | null;
  /** Already scoped by the same binding used by the chip and task dialog. */
  taskRef: string | null;
}

/**
 * Mount this ONCE inside ChatUI. It has no visible output; it only wires
 * URL binding + user-turn dispatch + turn_complete → link mutation.
 */
export function useAutoLinkBoundTask({ selectedBot, sessionId, taskRef }: UseAutoLinkBoundTaskArgs): void {
  const selectedUser = useAppStore((s) => s.selectedUser);

  // TASK-705 al fix F1: useLinkTaskTurn no longer takes taskRef at construction
  // — it comes through mutation VARS so each fire uses the SNAPSHOTTED taskRef
  // (pending.taskRef), never the current URL binding. A user who clears the
  // chip or switches to TASK-B mid-turn cannot corrupt or drop a link that was
  // dispatched under TASK-A.
  const linkMutation = useLinkTaskTurn();

  // Live refs so the effect callbacks read the freshest binding/thread WITHOUT
  // needing to reinstall themselves — a subscribe-once pattern.
  const taskRefRef = useRef<string | null>(taskRef);
  const threadRef = useRef<string | null>(sessionId);
  const botRef = useRef<string | null>(selectedBot ?? null);
  const userRef = useRef<string | null>(selectedUser ?? null);
  const linkMutateRef = useRef(linkMutation.mutate);
  useEffect(() => { taskRefRef.current = taskRef; }, [taskRef]);
  useEffect(() => { threadRef.current = sessionId; }, [sessionId]);
  useEffect(() => { botRef.current = selectedBot ?? null; }, [selectedBot]);
  useEffect(() => { userRef.current = selectedUser ?? null; }, [selectedUser]);
  useEffect(() => { linkMutateRef.current = linkMutation.mutate; }, [linkMutation.mutate]);

  // Pending snapshots keyed by triggerMessageId — the send-time capture.
  const pendingRef = useRef<Map<string, PendingLink>>(new Map());

  // ── SEND-time capture ────────────────────────────────────────────
  // lastStreamUserMsgId transitions from null → <id> whenever a new user turn
  // starts (see ChatStreamContext.tsx:407). Snapshotting at that transition
  // captures the URL binding at exactly the moment the turn was dispatched.
  useEffect(() => {
    const store = useChatStore;
    const unsub = store.subscribe((state, previousState) => {
      const currentBot = botRef.current;
      if (!currentBot) return;
      const currentId = state.bots[currentBot]?.lastStreamUserMsgId ?? null;
      // Compare the actual store transition, not the last value observed while
      // this pane showed the bot. Navigating to an already-running bot must not
      // retroactively bind its earlier send on the next unrelated store update.
      const prevId = previousState.bots[currentBot]?.lastStreamUserMsgId ?? null;
      if (currentId === prevId) return;
      // Only care about null → id transitions (a new send). id → null is a
      // finalizer; id → different-id is another new send.
      if (!currentId) return;
      const currentTask = taskRefRef.current;
      const currentThread = threadRef.current;
      // Binding requires an active URL task AND an explicit thread in the URL
      // so the server knows exactly which session to link. `/chat/:bot?task=`
      // without a thread has no session anchor — skip silently.
      if (!currentTask || !currentThread) return;
      if (!isCanonicalUuid(currentThread)) return;
      pendingRef.current.set(currentId, {
        taskRef: currentTask,
        sessionId: currentThread,
        botId: currentBot,
        triggerMessageId: currentId,
      });
    });
    return () => {
      unsub();
    };
  }, []);

  // ── COMPLETE-time fire ───────────────────────────────────────────
  useEffect(() => {
    function onTurnComplete(evt: Event) {
      const event = (evt as CustomEvent<TurnCompleteEvent>).detail;
      // The dispatch fn is pure and unit-tested — see dispatchAutoLink.test.ts.
      // Its contract: mutation vars come from the pending SNAPSHOT, never from
      // any live URL/binding state. That's al fix F1 in one function boundary.
      dispatchAutoLinkForCompletedTurn({
        event,
        pending: pendingRef.current,
        resolveTriggerMessageId: (bot, turnId) =>
          useChatStore.getState().bots[bot]?.turnToMessageId?.[turnId] ?? null,
        mutate: (vars) => {
          linkMutateRef.current(vars, {
            onError: (error) => {
              // Auto-link failures never surface to the user — they'd interrupt
              // an already-completed turn's UX. Log + rely on manual "Link to
              // task" if it matters.

              console.warn(
                `[taskBinding] auto-link failed for ${vars.taskRef}:`,
                error,
              );
            },
          });
        },
      });
    }
    window.addEventListener("app:turn-complete", onTurnComplete);
    return () => window.removeEventListener("app:turn-complete", onTurnComplete);
  }, []);
}
