import type { ActiveStream } from "../stream/streamTypes";

/** Composer-local inputs to useTurnActive (Stop button). */
export interface ComposerBusyInputs {
  isLoading: boolean;
  isStreaming: boolean;
  pendingToolCalls: number;
}

export interface BusyDiagnosticsInput {
  botId: string;
  composer: ComposerBusyInputs;
  activeTurnsByBot: Record<string, string[] | undefined>;
  turnCompletions: Record<string, unknown>;
  streams: Record<string, ActiveStream>;
  hydratedBotIds: ReadonlySet<string>;
  now?: Date;
}

/**
 * TASK-2481: read-only snapshot of every source that can make the composer
 * show Stop or the bot rail show a busy aura, so a stuck indicator can be
 * captured from the device that shows it. Never mutates state; carries ids
 * and phases only, no message text.
 */
export function buildBusyDiagnostics(input: BusyDiagnosticsInput) {
  const { botId, composer } = input;
  const markers = (input.activeTurnsByBot[botId] ?? []).map((turnId) => ({
    turnId,
    completionRecorded: !!input.turnCompletions[`${botId}:${turnId}`],
  }));
  const localStreams = Object.entries(input.streams)
    .filter(([key, stream]) => stream.botId === botId || key === botId)
    .map(([key, stream]) => ({
      key,
      status: stream.status,
      userMessageId: stream.userMessageId,
      sessionId: stream.sessionId ?? null,
    }));
  // Mirrors ChatStreamContext's streamingBotIds: only "streaming" lights the
  // rail; "admitting" entries stay listed above for investigation.
  const liveStream = localStreams.some((s) => s.status === "streaming");
  const hydratedSnapshot = input.hydratedBotIds.has(botId);
  const serverMarker = markers.length > 0;
  return {
    kind: "bawthub-busy-diagnostics",
    version: 1,
    botId,
    capturedAt: (input.now ?? new Date()).toISOString(),
    stopShown: composer.isLoading || composer.isStreaming || composer.pendingToolCalls > 0 || serverMarker,
    railBusy: liveStream || hydratedSnapshot || serverMarker,
    composer: { ...composer },
    activeTurnMarkers: markers,
    localStreams,
    hydratedSnapshot,
  };
}
