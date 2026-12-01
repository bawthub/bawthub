/**
 * Resume scan — re-attaches in-flight turns after a hard refresh / bot
 * switch.  Queries /v1/turn-logs for turns still in "streaming/pending/
 * running", re-registers them in the pending-turns map (agent bots) or the
 * single-turn resume marker (non-agent bots), injects synthetic user
 * messages for turns whose user row isn't persisted yet, and stashes
 * partial response text so <InFlightBubble> shows progress instead of
 * empty dots.
 *
 * RUNS EVEN WHEN HISTORY IS EMPTY: agent turns persist user/assistant
 * messages on finalize, so an in-flight long-running turn won't appear in
 * /v1/history yet — but it WILL appear in /v1/turn-logs.  Without this
 * we'd render a blank chat after refresh during a long agent run.
 *
 * Extracted verbatim from loadRecentHistory in ChatUI.tsx (TASK-193
 * phase 5); split out of useChatHistory.ts to respect the chat module's
 * max-lines budget.  The caller gates on `showLoading &&
 * !suppressResumeRef.current` and starts the resume poll afterwards.
 */
import { useChatStore, type Message } from "../useChatStore";
import { fetchTurnLogsWithFallback, isPendingTurn, terminalTurnStatus } from "../turnLogs";
import type { ResumeController } from "../stream/useResumeController";
import { chatTrace } from "../chatDebug";

export interface ResumeScanArgs {
  selectedBot: string;
  selectedUser: string;
  /** Snapshot of isAgentBotRef.current at call time. */
  isAgent: boolean;
  /** The freshly mapped history window (pre-store-commit). */
  mappedMessages: Message[];
  getPendingTurns: (botId: string) => Map<string, string>;
  bumpPendingTurns: () => void;
  resumeController: ResumeController;
  setIsStreaming: (value: boolean) => void;
  setIsLoading: (value: boolean) => void;
  setLastAnimation: (value: string | null) => void;
  unlockAndFollow: (options?: { settle?: boolean }) => void;
  /** Keep the reader's scroll lock during an unprompted long-gap DB rebase. */
  followOnResume?: boolean;
  /** Navigation/replacement may revoke this scan while its requests are pending. */
  isCurrent?: () => boolean;
}

export interface ResumeScanResult {
  isResuming: boolean;
  resumeUserMsgId: string | null;
  /** trigger_message_ids of pending turns — extra IDs for the tool fetch. */
  pendingTurnTriggerMsgIds: string[];
}

export async function runResumeScan({
  selectedBot,
  selectedUser,
  isAgent,
  mappedMessages,
  getPendingTurns,
  bumpPendingTurns,
  resumeController,
  setIsStreaming,
  setIsLoading,
  setLastAnimation,
  unlockAndFollow,
  followOnResume = true,
  isCurrent = () => true,
}: ResumeScanArgs): Promise<ResumeScanResult> {
  let isResuming = false;
  let resumeUserMsgId: string | null = null;
  let pendingTurnTriggerMsgIds: string[] = [];
  try {
    const turnLimit = isAgent ? "10" : "1";
    const turnParams = new URLSearchParams({ bot_id: selectedBot, limit: turnLimit });
    if (selectedUser) turnParams.set("user_id", selectedUser);
    const turnRes = await fetchTurnLogsWithFallback(turnParams);
    chatTrace("[ChatUI] Resume check: query:", turnParams.toString(), "bot:", selectedBot, "user:", selectedUser, "isAgent:", isAgent, "turnRes ok?", turnRes?.ok);
    if (turnRes?.ok) {
      const turnData = (await turnRes.json()) as { turns?: Array<{ id?: string; status?: string; ended_at?: string | null; response_preview?: string; trigger_message_id?: string; user_prompt?: string; created_at?: string }> };
      if (!isCurrent()) return { isResuming: false, resumeUserMsgId: null, pendingTurnTriggerMsgIds: [] };
      let pendingTurns = (turnData.turns || []).filter(
        (t) => t.id && isPendingTurn(t) && !useChatStore.getState().turnCompletions[`${selectedBot}:${t.id}`]
      );
      const pendingBeforeDetails = isAgent ? new Map(getPendingTurns(selectedBot)) : null;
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
          try {
            const detailRes = await fetch(`/api/chat/turn-logs/${encodeURIComponent(turn.id)}`);
            if (detailRes.ok) {
              const detail = await detailRes.json();
              if (terminalTurnStatus(detail)) {
                finishedInDetail.add(turn.id);
                return;
              }
              // Do NOT trim: this seed must stay byte-identical to the raw
              // turn text so later text_delta/reasoning_delta splices (absolute
              // UTF-16 offsets) land exactly. Trimming leading/trailing
              // whitespace shifts every subsequent splice and garbles the
              // resumed transcript (TASK-799).
              const text = detail.response || detail.response_text || "";
              if (text.trim()) partialResponses.set(turn.id!, text);
              const reasoning = detail.reasoning || "";
              if (reasoning.trim()) partialReasonings.set(turn.id!, reasoning);
            }
          } catch { /* ignore */ }
        }));
        if (!isCurrent()) return { isResuming: false, resumeUserMsgId: null, pendingTurnTriggerMsgIds: [] };
        // The detail fetch can outlive the turn. Re-evaluate the completion
        // ledger after the await, before writing any pending/timer projection.
        pendingTurns = pendingTurns.filter(
          (t) => t.id && !finishedInDetail.has(t.id) && !useChatStore.getState().turnCompletions[`${selectedBot}:${t.id}`]
        );
        if (pendingTurns.length === 0) {
          return { isResuming: false, resumeUserMsgId: null, pendingTurnTriggerMsgIds: [] };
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

        if (isAgent) {
          // Multi-message: track all pending turns for this bot
          const botPending = getPendingTurns(selectedBot);
          // Only replace entries that existed before the awaited detail fetch;
          // a turn started during that await is newer than this snapshot.
          for (const [turnId, messageId] of pendingBeforeDetails ?? []) {
            if (botPending.get(turnId) === messageId) {
              botPending.delete(turnId);
              useChatStore.getState().clearTurnMessageMapping(selectedBot, turnId);
            }
          }
          const reKeyMap: Record<string, string> = {};
          let latestMsgId: string | null = null;
          // Track synthetic user messages to inject (turns whose user
          // message isn't in history yet — they live only in turn-log).
          const userMsgsToInject: Message[] = [];
          const mappedIds = new Set(mappedMessages.map((m) => m.id));
          for (const turn of pendingTurns) {
            if (!turn.id) continue;
            let msgId: string | null = turn.trigger_message_id || null;
            // Fall back: find existing history message by turn_id prefix
            // (e.g. turn-log fallback msgs have id "turn-xxx-user").
            if (!msgId) {
              const match = mappedMessages.find(
                (m) => m.role === "user" && m.id?.startsWith(turn.id!)
              );
              msgId = match?.id || null;
            }
            // If still no message ID, synthesize one using the turn-id
            // prefix so the existing tool-call mapper joins it via
            // turnIdToMessageId[prefix] = id.  This is the path for
            // legacy agent-backend rows where trigger_message_id is null.
            if (!msgId) {
              msgId = `${turn.id}-user`;
              if (turn.user_prompt) {
                userMsgsToInject.push({
                  id: msgId,
                  role: "user",
                  content: turn.user_prompt,
                  timestamp: turn.created_at || new Date().toISOString(),
                });
              }
            } else if (!mappedIds.has(msgId) && turn.user_prompt) {
              // The trigger_message_id is the turn's canonical user-message
              // UUID but isn't in loaded history — the page refreshed before
              // the backend flushed the user row. Inject a synthetic under that
              // canonical id so InFlightBubble has a paired user bubble.
              //
              // (The old "case A" fingerprint fold — re-pointing a stale
              // local-user-* id at a server-persisted copy — was removed in
              // EPIC TASK-217 / P3. Ids are canonical from birth, so
              // trigger_message_id IS the persisted id; there is no divorced
              // local id to reconcile.)
              userMsgsToInject.push({
                id: msgId,
                role: "user",
                content: turn.user_prompt,
                timestamp: turn.created_at || new Date().toISOString(),
              });
            }
            botPending.set(turn.id, msgId);
            useChatStore.getState().setTurnMessageMapping(selectedBot, turn.id, msgId);
            // TASK-506: seed the turn's start time so the in-flight bubble reads
            // as live (dots + elapsed pill) even before any prose/reasoning has
            // flushed. Unconditional — every pending turn gets a clock.
            if (msgId && turn.created_at) {
              const startedAtMs = Date.parse(turn.created_at);
              if (Number.isFinite(startedAtMs)) {
                useChatStore.getState().setPartialStartedAt(selectedBot, msgId, startedAtMs);
              }
            }
            if (msgId !== turn.id) {
              reKeyMap[turn.id] = msgId;
            }
            latestMsgId = msgId;
            chatTrace("[ChatUI] Resume: tracking agent turn:", turn.id, "→", msgId);
          }
          // Inject synthesized user messages into the store
          for (const userMsg of userMsgsToInject) {
            useChatStore.getState().upsertMessage(selectedBot, userMsg);
          }
          bumpPendingTurns();
          const newerTurnStarted = [...botPending.keys()].some(
            (id) => !pendingTurns.some((turn) => turn.id === id),
          );
          if (latestMsgId && !newerTurnStarted) {
            useChatStore.getState().setLastStreamUserMsgId(selectedBot, latestMsgId);
          }
          if (Object.keys(reKeyMap).length > 0) {
            useChatStore.getState().reKeyActivityByMapping(selectedBot, reKeyMap);
          }
          if (latestMsgId && !newerTurnStarted) {
            const knownIds = new Set([
              ...mappedMessages.map((m) => m.id),
              ...userMsgsToInject.map((m) => m.id),
            ]);
            useChatStore.getState().reKeyOrphanedActivity(selectedBot, knownIds, latestMsgId);
          }
          // Stash partial response text from the turn log on the store,
          // keyed by user-message ID. <InFlightBubble> reads this when
          // no live HTTP stream is active for the message — so the user
          // sees progress instead of empty dots while the resumed turn
          // continues server-side. Cleared on turn_complete.
          for (const turn of pendingTurns) {
            if (!turn.id) continue;
            const partialText = partialResponses.get(turn.id) || "";
            const partialReasoning = partialReasonings.get(turn.id) || "";
            const msgId = botPending.get(turn.id);
            if (!msgId || (!partialText && !partialReasoning)) continue;
            if (partialText) {
              useChatStore.getState().setPartialResponse(selectedBot, msgId, partialText);
            }
            // TASK-360 (P4): seed resumed reasoning so InFlightBubble shows it.
            if (partialReasoning) {
              useChatStore.getState().setPartialReasoning(selectedBot, msgId, partialReasoning);
            }
          }
        } else {
          // Single-turn: use legacy resume ref
          const lastTurn = pendingTurns[0];
          // Prefer the turn's trigger_message_id when known so the
          // pending in-flight bubble pairs with the *correct* user
          // message (not the most recent one in history, which may
          // belong to a prior completed turn).
          let lastUserMsg: Message | undefined;
          if (lastTurn.trigger_message_id) {
            lastUserMsg = mappedMessages.find(
              (m) => m.role === "user" && m.id === lastTurn.trigger_message_id
            );
          }
          if (!lastUserMsg && lastTurn.trigger_message_id) {
            // Known trigger id but the row isn't in loaded history yet (refresh
            // before the backend flushed it). Pair with a stand-in under the
            // canonical id — never with the previous turn's prompt.
            const standIn: Message = {
              id: lastTurn.trigger_message_id,
              role: "user",
              content: lastTurn.user_prompt || "",
              timestamp: lastTurn.created_at || new Date().toISOString(),
            };
            if (lastTurn.user_prompt) {
              useChatStore.getState().upsertMessage(selectedBot, standIn);
            }
            lastUserMsg = standIn;
          }
          if (!lastUserMsg) {
            lastUserMsg = [...mappedMessages].reverse().find((m) => m.role === "user");
          }
          chatTrace("[ChatUI] Resume: lastUserMsg:", lastUserMsg?.id, "role:", lastUserMsg?.role);
          // Synthesize from turn.user_prompt if no user message in history
          if (!lastUserMsg && lastTurn.id) {
            const synthId = lastTurn.trigger_message_id || `${lastTurn.id}-user`;
            if (lastTurn.user_prompt) {
              const synthMsg: Message = {
                id: synthId,
                role: "user",
                content: lastTurn.user_prompt,
                timestamp: lastTurn.created_at || new Date().toISOString(),
              };
              useChatStore.getState().upsertMessage(selectedBot, synthMsg);
              lastUserMsg = synthMsg;
            }
          }
          if (lastUserMsg?.id) {
            resumeUserMsgId = lastUserMsg.id;
            resumeController.setResumeTurnId(lastTurn.id || null);
            useChatStore.getState().setLastStreamUserMsgId(selectedBot, lastUserMsg.id);
            useChatStore.getState().setActiveStreamMessageId(selectedBot, lastUserMsg.id);
            // TASK-506: seed the turn's start time for the elapsed pill + the
            // "in-flight at zero content" bubble signal (see agent branch above).
            if (lastTurn.created_at) {
              const startedAtMs = Date.parse(lastTurn.created_at);
              if (Number.isFinite(startedAtMs)) {
                useChatStore.getState().setPartialStartedAt(selectedBot, lastUserMsg.id, startedAtMs);
              }
            }
            // Stash partial response text on the store so InFlightBubble
            // can render it below this user message — no synthetic
            // assistant placeholder needed.
            const partialText = (lastTurn.id ? partialResponses.get(lastTurn.id) : null) || "";
            if (partialText) {
              useChatStore.getState().setPartialResponse(selectedBot, lastUserMsg.id, partialText);
            }
            // TASK-360 (P4): seed resumed reasoning for the single-turn path too.
            const partialReasoning = (lastTurn.id ? partialReasonings.get(lastTurn.id) : null) || "";
            if (partialReasoning) {
              useChatStore.getState().setPartialReasoning(selectedBot, lastUserMsg.id, partialReasoning);
            }
          }
        }
        setIsStreaming(true);
        setIsLoading(true);
        setLastAnimation(null);
        if (followOnResume) unlockAndFollow({ settle: true });
      }
    }
  } catch (error) {
    // A failed resume check leaves the chat idle; keep a trace of why.
    console.warn("[ChatUI] Resume check failed:", error);
  }
  return { isResuming, resumeUserMsgId, pendingTurnTriggerMsgIds };
}
