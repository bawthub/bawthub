import type { Message } from "./useChatStore";

export interface TurnInterrupt {
  message: Message;
  offset: number;
}

export interface InterruptTimelineProjection {
  visibleMessages: Message[];
  interruptsBySourceMessageId: Record<string, TurnInterrupt[]>;
  hostMessageIdByInterruptId: Record<string, string>;
}

/**
 * Move anchored mid-turn user messages from the top-level transcript into the
 * assistant turn they interrupted. The source user row remains visible; only
 * the interrupt row is projected into the turn renderer.
 *
 * The loaded reply hosts them even when its source is on an older page. With
 * neither loaded they remain top-level: hiding those would make a
 * deep-link/paginated window silently drop visible history.
 */
export function projectInterruptTimeline(
  messages: readonly Message[],
): InterruptTimelineProjection {
  const loadedIds = new Set(
    messages.map((message) => message.id).filter((id): id is string => Boolean(id)),
  );
  const assistantIdBySourceMessageId = new Map<string, string>();
  for (const message of messages) {
    if (message.role === "assistant" && message.id && message.replyToMessageId) {
      assistantIdBySourceMessageId.set(message.replyToMessageId, message.id);
    }
  }
  const interruptsBySourceMessageId: Record<string, TurnInterrupt[]> = {};
  const hostMessageIdByInterruptId: Record<string, string> = {};
  const visibleMessages: Message[] = [];

  for (const message of messages) {
    const sourceId = message.interruptSourceMessageId;
    const rawOffset = message.interruptContentOffset;
    // TASK-3406: a steer that Stop re-ran as its own turn is an ordinary
    // message now; projected into the stopped turn it had no host and vanished.
    const ranOwnTurn = Boolean(message.id) && assistantIdBySourceMessageId.has(message.id as string);
    const canProject =
      message.role === "user" &&
      !ranOwnTurn &&
      Boolean(sourceId) &&
      (loadedIds.has(sourceId as string) || assistantIdBySourceMessageId.has(sourceId as string)) &&
      typeof rawOffset === "number" &&
      Number.isFinite(rawOffset);

    if (!canProject) {
      visibleMessages.push(message);
      continue;
    }

    const interrupt: TurnInterrupt = {
      message,
      offset: Math.max(0, rawOffset as number),
    };
    const bucket = interruptsBySourceMessageId[sourceId as string] ?? [];
    bucket.push(interrupt);
    interruptsBySourceMessageId[sourceId as string] = bucket;
    if (message.id) {
      hostMessageIdByInterruptId[message.id] =
        assistantIdBySourceMessageId.get(sourceId as string) ?? (sourceId as string);
    }
  }

  for (const bucket of Object.values(interruptsBySourceMessageId)) {
    bucket.sort((a, b) => {
      if (a.offset !== b.offset) return a.offset - b.offset;
      const aTs = a.message.timestamp == null ? "" : String(a.message.timestamp);
      const bTs = b.message.timestamp == null ? "" : String(b.message.timestamp);
      if (aTs !== bTs) return aTs.localeCompare(bTs);
      return (a.message.id ?? "").localeCompare(b.message.id ?? "");
    });
  }

  return { visibleMessages, interruptsBySourceMessageId, hostMessageIdByInterruptId };
}
