/**
 * Resume scan — re-attaches in-flight turns after a hard refresh / bot
 * switch.  Queries /v1/turn-logs for turns still running, records them as live
 * turns, injects synthetic user messages for turns whose user row isn't
 * persisted yet, and stashes partial response text so <InFlightBubble> shows
 * progress instead of empty dots.
 *
 * RUNS EVEN WHEN HISTORY IS EMPTY: agent turns persist user/assistant
 * messages on finalize, so an in-flight long-running turn won't appear in
 * /v1/history yet — but it WILL appear in /v1/turn-logs.  Without this
 * we'd render a blank chat after refresh during a long agent run.
 *
 * The caller gates on `showLoading && !suppressResumeRef.current`. The
 * continuous chat resumes every turn but the private ones; a selected thread,
 * private or not, resumes only turns whose row names it (TASK-4084).
 */
import { useChatStore, type Message } from "../useChatStore";
import { fetchTurnLog, fetchTurnLogs, isPendingTurn, terminalTurnStatus, turnTriggerAuthor, type TurnLogRecord } from "../turnLogs";
import { threadShowsSession } from "../threads/privateSessions";
import { trackRunningTurn } from "../turns/liveTurns";
import { recoverMissedTurnCompletions } from "../turns/recoverMissedTurnCompletions";
import { chatTrace } from "../chatDebug";

export interface ResumeScanArgs {
  selectedBot: string;
  selectedUser: string;
  /** The thread on screen; null is the continuous chat. */
  threadId?: string | null;
  /** Snapshot of isAgentBotRef.current at call time. */
  isAgent: boolean;
  /** The recent turns this history load already read (newest first); read here when absent. */
  recentTurns?: TurnLogRecord[] | null;
  /** The freshly mapped history window (pre-store-commit). */
  mappedMessages: Message[];
  unlockAndFollow: (options?: { settle?: boolean }) => void;
  /** Keep the reader's scroll lock during an unprompted long-gap DB rebase. */
  followOnResume?: boolean;
  /** Navigation/replacement may revoke this scan while its requests are pending. */
  isCurrent?: () => boolean;
}

export interface ResumeScanResult {
  isResuming: boolean;
  /** trigger_message_ids of pending turns — extra IDs for the tool fetch. */
  pendingTurnTriggerMsgIds: string[];
}

export async function runResumeScan({
  selectedBot,
  selectedUser,
  threadId = null,
  isAgent,
  recentTurns,
  mappedMessages,
  unlockAndFollow,
  followOnResume = true,
  isCurrent = () => true,
}: ResumeScanArgs): Promise<ResumeScanResult> {
  let isResuming = false;
  let pendingTurnTriggerMsgIds: string[] = [];
  try {
    // Turns this window already thinks are running, before asking.
    const liveBefore = useChatStore.getState().activeTurnsByBot[selectedBot] ?? [];
    // The newest turn may belong to another thread.
    const turnLimit = isAgent || threadId ? 10 : 1;
    const turnParams = new URLSearchParams({ bot_id: selectedBot, limit: String(turnLimit) });
    if (selectedUser) turnParams.set("user_id", selectedUser);
    const turns = recentTurns?.slice(0, turnLimit) ?? await fetchTurnLogs(turnParams);
    chatTrace("[ChatUI] Resume check: query:", turnParams.toString(), "bot:", selectedBot, "user:", selectedUser, "isAgent:", isAgent, "read ok?", turns !== null);
    if (turns) {
      if (!isCurrent()) return { isResuming: false, pendingTurnTriggerMsgIds: [] };
      let pendingTurns = turns.filter(
        (t) => t.id && isPendingTurn(t) && (threadId ? t.session_id === threadId : threadShowsSession(null, t.session_id)) && !useChatStore.getState().turnCompletions[`${selectedBot}:${t.id}`]
      );
      // The rows don't say these are running: a completion may have been missed.
      // Settle the ones whose own row says they ended.
      const unconfirmed = liveBefore.filter((id) => !pendingTurns.some((turn) => turn.id === id));
      if (unconfirmed.length > 0) void recoverMissedTurnCompletions({ [selectedBot]: unconfirmed }, {});
      chatTrace("[ChatUI] Resume check: pending turns:", pendingTurns.length, pendingTurns.map(t => `${t.id}:${t.status}`));

      if (pendingTurns.length > 0) {
        isResuming = true;
        // Collect trigger_message_ids so we can fetch tool activity for
        // pending turns whose user message isn't in the recent-history
        // window.  Without this, a long-running agent run shows zero
        // activity after a hard refresh until it finishes.
        pendingTurnTriggerMsgIds = pendingTurns
          .map((t) => t.trigger_message_id)
          .filter((x): x is string => Boolean(x));

        // Fetch partial response text from the turn log detail so we
        // can show progress instead of empty bouncing dots.  The backend
        // periodically flushes accumulated text to the turn log.
        const partialResponses = new Map<string, string>();
        const finishedInDetail = new Set<string>();
        // TASK-360 (P4): partial reasoning ("thinking") flushed mid-turn to
        // turn_logs.reasoning, so a cold reload recovers already-produced
        // reasoning too — not just the answer text.
        const partialReasonings = new Map<string, string>();
        await Promise.all(pendingTurns.map(async (turn) => {
          if (!turn.id) return;
          const detail = await fetchTurnLog(turn.id);
          if (!detail) return;
          if (terminalTurnStatus(detail)) {
            finishedInDetail.add(turn.id);
            return;
          }
          // Do NOT trim: this seed must stay byte-identical to the raw
          // turn text so later text_delta/reasoning_delta splices (absolute
          // UTF-16 offsets) land exactly. Trimming leading/trailing
          // whitespace shifts every subsequent splice and garbles the
          // resumed transcript (TASK-799).
          const text = (typeof detail.response === "string" && detail.response) || detail.response_text || "";
          if (text.trim()) partialResponses.set(turn.id, text);
          const reasoning = detail.reasoning || "";
          if (reasoning.trim()) partialReasonings.set(turn.id, reasoning);
        }));
        if (!isCurrent()) return { isResuming: false, pendingTurnTriggerMsgIds: [] };
        // The detail fetch can outlive the turn. Re-evaluate the completion
        // ledger after the await, before writing any pending/timer projection.
        pendingTurns = pendingTurns.filter(
          (t) => t.id && !finishedInDetail.has(t.id) && !useChatStore.getState().turnCompletions[`${selectedBot}:${t.id}`]
        );
        if (pendingTurns.length === 0) {
          return { isResuming: false, pendingTurnTriggerMsgIds: [] };
        }
        pendingTurnTriggerMsgIds = pendingTurns
          .map((t) => t.trigger_message_id)
          .filter((x): x is string => Boolean(x));
        if (partialResponses.size > 0 || partialReasonings.size > 0) {
          chatTrace(
            "[ChatUI] Resume: fetched partial response for", partialResponses.size,
            "turns,", partialReasonings.size, "with reasoning",
          );
        }

        const mappedIds = new Set(mappedMessages.map((m) => m.id));
        const reKeyMap: Record<string, string> = {};
        let latestMsgId: string | null = null;
        for (const turn of pendingTurns) {
          if (!turn.id) continue;
          // The trigger is the turn's canonical user-message id. Rows without
          // one: a turn-log fallback message ("turn-xxx-user"), then, for a
          // plain bot, the latest prompt, then a stand-in named after the turn.
          const msgId = turn.trigger_message_id
            || mappedMessages.find((m) => m.role === "user" && m.id?.startsWith(turn.id!))?.id
            || (isAgent ? null : mappedMessages.findLast((m) => m.role === "user")?.id)
            || `${turn.id}-user`;
          if (!mappedIds.has(msgId) && turn.user_prompt) {
            // The page refreshed before the backend saved the user row. Stand
            // in for it under the same id; never pair with another prompt.
            useChatStore.getState().upsertMessage(selectedBot, {
              id: msgId,
              role: "user",
              content: turn.user_prompt,
              author: turnTriggerAuthor(turn),
              timestamp: turn.created_at || new Date().toISOString(),
            });
          }
          trackRunningTurn(selectedBot, { ...turn, id: turn.id }, msgId);
          // TASK-506: seed the turn's start time so the in-flight bubble reads
          // as live (dots + elapsed pill) even before any prose/reasoning has
          // flushed. Unconditional — every pending turn gets a clock.
          const startedAtMs = turn.created_at ? Date.parse(turn.created_at) : NaN;
          if (Number.isFinite(startedAtMs)) {
            useChatStore.getState().setPartialStartedAt(selectedBot, msgId, startedAtMs);
          }
          // The text and reasoning so far, for <InFlightBubble>, which reads
          // them when no HTTP stream is active. Cleared on turn_complete.
          const partialText = partialResponses.get(turn.id);
          if (partialText) useChatStore.getState().setPartialResponse(selectedBot, msgId, partialText);
          const partialReasoning = partialReasonings.get(turn.id);
          if (partialReasoning) useChatStore.getState().setPartialReasoning(selectedBot, msgId, partialReasoning);
          reKeyMap[turn.id] = msgId;
          latestMsgId = msgId;
          chatTrace("[ChatUI] Resume: tracking turn:", turn.id, "→", msgId);
        }
        // Events that arrived before the turn was known are keyed by turn id.
        useChatStore.getState().reKeyActivityByMapping(selectedBot, reKeyMap);
        // A turn that started while the scan was reading owns the live markers.
        const newerTurnStarted = (useChatStore.getState().activeTurnsByBot[selectedBot] ?? [])
          .some((id) => !liveBefore.includes(id) && !(id in reKeyMap));
        if (latestMsgId && !newerTurnStarted) {
          useChatStore.getState().setLastStreamUserMsgId(selectedBot, latestMsgId);
          if (!isAgent) useChatStore.getState().setActiveStreamMessageId(selectedBot, latestMsgId);
        }
        if (followOnResume) unlockAndFollow({ settle: true });
      }
    }
  } catch (error) {
    // A failed resume check leaves the chat idle; keep a trace of why.
    console.warn("[ChatUI] Resume check failed:", error);
  }
  return { isResuming, pendingTurnTriggerMsgIds };
}
