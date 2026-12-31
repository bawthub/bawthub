import { normalizeHistoryAttachment } from "./history/normalize";
import { normalizeSchedulerOrigin } from "./history/schedulerOrigin";
import { resolveAndCacheTurnMessageId } from "./resolveTurnMessageId";
import type { TurnCompleteEvent, TurnStartEvent } from "./unifiedEventTypes";
import { useChatStore, type MessageAttachment } from "./useChatStore";
import { canonicalMessageAuthor, mergeMessageAuthor, normalizeMessageAuthor } from "./messageAuthor";
import { eventTargetsDisplayedThread } from "./threads/currentDisplayedThread";
import { useStartingOrdinaryTurns } from "./turns/startingQueuedTurns";
import { cleanupCompletedTurnProjection } from "./turnLifecycleCleanup";
import { removeUnsentMessage } from "./turns/heldBotMessages";
import { useFailedTurnBots } from "./turns/failedTurnBots";
import { findTurnReply, provisionalReplyId, replyText } from "./turns/settleTurn";
import { movedPromptTimestamp } from "./turns/promptOrder";
import { replyTimestampAfterSteers } from "./turns/steerReplyOrder";
import { useRecentBotActivity } from "./activity/recentBotActivity";
import { useMessageSessions } from "./threads/messageSessions";
import { noteTurnLane } from "./sideChat/sideChatStore";
import { markStreamDelivered } from "./stream/deliveredStreams";
import { turnWasShed } from "./stream/unifiedEventAdmission";
import { toEpochSeconds } from "@/lib/dates";
import { emitAppEvent } from "@/lib/appEvents";

/** Project a turn started outside this browser into the target bot's chat.
 *
 *  TASK-709 session gating:
 *    - If the event carries a `session_id` and the on-screen thread for
 *      this bot is a DIFFERENT specific session, do NOT inject the user
 *      bubble into the visible per-bot store (that would cross-bleed the
 *      external session's message into the wrong thread view). The turn is
 *      still recorded as running, with its session, so that thread shows it.
 *    - Otherwise (matching session, continuous view, or a pre-TASK-709
 *      producer that omits session_id) adopt as before. */
export function handleTurnStart(event: TurnStartEvent): void {
  // Roster recency is user-scoped and independent of the displayed thread.
  useRecentBotActivity.getState().recordStart(event);
  const store = useChatStore.getState();
  const completion = store.turnCompletions[`${event.bot_id}:${event.turn_id}`];
  if (completion) {
    // Completion can beat the identity-bearing start on reconnect. Learn only
    // the identity, then retire any transport we could not safely match earlier.
    // Never recreate active markers, timers, or user bubbles.
    if (event.trigger_message_id) store.setTurnMessageMapping(event.bot_id, event.turn_id, event.trigger_message_id);
    emitAppEvent("app:turn-complete", {
      _type: "turn_complete", bot_id: event.bot_id, turn_id: event.turn_id,
      user_id: event.user_id, session_id: event.session_id,
      assistant_message_id: event.assistant_message_id,
      status: completion.status, ts: completion.ts,
    } satisfies TurnCompleteEvent);
    cleanupCompletedTurnProjection(event.bot_id, event.turn_id, event.trigger_message_id ?? undefined);
    return;
  }
  noteTurnLane(event);
  rememberTurnAssistantAuthor(event);
  const triggerId = event.role === "user" && event.trigger_message_id ? event.trigger_message_id : null;
  // Recorded whichever thread it targets, before the session gate below: the
  // bot is busy either way, and the thread it belongs to shows it when opened.
  store.addActiveTurn(event.bot_id, event.turn_id, {
    sessionId: event.session_id, userMessageId: triggerId, assistantMessageId: event.assistant_message_id,
  });
  // The running turn takes over from the send that was starting (TASK-2126).
  if (event.trigger_message_id) useStartingOrdinaryTurns.getState().end(event.trigger_message_id);
  // A fresh turn supersedes the previous failure's red light.
  useFailedTurnBots.getState().clearFailed(event.bot_id);
  resolveAndCacheTurnMessageId(event.bot_id, event.turn_id, event.trigger_message_id);
  // TASK-2749: the admitted turn's stored session, for the live divider.
  useMessageSessions.getState().record(event.bot_id,
    [event.trigger_message_id, event.assistant_message_id], event.session_id);

  if (!triggerId) return;

  // A sender waiting on /new may still display its old archived thread.
  // Announce the exact admitted turn before thread gating, so only that pane
  // can move to continuous chat; other tabs and turns remain untouched.
  emitAppEvent("app:turn-announced", event);

  // TASK-709: session-gating decision. `eventTargetsDisplayedThread`
  // returns true for the backward-compat cases (event has no session_id,
  // or the pane is on continuous view) and false ONLY when a different
  // specific thread is on screen.
  if (!eventTargetsDisplayedThread(event.bot_id, event.session_id)) {
    return;
  }

  const id = triggerId;
  if (typeof event.content === "string") removeUnsentMessage(event.bot_id, id);
  const existing = store.getBotState(event.bot_id).messages.find((message) => message.id === id);

  const attachments: MessageAttachment[] | undefined = Array.isArray(event.attachments)
    ? event.attachments
        .map(normalizeHistoryAttachment)
        .filter((attachment): attachment is MessageAttachment => attachment !== null)
    : undefined;
  const scheduler = normalizeSchedulerOrigin(event.scheduler);
  const movedTo = existing && movedPromptTimestamp(
    store.getBotState(event.bot_id).messages, existing, event.ts);
  // An existing row keeps its place on upsert, so one that moves is put back in.
  if (movedTo) store.removeMessage(event.bot_id, id);
  store.upsertMessage(event.bot_id, {
    ...(movedTo ? existing : {}),
    id,
    role: "user",
    content: event.content ?? existing?.content ?? "",
    // Resync and older live starts may omit the author. Leave it absent so the
    // store can retain a known author or accept one from later history.
    author: event.author == null ? (movedTo ? existing?.author : undefined) : normalizeMessageAuthor(event.author),
    timestamp: movedTo ?? existing?.timestamp ?? (event.ts || Date.now() / 1000),
    ...(attachments?.length ? { attachments } : {}),
    // Left out when absent, so a synthesized start can't clear a known origin.
    ...(scheduler ? { scheduler } : {}),
    ...(event.sent_at ? { sentAt: event.sent_at } : {}),
    ...(existing?.unsent ? { unsent: false } : {}),
  });
  // Server-owned approval/dispatch turns have no browser HTTP stream. Seed the
  // same zero-content projection as DB resume.
  const startedAt = store.getBotState(event.bot_id).partialStartedAtByUserMsgId[id];
  if (startedAt == null) store.setPartialStartedAt(event.bot_id, id, (event.ts || Date.now() / 1000) * 1000);
  emitAppEvent("app:turn-start", event);
}

const assistantAuthorsByTurn = new Map<string, ReturnType<typeof normalizeMessageAuthor>>();

export function rememberTurnAssistantAuthor(event: TurnStartEvent): void {
  const key = `${event.bot_id}:${event.turn_id}`;
  // Active-turn polling synthesizes starts without presentation. Missing is not
  // an explicit unknown author: retain the SSE identity, or seed this executing
  // bot's minimal identity so its profile can enrich the completed message.
  const incoming = event.assistant_author == null
    ? canonicalMessageAuthor("bot", event.bot_id)
    : normalizeMessageAuthor(event.assistant_author);
  assistantAuthorsByTurn.set(
    key,
    mergeMessageAuthor(assistantAuthorsByTurn.get(key), incoming) ?? incoming,
  );
}

export function forgetTurnAssistantAuthor(botId: string, turnId: string): void {
  assistantAuthorsByTurn.delete(`${botId}:${turnId}`);
}

/**
 * Commit a server-originated, non-streaming turn from its unified-SSE partial.
 *
 * Durable inter-bot fallback has no local ChatStreamContext entry or pending
 * turn map. The backend supplies the same assistant UUID used for persistence,
 * so this live commit merges cleanly when history is loaded later.
 */
export function commitServerOriginatedTurn(
  event: TurnCompleteEvent,
  mappedUserMessageId: string | undefined,
): void {
  noteTurnLane({ ...event, trigger_message_id: mappedUserMessageId });
  // TASK-2749: completion can be the first event that names the stored session.
  useMessageSessions.getState().record(event.bot_id,
    [mappedUserMessageId, event.assistant_message_id], event.session_id);
  if (!mappedUserMessageId || !eventTargetsDisplayedThread(event.bot_id, event.session_id)) return;
  const store = useChatStore.getState();
  const state = store.getBotState(event.bot_id);
  const assistantMessageId = event.assistant_message_id || provisionalReplyId(event.turn_id);
  const committed = findTurnReply(state.messages, { assistantId: assistantMessageId });
  // An HTTP response may already have committed this exact assistant UUID before
  // a recovered completion arrives. Its finished text wins over an older SSE
  // partial; the completion still grafts usage and settles tools afterward.
  // TASK-2767: a completed turn's response_text is the server-authoritative
  // final text (what history would return). A row committed under the event's
  // own assistant id with exactly that text proves this reply is whole locally,
  // so turn end skips the history reload. Agent sends are queued and arrive
  // only here.
  const authoritative = event.status === "completed" ? (event.response_text || "").trim() : "";
  // TASK-3178: the text is repaired below either way, but a turn that lost
  // reasoning or tool events to the breaker, or to a dropped connection, is
  // never proven delivered: turn end (or the next visit, off-screen) recovers
  // it from history.
  const provable = !event.from_saved_row && !turnWasShed(event.bot_id, event.turn_id);
  const markDelivered = (text: string) => { if (provable) markStreamDelivered(event.bot_id, assistantMessageId, text); };
  if (committed && (committed.content || committed.reasoning)) {
    // The final text is what history returns, so it always goes on screen
    // (settleTurn's rule). It proves delivery only when the row held the start
    // of it: any other text means events went missing, so turn end reloads.
    const shown = (committed.content || "").trim();
    if (authoritative && shown !== authoritative) {
      store.upsertMessage(event.bot_id, { ...committed, content: authoritative });
    }
    if (authoritative && authoritative.startsWith(shown)) markDelivered(authoritative);
    return;
  }
  const partial = (state.partialResponseByUserMsgId[mappedUserMessageId] || "").trim();
  const reasoning = (state.partialReasoningByUserMsgId[mappedUserMessageId] || "").trim();
  // TASK-779: nonstream/inter-bot turns emit a single aggregate text_delta
  // immediately before turn_complete. If that delta never lands in the local
  // partial (packed flush, filter race, subscriber gap) we would previously
  // early-return here and the reply would visibly vanish at finalize — the
  // exact regression the user hit live. Fall back to `event.response_text`, which
  // the backend now carries as the server-authoritative final text. Partial
  // still wins when present, so local streams keep committing from their own
  // flush unchanged.
  // TASK-3178: a completed turn's authoritative text wins over the local
  // partial, which may be a prefix after admission shed deltas (no history
  // reload repairs it any more).
  const content = replyText({ final: authoritative, committed: partial, partial: (event.response_text || "").trim() });
  const hasTools = state.activityByMessageId[mappedUserMessageId]?.some(call => call.turnId === event.turn_id);
  if (!content && !reasoning && !hasTools) return;

  const userMessage = state.messages.find((message) => message.id === mappedUserMessageId);
  const userSeconds = toEpochSeconds(userMessage?.timestamp);
  const author = assistantAuthorsByTurn.get(`${event.bot_id}:${event.turn_id}`);
  store.upsertMessage(event.bot_id, {
    id: assistantMessageId,
    role: "assistant",
    content,
    replyToMessageId: mappedUserMessageId,
    ...(author ? { author } : {}),
    timestamp: replyTimestampAfterSteers(state.messages, event.turn_id,
      userSeconds ?? event.ts ?? Date.now() / 1000),
    // The row is placed as it goes in, and its place can depend on this.
    ...(event.ts ? { completedAt: event.ts } : {}),
    ...(reasoning ? { reasoning } : {}),
  });
  // A failed or interrupted turn has no authoritative text: turn end reloads
  // history and gets the persisted row.
  if (authoritative && content === authoritative) markDelivered(authoritative);
}
