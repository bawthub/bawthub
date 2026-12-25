import type { ActiveStream } from "../stream/streamTypes";
import { isBotBusy } from "./liveTurns";
import type { StartingTurn } from "./startingQueuedTurns";

export interface BusyDiagnosticsInput {
  botId: string;
  /** This composer has a send in progress (the only thing Stop adds to busy). */
  sending: boolean;
  activeTurnsByBot: Record<string, string[]>;
  turnCompletions: Record<string, unknown>;
  /** This bot's local streams. */
  streams: readonly ActiveStream[];
  starting: Record<string, StartingTurn>;
  now?: Date;
}

/**
 * TASK-2481: read-only snapshot of why a bot shows as busy, so a stuck
 * indicator can be captured from the device that shows it. Never mutates
 * state; carries ids and phases only, no message text.
 */
export function buildBusyDiagnostics(input: BusyDiagnosticsInput) {
  const { botId } = input;
  const localStreams = input.streams.map((stream) => ({
    status: stream.status,
    userMessageId: stream.userMessageId,
    sessionId: stream.sessionId ?? null,
  }));
  // As in ChatStreamContext, only a "streaming" stream counts; the others are
  // listed for investigation.
  const streaming = new Set(localStreams.some((s) => s.status === "streaming") ? [botId] : []);
  return {
    kind: "bawthub-busy-diagnostics",
    version: 3,
    botId,
    capturedAt: (input.now ?? new Date()).toISOString(),
    busy: isBotBusy(botId, streaming, input.activeTurnsByBot, input.starting),
    sending: input.sending,
    activeTurnMarkers: (input.activeTurnsByBot[botId] ?? []).map((turnId) => ({
      turnId,
      completionRecorded: !!input.turnCompletions[`${botId}:${turnId}`],
    })),
    startingTurns: Object.entries(input.starting)
      .filter(([, entry]) => entry.botId === botId)
      .map(([userMessageId, entry]) => ({ userMessageId, ...entry })),
    localStreams,
  };
}
