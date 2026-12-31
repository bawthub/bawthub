/**
 * Which row is this turn's reply, and whose text it shows (TASK-3973). Every
 * writer of a finished reply asks here: the live completion, the HTTP stream's
 * end, Stop, a failed turn, the resume race and the metadata graft. Pure: no
 * store, no React.
 */
import { failedTurnNote } from "@/lib/turnErrorText";
import { BAWTHUB_AUTHOR } from "../messageAuthor";
import type { Message } from "../messageTypes";
import { isLiveVoiceLine } from "../narrator/narratorLine";

/** One rule for "the user stopped this turn", shared by the live turn_complete
 * event (`end_reason`/`status`) and the persisted turn log (`status: aborted`). */
export function isStoppedTurn(turn: { status?: string | null; end_reason?: string | null }): boolean {
  return turn.end_reason === "aborted" || turn.status === "aborted" || turn.status === "cancelled";
}

/** The turn died upstream, rather than finishing or being stopped. */
export function isFailedTurn(turn: { status?: string | null; end_reason?: string | null }): boolean {
  return !isStoppedTurn(turn) &&
    (turn.status === "error" || turn.status === "timeout" || turn.end_reason === "upstream_error");
}

export interface TurnFallbackInput {
  messages: readonly Message[];
  turnId: string;
  /** `turn_complete.assistant_message_id`, the id history persists under. */
  serverId?: string | null;
  /** User message this turn answers. */
  replyToMessageId?: string;
  partialText: string;
  partialReasoning: string;
  stopped: boolean;
  now: () => string;
}

/** The more complete of two copies. For reasoning, where a resumed turn's
 * partial can hold only the tail. */
export function longer(a: string | undefined, b: string): string {
  return (a || "").length >= b.length ? a || "" : b;
}

/** The row a turn gets when nothing has named its assistant message yet. */
export const provisionalReplyId = (turnId: string) => `${turnId}-assistant`;

export interface TurnReplyKeys {
  turnId?: string | null;
  /** The id history persists the reply under. */
  assistantId?: string | null;
  /** The user message this turn answers, to find a row neither id names. Two
   * turns can share a prompt (a stopped attempt and its retry), so only a
   * reader passes it: whoever writes text goes by id alone. */
  promptId?: string | null;
}

/** This turn's reply row, if the transcript already has one. Never another
 * turn's: undefined means its reply is not there yet. */
export function findTurnReply(messages: readonly Message[], keys: TurnReplyKeys): Message | undefined {
  const { turnId, assistantId, promptId } = keys;
  const named = (assistantId ? messages.find((m) => m.id === assistantId) : undefined) ??
    (turnId ? messages.find((m) => m.id === provisionalReplyId(turnId)) : undefined);
  // With the reply's id known and no row under it, a row on the same prompt
  // belongs to a sibling turn.
  if (named || assistantId || !promptId) return named;
  const linked = messages.find((m) => m.role === "assistant" && m.replyToMessageId === promptId);
  const prompt = messages.findIndex((m) => m.id === promptId);
  if (linked || prompt < 0) return linked;
  // Rows saved before replies named their prompt: the next one, up to the
  // following user message. A Narrator line is nobody's reply (TASK-4833).
  for (const message of messages.slice(prompt + 1)) {
    if (message.role === "user") return undefined;
    if (message.role === "assistant" && !message.replyToMessageId && !isLiveVoiceLine(message.id)) return message;
  }
  return undefined;
}

/** Whose text wins: the server's final text, else what is committed, unless the
 * partial carries on from it. */
export function replyText({ final, committed, partial }: {
  final?: string | null; committed?: string | null; partial?: string | null;
}): string {
  if (final?.trim()) return final;
  const kept = (committed || "").trim();
  const live = (partial || "").trim();
  if (!kept) return partial || "";
  return live.length > kept.length && live.startsWith(kept) ? partial! : committed!;
}

const ownCopy = ({ messages, turnId, serverId }: Omit<TurnFallbackInput, "stopped">) =>
  findTurnReply(messages, { turnId, assistantId: serverId });

/**
 * Build the row to upsert, or null when there is nothing to commit. With
 * `onlyIfMissing`, a copy that already holds this turn's reasoning (and the
 * Stopped flag, when stopped) is left untouched.
 */
export function buildTurnFallbackMessage(
  input: TurnFallbackInput,
  { onlyIfMissing = false }: { onlyIfMissing?: boolean } = {},
): Message | null {
  const { replyToMessageId, partialText, partialReasoning, stopped } = input;
  if (!partialText && !partialReasoning) return null;
  const copy = ownCopy(input);
  const content = replyText({ committed: copy?.content, partial: partialText });
  if (
    onlyIfMissing && copy && content === copy.content &&
    (!partialReasoning || copy.reasoning) &&
    (!stopped || copy.stopped)
  ) {
    return null;
  }
  // Same rule as content: a resumed turn's partial holds only the lane's
  // tail, so never replace a longer reasoning the copy already has.
  const reasoning = longer(copy?.reasoning, partialReasoning);
  return {
    id: copy?.id ?? (input.serverId || provisionalReplyId(input.turnId)),
    role: "assistant",
    content,
    timestamp: copy?.timestamp ?? input.now(),
    ...(copy?.replyToMessageId ?? replyToMessageId
      ? { replyToMessageId: copy?.replyToMessageId ?? replyToMessageId }
      : {}),
    ...(reasoning ? { reasoning } : {}),
    ...(stopped ? { stopped: true } : {}),
  };
}

/**
 * The row for a turn that died upstream (TASK-790): the server's saved text, or
 * the partial plus a generic note. It replaces this turn's own copy only, never
 * another turn's reply that opens with the same words (TASK-3973).
 */
export function buildFailedTurnMessage(
  input: Omit<TurnFallbackInput, "stopped">,
  failure: { responseText?: string | null; errorText?: string | null },
): Message {
  const { partialText, partialReasoning } = input;
  const copy = ownCopy(input);
  const note = failedTurnNote(failure.errorText);
  const reasoning = longer(copy?.reasoning, partialReasoning);
  const replyToMessageId = copy?.replyToMessageId ?? input.replyToMessageId;
  // The server says whose its text is; a note made here is the app's.
  const onlyNote = !failure.responseText?.trim() && !partialText && !reasoning && !copy?.content;
  return {
    id: copy?.id ?? (input.serverId || provisionalReplyId(input.turnId)),
    role: "assistant",
    content: (failure.responseText || "").trim() || [partialText, note].filter(Boolean).join("\n\n"),
    timestamp: copy?.timestamp ?? input.now(),
    ...(onlyNote ? { author: BAWTHUB_AUTHOR } : {}),
    ...(replyToMessageId ? { replyToMessageId } : {}),
    ...(reasoning ? { reasoning } : {}),
  };
}

/** Give this turn's local row the text history saved under the same id. */
export function adoptSavedReply(messages: Message[], saved: readonly Message[], serverId?: string | null): Message[] {
  const text = serverId ? saved.find((m) => m.id === serverId)?.content : undefined;
  return text ? messages.map((m) => (m.id === serverId ? { ...m, content: text } : m)) : messages;
}
