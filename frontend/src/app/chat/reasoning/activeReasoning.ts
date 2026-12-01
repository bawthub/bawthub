import type { ActiveStream } from "../stream/ChatStreamContext";

export const REASONING_IDLE_MS = 8000;

export function isActiveReasoningFresh(updatedAt: number | null, now: number): boolean {
  return updatedAt != null && now - updatedAt < REASONING_IDLE_MS;
}

export function shouldRenderInlineReasoning(streaming: boolean): boolean {
  return !streaming;
}

/** Pick one live thought without combining concurrent turns. The stream with the
 * latest reasoning delta wins; start time and stable ids break ties so object
 * insertion order cannot affect the selected panel. */
function selectReasoningStream(
  streams: Record<string, ActiveStream>,
  botId: string,
  sessionId: string | null,
  streamingOnly: boolean,
): ActiveStream | null {
  let selected: ActiveStream | null = null;

  for (const stream of Object.values(streams)) {
    if (
      stream.botId !== botId ||
      (stream.sessionId ?? null) !== sessionId ||
      (streamingOnly && stream.status !== "streaming") ||
      stream.reasoning.trim().length === 0
    ) {
      continue;
    }

    const streamUpdatedAt = stream.reasoningUpdatedAt ?? Number.NEGATIVE_INFINITY;
    const selectedUpdatedAt = selected?.reasoningUpdatedAt ?? Number.NEGATIVE_INFINITY;
    if (
      !selected ||
      streamUpdatedAt > selectedUpdatedAt ||
      (streamUpdatedAt === selectedUpdatedAt && stream.startedAt > selected.startedAt) ||
      (streamUpdatedAt === selectedUpdatedAt &&
        stream.startedAt === selected.startedAt &&
        stream.userMessageId.localeCompare(selected.userMessageId) > 0)
    ) {
      selected = stream;
    }
  }

  return selected;
}

export function selectActiveReasoning(
  streams: Record<string, ActiveStream>,
  botId: string,
  sessionId: string | null = null,
): ActiveStream | null {
  return selectReasoningStream(streams, botId, sessionId, true);
}

export function selectLatestReasoning(
  streams: Record<string, ActiveStream>,
  botId: string,
  sessionId: string | null = null,
): ActiveStream | null {
  return selectReasoningStream(streams, botId, sessionId, false);
}
