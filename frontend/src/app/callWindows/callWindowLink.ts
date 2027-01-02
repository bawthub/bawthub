/**
 * TASK-3794: one call shared by the browser and the desktop avatar window.
 *
 * The voice server (bawthub/call_windows.py) picks the one window on this
 * computer that runs the call: the avatar whenever it is open, else the
 * browser. This is a window's half of that: it starts, gives up or takes over
 * the call when told, reports the call it runs, and shows a call running in
 * the other window through the same `controls` every call button already uses.
 *
 * No overlap: `released` is sent only after this window's call is over (its
 * mic and sound are off), and an avatar window that loses the server hangs up.
 */
import {
  SPEAKER_NOT_SAVED,
  setCallStarter,
  settleTypedText,
  refuseSwitch,
  START_FROM_CALL_WINDOW,
  trackTypedText,
  useVoiceCallControls,
  type PendingSubmit,
  type TypedTextOutcome,
  type VoiceCallControls,
} from "../voiceCallControls";
import type { Speaker } from "@/lib/wire/voice";
import { emitCallAttachmentEvent, onCallAttachmentEvent, type CallAttachmentEvent, type CallAttachmentReport } from "../callAttachments";
import { callComposerFinal, startCallComposer } from "../callComposer";
import { recoverUnsentCallWords } from "../callUnsentWords";

export type Frame = Record<string, unknown>;
type Store = ReturnType<typeof useVoiceCallControls.getState>;

/** An avatar window that heard nothing for this long hangs up. The server
 *  waits longer (SILENCE_S) before it gives the call to the browser. */
export const CLIENT_SILENCE_MS = 4_000;

/** A browser cut off from the server before its call connected gives the call
 *  up after this long. With the silence above, that is before the server stops
 *  holding it (START_S) and lets another window start one. */
export const CUT_OFF_MS = 8_000;

/** The call as its window reports it; the other windows rebuild their controls from it. */
interface SharedCall {
  botLabel: string;
  callDuration: number;
  isMuted: boolean;
  isPaused: boolean;
  reconnecting?: boolean;
  conversationPhase: VoiceCallControls["conversationPhase"];
  voices: VoiceCallControls["voices"];
  voiceId: string | null;
  speed?: number | null;
  callSession?: string | null;
  callThread?: string | null;
  speaker?: Speaker | null;
  liveUserText: string;
  sentMessageId: string | null;
  heardUserText: string;
  liveUserPartial: string;
  botReply: string;
  voiceLine: Store["voiceLine"];
  saidLines: Store["saidLines"];
  heardItems: Store["heardItems"];
  botHeard: boolean;
  botSpeaking: boolean;
  pendingSubmit: PendingSubmit | null;
  droppedUtterance: string | null;
  switchRefused?: Store["switchRefused"];
}

const NO_WORDS = {
  switchRefused: null,
  liveUserText: "", sentMessageId: null, heardUserText: "", liveUserPartial: "", botReply: "", botHeard: false, botSpeaking: false,
  voiceLine: null, saidLines: [], heardItems: [],
  pendingSubmit: null, droppedUtterance: null,
};

const SETTINGS = ["reviewSeconds", "sendOnKeyword", "sendKeyword", "quietCheckSeconds", "voiceFilter", "volume", "callThread"] as const;

function sharedCall(s: Store): SharedCall | null {
  const c = s.localControls;
  if (!c) return null;
  return {
    botLabel: c.botLabel, callDuration: c.callDuration, isMuted: c.isMuted, isPaused: c.isPaused,
    reconnecting: !!c.reconnecting,
    conversationPhase: c.conversationPhase, voices: c.voices, voiceId: c.voiceId, speed: c.speed,
    callSession: c.callSession ?? null,
    callThread: s.callThread,
    speaker: s.speaker,
    liveUserText: s.liveUserText, sentMessageId: s.sentMessageId, heardUserText: s.heardUserText, liveUserPartial: s.liveUserPartial,
    voiceLine: s.voiceLine, saidLines: s.saidLines, heardItems: s.heardItems, botReply: s.botReply, botHeard: s.botHeard, botSpeaking: s.botSpeaking, pendingSubmit: s.pendingSubmit, droppedUtterance: s.droppedUtterance,
    switchRefused: s.switchRefused,
  };
}

const settingsOf = (s: Store): Frame => Object.fromEntries(SETTINGS.map((key) => [key, s[key]]));

function applySettings(settings: Frame, avatar: boolean): void {
  const s = useVoiceCallControls.getState();
  if (typeof settings.reviewSeconds === "number") s.setReviewSeconds(settings.reviewSeconds);
  if (typeof settings.sendOnKeyword === "boolean") s.setSendOnKeyword(settings.sendOnKeyword);
  if (typeof settings.sendKeyword === "string") s.setSendKeyword(settings.sendKeyword);
  if (typeof settings.quietCheckSeconds === "number") s.setQuietCheckSeconds(settings.quietCheckSeconds);
  if (typeof settings.voiceFilter === "boolean") s.setVoiceFilter(settings.voiceFilter);
  if ("callThread" in settings) useVoiceCallControls.setState({ callThread: (settings.callThread as string | null) || null });
  if (typeof settings.volume === "number") {
    if (avatar) useVoiceCallControls.setState({ volumeShared: true });
    s.setVolume(settings.volume);
  }
}

/** Only what changed since `last`; null when nothing did. */
function changes(next: Frame, last: Frame): Frame | null {
  const patch = Object.fromEntries(Object.entries(next).filter(([key, value]) => last[key] !== value));
  return Object.keys(patch).length ? patch : null;
}

/** Nobody is mid-sentence, so moving the call now loses no words. */
function quiet(s: Store): boolean {
  return s.localControls?.conversationPhase === "listening" && !s.liveUserText && !s.pendingSubmit;
}

type Role =
  | "idle"
  /** Told to run the call; it hasn't connected yet. */
  | "starting"
  | "running"
  /** Runs it, and gives it up at the next quiet moment. */
  | "moving"
  /** Hung up here to give it up; reports once the mic is off. */
  | "closing"
  /** Told to drop it. */
  | "stopping"
  /** Another window runs it; this one shows it. */
  | "watching";

export interface CallWindowLinkOptions {
  /** This is the desktop avatar window. */
  avatar: boolean;
  send: (frame: Frame) => void;
  /** Show this bot in the avatar window. */
  chooseBot: (bot: string) => void;
  /** The call on screen went on with another bot (TASK-4241). */
  callMoved: (bot: string, from: string | null) => void;
  notice: (message: string) => void;
  /** Stop whatever this window is reading aloud. */
  silence: () => void;
}

export interface CallWindowLink {
  connected: () => void;
  disconnected: () => void;
  receive: (msg: Frame) => void;
  /** This window runs the call, so its mic level is worth reporting. */
  running: () => boolean;
  dispose: () => void;
}

export function createCallWindowLink({ avatar, send, chooseBot, callMoved, notice, silence }: CallWindowLinkOptions): CallWindowLink {
  const store = useVoiceCallControls;
  let role: Role = "idle";
  let online = false;
  /** This window had a call when it was cut off. */
  let hadCall = false;
  let cutOff: ReturnType<typeof setTimeout> | undefined;
  /** This window asked for a call and the server hasn't said who runs it. */
  let asked = false;
  /** What the server last heard from this window. */
  let sentState: Frame = {};
  let sentSettings: Frame = {};
  /** The other window's call, while watching. */
  let shown: { bot: string; running: boolean; state: Partial<SharedCall> } | null = null;
  /** Mute and pause pressed while the call was between windows. */
  let waiting: Frame[] = [];
  /** A call to show once this window's own has stopped. */
  let showAfterStop: Frame | null = null;
  let movingBot = "";
  let level = 0;
  let stopComposer: (() => void) | null = null;

  const command = (name: string, value?: unknown) => send({ type: "command", name, value });

  // -- showing the other window's call ------------------------------------

  const remoteControls = (): VoiceCallControls | null => {
    if (!shown) return null;
    const { bot, running, state } = shown;
    const phase = state.conversationPhase ?? "listening";
    const press = (name: string, patch: Partial<SharedCall>, value: boolean) => {
      if (!shown) return;
      if (shown.running) command(name, value);
      else waiting = [...waiting.filter((w) => w.name !== name), { type: "command", name, value }];
      show({ ...shown, state: { ...shown.state, ...patch } });
    };
    return {
      // A call being moved stays on screen as the same call.
      inCall: running || state.callDuration !== undefined,
      isStarting: !running && state.callDuration === undefined,
      botLabel: state.botLabel ?? "",
      callDuration: state.callDuration ?? 0,
      isMuted: state.isMuted ?? false,
      isPaused: state.isPaused ?? false,
      // Only the window running the call can be dialling again.
      reconnecting: running && !!state.reconnecting,
      conversationPhase: phase,
      callBot: bot,
      voices: state.voices ?? [],
      voiceId: state.voiceId ?? null,
      hangUp: () => command("hang_up"),
      setMuted: (v) => press("mute", { isMuted: v }, v),
      setPaused: (v) => press("pause", { isPaused: v }, v),
      sendNow: () => {
        if (!running || (phase !== "listening" && phase !== "review")) return false;
        command("send_now");
        return true;
      },
      sendText: (text, { attachments = true, promptId } = {}) => {
        if (!running || !text.trim()) return false;
        send({ type: "command", name: "send_text", value: text, attachments, promptId });
        return true;
      },
      callSession: running ? state.callSession ?? null : null,
      sendAttachment: (report) => {
        if (!running) return false;
        command("attachment", report);
        return true;
      },
      cancelPending: () => {
        if (!running || phase !== "review") return false;
        command("cancel_pending");
        store.setState(NO_WORDS);
        return true;
      },
      startOver: () => {
        if (!running || (phase !== "listening" && phase !== "captured")) return false;
        command("start_over");
        store.setState(NO_WORDS);
        return true;
      },
      stopTalking: () => {
        if (!running || (phase !== "speaking_tts" && phase !== "streaming_text" && !store.getState().botHeard)) return false;
        command("stop_talking");
        return true;
      },
      micLevel: () => level,
      setVoice: (voiceId) => command("set_voice", voiceId),
      speed: state.speed ?? null,
      setSpeed: (speed) => command("set_speed", speed),
      switchBot: (to) => {
        if (running) command("switch_bot", to);
        else refuseSwitch(to, "connecting");
      },
      setSpeaker: async (speaker) => { command("set_speaker", speaker); return true; }, // the window running it says why not
    };
  };

  const show = (next: NonNullable<typeof shown>) => {
    shown = next;
    store.getState().setRemoteControls(remoteControls());
  };

  /** Copy the words of the call into this window's store. */
  const showWords = (state: Partial<SharedCall>) => {
    const words = Object.fromEntries(
      Object.keys(NO_WORDS).filter((key) => key in state).map((key) => [key, state[key as keyof SharedCall]]),
    ) as Partial<Pick<SharedCall, keyof typeof NO_WORDS>>;
    // First: it says whose message box the words below may join.
    if ("callThread" in state) {
      sentSettings = { ...sentSettings, callThread: state.callThread ?? null };
      store.setState({ callThread: state.callThread ?? null });
    }
    // After Edit the composer in this window owns the caller's words.
    if (shown && words.pendingSubmit && callComposerFinal(shown.bot, words.pendingSubmit.text)) {
      command("cancel_pending");
      words.pendingSubmit = null;
    }
    if ("speaker" in state) store.setState({ speaker: state.speaker ?? null });
    store.setState(words);
  };

  const watch = (bot: string, running: boolean, state: Partial<SharedCall>) => {
    if (role !== "watching") {
      silence();
      stopComposer = startCallComposer();
    }
    role = "watching";
    show({ bot, running, state });
    showWords(state);
    if (running) {
      for (const frame of waiting) send(frame);
      waiting = [];
    }
  };

  const stopWatching = () => {
    if (role !== "watching") return;
    role = "idle";
    shown = null;
    waiting = [];
    level = 0;
    store.getState().setRemoteControls(null);
    store.setState(NO_WORDS);
    stopComposer?.();
    stopComposer = null;
    recoverUnsentCallWords(); // when the window running it closed with words unsent
  };

  // -- running the call here ----------------------------------------------

  const reportRunning = (s: Store) => {
    role = "running";
    sentState = { ...sharedCall(s) };
    sentSettings = settingsOf(s);
    if (online) send({ type: "running", bot_id: s.localControls?.callBot, state: sentState, settings: sentSettings });
  };

  const run = (msg: Frame) => {
    const bot = String(msg.bot_id ?? "");
    const state = (msg.state ?? {}) as Partial<SharedCall>;
    stopWatching();
    applySettings((msg.settings ?? {}) as Frame, avatar);
    store.setState({
      callError: null,
      resume: state.callDuration === undefined
        ? null
        : { seconds: state.callDuration, muted: !!state.isMuted, paused: !!state.isPaused, speaker: state.speaker ?? null },
    });
    if (avatar) chooseBot(bot);
    role = "starting";
    if (typeof msg.notice === "string" && msg.notice) notice(msg.notice);
    store.getState().requestStart(bot, START_FROM_CALL_WINDOW);
  };

  const hangUp = () => {
    const s = store.getState();
    if (s.localControls?.inCall) s.localControls.hangUp();
    else s.clearStartRequest();
  };

  const stop = () => {
    if (role === "watching" || role === "idle") return;
    role = "stopping";
    hangUp();
    settleStop(store.getState());
  };

  /** Report a stopped call once nothing of it is left in this window. */
  const settleStop = (s: Store) => {
    if (s.startRequested || s.localControls?.inCall || s.localControls?.isStarting) return;
    role = "idle";
    store.setState({ resume: null });
    send({ type: "failed" });
    const next = showAfterStop;
    showAfterStop = null;
    if (next) receive(next);
  };

  const obey = (msg: Frame) => {
    const c = store.getState().localControls;
    if (!c?.inCall) return;
    switch (msg.name) {
      case "hang_up": c.hangUp(); break;
      case "mute": c.setMuted(!!msg.value); break;
      case "pause": c.setPaused(!!msg.value); break;
      case "send_now": c.sendNow(); break;
      case "cancel_pending": c.cancelPending(); break;
      case "start_over": c.startOver(); break;
      case "stop_talking": c.stopTalking(); break;
      case "set_voice": void Promise.resolve(c.setVoice(typeof msg.value === "string" ? msg.value : null)).catch(() => {}); break; // it reports its own failure
      case "set_speed": c.setSpeed(typeof msg.value === "number" ? msg.value : null); break;
      case "switch_bot": if (typeof msg.value === "string") c.switchBot(msg.value); break;
      case "set_speaker": void c.setSpeaker(msg.value as Speaker).then((saved) => { if (!saved) notice(SPEAKER_NOT_SAVED); }, (error: Error) => notice(error.message)); break;
      case "attachment": c.sendAttachment?.(msg.value as CallAttachmentReport); break;
      case "send_text": {
        const text = String(msg.value ?? "");
        const attachments = Array.isArray(msg.attachments) ? msg.attachments.map(String) : msg.attachments !== false;
        const promptId = typeof msg.promptId === "string" ? msg.promptId : undefined;
        const tell = (outcome: TypedTextOutcome) => () => { send({ type: "typed", promptId, outcome }); };
        const sent = !!c.callBot && c.sendText(text, { attachments, promptId });
        if (!promptId) break;
        if (sent) trackTypedText(promptId, { text, restore: tell("refused"), admitted: tell("admitted"), unsure: tell("unsure") });
        else tell("refused")();
        break;
      }
    }
  };

  const onStore = (s: Store, prev: Store) => {
    const inCall = !!s.localControls?.inCall;
    switch (role) {
      case "idle":
        if (!inCall || prev.localControls?.inCall) return;
        // The avatar window only runs a call it was given.
        if (avatar) { role = "stopping"; hangUp(); } else reportRunning(s);
        return;
      case "starting":
        if (inCall) reportRunning(s);
        else if (prev.startRequested && !s.startRequested) {
          role = "idle";
          send({ type: "failed" });
        }
        return;
      case "stopping":
        if (inCall && !prev.localControls?.inCall) hangUp();
        else settleStop(s);
        return;
      case "closing":
        if (inCall) return;
        role = "idle";
        send({ type: "released", state: sentState, settings: sentSettings });
        // Same call on screen, now shown rather than run.
        if (online) watch(movingBot, false, sentState as Partial<SharedCall>);
        return;
      case "watching": {
        const settings = changes(settingsOf(s), sentSettings);
        if (settings) {
          sentSettings = settingsOf(s);
          send({ type: "settings", settings });
        }
        return;
      }
      default: {
        if (!inCall) {
          role = "idle";
          send({ type: "ended", message: s.callError });
          return;
        }
        const state = changes({ ...sharedCall(s) }, sentState);
        if (state) {
          sentState = { ...sentState, ...state };
          send({ type: "state", state });
        }
        const settings = changes(settingsOf(s), sentSettings);
        if (settings) {
          sentSettings = settingsOf(s);
          send({ type: "settings", settings });
        }
        if (role === "moving") giveUpIfQuiet(s);
      }
    }
  };

  const giveUpIfQuiet = (s: Store) => {
    if (!quiet(s)) return;
    movingBot = s.localControls?.callBot ?? "";
    role = "closing";
    hangUp();
  };

  const receive = (msg: Frame) => {
    if (msg.type === "run" || msg.type === "call" || msg.type === "idle") asked = false;
    switch (msg.type) {
      case "keep":
        // The avatar closed again before the call was given up.
        if (role === "moving") role = "running";
        break;
      case "run":
        run(msg);
        break;
      case "release":
        if (role !== "running") break;
        role = "moving";
        giveUpIfQuiet(store.getState());
        break;
      case "stop":
        stop();
        break;
      case "call":
        if (role === "stopping") showAfterStop = msg;
        else if (role === "idle" || role === "watching") {
          // Another window's call: forget the conversation of the last one here.
          if (role === "idle") store.setState({ callThread: null });
          sentSettings = settingsOf(store.getState());
          const bot = String(msg.bot_id ?? "");
          const from = shown?.bot ?? null;
          watch(bot, !!msg.running, (msg.state ?? {}) as Partial<SharedCall>);
          if (msg.moved === true) callMoved(bot, from);
        }
        break;
      case "state":
        if (role !== "watching" || !shown) break;
        show({ ...shown, state: { ...shown.state, ...(msg.state as Partial<SharedCall>) } });
        showWords(msg.state as Partial<SharedCall>);
        break;
      case "level":
        level = Number(msg.level) || 0;
        break;
      case "follow":
        // The bot on the line stays up while this window runs its call.
        if (role === "idle" || role === "watching") chooseBot(String(msg.bot_id ?? ""));
        break;
      case "attachments":
        if (role === "watching") emitCallAttachmentEvent(msg.event as CallAttachmentEvent);
        break;
      case "typed":
        settleTypedText(String(msg.promptId), msg.outcome as TypedTextOutcome);
        break;
      case "idle":
        stopWatching();
        if (typeof msg.message === "string" && msg.message) notice(msg.message);
        break;
      case "settings": {
        const settings = (msg.settings ?? {}) as Frame;
        sentSettings = { ...sentSettings, ...settings };
        applySettings(settings, avatar);
        break;
      }
      case "command":
        obey(msg);
        break;
    }
  };

  const unsubscribe = store.subscribe(onStore);
  const offAttachments = onCallAttachmentEvent((event) => {
    if (role === "running" || role === "moving") send({ type: "attachments", event });
  });
  setCallStarter((bot) => {
    // Every start is the server's to give, so no other window starts one meanwhile.
    if (!online || !bot || role !== "idle") return false;
    const settings = settingsOf(store.getState());
    sentSettings = settings;
    watch(bot, false, {});
    asked = true;
    send({ type: "start", bot_id: bot, settings });
    return true;
  });

  return {
    connected: () => {
      online = true;
      clearTimeout(cutOff);
      const s = store.getState();
      if (role === "idle" && s.localControls?.inCall && !avatar) reportRunning(s);
      else if (role === "running") reportRunning(s);
      // The call ended while cut off: the server may still be holding it.
      else if (role === "idle" && hadCall) send({ type: "failed" });
      hadCall = false;
    },
    disconnected: () => {
      online = false;
      if (role === "watching") {
        stopWatching();
        if (asked) notice("The call couldn't start because the connection dropped. Try calling again.");
        asked = false;
        return;
      }
      if (role === "idle") return;
      hadCall = !avatar;
      clearTimeout(cutOff);
      // The browser may be taking the call over now.
      if (avatar) { stop(); return; }
      if (role === "moving") role = "running";
      cutOff = setTimeout(() => {
        if (online || store.getState().callConnected || (role !== "starting" && role !== "running")) return;
        stop();
        notice("The call couldn't start because the connection dropped. Try calling again.");
      }, CUT_OFF_MS);
    },
    receive,
    running: () => role === "running" || role === "moving",
    dispose: () => {
      unsubscribe();
      offAttachments();
      setCallStarter(null);
      clearTimeout(cutOff);
      if (role === "watching") stopWatching();
      else if (avatar) stop();
      online = false;
      role = "idle";
    },
  };
}
