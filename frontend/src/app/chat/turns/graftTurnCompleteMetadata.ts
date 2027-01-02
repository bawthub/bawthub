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
import { normalizeMessageAuthor, type MessageAuthor } from "../messageAuthor";
import { useChatStore, type Message, type MessageAttachment } from "../useChatStore";
import type { TurnCompleteEvent } from "../unifiedEventTypes";
import { eventTargetsDisplayedThread } from "../threads/currentDisplayedThread";
import { findTurnReply, isStoppedTurn } from "./settleTurn";

interface TurnMetadata {
  changedFiles: TurnCompleteEvent["changed_files"];
  tokenUsage: TurnCompleteEvent["token_usage"];
  attachments: MessageAttachment[];
  stopped: boolean;
  noToolsRecorded: boolean;
  author?: MessageAuthor;
}

function replyTo(event: TurnCompleteEvent): Message | undefined {
  const bs = useChatStore.getState().getBotState(event.bot_id);
  return findTurnReply(bs.messages, {
    turnId: event.turn_id,
    assistantId: event.assistant_message_id,
    promptId: bs.turnToMessageId[event.turn_id],
  });
}

function graft(event: TurnCompleteEvent, reply: Message, meta: TurnMetadata): void {
  useChatStore.getState().upsertMessage(event.bot_id, {
    ...reply,
    completedAt: event.ts,
    ...(meta.tokenUsage ? { tokenUsage: meta.tokenUsage, model: event.model ?? reply.model ?? null } : {}),
    ...(meta.changedFiles?.files.length ? { changedFiles: meta.changedFiles } : {}),
    ...(meta.attachments.length > 0 ? { attachments: meta.attachments } : {}),
    ...(meta.stopped ? { stopped: true } : {}),
    ...(meta.noToolsRecorded ? { noToolsRecorded: true } : {}),
    ...(meta.author ? { author: meta.author } : {}),
  });
}

const pendingAssistantGrafts = new Map<string, () => void>();

function watchForAssistantCommit(event: TurnCompleteEvent, meta: TurnMetadata): void {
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
    const reply = replyTo(event);
    if (!reply) return;
    // Stop listening first: the graft itself writes to the store.
    cleanup();
    graft(event, reply, meta);
    if (meta.changedFiles?.files.length) {
      useChatStore.getState().clearLiveChangedFiles(event.bot_id, event.turn_id);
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
  const noToolsRecorded = event.no_tools_recorded === true;
  // TASK-4791: the reply is the app's own line, whichever path commits it.
  const author = event.assistant_author ? normalizeMessageAuthor(event.assistant_author) : undefined;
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
  const mappedUserMessageId = store.getBotState(event.bot_id).turnToMessageId[event.turn_id];
  if (!mappedUserMessageId && !tokenUsage && !hasChangedFiles && attachments.length === 0 && !stopped && !noToolsRecorded && !author) {
    return false;
  }
  const meta: TurnMetadata = { changedFiles, tokenUsage, attachments, stopped, noToolsRecorded, author };
  const reply = replyTo(event);
  if (reply) {
    graft(event, reply, meta);
    return true;
  }
  // turn_complete can beat the commit of its reply. Wait for that row; never
  // decorate the previous turn's.
  if (mappedUserMessageId && (tokenUsage || hasChangedFiles || attachments.length > 0 || stopped || noToolsRecorded || author)) {
    watchForAssistantCommit(event, meta);
  }
  return false;
}
