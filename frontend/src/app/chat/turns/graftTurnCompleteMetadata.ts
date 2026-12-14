/**
 * Grafts per-turn metadata carried on a `turn_complete` SSE event onto the
 * store: records the completion (for the commit-race carry-forward) and attaches
 * token usage + TASK-661 changed-file summary to this turn's assistant message.
 *
 * Extracted from useUnifiedEventStream.handleTurnComplete to keep that hook under
 * the chat module's line budget and to make the graft resolution unit-testable
 * without the SSE plumbing. Pure store mutation — no React, no DOM.
 */
import { normalizeHistoryAttachment, normalizePersistedUsage } from "../history/normalize";
import { useChatStore, type MessageAttachment } from "../useChatStore";
import type { TurnCompleteEvent } from "../unifiedEventTypes";
import { eventTargetsDisplayedThread } from "../threads/currentDisplayedThread";
import { isStoppedTurn } from "./turnFallbackCommit";

/** Prefer the canonical assistant UUID, then the explicit reply anchor. Legacy
 * rows may use adjacency within the mapped user turn, but never another turn's
 * most recent assistant while this turn's commit is still pending. */
export function resolveAssistantId(
  messages: { id?: string; role: string; replyToMessageId?: string }[],
  mappedUserMsgId: string | undefined,
  assistantMessageId?: string | null,
): string | null {
  if (assistantMessageId) return messages.some((m) => m.id === assistantMessageId) ? assistantMessageId : null;
  const reply = mappedUserMsgId && messages.find((m) => m.role === "assistant" && m.replyToMessageId === mappedUserMsgId);
  if (reply) return reply.id ?? null;
  if (mappedUserMsgId) {
    const idx = messages.findIndex((m) => m.id === mappedUserMsgId);
    if (idx >= 0) {
      for (let i = idx + 1; i < messages.length; i++) {
        if (messages[i].role === "user") break;
        if (messages[i].role === "assistant") return messages[i].id ?? null;
      }
      // turn_complete can beat the HTTP stream's terminal assistant commit.
      // The completion ledger carries metadata forward to that future row; do
      // not corrupt the previous turn's assistant while waiting for it.
      return null;
    }
  }
  return null;
}

const pendingAssistantGrafts = new Map<string, () => void>();

function watchForAssistantCommit({
  event,
  changedFiles,
  tokenUsage,
  attachments,
  stopped,
}: {
  event: TurnCompleteEvent;
  changedFiles: TurnCompleteEvent["changed_files"];
  tokenUsage: TurnCompleteEvent["token_usage"];
  attachments: MessageAttachment[];
  stopped: boolean;
}): void {
  const key = `${event.bot_id}:${event.turn_id}`;
  pendingAssistantGrafts.get(key)?.();

  let unsubscribe = () => {};
  let timeout: ReturnType<typeof setTimeout> | null = null;
  const cleanup = () => {
    unsubscribe();
    if (timeout) clearTimeout(timeout);
    if (pendingAssistantGrafts.get(key) === cleanup) pendingAssistantGrafts.delete(key);
  };
  const tryGraft = () => {
    if (!eventTargetsDisplayedThread(event.bot_id, event.session_id)) return;
    const store = useChatStore.getState();
    const bs = store.getBotState(event.bot_id);
    const assistantId = resolveAssistantId(bs.messages, bs.turnToMessageId[event.turn_id], event.assistant_message_id);
    if (!assistantId) return;
    const target = bs.messages.find((message) => message.id === assistantId);
    if (!target) return;

    cleanup();
    store.upsertMessage(event.bot_id, {
      ...target,
      completedAt: event.ts,
      ...(tokenUsage
        ? { tokenUsage, model: event.model ?? target.model ?? null }
        : {}),
      ...(changedFiles?.files.length ? { changedFiles } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(stopped ? { stopped: true } : {}),
    });
    if (changedFiles?.files.length) {
      store.clearLiveChangedFiles(event.bot_id, event.turn_id);
    }
  };

  unsubscribe = useChatStore.subscribe(tryGraft);
  timeout = setTimeout(cleanup, 30_000);
  // This best-effort expiry must not keep Node (including the test runner) alive.
  // Browsers return a numeric timer; Node returns an object with unref().
  if (typeof timeout === "object" && "unref" in timeout) timeout.unref();
  pendingAssistantGrafts.set(key, cleanup);
  tryGraft();
}


export function applyTurnCompleteMetadata(event: TurnCompleteEvent): boolean {
  const store = useChatStore.getState();
  // The live drawer is populated by durable file_changed events before turn end.
  // Treat it as a completion fallback instead of requiring the terminal event to
  // repeat the same summary. This covers older/stale backend processes and event
  // ordering where a lean turn_complete arrives after the drawer already has the
  // canonical per-turn data.
  const changedFiles = event.changed_files ??
    store.liveChangedFilesByBot[event.bot_id]?.[event.turn_id]?.summary ??
    null;
  const attachments: MessageAttachment[] = Array.isArray(event.attachments)
    ? event.attachments
        .map(normalizeHistoryAttachment)
        .filter((item): item is MessageAttachment => item !== null)
    : [];
  const tokenUsage = normalizePersistedUsage(event.token_usage);
  // TASK-1267: the Stopped marker is turn metadata, grafted like usage.
  const stopped = isStoppedTurn(event);
  store.recordTurnCompletion({
    turnId: event.turn_id,
    botId: event.bot_id,
    userId: event.user_id,
    status: event.status,
    animation: event.animation ?? null,
    tokenUsage,
    // TASK-661: carry the changed-file summary across the race exactly like
    // tokenUsage (useChatStreamSync reads this when it commits the assistant
    // message, covering turn_complete-before-commit).
    changedFiles,
    attachments: attachments.length > 0 ? attachments : null,
    turnLog: event.turn_log ?? null,
    ts: event.ts,
  });

  if (!eventTargetsDisplayedThread(event.bot_id, event.session_id)) return false;
  const hasChangedFiles = !!changedFiles?.files.length;
  const bs = store.getBotState(event.bot_id);
  const mappedUserMessageId = bs.turnToMessageId[event.turn_id];
  if (!mappedUserMessageId && !tokenUsage && !hasChangedFiles && attachments.length === 0 && !stopped) {
    return false;
  }
  const assistantId = resolveAssistantId(bs.messages, mappedUserMessageId, event.assistant_message_id);
  if (!assistantId) {
    if (mappedUserMessageId && (tokenUsage || hasChangedFiles || attachments.length > 0 || stopped)) {
      watchForAssistantCommit({ event, changedFiles, tokenUsage, attachments, stopped });
    }
    return false;
  }
  const target = bs.messages.find((m) => m.id === assistantId);
  if (!target) return false;

  store.upsertMessage(event.bot_id, {
    ...target,
    completedAt: event.ts,
    ...(tokenUsage
      ? { tokenUsage, model: event.model ?? target.model ?? null }
      : {}),
    ...(hasChangedFiles ? { changedFiles: changedFiles ?? undefined } : {}),
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(stopped ? { stopped: true } : {}),
  });
  return true;
}
