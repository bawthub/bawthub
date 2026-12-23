/**
 * Pure helpers for the local assistant commit a turn_complete makes when the
 * server row may not exist yet (Stop, resumed-turn persistence race).
 *
 * TASK-1267: a stopped turn with reasoning but no answer text has no content
 * fingerprint, so each commit path used to mint its own random id. One stopped
 * Nova turn rendered as three thought-only bubbles. Every path now resolves to
 * the same row: the server's canonical assistant UUID first, then an existing
 * copy, and only then a fresh id.
 */
import type { Message } from "../messageTypes";

/** One rule for "the user stopped this turn", shared by the live turn_complete
 * event (`end_reason`/`status`) and the persisted turn log (`status: aborted`). */
export function isStoppedTurn(turn: { status?: string | null; end_reason?: string | null }): boolean {
  return turn.end_reason === "aborted" || turn.status === "aborted" || turn.status === "cancelled";
}

export interface TurnFallbackInput {
  messages: readonly Message[];
  /** `turn_complete.assistant_message_id`, the id history persists under. */
  serverId?: string | null;
  /** User message this turn answers. */
  replyToMessageId?: string;
  partialText: string;
  partialReasoning: string;
  stopped: boolean;
  makeId: () => string;
  now: () => string;
}

function longer(a: string | undefined, b: string): string {
  return (a || "").length >= b.length ? a || "" : b;
}

/** The assistant row this turn already has in the store, if any. */
export function findTurnAssistantCopy(input: Pick<TurnFallbackInput, "messages" | "serverId" | "replyToMessageId" | "partialText">): Message | undefined {
  const { messages, serverId, replyToMessageId, partialText } = input;
  if (serverId) {
    const exact = messages.find((m) => m.id === serverId);
    if (exact) return exact;
  }
  const fpHead = partialText.slice(0, 128);
  if (fpHead) {
    // Scope the fingerprint to this turn: a short reply ("Done.") can repeat
    // across prompts, so only the reply to replyToMessageId (or an unanchored
    // row positioned after it) counts as this turn's copy.
    const anchor = replyToMessageId ? messages.findIndex((m) => m.id === replyToMessageId) : -1;
    return messages.find(
      (m, i) => m.role === "assistant" && (m.content || "").trim().slice(0, 128) === fpHead &&
        (!replyToMessageId || m.replyToMessageId === replyToMessageId ||
          (!m.replyToMessageId && anchor >= 0 && i > anchor)),
    );
  }
  // Reasoning-only turn: no text to fingerprint. Its only other edge is the
  // reply anchor, and only an empty-content row can be this turn's copy.
  // With a server id known, every path for this turn commits under that id,
  // so an anchor match could only be a sibling turn on the same prompt
  // (e.g. an earlier stopped attempt). Never adopt it.
  if (serverId || !replyToMessageId) return undefined;
  return messages.find(
    (m) => m.role === "assistant" && m.replyToMessageId === replyToMessageId && !(m.content || "").trim(),
  );
}

/**
 * Build the row to upsert, or null when there is nothing to commit. With
 * `onlyIfMissing`, a copy that already holds this turn's reasoning (and the
 * Stopped flag, when stopped) is left untouched.
 */
export function buildTurnFallbackMessage(
  input: TurnFallbackInput,
  { onlyIfMissing = false }: { onlyIfMissing?: boolean } = {},
): Message | null {
  const { serverId, replyToMessageId, partialText, partialReasoning, stopped } = input;
  if (!partialText && !partialReasoning) return null;
  const copy = findTurnAssistantCopy(input);
  if (
    onlyIfMissing && copy &&
    (!partialReasoning || copy.reasoning) &&
    (!stopped || copy.stopped)
  ) {
    return null;
  }
  // Same rule as content: a resumed turn's partial holds only the lane's
  // tail, so never replace a longer reasoning the copy already has.
  const reasoning = longer(copy?.reasoning, partialReasoning);
  return {
    id: copy?.id ?? (serverId || input.makeId()),
    role: "assistant",
    // A committed/persisted copy's text is at least as complete as the partial.
    content: copy?.content || partialText,
    timestamp: copy?.timestamp ?? input.now(),
    ...(copy?.replyToMessageId ?? replyToMessageId
      ? { replyToMessageId: copy?.replyToMessageId ?? replyToMessageId }
      : {}),
    ...(reasoning ? { reasoning } : {}),
    ...(stopped ? { stopped: true } : {}),
  };
}

/** Give this turn's local row the text history saved under the same id. */
export function adoptSavedReply(messages: Message[], saved: readonly Message[], serverId?: string | null): Message[] {
  const text = serverId ? saved.find((m) => m.id === serverId)?.content : undefined;
  return text ? messages.map((m) => (m.id === serverId ? { ...m, content: text } : m)) : messages;
}
