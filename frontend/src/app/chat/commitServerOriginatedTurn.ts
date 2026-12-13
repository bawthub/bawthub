import { messageTimestampToEpochSeconds } from "./chatTimestamps";
import { normalizeHistoryAttachment } from "./history/normalize";
import { resolveAndCacheTurnMessageId } from "./resolveTurnMessageId";
import type { TurnCompleteEvent, TurnStartEvent } from "./unifiedEventTypes";
import { useChatStore, type MessageAttachment } from "./useChatStore";
import { canonicalMessageAuthor, mergeMessageAuthor, normalizeMessageAuthor } from "./messageAuthor";
import { eventTargetsDisplayedThread } from "./threads/currentDisplayedThread";
import { useExternalTurnRegistry } from "./threads/externalTurnRegistry";
import { cleanupCompletedTurnProjection } from "./turnLifecycleCleanup";
import { useFailedTurnBots } from "./turns/failedTurnBots";
import { replyTimestampAfterSteers } from "./turns/steerReplyOrder";
import { useRecentBotActivity } from "./activity/recentBotActivity";
import { useMessageSessions } from "./threads/messageSessions";
import { markStreamDelivered } from "./stream/deliveredStreams";
import { turnWasShed } from "./stream/unifiedEventAdmission";

/** Project a turn started outside this browser into the target bot's chat.
 *
 *  TASK-709 session gating:
 *    - If the event carries a `session_id` and the on-screen thread for
 *      this bot is a DIFFERENT specific session, do NOT inject the user
 *      bubble into the visible per-bot store (that would cross-bleed the
 *      external session's message into the wrong thread view). The turn
 *      is still registered in the external-turn registry so the correct
 *      thread's badge/rail can surface it.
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
    // Never recreate active markers, timers, user bubbles, or registry entries.
    if (event.trigger_message_id) store.setTurnMessageMapping(event.bot_id, event.turn_id, event.trigger_message_id);
    window.dispatchEvent(new CustomEvent("app:turn-complete", { detail: {
      _type: "turn_complete", bot_id: event.bot_id, turn_id: event.turn_id,
      user_id: event.user_id, session_id: event.session_id,
      assistant_message_id: event.assistant_message_id,
      status: completion.status, ts: completion.ts,
    } satisfies TurnCompleteEvent }));
    cleanupCompletedTurnProjection(event.bot_id, event.turn_id, event.trigger_message_id ?? undefined);
    return;
  }
  rememberTurnAssistantAuthor(event);
  // TASK-709 note: activeTurnsByBot is BOT-scoped (drives the bot rail's
  // "in turn" indicator), not thread-scoped — mark it regardless of which
  // thread the event targets. The thread-level indicator (unread/active
  // dot on a specific thread) lives in the external-turn registry below.
  store.addActiveTurn(event.bot_id, event.turn_id);
  // A fresh turn supersedes the previous failure's red light.
  useFailedTurnBots.getState().clearFailed(event.bot_id);
  resolveAndCacheTurnMessageId(event.bot_id, event.turn_id, event.trigger_message_id);
  // TASK-2749: the admitted turn's stored session, for the live divider.
  useMessageSessions.getState().record(event.bot_id,
    [event.trigger_message_id, event.assistant_message_id], event.session_id);

  // TASK-709: durable registry entry for every thread-bound external turn.
  // This runs BEFORE the session-gating early-return so a wrong-thread
  // event still shows up on the correct thread's badge/rail — the entire
  // point of not injecting into the on-screen store is to route the state
  // to the OTHER thread instead of dropping it on the floor.
  if (typeof event.session_id === "string" && event.session_id.length > 0) {
    useExternalTurnRegistry.getState().registerExternalTurn({
      botId: event.bot_id,
      sessionId: event.session_id,
      turnId: event.turn_id,
      triggerMessageId: event.trigger_message_id ?? null,
      assistantMessageId: event.assistant_message_id ?? null,
      startedAt: event.ts || Date.now() / 1000,
    });
  }

  if (
    event.role !== "user" ||
    typeof event.trigger_message_id !== "string" ||
    event.trigger_message_id.length === 0
  ) {
    return;
  }

  // A sender waiting on /new may still display its old archived thread.
  // Announce the exact admitted turn before thread gating, so only that pane
  // can move to continuous chat; other tabs and turns remain untouched.
  window.dispatchEvent(new CustomEvent("app:turn-announced", { detail: event }));

  // TASK-709: session-gating decision. `eventTargetsDisplayedThread`
  // returns true for the backward-compat cases (event has no session_id,
  // or the pane is on continuous view) and false ONLY when a different
  // specific thread is on screen. Wrong-thread events return here after
  // registering; the correct thread's badge picks them up.
  if (!eventTargetsDisplayedThread(event.bot_id, event.session_id)) {
    return;
  }

  const id = event.trigger_message_id;
  const existing = store.getBotState(event.bot_id).messages.find((message) => message.id === id);

  const attachments: MessageAttachment[] | undefined = Array.isArray(event.attachments)
    ? event.attachments
        .map(normalizeHistoryAttachment)
        .filter((attachment): attachment is MessageAttachment => attachment !== null)
    : undefined;
  store.upsertMessage(event.bot_id, {
    id,
    role: "user",
    content: event.content ?? existing?.content ?? "",
    // Resync and older live starts may omit the author. Leave it absent so the
    // store can retain a known author or accept one from later history.
    author: event.author == null ? undefined : normalizeMessageAuthor(event.author),
    timestamp: existing?.timestamp ?? (event.ts || Date.now() / 1000),
    ...(attachments?.length ? { attachments } : {}),
  });
  // Server-owned approval/dispatch turns have no browser HTTP stream. Seed the
  // same zero-content projection as DB resume, then notify mounted turn trackers
  // before a preceding HTTP turn can finish and clear its own pending state.
  const startedAt = store.getBotState(event.bot_id).partialStartedAtByUserMsgId[id];
  if (startedAt == null) store.setPartialStartedAt(event.bot_id, id, (event.ts || Date.now() / 1000) * 1000);
  window.dispatchEvent(new CustomEvent("app:turn-start", { detail: event }));
}

const assistantAuthorsByTurn = new Map<string, ReturnType<typeof normalizeMessageAuthor>>();

// TASK-784: mirror map for the turn's assistant_message_id. `turn_start` reliably
// carries the id; older llm-bawt streaming turn_complete emits (pre-TASK-784)
// did NOT — the client would early-return in commitServerOriginatedTurn and the
// reply visibly vanished. Stashing here lets the commit path fall back to the
// turn_start id when the completion event lacks it. Prefer the event's own field
// when present (self-describing wire, TASK-784 half A).
const assistantMessageIdsByTurn = new Map<string, string>();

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
  if (typeof event.assistant_message_id === "string" && event.assistant_message_id.length > 0) {
    assistantMessageIdsByTurn.set(
      `${event.bot_id}:${event.turn_id}`,
      event.assistant_message_id,
    );
  }
}

export function forgetTurnAssistantAuthor(botId: string, turnId: string): void {
  assistantAuthorsByTurn.delete(`${botId}:${turnId}`);
  assistantMessageIdsByTurn.delete(`${botId}:${turnId}`);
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
  // TASK-2749: completion can be the first event that names the stored session.
  useMessageSessions.getState().record(event.bot_id,
    [mappedUserMessageId, event.assistant_message_id], event.session_id);
  if (!mappedUserMessageId || !eventTargetsDisplayedThread(event.bot_id, event.session_id)) return;
  // TASK-784: prefer the event's own assistant_message_id (post-TASK-784 llm-bawt
  // includes it on the streaming success turn_complete). Older/streaming paths
  // omit it — fall back to the id stashed at turn_start. Belt-and-suspenders:
  // A (server self-describing) + B (client stash) each cover the other's gap
  // (fresh mid-turn page joins have no stash; stale servers have no field).
  const assistantMessageId =
    (typeof event.assistant_message_id === "string" && event.assistant_message_id.length > 0
      ? event.assistant_message_id
      : assistantMessageIdsByTurn.get(`${event.bot_id}:${event.turn_id}`))
    ?? useChatStore.getState().getBotState(event.bot_id).messages.find(
      (message) => message.role === "assistant" && message.replyToMessageId === mappedUserMessageId,
    )?.id
    ?? `${event.turn_id}-assistant`;

  const store = useChatStore.getState();
  const state = store.getBotState(event.bot_id);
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
  // reasoning or tool events to the breaker is never proven delivered: turn
  // end (or the next visit, off-screen) recovers it from history.
  const provable = !turnWasShed(event.bot_id, event.turn_id);
  const markDelivered = (text: string) => { if (provable) markStreamDelivered(event.bot_id, assistantMessageId, text); };
  const committed = state.messages.find((message) => message.id === assistantMessageId);
  if (committed && (committed.content || committed.reasoning)) {
    const shown = (committed.content || "").trim();
    // TASK-3178: a row committed from a prefix (deltas shed off-screen) is
    // repaired from the authoritative text instead of a later history reload.
    if (authoritative && shown !== authoritative && authoritative.startsWith(shown)) {
      store.upsertMessage(event.bot_id, { ...committed, content: authoritative });
      markDelivered(authoritative);
    } else if (authoritative && shown === authoritative) {
      markDelivered(authoritative);
    }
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
  const content = authoritative || partial || (event.response_text || "").trim();
  const hasTools = state.activityByMessageId[mappedUserMessageId]?.some(call => call.turnId === event.turn_id);
  if (!content && !reasoning && !hasTools) return;

  const userMessage = state.messages.find((message) => message.id === mappedUserMessageId);
  const userSeconds = messageTimestampToEpochSeconds(userMessage?.timestamp);
  const author = assistantAuthorsByTurn.get(`${event.bot_id}:${event.turn_id}`);
  store.upsertMessage(event.bot_id, {
    id: assistantMessageId,
    role: "assistant",
    content,
    replyToMessageId: mappedUserMessageId,
    ...(author ? { author } : {}),
    timestamp: replyTimestampAfterSteers(state.messages, event.turn_id,
      userSeconds ?? event.ts ?? Date.now() / 1000),
    ...(reasoning ? { reasoning } : {}),
  });
  // A failed or interrupted turn has no authoritative text: turn end reloads
  // history and gets the persisted row.
  if (authoritative && content === authoritative) markDelivered(authoritative);
}
