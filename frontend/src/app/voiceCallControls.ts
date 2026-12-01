import { create } from "zustand";
import type { ConversationPhase } from "./useVoiceCallEngine";

/**
 * TASK-2428: the call controls the chat composer and docked call bar use.
 *
 * The app-shell call engine (mounted through BawtHub) publishes its live
 * state and actions here, so chat UI can start, mute and hang up a call
 * without owning the WebSocket. `startRequested` lets the composer ask for a
 * call before the engine is mounted: the shell mounts it, and the engine
 * consumes the request once it is ready.
 */
export interface VoiceCallControls {
  inCall: boolean;
  isStarting: boolean;
  botLabel: string;
  callDuration: number;
  isMuted: boolean;
  isPaused: boolean;
  conversationPhase: ConversationPhase;
  toggleCall: () => void;
  setMuted: (v: boolean) => void;
  setPaused: (v: boolean) => void;
  sendNow: () => boolean;
  /** Bot the call is pinned to; typed sends to it go through the call. */
  callBot: string | null;
  sendText: (text: string) => boolean;
}

interface VoiceCallControlsState {
  controls: VoiceCallControls | null;
  startRequested: boolean;
  /** Bot of the pane that asked for the call; the call binds to it, not the primary pane. */
  requestedBot: string | null;
  /** What the caller is saying right now (interim STT); "" between turns. */
  liveUserText: string;
  setControls: (c: VoiceCallControls | null) => void;
  requestStart: (botId?: string | null) => void;
  clearStartRequest: () => void;
  appendLiveUserText: (delta: string) => void;
  clearLiveUserText: () => void;
  /** Bots of the chat panes currently mounted (one entry per pane). */
  panes: string[];
  registerPane: (botId: string) => () => void;
}

/** Join STT word deltas the way the retired voice page's transcript did. */
export function joinTranscript(text: string, delta: string): string {
  if (!text) return delta.trimStart();
  const space = !/\s$/.test(text) && !/^[\s.,!?;:)\]}]/.test(delta);
  return text + (space ? " " : "") + delta;
}

export const useVoiceCallControls = create<VoiceCallControlsState>((set) => ({
  controls: null,
  startRequested: false,
  requestedBot: null,
  liveUserText: "",
  setControls: (controls) => set({ controls }),
  // First request wins: a second pane can't retarget a start the host hasn't consumed yet.
  requestStart: (botId = null) => set((s) => (s.startRequested ? s : { startRequested: true, requestedBot: botId })),
  clearStartRequest: () => set({ startRequested: false }),
  appendLiveUserText: (delta) => set((s) => ({ liveUserText: joinTranscript(s.liveUserText, delta) })),
  clearLiveUserText: () => set({ liveUserText: "" }),
  panes: [],
  registerPane: (botId) => {
    set((s) => ({ panes: [...s.panes, botId] }));
    return () => set((s) => {
      const i = s.panes.indexOf(botId);
      return i < 0 ? s : { panes: [...s.panes.slice(0, i), ...s.panes.slice(i + 1)] };
    });
  },
}));

/**
 * Start a call the composer requested, once the engine can take it.
 *
 * A failed or abandoned start clears the request so it can be retried. A
 * successful start leaves the request (and `launched`) set: the request is
 * what keeps the engine mounted until the app shell's own in-call state has
 * committed, and the shell clears it then (`settleStartRequestInCall`).
 * Clearing earlier races the engine's shouldConnect -> isInCall mirror and
 * unmounts the call it just started.
 */
export function consumeStartRequest(
  engine: { ready: boolean; inCall: boolean; start: () => Promise<boolean> },
  launched: { current: boolean },
): Promise<void> | null {
  const { startRequested } = useVoiceCallControls.getState();
  if (!startRequested || launched.current || engine.inCall || !engine.ready) return null;
  launched.current = true;
  return Promise.resolve()
    .then(engine.start)
    .then(
      (started) => started,
      (error) => {
        console.warn("[voice] Requested call failed to start", error);
        return false;
      },
    )
    .then((started) => {
      if (started) return;
      launched.current = false;
      useVoiceCallControls.getState().clearStartRequest();
    });
}

/**
 * Route a typed chat message into the live call when it targets the call's
 * bot. True when the call took it; the caller then skips the normal send so
 * the reply arrives (and is spoken) once, through the call.
 */
export function routeTypedTextToCall(
  botId: string,
  text: string,
  { sessionId = null, restore }: { sessionId?: string | null; restore?: (text: string) => void } = {},
): boolean {
  const c = useVoiceCallControls.getState().controls;
  // The call speaks in the bot's live thread; an archived thread selected in
  // this pane sends normally so its context is kept.
  if (sessionId) return false;
  if (!c || !c.inCall || !c.callBot || c.callBot !== botId) return false;
  if (!c.sendText(text)) return false;
  pendingTypedText = { botId, text, restore };
  return true;
}

/**
 * Typed text the call took but has not yet admitted as a turn. The draft is
 * cleared on hand-off; only a definite pre-admission refusal (a voice notice
 * marked `refused`) puts it back in the composer. Queued, admitted or
 * uncertain turns settle it, so the text is never offered for a resend.
 */
let pendingTypedText: { botId: string; text: string; restore?: (text: string) => void } | null = null;

/** Engine: the call admitted a turn, so the typed text is now in the thread. */
export function settleTypedTextAdmitted(): void {
  pendingTypedText = null;
}

/** Engine: the call refused before admission; return the text to the composer. */
export function restoreTypedTextOnRefusal(): void {
  const p = pendingTypedText;
  pendingTypedText = null;
  p?.restore?.(p.text);
}

/** App shell: once its committed in-call state is true, the request is done. */
export function settleStartRequestInCall(shellInCall: boolean): void {
  if (shellInCall && useVoiceCallControls.getState().startRequested) {
    useVoiceCallControls.getState().clearStartRequest();
  }
}

export function callStatusLabel(phase: ConversationPhase, isPaused: boolean, isMuted: boolean): string {
  if (isMuted) return "Muted";
  switch (phase) {
    case "captured":
      return "Heard you…";
    case "waiting_llm":
    case "streaming_text":
      return "Thinking…";
    case "speaking_tts":
      return "Speaking";
    default:
      return isPaused ? "Listening · auto-reply paused" : "Listening…";
  }
}

export function formatCallTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Seconds a call may sit in one waiting phase before the bar flags it as stalled. */
export const CALL_STALL_SECONDS = 20;

const WAITING_PHASES: ReadonlySet<ConversationPhase> = new Set(["captured", "waiting_llm", "streaming_text"]);

/** A notice when the call has waited on the bot too long in one phase, else null. */
export function callStallNotice(phase: ConversationPhase, secondsInPhase: number, botLabel: string): string | null {
  if (!WAITING_PHASES.has(phase) || secondsInPhase < CALL_STALL_SECONDS) return null;
  return `${botLabel} hasn't answered for ${secondsInPhase}s. Hang up or keep waiting.`;
}
