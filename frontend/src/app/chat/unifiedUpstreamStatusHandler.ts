import { resolveAndCacheTurnMessageId } from "./resolveTurnMessageId";
import { useChatStore } from "./useChatStore";
import type { UpstreamPhase, UpstreamStatusEvent } from "./unifiedEventTypes";
import { recordLiveCompactions } from "./status/inlineCompaction";
import {
  clearLiveUpstreamStatus,
  getLiveUpstreamStatuses,
  publishLiveUpstreamStatus,
} from "./status/liveUpstreamStatus";

const VISIBLE_PHASES: ReadonlySet<string> = new Set([
  "waiting_model", "reasoning", "compacting", "stalled", "retrying", "reconnecting",
  "waiting_background",
]);

export function handleUpstreamStatus(event: UpstreamStatusEvent): void {
  if (!event.bot_id || !event.turn_id) return;
  // Replayed/delayed phase events must not resurrect a completed turn's drawer.
  if (useChatStore.getState().turnCompletions[`${event.bot_id}:${event.turn_id}`]) return;
  // Old proxy events only have state; "recovered" was renamed "streaming".
  const phase = event.phase ?? (event.state === "recovered" ? "streaming" : event.state);
  if (event.compactions?.length) {
    const { umId } = resolveAndCacheTurnMessageId(event.bot_id, event.turn_id, event.trigger_message_id);
    recordLiveCompactions(event.bot_id, event.turn_id, umId, event.compactions);
  }
  if (phase === "streaming") {
    clearLiveUpstreamStatus(event.turn_id);
    return;
  }
  if (!VISIBLE_PHASES.has(phase)) return;
  const { umId } = resolveAndCacheTurnMessageId(
    event.bot_id,
    event.turn_id,
    event.trigger_message_id,
  );
  const previous = getLiveUpstreamStatuses()[event.turn_id];
  // Older producers omit `since` on detail updates. Preserve the phase start
  // rather than restarting its elapsed clock from each update's event timestamp.
  const since = Number.isFinite(event.since) && (event.since ?? 0) > 0
    ? event.since! : previous?.phase === phase ? previous.since
      : Number.isFinite(event.ts) ? event.ts : Date.now() / 1000;
  publishLiveUpstreamStatus({
    botId: event.bot_id,
    turnId: event.turn_id,
    userMessageId: umId,
    text: event.text || (phase === "reconnecting" ? "Upstream stalled; reconnecting…"
      : phase === "retrying" ? "Retrying model request…"
      : phase === "stalled" ? "Model stalled"
      : phase === "compacting" ? "Compacting"
      : phase === "waiting_background" ? "Waiting on a background command"
      : phase === "reasoning" ? "Thinking" : "Waiting on model"),
    state: event.state,
    phase: phase as Exclude<UpstreamPhase, "streaming">,
    since,
    model: event.model,
    selfHosted: event.self_hosted ?? false,
    transport: event.transport,
    fallbackTransport: event.fallback_transport,
    updatedAt: Number.isFinite(event.ts) ? event.ts * 1000 : Date.now(),
  });
}
