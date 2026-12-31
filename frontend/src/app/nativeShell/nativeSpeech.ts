import { shellCall, shellHas } from "@/lib/nativeShell";
import { base64EncodeOpus } from "../audioUtil";
import { addAudioWorklet } from "../audioWorklet";
import { drawFacts, mouthLag } from "../avatar/mouthLag";
import { useCallRoute } from "./callRoute";

/**
 * TASK-4248: spoken replies played by the iPhone app instead of the web view.
 *
 * On iPhone, audible page audio and another app's music stop each other. The app
 * can play over music, with iOS turning the music down, so the page makes and
 * times the sound as always and sends it over as it plays (`speechFrame`).
 */

/** From leaving the page's graph to being heard: the app's own lead
 * (`SpeechOut.lead`, 0.4 s), one frame, and the way there. */
export const NATIVE_LEAD_SECONDS = 0.5;
const FRAME_SECONDS = 0.08;
const MARGIN_SECONDS = 0.02;

/** A reply as it is spoken, and a saved one played again. */
export type SpeechStream = "live" | "saved";

export const nativeSpeechAvailable = () => shellHas("speechOut");

/** Paused by the page or, on iPhone, by iOS for another app's sound; resume() ends both. */
export function contextStopped(context: BaseAudioContext): boolean {
  const state = context.state as string;
  return state === "suspended" || state === "interrupted";
}

/** The tap needs a multiple of the app's 24 kHz; a Bluetooth car can make the default 44.1. */
export const newSpeechContext = () => new AudioContext({ sampleRate: 48_000 });

export interface NativeSpeech {
  /** Connect what should be heard here. */
  input: AudioNode;
  /** What a mouth follows: `source`, as late as the app is heard. */
  mouth: (source: AudioNode) => AnalyserNode;
  /** Seconds of sound sent but not heard yet. */
  tail: () => number;
  /** Drop what hasn't been heard; the music comes back. */
  clear: () => void;
  /** Pause, or go on with, what hasn't been heard. */
  hold: (on: boolean) => void;
  close: () => void;
}

const TAKES_SOUND_EVERY_MS = 100;
const TAKES_SOUND_WITHIN_MS = 3_000;

/** Whether the app takes sound now, or soon: it drops what comes while iOS hands the audio to a call or back. */
export async function appTakesSound(stream: SpeechStream): Promise<boolean> {
  const pcm = base64EncodeOpus(new Uint8Array(FRAME_SECONDS * 24_000 * 2)); // silence
  for (let waited = 0; waited <= TAKES_SOUND_WITHIN_MS; waited += TAKES_SOUND_EVERY_MS) {
    const answer = await shellCall<{ left?: number }>("speechFrame", { pcm, stream }).catch(() => null);
    if (answer?.left) return true;
    await new Promise((resolve) => setTimeout(resolve, TAKES_SOUND_EVERY_MS));
  }
  return false;
}

/** What the app still has to play, counted here as it plays as fast as the page
 * sends, and corrected by the app when it started late. */
export class SentSpeech {
  private queued = 0;
  private sounding = 0;
  private at: number;
  private held = false;
  constructor(private readonly now: () => number) { this.at = now(); }

  private advance(): void {
    const now = this.now();
    if (!this.held) {
      this.queued = Math.max(0, this.queued - (now - this.at));
      this.sounding = Math.max(0, this.sounding - (now - this.at));
    }
    this.at = now;
  }
  sent(sound: boolean): void {
    this.advance();
    this.queued = (this.queued || NATIVE_LEAD_SECONDS - FRAME_SECONDS) + FRAME_SECONDS;
    if (sound) this.sounding = this.queued;
  }
  /** The app says when all but the last `unanswered` frames will have been heard. */
  reported(left: number, unanswered: number): void {
    this.advance();
    const late = left + MARGIN_SECONDS + unanswered * FRAME_SECONDS - this.queued;
    if (left <= 0 || late <= 0) return;
    if (this.sounding > 0) this.sounding += late;
    this.queued += late;
  }
  tail(): number { this.advance(); return this.sounding; }
  /** The app has something, if only silence. */
  any(): boolean { this.advance(); return this.queued > 0; }
  hold(on: boolean): void { this.advance(); this.held = on; }
  clear(): void { this.queued = this.sounding = 0; this.held = false; }
}

/** The app gathers this many frames before a reply starts, and says too much is left meanwhile. */
const GATHERING_FRAMES = 5;
const LEAD_FRAMES = 12;

/** How long after leaving the page's graph the sound is heard, from the app's answers.
 * The way there and back only adds to a measurement, so the smallest recent one is right. */
export class HeardAfter {
  private recent: number[] = [];
  private frames = 0;
  /** The app had nothing left: it gathers again. */
  restart(): void { this.frames = 0; this.recent = []; }
  /** The lead in seconds, or null while it isn't known yet. */
  measured(seconds: number): number | null {
    if (++this.frames <= GATHERING_FRAMES) return null;
    this.recent.push(seconds);
    if (this.recent.length > LEAD_FRAMES) this.recent.shift();
    return Math.min(...this.recent);
  }
}

/** The avatar shows a sound a little after it passes, so it gets it that much sooner. */
const mouthDelay = (lead: number) => Math.max(0, lead - mouthLag());
/** Every move of the delay skips or repeats that much sound for the mouth. */
const MOVED_SECONDS = 0.015;
const PHONE_LATENCY_SECONDS = 0.02;
const NOTED_CHANGE_SECONDS = 0.02;

/** From the app playing a sound to it being heard. Apps from before TASK-4808 don't
 * say; the phone's own speakers are quick, and a headset's delay isn't known. */
function outputLatency(told: number | undefined): number | null {
  if (told !== undefined) return told;
  const route = useCallRoute.getState().current?.type;
  return route === "speaker" || route === "earpiece" ? PHONE_LATENCY_SECONDS : null;
}

/** `over`: the page has nothing more to play for now. Without it, silence is taken
 * for a pause inside the reply, and the caller clears at the end.
 * `onLead`: told when the mouth's delay changes noticeably, for the call's log. */
export async function connectNativeSpeech(
  context: AudioContext, stream: SpeechStream, over = () => false, onLead?: (fields: Record<string, unknown>) => void,
): Promise<NativeSpeech> {
  await addAudioWorklet(context, "speech-tap-processor");
  const tap = new AudioWorkletNode(context, "speech-tap-processor", { outputChannelCount: [1] });
  // Nothing plays this stream; it only keeps the graph running.
  tap.connect(context.createMediaStreamDestination());

  const sent = new SentSpeech(() => performance.now() / 1000);
  let epoch = 0;
  let held = false;
  let unanswered = 0;
  const heardAfter = new HeardAfter();
  const mouths: DelayNode[] = [];
  let lead = NATIVE_LEAD_SECONDS;
  let noted = mouthDelay(lead);
  const answered = (at: number, left: number, told: number | undefined) => {
    const latency = outputLatency(told);
    if (latency === null) {
      heardAfter.restart();
      lead = NATIVE_LEAD_SECONDS;
    } else {
      lead = heardAfter.measured(context.currentTime - at + left + latency) ?? lead;
    }
    const wait = mouthDelay(lead);
    for (const delay of mouths) if (Math.abs(delay.delayTime.value - wait) > MOVED_SECONDS) delay.delayTime.value = wait;
    if (Math.abs(wait - noted) < NOTED_CHANGE_SECONDS) return;
    noted = wait;
    onLead?.({ heardAfterMs: Math.round(lead * 1000), mouthAfterMs: Math.round(wait * 1000), ...drawFacts(), outputLatencyMs: latency === null ? null : Math.round(latency * 1000), route: useCallRoute.getState().current?.type ?? null });
  };
  const call = (method: "speechHold" | "speechClear", options: Record<string, unknown> = {}) => {
    void shellCall(method, { ...options, stream }).catch(() => {});
  };
  const clear = () => {
    tap.port.postMessage({ epoch: ++epoch });
    if (sent.any() || held) call("speechClear");
    held = false;
    sent.clear();
  };
  tap.port.onmessage = (event: MessageEvent<{ pcm: Int16Array; sound: boolean; epoch: number; at: number }>) => {
    const { pcm, sound, epoch: from, at } = event.data;
    if (from !== epoch) return; // sent before a clear
    // The reply was heard to its end: silence would only keep the music down.
    if (!sound && over() && !sent.tail()) return clear();
    if (!sent.any()) heardAfter.restart();
    sent.sent(sound);
    unanswered++;
    void shellCall<{ left?: number; latency?: number }>("speechFrame", { pcm: base64EncodeOpus(new Uint8Array(pcm.buffer)), stream })
      .then((answer) => {
        unanswered--;
        if (from !== epoch) return;
        sent.reported(answer?.left ?? 0, unanswered);
        if (answer?.left && !held) answered(at, answer.left, answer.latency);
      }, () => { unanswered--; });
  };
  return {
    input: tap,
    mouth: (source) => {
      const delay = context.createDelay(2);
      delay.delayTime.value = mouthDelay(lead);
      mouths.push(delay);
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(delay).connect(analyser);
      return analyser;
    },
    tail: () => sent.tail(),
    clear,
    hold: (on) => {
      if (on === held) return;
      // Everything was heard: what is left is silence, which would delay the next reply.
      if (on && !sent.tail()) return clear();
      held = on;
      sent.hold(on);
      call("speechHold", { on });
    },
    close: () => {
      clear();
      tap.port.onmessage = null;
      tap.disconnect();
    },
  };
}
