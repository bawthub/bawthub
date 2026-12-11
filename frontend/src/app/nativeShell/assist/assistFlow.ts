import type { CallSnapshot } from "../earcons";

/**
 * TASK-2951: the assistant sheet's steps, from the phone's assistant button to
 * a spoken reply. Pure, so the order is testable; AssistSheet feeds it events
 * and acts on the result.
 *
 * listening → sending → thinking → speaking → done, or error from any step.
 */
export type AssistPhase = "listening" | "sending" | "thinking" | "speaking" | "done" | "error";

export interface AssistState {
  phase: AssistPhase;
  /** What Android heard so far, then the question sent. */
  question: string;
  /** When the question was heard (ms), to pick out its reply stream. */
  askedAt: number;
  error: string | null;
  /** Stopped by the user: stays open instead of closing on its own. */
  held: boolean;
  /**
   * The bot was mid-turn, so the server queued the question for its next
   * turn. The sheet keeps waiting and follows the bot's live state over the
   * app stream (assistLive) instead of timing out on a bare "thinking".
   */
  queued: boolean;
  /** The sent question's message ID, to find its turn on the app stream. */
  messageId: string | null;
}

export type AssistEvent =
  /** The Stop button: silence, and keep the sheet open. */
  | { type: "stop" }
  | { type: "speech"; state: string; text?: string | null; error?: string | null; at?: number }
  /** Accepted: started, or `queued` behind the bot's running turn. */
  | { type: "sent"; messageId?: string; queued?: boolean }
  | { type: "sendFailed"; message: string }
  | { type: "voiceStart" }
  | { type: "voiceEnd" }
  /** The reply finished and no voice will speak it (no voice, or TTS failed). */
  | { type: "replyEnd" }
  | { type: "timeout" }
  /** Listen again (the button, or the assistant key pressed again). */
  | { type: "restart" };

export const initialAssistState: AssistState = { phase: "listening", question: "", askedAt: 0, error: null, held: false, queued: false, messageId: null };

const SPEECH_ERRORS: Record<string, string> = {
  "no-match": "Didn't catch that.",
  "no-recognizer": "This phone has no speech recognizer. Use Keep talking instead.",
  permission: "BawtHub needs the microphone. Allow it in Android settings.",
  busy: "The speech recognizer is busy. Try again.",
};

export function speechErrorMessage(code: string | null | undefined): string {
  return (code && SPEECH_ERRORS[code]) || "Speech recognition failed. Try again.";
}

export function assistReducer(state: AssistState, event: AssistEvent): AssistState {
  if (event.type === "restart") return initialAssistState;
  if (event.type === "stop") return { ...state, phase: "done", held: true };
  if (state.phase === "done" || (state.phase === "error" && event.type !== "speech")) return state;
  switch (event.type) {
    case "speech": {
      // Only the listening step takes speech; a late result can't resend.
      if (state.phase !== "listening" && state.phase !== "error") return state;
      if (event.state === "listening") return { ...state, phase: "listening", question: event.text ?? state.question, error: null };
      if (event.state === "final") {
        const text = (event.text ?? "").trim();
        if (!text) return { ...state, phase: "error", error: speechErrorMessage("no-match") };
        return { phase: "sending", question: text, askedAt: event.at ?? Date.now(), error: null, held: false, queued: false, messageId: null };
      }
      if (event.state === "error") return { ...state, phase: "error", error: speechErrorMessage(event.error) };
      return state;
    }
    case "sent":
      if (state.phase === "sending") {
        return { ...state, phase: "thinking", queued: event.queued ?? false, messageId: event.messageId ?? null };
      }
      // A fast voice moved on to speaking first: still keep the turn's identity.
      return state.phase === "speaking" && !state.messageId ? { ...state, messageId: event.messageId ?? null } : state;
    case "sendFailed":
      return state.phase === "sending" ? { ...state, phase: "error", error: event.message } : state;
    case "voiceStart":
      // A fast bot's voice can start before the send is confirmed.
      return state.phase === "thinking" || state.phase === "sending" ? { ...state, phase: "speaking" } : state;
    case "voiceEnd":
      return state.phase === "speaking" ? { ...state, phase: "done" } : state;
    case "replyEnd":
      return state.phase === "thinking" || state.phase === "speaking" ? { ...state, phase: "done" } : state;
    case "timeout":
      return state.phase === "thinking"
        ? { ...state, phase: "error", error: "No reply yet. It will be in the chat when it comes." }
        : state;
  }
}

/**
 * The call-sound snapshot for a step, so the sheet sounds like a call turn:
 * "sent" when the question goes, soft ticks while the bot thinks, a closing
 * tone when it's done. Errors play "failed" directly.
 */
export function assistSnapshot(phase: AssistPhase): CallSnapshot {
  switch (phase) {
    case "listening":
      return { inCall: true, isStarting: false, phase: "listening" };
    case "sending":
    case "thinking":
      return { inCall: true, isStarting: false, phase: "waiting_llm" };
    case "speaking":
      return { inCall: true, isStarting: false, phase: "speaking_tts" };
    case "done":
    case "error":
      return { inCall: false, isStarting: false, phase: null };
  }
}

/** How long a reply may take before the sheet gives up waiting. */
export const ASSIST_REPLY_TIMEOUT_MS = 180_000;
/** A finished reply stays readable this long before the sheet closes. */
export function assistCloseDelayMs(replyText: string, spoken: boolean): number {
  if (spoken) return 1200;
  return Math.min(15_000, 3000 + replyText.length * 40);
}
