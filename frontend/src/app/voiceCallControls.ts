import { create } from "zustand";
import { callStartNote } from "./callAudioDiagnostics";
import type { CallAttachmentReport } from "./callAttachments";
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
  /** `attachments: false` leaves the message box's attachments where they are. */
  sendText: (text: string, options?: { attachments?: boolean }) => boolean;
  /** TASK-3867: tell the call about an attachment in its bot's message box. */
  sendAttachment?: (report: CallAttachmentReport) => boolean;
  /** This call's own id, once it can take attachments. */
  callSession?: string | null;
  /** TASK-2785: drop the utterance waiting in review; nothing is sent. */
  cancelPending: () => boolean;
  /** TASK-3883: drop everything heard so far, mid-speech; the call keeps listening. */
  startOver: () => boolean;
  /** TASK-2785: cut the bot off mid-reply and flush its queued audio. */
  stopTalking: () => boolean;
  /** TASK-2785: caller's mic level, 0–1, read on each animation frame. */
  micLevel: () => number;
  /** TASK-2785: voices the call bot can speak with, and the one in use. */
  voices: { id: string; name: string; /** TASK-2788: the voice honours a speech speed. */ speed?: boolean; /** The Moshi recording it speaks with; its speed is saved on the voice (TASK-3838). */ moshiPath?: string }[];
  voiceId: string | null;
  setVoice: (voiceId: string | null) => void;
}

/** TASK-2785: the finished utterance shown for review before it is sent. */
export interface PendingSubmit {
  text: string;
  seconds: number;
  /** Epoch ms when the server will send it. */
  deadline: number;
}

export const REVIEW_SECONDS_KEY = "bawthub.voice.reviewSeconds";
export const REVIEW_SECONDS_CHOICES = [0, 1, 2, 3, 5, 8] as const;
export const DEFAULT_REVIEW_SECONDS = 3;

/** TASK-2863: seconds of caller silence before the bot checks in; 0 = off. */
export const QUIET_CHECK_KEY = "bawthub.voice.quietCheckSeconds";
export const QUIET_CHECK_CHOICES = [0, 30, 60, 120] as const;
export const DEFAULT_QUIET_CHECK_SECONDS = 0;
function loadQuietCheckSeconds(): number {
  try {
    const raw = globalThis.localStorage?.getItem(QUIET_CHECK_KEY);
    const n = raw == null ? NaN : Number(raw);
    return Number.isFinite(n) && n >= 0 && n <= 600 ? n : DEFAULT_QUIET_CHECK_SECONDS;
  } catch {
    return DEFAULT_QUIET_CHECK_SECONDS;
  }
}

function loadReviewSeconds(): number {
  try {
    const raw = globalThis.localStorage?.getItem(REVIEW_SECONDS_KEY);
    const n = raw == null ? NaN : Number(raw);
    return Number.isFinite(n) && n >= 0 && n <= 15 ? n : DEFAULT_REVIEW_SECONDS;
  } catch {
    return DEFAULT_REVIEW_SECONDS;
  }
}

/** TASK-2957: keep only the caller's own voice in a call's transcript. */
export const VOICE_FILTER_KEY = "bawthub.voice.onlyMyVoice";
function loadVoiceFilter(): boolean {
  try {
    return globalThis.localStorage?.getItem(VOICE_FILTER_KEY) !== "off";
  } catch {
    return true;
  }
}

export const SPEECH_RATE_KEY = "bawthub.voice.speechRate";
/** TASK-2788: reply speed multipliers; 1 is the voice's normal pace. */
export const SPEECH_RATE_CHOICES = [0.8, 0.9, 1, 1.15, 1.3] as const;
/** TTS providers whose voices honour the speech rate (others ignore it). */
export const SPEED_PROVIDERS: ReadonlySet<string> = new Set(["azure"]);

export const CALL_VOLUME_KEY = "bawthub.voice.callVolume";

/** TASK-2863: the retired call-only volume (0..1); read once to migrate into
 *  the shared chat Volume, then removed. */
export function loadCallVolume(): number {
  try {
    const raw = globalThis.localStorage?.getItem(CALL_VOLUME_KEY);
    const n = raw == null ? NaN : Number(raw);
    return Number.isFinite(n) && n >= 0 && n <= 1 ? n : 1;
  } catch {
    return 1;
  }
}

function loadSpeechRate(): number {
  try {
    const raw = globalThis.localStorage?.getItem(SPEECH_RATE_KEY);
    const n = raw == null ? NaN : Number(raw);
    return Number.isFinite(n) && n >= 0.5 && n <= 2 ? n : 1;
  } catch {
    return 1;
  }
}

/** Where a call that moved here from another window left off (TASK-3794). */
export interface CallResume {
  seconds: number;
  muted: boolean;
  paused: boolean;
}

/** `source` of a start the shared call asked for; it runs in this window. */
export const START_FROM_CALL_WINDOW = "call-window";

/** Takes a start for the avatar window; false starts the call here. */
type CallStarter = (botId: string | null) => boolean;
let callStarter: CallStarter | null = null;
export function setCallStarter(starter: CallStarter | null): void {
  callStarter = starter;
}

interface VoiceCallControlsState {
  /** The live call, whichever window runs it: `remoteControls`, else `localControls`. */
  controls: VoiceCallControls | null;
  /** The call this window runs itself. */
  localControls: VoiceCallControls | null;
  /** The call another window on this computer runs (TASK-3794). */
  remoteControls: VoiceCallControls | null;
  setRemoteControls: (c: VoiceCallControls | null) => void;
  /** Set just before a moved call starts here; the engine takes it. */
  resume: CallResume | null;
  /** The volume was set in another window, so this one's own setting stays out. */
  volumeShared: boolean;
  /** Why this window's last call failed or dropped, for the window showing it. */
  callError: string | null;
  /** This window's call has its realtime socket open (TASK-3794). */
  callConnected: boolean;
  /** Id of this window's call once its server session is set up. */
  callSession: string | null;
  startRequested: boolean;
  /** Bot of the pane that asked for the call; the call binds to it, not the primary pane. */
  requestedBot: string | null;
  /** What the caller is saying right now (interim STT); "" between turns. */
  liveUserText: string;
  /** TASK-3527: the heard words alone, and the recognizer's revisable guess
   *  after them (CPU STT); liveUserText shows both. */
  heardUserText: string;
  liveUserPartial: string;
  setLiveUserPartial: (text: string) => void;
  setControls: (c: VoiceCallControls | null) => void;
  /** `source` names what asked (composer-button, composer-menu, assist-pending, assist-event). */
  requestStart: (botId?: string | null, source?: string) => void;
  clearStartRequest: () => void;
  appendLiveUserText: (delta: string) => void;
  clearLiveUserText: () => void;
  /** TASK-2863: the sentence the bot is speaking right now; "" between replies. */
  botSentence: string;
  /** The bot's whole reply so far, shown above the bar; "" between replies. */
  botReply: string;
  /** TASK-3870: the reply is still coming out of the speakers. The server's
   *  phase leaves "speaking" once it has sent the audio, before it is heard. */
  botHeard: boolean;
  setBotHeard: (botHeard: boolean) => void;
  appendBotSpeech: (delta: string) => void;
  clearBotSpeech: () => void;
  pendingSubmit: PendingSubmit | null;
  setPendingSubmit: (p: PendingSubmit | null) => void;
  /** TASK-3031: words the cleanup pass judged noise and did not send. */
  droppedUtterance: string | null;
  setDroppedUtterance: (text: string | null) => void;
  /** Seconds a finished utterance waits for review; 0 sends at once. Saved per browser. */
  reviewSeconds: number;
  setReviewSeconds: (s: number) => void;
  /** TASK-3383: this call is the phone app's hands-free mode (media audio, phone mic, half-duplex). */
  handsFree: boolean;
  setHandsFree: (on: boolean) => void;
  /** Drop voices that aren't the caller's. Saved per browser; on by default. */
  voiceFilter: boolean;
  setVoiceFilter: (on: boolean) => void;
  /**
   * TASK-2951: the call records from a Bluetooth headset or car. Its call audio
   * is narrowband, so the caller's own voice scores as "another voice"; the
   * filter is skipped while it's on (a headset mic hears little else).
   */
  headsetMic: boolean;
  setHeadsetMic: (on: boolean) => void;
  quietCheckSeconds: number;
  setQuietCheckSeconds: (s: number) => void;
  /** Reply speech speed (1 = normal) for voices that support it. Saved per browser. */
  speechRate: number;
  setSpeechRate: (r: number) => void;
  /** TASK-2863: call playback volume, 0..1. */
  volume: number;
  setVolume: (v: number) => void;
  /** Bots of the chat panes currently mounted (one entry per pane). */
  panes: string[];
  registerPane: (botId: string) => () => void;
  /** TASK-3044: px the call bar covers at the bottom of this bot's transcript;
   *  the message list pads its end by it so the last item stays visible. */
  callBarClearance: { bot: string; px: number } | null;
  setCallBarClearance: (v: { bot: string; px: number } | null) => void;
}

/** Join STT word deltas the way the retired voice page's transcript did. */
export function joinTranscript(text: string, delta: string): string {
  if (!text) return delta.trimStart();
  const space = !/\s$/.test(text) && !/^[\s.,!?;:)\]}]/.test(delta);
  return text + (space ? " " : "") + delta;
}

/** TASK-2863: the sentence the bot is speaking now. The call's TTS sends each
 *  word as it is spoken; a word after a finished sentence starts a new one. */
export function nextSpokenSentence(sentence: string, delta: string): string {
  if (/[.!?…]["'”’)\]]*\s*$/.test(sentence)) return delta.trimStart();
  return joinTranscript(sentence, delta);
}

export const useVoiceCallControls = create<VoiceCallControlsState>((set, get) => ({
  controls: null,
  localControls: null,
  remoteControls: null,
  setRemoteControls: (remoteControls) => set((s) => ({ remoteControls, controls: remoteControls ?? s.localControls })),
  resume: null,
  volumeShared: false,
  callError: null,
  callConnected: false,
  callSession: null,
  startRequested: false,
  requestedBot: null,
  liveUserText: "",
  heardUserText: "",
  liveUserPartial: "",
  setControls: (localControls) => set((s) => ({ localControls, controls: s.remoteControls ?? localControls })),
  // First request wins: a second pane can't retarget a start the host hasn't consumed yet.
  requestStart: (botId = null, source = "unknown") => {
    if (get().startRequested) return;
    callStartNote(source, { bot: botId });
    if (source !== START_FROM_CALL_WINDOW && callStarter?.(botId)) return;
    set({ startRequested: true, requestedBot: botId });
  },
  clearStartRequest: () => set({ startRequested: false }),
  // A heard word replaces the guess (the recognizer sends a new one after it).
  appendLiveUserText: (delta) => set((s) => {
    const heardUserText = joinTranscript(s.heardUserText, delta);
    return { heardUserText, liveUserPartial: "", liveUserText: heardUserText };
  }),
  setLiveUserPartial: (text) => set((s) => {
    const partial = text.trim();
    return { liveUserPartial: partial, liveUserText: partial ? joinTranscript(s.heardUserText, partial) : s.heardUserText };
  }),
  clearLiveUserText: () => set({ liveUserText: "", heardUserText: "", liveUserPartial: "" }),
  botSentence: "",
  botReply: "",
  botHeard: false,
  setBotHeard: (botHeard) => set({ botHeard }),
  appendBotSpeech: (delta) => set((s) => ({ botSentence: nextSpokenSentence(s.botSentence, delta), botReply: joinTranscript(s.botReply, delta) })),
  clearBotSpeech: () => set({ botSentence: "", botReply: "", botHeard: false }),
  pendingSubmit: null,
  setPendingSubmit: (pendingSubmit) => set({ pendingSubmit }),
  droppedUtterance: null,
  setDroppedUtterance: (droppedUtterance) => set({ droppedUtterance }),
  handsFree: false,
  setHandsFree: (handsFree) => set({ handsFree }),
  voiceFilter: loadVoiceFilter(),
  setVoiceFilter: (voiceFilter) => {
    try { globalThis.localStorage?.setItem(VOICE_FILTER_KEY, voiceFilter ? "on" : "off"); } catch { /* private mode */ }
    set({ voiceFilter });
  },
  headsetMic: false,
  setHeadsetMic: (headsetMic) => set({ headsetMic }),
  quietCheckSeconds: loadQuietCheckSeconds(),
  setQuietCheckSeconds: (quietCheckSeconds) => {
    try { globalThis.localStorage?.setItem(QUIET_CHECK_KEY, String(quietCheckSeconds)); } catch { /* private mode */ }
    set({ quietCheckSeconds });
  },
  reviewSeconds: loadReviewSeconds(),
  setReviewSeconds: (reviewSeconds) => {
    try { globalThis.localStorage?.setItem(REVIEW_SECONDS_KEY, String(reviewSeconds)); } catch { /* private mode */ }
    set({ reviewSeconds });
  },
  speechRate: loadSpeechRate(),
  setSpeechRate: (speechRate) => {
    try { globalThis.localStorage?.setItem(SPEECH_RATE_KEY, String(speechRate)); } catch { /* private mode */ }
    set({ speechRate });
  },
  volume: loadCallVolume(),
  setVolume: (v) => {
    // Mirrors the chat menu's shared Volume (a 0.25..1.5 multiplier); not stored here.
    const volume = Number.isFinite(v) ? Math.min(1.5, Math.max(0, v)) : 1;
    set({ volume });
  },
  callBarClearance: null,
  setCallBarClearance: (v) => set((s) => {
    const c = s.callBarClearance;
    return (c?.bot === v?.bot && c?.px === v?.px) ? s : { callBarClearance: v };
  }),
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
  if (!c.sendText(text, { attachments: false })) return false;
  pendingTypedText = { botId, text, restore };
  return true;
}

/**
 * Typed text the call took but has not yet admitted as a turn. The draft is
 * cleared on hand-off; only a definite pre-admission refusal (a voice notice
 * marked `refused`) puts it back in the composer. Queued, admitted or
 * uncertain turns settle it, so the text is never offered for a resend.
 */
let pendingTypedText: { botId: string; text: string; restore?: (text: string) => void; admitted?: () => void } | null = null;

/** Typed text another window sent through the call this one runs (TASK-3794). */
export function trackTypedText(pending: NonNullable<typeof pendingTypedText>): void {
  pendingTypedText = pending;
}

/** Engine: the call admitted a turn, so the typed text is now in the thread. */
export function settleTypedTextAdmitted(): void {
  const p = pendingTypedText;
  pendingTypedText = null;
  p?.admitted?.();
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
    case "review":
      return "Waiting to send…";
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
