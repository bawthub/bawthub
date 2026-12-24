import type { Message } from "../messageTypes";

/** Rows the timeline never shows as chat content; they neither divide nor break. */
function isTransparent(message: Message): boolean {
  if (message.localNotice) return true;
  const author = message.author;
  return author?.entityType === "system" && author.entityId === "setup-orientation";
}

/**
 * TASK-3114: the `/new` prompt closes the old conversation; the session it
 * starts begins at its reply. Mirrors the backend's leading-token rule.
 */
function isResetCommand(message: Message): boolean {
  return message.role === "user" && message.content.trim().split(/\s+/)[0] === "/new";
}

/**
 * TASK-2749: one rule. A divider goes before a row whose known stored session
 * differs from the previous visible row's. A row with an unknown session breaks
 * the comparison (no divider on either side of it), and the first loaded row
 * never gets one. An assistant row with no session of its own uses its exact
 * prompt's, since a turn's prompt and reply are stored together.
 *
 * Returns, per index of `messages`, the session that starts there, else null.
 */
export function sessionDividers(
  messages: readonly Message[],
  liveSession: (message: Message) => string | undefined = () => undefined,
  /** Side chat rows mark their own start and end, so they never divide Main (TASK-3888). */
  isSide: (message: Message, index: number) => boolean = () => false,
): (string | null)[] {
  const own = (message: Message) => message.sessionId || liveSession(message) || undefined;
  const byId = new Map<string, Message>();
  for (const message of messages) if (message.id) byId.set(message.id, message);
  const sessionOf = (message: Message): string | undefined => {
    const direct = own(message);
    if (direct || message.role !== "assistant" || !message.replyToMessageId) return direct;
    const prompt = byId.get(message.replyToMessageId);
    return prompt ? own(prompt) : undefined;
  };

  let previous: string | null = null;
  return messages.map((message, index) => {
    // A /new prompt is stored in the session it starts, but reads as the last
    // row of the one it ends: it neither divides nor moves the comparison.
    if (isTransparent(message) || isResetCommand(message) || isSide(message, index)) return null;
    const session = sessionOf(message);
    if (!session) {
      previous = null;
      return null;
    }
    const divides = previous !== null && previous !== session;
    previous = session;
    return divides ? session : null;
  });
}
