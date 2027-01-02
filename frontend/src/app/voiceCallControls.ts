import { create } from "zustand";
import { callStartNote } from "./callAudioDiagnostics";
import type { CallAttachmentReport } from "./callAttachments";
import type { ConversationPhase, Speaker } from "@/lib/wire/voice";
import { randomUuid } from "@/lib/randomUuid";
import { readDevicePreference, writeDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS, type DevicePrefKey } from "@/lib/prefKeys";
import { outsideAiAllowed } from "./nativeShell/outsideAi";
import { DEFAULT_SEND_KEYWORD, usableKeyword } from "./spokenKeyword";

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
  /** TASK-4199: the connection dropped and is being dialled again; the call goes on. */
  reconnecting?: boolean;
  botLabel: string;
  callDuration: number;
  isMuted: boolean;
  isPaused: boolean;
  conversationPhase: ConversationPhase;
  /** End the call now. The call's own buttons use `hangUpCall`, which answers the tap first. */
  hangUp: () => void;
  /** Stop the mic and the bot's voice at once; the call is about to be hung up. Absent when another window runs it. */
  silence?: () => void;
  setMuted: (v: boolean) => void;
  setPaused: (v: boolean) => void;
  sendNow: () => boolean;
  /** Bot the call is pinned to; typed sends to it go through the call. */
  callBot: string | null;
  /** `attachments`: true (the default) takes the message box's, false leaves them there, and a list is
   *  the uploaded ones this text goes with, and only those. `promptId` names it for `settleTypedText`. */
  sendText: (text: string, options?: { attachments?: boolean | string[]; promptId?: string }) => boolean;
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
  voices: { id: string; name: string; /** TASK-2788: the voice honours a speech speed. */ speed?: boolean; /** The Moshi recording it speaks with; the voice's own speed is saved with it (TASK-3838). */ moshiPath?: string; provider?: string; locale?: string }[];
  voiceId: string | null;
  setVoice: (voiceId: string | null) => void | Promise<void>;
  /** TASK-4523: the call bot's own speech speed; null follows its voice's. */
  speed: number | null;
  setSpeed: (speed: number | null) => void;
  /** TASK-4740: move the call to this bot. Nothing changes until it has moved; `switchRefused` says when it can't. */
  switchBot: (bot: string) => void;
  /** TASK-4742: who speaks on this call. Says whether the bot's next calls start that way too; rejects with why it can't. */
  setSpeaker: (speaker: Speaker) => Promise<boolean>;
}

/** TASK-4918: the choice holds, but the bot's next call won't start with it. */
export const SPEAKER_NOT_SAVED = "Changed for this call only: it couldn't be saved for later calls.";

/** TASK-4740: a bot picked by hand that the call couldn't move to. */
export interface SwitchRefused {
  bot: string;
  /** The voice server's reason, or `connecting` when it couldn't be asked yet. */
  reason: string;
}

export const SWITCH_REFUSED_MS = 6_000;
let refusedTimer: ReturnType<typeof setTimeout> | undefined;
/** Say it for a moment in the windows showing the call. */
export function refuseSwitch(bot: string, reason: string): void {
  clearTimeout(refusedTimer);
  useVoiceCallControls.setState({ switchRefused: { bot, reason } });
  refusedTimer = setTimeout(forgetRefusal, SWITCH_REFUSED_MS);
}
/** It no longer holds: another bot is being tried, or the call has moved or ended. */
export function forgetRefusal(): void {
  clearTimeout(refusedTimer);
  if (useVoiceCallControls.getState().switchRefused) useVoiceCallControls.setState({ switchRefused: null });
}

/** TASK-2785: the finished utterance shown for review before it is sent. */
export interface PendingSubmit {
  text: string;
  seconds: number;
  /** Epoch ms when the server will send it. */
  deadline: number;
  /** TASK-4094: no countdown; it waits until the caller says this, or Send now. */
  keyword?: string;
}

export const REVIEW_SECONDS_CHOICES = [0, 1, 2, 3, 5, 8] as const;
/** For anyone who never chose: long enough to show that a message can be cancelled or edited. */
export const DEFAULT_REVIEW_SECONDS = 1;
/** With review off, how long words spoken into a queued message or a draft wait for this window to take them. */
export const COMPOSER_REVIEW_SECONDS = 3;

/** TASK-2863: seconds of caller silence before the bot checks in; 0 = off. */
export const QUIET_CHECK_CHOICES = [0, 30, 60, 120] as const;
export const DEFAULT_QUIET_CHECK_SECONDS = 0;
/** A number saved in this browser, or `fallback` when it is missing or out of range. */
function savedNumber(key: DevicePrefKey, min: number, max: number, fallback: number): number {
  const raw = readDevicePreference(key);
  const n = raw == null ? NaN : Number(raw);
  return n >= min && n <= max ? n : fallback;
}


/** TASK-2957: keep only the caller's own voice in a call's transcript. */

/** TTS providers whose voices honour a speech speed (others ignore it). */
export const SPEED_PROVIDERS: ReadonlySet<string> = new Set(["azure", "moshi"]);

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

/** Where a call that moved here from another window left off (TASK-3794). */
export interface CallResume {
  seconds: number;
  muted: boolean;
  paused: boolean;
  /** Who spoke on it. Without it the bot's own setting holds. */
  speaker?: Speaker | null;
}

/** `source` of a start the shared call asked for; it runs in this window. */
export const START_FROM_CALL_WINDOW = "call-window";

/** Takes a start for the avatar window; false starts the call here. */
type CallStarter = (botId: string | null) => boolean;
let callStarter: CallStarter | null = null;
export function setCallStarter(starter: CallStarter | null): void {
  callStarter = starter;
}

/** The private conversation on screen for each bot. */
const privateOnScreen = new Map<string, string>();

/** A pane shows `bot`'s private conversation: a call started now speaks in it. Returns its leave. */
export function showPrivateThread(bot: string, threadId: string): () => void {
  privateOnScreen.set(bot, threadId);
  return () => { if (privateOnScreen.get(bot) === threadId) privateOnScreen.delete(bot); };
}

/** `bot`'s private conversation on screen, if any. */
export function privateThreadOnScreen(bot: string): string | null {
  return privateOnScreen.get(bot) ?? null;
}

/**
 * A private conversation ended: hang up the call in it, so what is said next
 * isn't saved to the ordinary chat. True when there was one. `callThread`
 * stays set, so the closing call can't fall back to the ordinary chat either.
 */
export function endCallInThread(threadId: string): boolean {
  const s = useVoiceCallControls.getState();
  if (s.callThread !== threadId || !(s.startRequested || s.controls?.callBot || s.controls?.isStarting)) return false;
  if (s.remoteControls || s.localControls?.inCall) s.controls?.hangUp();
  else s.clearStartRequest();
  return true;
}

/** TASK-4539: a call being hung up, or just over, still on screen where it was. */
export interface EndingCall {
  /** The call as it was. */
  controls: VoiceCallControls;
  /** False until it is really off. */
  over: boolean;
  /** When End was tapped; absent when it ended another way. */
  tappedAt?: number;
}

interface VoiceCallControlsState {
  /** Set by callHangUp.ts. */
  ending: EndingCall | null;
  /** Hanging up failed, so the call is still on with its mic and the bot's voice off. Set by callHangUp.ts. */
  hangUpFailed: boolean;
  /** The live call, whichever window runs it: `remoteControls`, else `localControls`. */
  controls: VoiceCallControls | null;
  /** The call this window runs itself. */
  localControls: VoiceCallControls | null;
  /** The call another window on this computer runs (TASK-3794). */
  remoteControls: VoiceCallControls | null;
  setRemoteControls: (c: VoiceCallControls | null) => void;
  /** Set just before a moved call starts here; the engine takes it. */
  resume: CallResume | null;
  /** TASK-4142: this call is hanging up to be called again another way. It shows
   *  as connecting from now until that start settles (`clearStartRequest`). */
  movingCall: VoiceCallControls | null;
  /** The volume was set in another window, so this one's own setting stays out. */
  volumeShared: boolean;
  /** Why this window's last call failed or dropped, for the window showing it. */
  callError: string | null;
  /** This window's call has its realtime socket open (TASK-3794). */
  callConnected: boolean;
  /** The bot's turn failed and the failure tone said so: no working tone until the next turn. */
  turnFailed: boolean;
  /** Id of this window's call once its server session is set up. */
  callSession: string | null;
  /** TASK-4742: who speaks on the call on screen; null until the voice server says. */
  speaker: Speaker | null;
  /** TASK-4241: the bot this window's call is about to go on with. */
  callSwitch: { id: string; bot: string } | null;
  /** Set by `refuseSwitch`, for a moment. */
  switchRefused: SwitchRefused | null;
  /** Call was pressed; the request follows once the press is on screen (startCall). */
  startPressed: boolean;
  startRequested: boolean;
  /** Bot of the pane that asked for the call; the call binds to it, not the primary pane. */
  requestedBot: string | null;
  /** The private conversation the call (or the last one) speaks in; null is the
   *  bot's ordinary chat. The windows of one computer share it. */
  callThread: string | null;
  /** What the caller is saying right now (interim STT); "" between turns. */
  liveUserText: string;
  /** TASK-5047: the chat message the words sent last become. Null when the server names none (a live voice saves its own lines). */
  sentMessageId: string | null;
  /** TASK-3527: the heard words alone, and the recognizer's revisable guess
   *  after them (CPU STT); liveUserText shows both. */
  heardUserText: string;
  liveUserPartial: string;
  setLiveUserPartial: (text: string) => void;
  setControls: (c: VoiceCallControls | null) => void;
  /** `source` names what asked (composer-button, composer-menu, assist-pending, assist-event). */
  /** `allowed`: the outside AI question was just answered. */
  requestStart: (botId?: string | null, source?: string, allowed?: boolean) => void;
  clearStartRequest: () => void;
  /** `item` names the line of the caller's these words belong to, on a call a live voice answers. */
  appendLiveUserText: (delta: string, item?: string) => void;
  /** The heard words by line, oldest first. Empty when they weren't heard as lines. */
  heardItems: { item: string; text: string }[];
  /** These lines are dealt with; words of any other line stay. */
  dropLiveUserItems: (items: string[]) => void;
  clearLiveUserText: () => void;
  /** A reply began: the words it answers are dealt with. A live voice's lines stay until they are saved. */
  replyBegan: () => void;
  /** The bot's whole reply so far, shown above the bar; "" between replies. */
  botReply: string;
  /** TASK-3870: the reply is still coming out of the speakers. The server's
   *  phase leaves "speaking" once it has sent the audio, before it is heard. */
  botHeard: boolean;
  setBotHeard: (botHeard: boolean) => void;
  /** TASK-4101: this window is playing the bot's voice right now. Unlike
   *  botHeard it goes false in a pause mid-reply, while the bot works. */
  botSpeaking: boolean;
  /** TASK-4692: what a live voice is saying itself, until the chat has its saved message. */
  voiceLine: VoiceLine | null;
  /** TASK-4865: the lines before it, oldest first, whose saved messages may still be on their way. */
  saidLines: VoiceLine[];
  /** The call is over: its lines up to this one stay until the saved messages can have come. */
  dropVoiceLines: (upTo: string) => void;
  /** Words heard now: of this line of the voice's own, or of the bot's reply. */
  botWordHeard: (delta: string, line?: HeardLine | null) => void;
  clearBotSpeech: () => void;
  pendingSubmit: PendingSubmit | null;
  setPendingSubmit: (p: PendingSubmit | null) => void;
  /** TASK-3031: words the cleanup pass judged noise and did not send. */
  droppedUtterance: string | null;
  setDroppedUtterance: (text: string | null) => void;
  /** Seconds a finished utterance waits for review; 0 sends at once. Saved per browser. */
  reviewSeconds: number;
  setReviewSeconds: (s: number) => void;
  /** TASK-4094: a pause never sends; saying `sendKeyword` at the end does. Saved per browser. */
  sendOnKeyword: boolean;
  setSendOnKeyword: (on: boolean) => void;
  /** Also finishes an edit to a queued message, whether or not calls wait for it. */
  sendKeyword: string;
  setSendKeyword: (keyword: string) => void;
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

export interface VoiceLine {
  /** Its saved message's id. */
  id: string;
  bot: string;
  /** The prompt whose reply it tells; empty for words of its own. */
  tells?: string;
  /** As much as has been heard. */
  text: string;
  /** Seconds, when it began. */
  at: number;
  /** The caller's lines (heardItems) it came after. */
  answers: string[];
  /** Words heard now belong to another reply. */
  over: boolean;
}

/** Which line a word belongs to, known before the word is heard. */
export type HeardLine = Pick<VoiceLine, "id" | "bot" | "tells" | "at" | "answers">;

/** Seconds a line can wait for its saved message. */
const LINE_SAVED_WITHIN_S = 60;

/** Add a piece with the spaces it came with (a word of its own starts with one),
 *  leaving no doubled space and none before punctuation. */
export function joinTranscript(text: string, piece: string): string {
  if (!text) return piece.trimStart();
  if (/^\s*(?:[.,!?;:)\]}]+(?:\s|$)|—\w)/.test(piece)) return text.trimEnd() + piece.trimStart();
  return text + (/\s$/.test(text) ? piece.trimStart() : piece);
}

export const useVoiceCallControls = create<VoiceCallControlsState>((set, get) => ({
  ending: null,
  hangUpFailed: false,
  controls: null,
  localControls: null,
  remoteControls: null,
  setRemoteControls: (remoteControls) => set((s) => ({ remoteControls, controls: remoteControls ?? s.localControls })),
  resume: null,
  movingCall: null,
  volumeShared: false,
  callError: null,
  callConnected: false,
  turnFailed: false,
  callSession: null,
  speaker: null,
  callSwitch: null,
  switchRefused: null,
  startPressed: false,
  startRequested: false,
  requestedBot: null,
  callThread: null,
  liveUserText: "",
  sentMessageId: null,
  heardUserText: "",
  heardItems: [],
  liveUserPartial: "",
  setControls: (c) => set((s) => {
    const localControls = s.movingCall && !c?.inCall ? { ...s.movingCall, inCall: false, isStarting: true } : c;
    return { localControls, controls: s.remoteControls ?? localControls };
  }),
  // First request wins: a second pane can't retarget a start the host hasn't consumed yet.
  requestStart: (botId = null, source = "unknown", allowed = false) => {
    if (get().startRequested) return;
    // TASK-4766: the iPhone app asks first. A call that is only moving already has its answer.
    if (!allowed && !get().movingCall && !outsideAiAllowed(() => get().requestStart(botId, source, true))) return;
    callStartNote(source, { bot: botId });
    if (source !== START_FROM_CALL_WINDOW) {
      // A call already on keeps its conversation; only a new one picks it here.
      if (!get().controls?.callBot) set({ callThread: botId ? privateThreadOnScreen(botId) : null });
      if (callStarter?.(botId)) return;
    }
    set({ startRequested: true, requestedBot: botId });
  },
  clearStartRequest: () => set((s) => {
    // A move whose start failed has no call left to show.
    const localControls = s.movingCall && !s.localControls?.inCall ? null : s.localControls;
    return { startRequested: false, resume: null, movingCall: null, localControls, controls: s.remoteControls ?? localControls };
  }),
  // A heard word replaces the guess (the recognizer sends a new one after it).
  appendLiveUserText: (delta, item = "") => set((s) => {
    const heardItems = s.heardItems.length || !s.heardUserText ? [...s.heardItems] : [{ item: "", text: s.heardUserText }];
    const last = heardItems.at(-1);
    const heardUserText = joinTranscript(s.heardUserText, last?.item === item ? delta : ` ${delta}`);
    if (last?.item === item) heardItems[heardItems.length - 1] = { item, text: joinTranscript(last.text, delta) };
    else heardItems.push({ item, text: delta });
    return { heardUserText, heardItems, liveUserPartial: "", liveUserText: heardUserText };
  }),
  dropLiveUserItems: (items) => set((s) => {
    const heardItems = s.heardItems.filter(({ item }) => !items.includes(item));
    if (heardItems.length === s.heardItems.length) return {};
    const heardUserText = heardItems.reduce((text, part) => joinTranscript(text, ` ${part.text}`), "");
    return { heardItems, heardUserText, liveUserText: s.liveUserPartial ? joinTranscript(heardUserText, ` ${s.liveUserPartial}`) : heardUserText };
  }),
  setLiveUserPartial: (text) => set((s) => {
    const partial = text.trim();
    return { liveUserPartial: partial, liveUserText: partial ? joinTranscript(s.heardUserText, ` ${partial}`) : s.heardUserText };
  }),
  replyBegan: () => {
    get().setLiveUserPartial("");
    // Only a live voice names its lines; the caller may still be in the middle of one.
    if (get().heardItems.some(({ item }) => item)) get().dropLiveUserItems([""]);
    else get().clearLiveUserText();
  },
  clearLiveUserText: () => set({ liveUserText: "", heardUserText: "", heardItems: [], liveUserPartial: "" }),
  botReply: "",
  botHeard: false,
  setBotHeard: (botHeard) => set({ botHeard }),
  botSpeaking: false,
  voiceLine: null,
  saidLines: [],
  dropVoiceLines: (upTo) => set((s) => {
    if (s.voiceLine?.id === upTo) return { voiceLine: null, saidLines: [] };
    return { saidLines: s.saidLines.slice(s.saidLines.findIndex(({ id }) => id === upTo) + 1) };
  }),
  botWordHeard: (delta, line) => set((s) => {
    const botReply = joinTranscript(s.botReply, delta);
    const last = s.voiceLine;
    if (!line) return { botReply, ...(last && !last.over && { voiceLine: { ...last, over: true } }) };
    if (last?.id === line.id) return { botReply, voiceLine: { ...last, text: joinTranscript(last.text, delta) } };
    const saidLines = last ? [...s.saidLines, { ...last, over: true }].filter(({ at }) => line.at - at < LINE_SAVED_WITHIN_S) : s.saidLines;
    return { botReply, saidLines, voiceLine: { ...line, text: joinTranscript("", delta), over: false } };
  }),
  clearBotSpeech: () => set((s) => ({
    botReply: "", botHeard: false,
    ...(s.voiceLine && { voiceLine: { ...s.voiceLine, over: true } }),
  })),
  pendingSubmit: null,
  setPendingSubmit: (pendingSubmit) => set({ pendingSubmit }),
  droppedUtterance: null,
  setDroppedUtterance: (droppedUtterance) => set({ droppedUtterance }),
  handsFree: false,
  setHandsFree: (handsFree) => set({ handsFree }),
  voiceFilter: readDevicePreference(DEVICE_PREF_KEYS.callOnlyMyVoice) !== "off",
  setVoiceFilter: (voiceFilter) => {
    writeDevicePreference(DEVICE_PREF_KEYS.callOnlyMyVoice, voiceFilter ? "on" : "off");
    set({ voiceFilter });
  },
  headsetMic: false,
  setHeadsetMic: (headsetMic) => set({ headsetMic }),
  quietCheckSeconds: savedNumber(DEVICE_PREF_KEYS.callQuietCheck, 0, 600, DEFAULT_QUIET_CHECK_SECONDS),
  setQuietCheckSeconds: (quietCheckSeconds) => {
    writeDevicePreference(DEVICE_PREF_KEYS.callQuietCheck, String(quietCheckSeconds));
    set({ quietCheckSeconds });
  },
  reviewSeconds: savedNumber(DEVICE_PREF_KEYS.callReviewSeconds, 0, 15, DEFAULT_REVIEW_SECONDS),
  setReviewSeconds: (reviewSeconds) => {
    writeDevicePreference(DEVICE_PREF_KEYS.callReviewSeconds, String(reviewSeconds));
    set({ reviewSeconds });
  },
  sendOnKeyword: readDevicePreference(DEVICE_PREF_KEYS.callSendOnKeyword) === "on",
  setSendOnKeyword: (sendOnKeyword) => {
    writeDevicePreference(DEVICE_PREF_KEYS.callSendOnKeyword, sendOnKeyword ? "on" : "off");
    set({ sendOnKeyword });
  },
  sendKeyword: usableKeyword(readDevicePreference(DEVICE_PREF_KEYS.callSendKeyword)) ?? DEFAULT_SEND_KEYWORD,
  setSendKeyword: (keyword) => {
    const sendKeyword = usableKeyword(keyword) ?? DEFAULT_SEND_KEYWORD;
    writeDevicePreference(DEVICE_PREF_KEYS.callSendKeyword, sendKeyword);
    set({ sendKeyword });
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

// Every window showing the call has its own copy of the refusal, so each watches the call itself.
useVoiceCallControls.subscribe(({ controls: now, switchRefused }, { controls: was }) => {
  if (!switchRefused || now === was) return;
  const ended = !!was?.inCall && !now?.inCall;
  const moved = !!was?.callBot && !!now?.callBot && was.callBot !== now.callBot;
  if (ended || moved) forgetRefusal();
});

/** The call to show: the live one, or the one that is ending. */
export function useShownCall(): VoiceCallControls | null {
  return useVoiceCallControls((s) => s.ending?.controls ?? s.controls);
}

/** The bot of the call on screen, live or just ending, or null when there is none. */
export function useLiveCallBot(): string | null {
  return useVoiceCallControls(({ controls, startRequested, requestedBot, ending }) => {
    if (ending) return ending.controls.callBot;
    const requested = startRequested ? requestedBot : null;
    const live = !!controls && (controls.inCall || controls.isStarting || !!requested);
    return live ? controls.callBot ?? requested : null;
  });
}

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

/** What the call did with typed text. `unsure`: it went out, and the call failed, ended or dropped before saying. */
export type TypedTextOutcome = "admitted" | "refused" | "unsure";

interface TypedText {
  text: string;
  restore?: (text: string) => void;
  admitted?: () => void;
  unsure?: () => void;
}

/** Typed text the call took but hasn't answered for yet, by its prompt id. */
const typedTexts = new Map<string, TypedText & { session: string | null }>();

/**
 * Route a typed chat message into the live call when it targets the call's
 * bot. True when the call took it; the caller then skips the normal send so
 * the reply arrives (and is spoken) once, through the call.
 *
 * Exactly one of the callbacks follows, once: `admitted`, `restore` when the
 * message definitely never got in, or `unsure`. Pass both of the last two, or
 * the text can be lost.
 */
export function routeTypedTextToCall(
  botId: string,
  text: string,
  { sessionId = null, assetIds = [], ...callbacks }: Omit<TypedText, "text"> & {
    sessionId?: string | null;
    /** Uploaded attachments that go with the text. It takes these and no others, even when there are none. */
    assetIds?: string[];
  } = {},
): boolean {
  const { controls: c, callThread } = useVoiceCallControls.getState();
  // The call speaks in the bot's live thread, or in one private conversation;
  // text typed in any other thread sends normally so its context is kept.
  if ((sessionId || null) !== callThread) return false;
  if (!c || !c.inCall || !c.callBot || c.callBot !== botId) return false;
  if (assetIds.length && !text.trim()) return false;
  const promptId = randomUuid();
  if (!c.sendText(text, { attachments: assetIds, promptId })) return false;
  trackTypedText(promptId, { text, ...callbacks });
  return true;
}

/** Wait for the call's answer about typed text, sent from here or from another window (TASK-3794). */
export function trackTypedText(promptId: string, typed: TypedText): void {
  typedTexts.set(promptId, { ...typed, session: useVoiceCallControls.getState().controls?.callSession ?? null });
}

/** The call answered for one typed text. False when nothing here can take a refused one back. */
export function settleTypedText(promptId: string, outcome: TypedTextOutcome): boolean {
  const typed = typedTexts.get(promptId);
  typedTexts.delete(promptId);
  if (outcome === "admitted") typed?.admitted?.();
  else if (outcome === "unsure") typed?.unsure?.();
  else typed?.restore?.(typed.text);
  return !!typed?.restore;
}

// A call that ended, or came back on a new connection, never answers for older text.
useVoiceCallControls.subscribe(({ controls }) => {
  for (const [id, { session }] of typedTexts) {
    if (!controls?.inCall || (session && controls.callSession !== session)) settleTypedText(id, "unsure");
  }
});

/** App shell: once its committed in-call state is true, the request is done. */
export function settleStartRequestInCall(shellInCall: boolean): void {
  if (shellInCall && useVoiceCallControls.getState().startRequested) {
    useVoiceCallControls.getState().clearStartRequest();
  }
}

/** Seconds a call may sit in one waiting phase before the bar flags it as stalled. */
export const CALL_STALL_SECONDS = 20;

const WAITING_PHASES: ReadonlySet<ConversationPhase> = new Set(["captured", "waiting_llm", "streaming_text"]);

/** A notice when the call has waited on the bot too long in one phase, else null. */
export function callStallNotice(phase: ConversationPhase, secondsInPhase: number, botLabel: string): string | null {
  if (!WAITING_PHASES.has(phase) || secondsInPhase < CALL_STALL_SECONDS) return null;
  return `${botLabel} hasn't answered for ${secondsInPhase}s. Hang up or keep waiting.`;
}
