import type { UpstreamPhase, UpstreamStatusEvent } from "../unifiedEventTypes";
import type { LiveUpstreamStatus } from "./liveUpstreamStatus";

const PHASE_TEXT: Record<Exclude<UpstreamPhase, "streaming">, string> = {
  waiting_model: "Waiting on model",
  reasoning: "Thinking",
  compacting: "Compacting",
  stalled: "Model stalled",
  retrying: "Retrying model request…",
  reconnecting: "Upstream stalled; reconnecting…",
  waiting_background: "Waiting on a background command",
};

/** What one status event says the turn is in now: a phase, none ("streaming"),
 * or undefined when it says nothing about it. `previous` is the turn's phase so far. */
export function upstreamPhase(
  event: UpstreamStatusEvent, previous?: Pick<LiveUpstreamStatus, "phase" | "since"> | null,
): Omit<LiveUpstreamStatus, "userMessageId"> | null | undefined {
  // Old proxy events only have state; "recovered" was renamed "streaming".
  const named = event.phase ?? (event.state === "recovered" ? "streaming" : event.state);
  if (named === "streaming") return null;
  if (!Object.hasOwn(PHASE_TEXT, named)) return undefined;
  const phase = named as Exclude<UpstreamPhase, "streaming">;
  // Older producers omit `since` on detail updates. Preserve the phase start
  // rather than restarting its elapsed clock from each update's event timestamp.
  const since = Number.isFinite(event.since) && (event.since ?? 0) > 0
    ? event.since! : previous?.phase === phase ? previous.since
      : Number.isFinite(event.ts) ? event.ts : Date.now() / 1000;
  return {
    botId: event.bot_id,
    turnId: event.turn_id,
    text: event.text || PHASE_TEXT[phase],
    state: event.state,
    phase,
    since,
    model: event.model,
    selfHosted: event.self_hosted ?? false,
    transport: event.transport,
    fallbackTransport: event.fallback_transport,
    updatedAt: Number.isFinite(event.ts) ? event.ts * 1000 : Date.now(),
  };
}
