/**
 * Saved audio of spoken replies (TASK-1115).
 *
 * Status per assistant message comes from three event-driven sources only:
 * the history payload (`response_audio` on assistant rows), `response_audio`
 * events on the existing app stream, and one bounded lookup on `app:resync`
 * for entries still saving. No timers.
 *
 * Playback uses one HTMLAudioElement per tab, so a single reply plays at a
 * time across panes; a BroadcastChannel pauses other tabs, and a voice call
 * or live spoken reply takes the output first.
 */
import { followSpeaker } from "../../audioDevices";
import { create } from "zustand";
import { reportSpeechPlaying } from "../../nativeShell/speechActivity";
import { BufferAudio, prefersBufferPlayback } from "./bufferAudio";
import { encodeCapturedWav, toPcm16, type LiveCapture } from "./capturedWav";
import { LIVE_REPLY, liveReplyKey, parseResponseAudio, playsKeptClip, responseAudioUrl, type PlaybackState, type ResponseAudioInfo } from "./responseAudioInfo";

export { parseResponseAudio, playsKeptClip, responseAudioUrl };
export type { ResponseAudioInfo };
export const LOOKUP_LIMIT = 100;

interface ResponseAudioState extends PlaybackState {
  byId: Record<string, ResponseAudioInfo>;
  set: (messageId: string, info: ResponseAudioInfo) => void;
}

const NOTHING_KEPT = { keptId: null, keptSec: 0, keptCut: false, spokenSinceKept: [] as string[] };

export const useResponseAudio = create<ResponseAudioState>((set) => ({
  byId: {},
  liveActive: false,
  livePaused: false,
  activeId: null,
  playing: false,
  positionSec: 0,
  durationSec: 0,
  notice: null,
  liveCapturedSec: 0,
  liveMessageId: null,
  liveBubble: false,
  ...NOTHING_KEPT,
  savedIds: {},
  set: (messageId, info) => set((s) => ({ byId: { ...s.byId, [messageId]: info } })),
}));

// TASK-3003: in the phone app, other apps' music pauses while saved audio plays.
useResponseAudio.subscribe((s, prev) => {
  if (s.playing !== prev.playing) reportSpeechPlaying("response-audio", s.playing);
});

/** Apply a `response_audio` app-stream event. Returns whether it was one. */
export function applyResponseAudioEvent(data: unknown): boolean {
  if (!data || typeof data !== "object") return false;
  const d = data as Record<string, unknown>;
  if (d._type !== "response_audio") return false;
  const id = typeof d.assistant_message_id === "string" ? d.assistant_message_id : null;
  const info = parseResponseAudio(d);
  const turn = typeof d.turn_id === "string" ? d.turn_id : null;
  if (id && turn) noteTurnMessage(turn, id);
  if (id && info) useResponseAudio.getState().set(id, info);
  if (id && info?.status === "recording") {
    const { keptId, spokenSinceKept, savedIds } = useResponseAudio.getState();
    if (keptId && keptId !== id && savedIds[keptId] !== id && !spokenSinceKept.includes(id)) patch({ spokenSinceKept: [...spokenSinceKept, id] });
  }
  return true;
}

/**
 * Fold a history descriptor in. History is authoritative over a stale
 * `recording` entry (a missed finalize event); it never regresses a terminal
 * stream state. A `recording` descriptor queues one bounded lookup.
 */
export function reconcileHistoryAudio(messageId: string, info: ResponseAudioInfo): void {
  const current = useResponseAudio.getState().byId[messageId];
  // A failed read can be provisional (expired upload lease, TASK-2464): saved
  // audio reported by history replaces any entry that isn't playable.
  if (!current || (current.status === "recording" && info.status !== "recording")
      || (info.available && !current.available)) {
    useResponseAudio.getState().set(messageId, info);
  }
  if (info.status === "recording" || current?.status === "recording") queueSavingLookup();
}

let lookupQueued = false;
function queueSavingLookup(): void {
  if (lookupQueued) return;
  lookupQueued = true;
  queueMicrotask(() => {
    lookupQueued = false;
    void refreshSavingEntries();
  });
}

/** One bounded lookup for entries still saving (on resync / history load / retry). */
export async function refreshSavingEntries(fetchImpl: typeof fetch = fetch): Promise<void> {
  const ids = Object.entries(useResponseAudio.getState().byId)
    .filter(([, v]) => v.status === "recording")
    .map(([k]) => k)
    .slice(0, LOOKUP_LIMIT);
  if (!ids.length) return;
  try {
    const res = await fetchImpl(`/api/media/response-audio?message_ids=${ids.map(encodeURIComponent).join(",")}`);
    if (!res.ok) return;
    const body = (await res.json()) as { items?: Record<string, unknown> };
    for (const [id, raw] of Object.entries(body.items ?? {})) {
      const info = parseResponseAudio(raw);
      if (info) useResponseAudio.getState().set(id, info);
    }
  } catch {
    /* next resync or event converges */
  }
}

// ── Playback ─────────────────────────────────────────────────────────

let element: HTMLAudioElement | null = null;
let channel: BroadcastChannel | null = null;
const tabId = Math.random().toString(36).slice(2);
export let callActive = false;

function patch(p: Partial<PlaybackState>) {
  useResponseAudio.setState(p);
}

function ensureElement(): HTMLAudioElement {
  if (element) return element;
  // Android: WebAudio, so a replay doesn't end another app's music (TASK-3003).
  const el = prefersBufferPlayback() ? (new BufferAudio() as unknown as HTMLAudioElement) : new Audio();
  el.preload = "metadata";
  if (!prefersBufferPlayback()) followSpeaker(el); // BufferAudio does this for its own context.
  const sync = () => {
    if (replay && !el.paused) replay.heardSec = Math.max(replay.heardSec, el.currentTime || 0);
    patch({
      positionSec: el.currentTime || 0,
      durationSec: Number.isFinite(el.duration) ? el.duration : 0,
    });
  };
  el.addEventListener("timeupdate", sync);
  el.addEventListener("loadedmetadata", sync);
  el.addEventListener("seeked", sync);
  const playing = (v: boolean) => { patch({ playing: v }); applyLiveHold(); };
  el.addEventListener("play", () => playing(true));
  el.addEventListener("pause", () => playing(false));
  el.addEventListener("ended", () => { if (!continueLiveReplay(el)) playing(false); });
  el.addEventListener("error", () => { patch({ notice: "Couldn't play saved audio." }); playing(false); });
  element = el;
  if (typeof BroadcastChannel !== "undefined") {
    channel = new BroadcastChannel("bawthub-response-audio");
    channel.onmessage = (e: MessageEvent) => {
      const msg = e.data as { type?: string; tab?: string } | null;
      if (msg?.type === "play" && msg.tab !== tabId) pauseResponseAudio();
    };
  }
  return el;
}

export function pauseResponseAudio(): void {
  element?.pause();
}

/** Pause replay and drop any wait at the live edge, so speech still arriving
 * can't restart it on its own (dictation starting, TASK-3097). */
export function stopResponseAudioForDictation(): void {
  awaitingMore = false;
  element?.pause();
}

/** Stop replay and unload its source. A paused element that still holds a
 * stream keeps Android's media route, so a call's mic opened next gets
 * the narrowband headset profile and no input (TASK-2937). */
export function releaseResponseAudio(): void {
  const el = element;
  if (!el) return;
  el.pause();
  if (el.getAttribute("src") !== null || el.src) {
    el.removeAttribute("src");
    el.load();
  }
  unloadReplay();
}

// ── One output owner ─────────────────────────────────────────────────
// Live speech (the streaming Opus sink) and saved replay never sound at once.
// A replay the user picked holds the live sink; new incoming speech queues
// behind it instead of stealing the output. Holding suspends the sink
// locally; synthesis and recording carry on.

export interface LiveSink {
  hold(): void;
  release(): void;
  /** Drop speech already queued on the live output. */
  flush?(): void;
  /** Seconds written to the live output but not heard yet. */
  buffered?(): number;
}
let liveSink: LiveSink | null = null;
let liveHeld = false;

/** Applies the hold; returns whether the live output should stay held. */
function applyLiveHold(): boolean {
  const s = useResponseAudio.getState();
  const want = s.livePaused || s.playing;
  if (!liveSink) return want;
  if (want) liveSink.hold();
  else if (liveHeld) liveSink.release();
  liveHeld = want;
  return want;
}

// Several streaming engines can be mounted at once (avatar page plus a pinned
// chat pane). Each registers its own sink; the newest live one owns the output,
// and unregistering one hands ownership back to the previous instead of
// leaving no sink at all. (TASK-3273)
let sinkStack: LiveSink[] = [];

/** Register a sink; returns its unregister. `null` clears every sink. */
export function registerLiveSink(sink: LiveSink | null): () => void {
  if (!sink) {
    sinkStack = [];
    liveSink = null;
    liveHeld = false;
    return () => {};
  }
  sinkStack = [...sinkStack.filter((s) => s !== sink), sink];
  liveSink = sink;
  liveHeld = false;
  return () => {
    sinkStack = sinkStack.filter((s) => s !== sink);
    if (liveSink !== sink) return;
    liveSink = sinkStack[sinkStack.length - 1] ?? null;
    liveHeld = false;
    applyLiveHold();
  };
}

export function hasLiveSink(): boolean {
  return liveSink !== null;
}

/** Live speech started/ended in this tab. Re-applies any hold after the
 * streaming hook wakes its output for a new turn. Returns true when the live
 * output must stay held (the caller must not wake it). */
export function setLiveSpeech(active: boolean, turnId: string | null = null): boolean {
  if (!active) {
    // A bubble's read is ended by that read, not by the turn engine going idle.
    if (capture?.bubble && !capture.complete) return applyLiveHold();
    useResponseAudio.setState({ liveActive: false, livePaused: false });
    endLiveCapture();
  } else {
    // A read-aloud, or a reply still playing out ahead of this one in the
    // queue, keeps its capture; noteLiveTurn switches when this turn plays.
    if (!capture || capture.complete || (!capture.bubble && !capture.samples)) openLiveCapture(turnId);
    useResponseAudio.setState({ liveActive: true });
  }
  return applyLiveHold();
}

/** The output queue is about to write a frame of [turnId]. */
export function noteLiveTurn(turnId: string): void {
  if (capture?.turnId === turnId && !capture.complete) return;
  openLiveCapture(turnId);
  useResponseAudio.setState({ liveActive: true });
}

/** Carry on the clip of a turn that already spoke, else start one. A turn that
 * went quiet is announced again before its next frame, so both paths need this. */
function openLiveCapture(turnId: string | null): void {
  const before = turnId ? [capture, ...earlier].find((c) => c?.turnId === turnId && c.samples) : null;
  if (before) reopenLiveCapture(before);
  else beginLiveCapture(turnId);
}

/**
 * Live speech was stopped before it played out (TASK-3786): keep only the part
 * that was heard. Call before the output is flushed, while its backlog is known.
 */
export function cutLiveCapture(): void {
  const c = capture;
  if (!c || c.complete) return;
  if (!c.detached) noteHeard(c);
  c.samples = Math.min(c.samples, Math.floor(c.heardSec * c.sampleRate));
  c.cut = true;
  awaitingMore = false;
  if (replay === c && element) {
    element.pause();
    if (blobSamples > c.samples) loadCaptured(element, element.currentTime || 0);
  }
  useResponseAudio.setState({ liveActive: false });
  endLiveCapture();
}

function noteHeard(c: LiveCapture): void {
  if (c.sampleRate) c.heardSec = Math.max(0, c.samples / c.sampleRate - (liveSink?.buffered?.() ?? 0));
}

export function setLivePaused(paused: boolean): void {
  useResponseAudio.setState({ livePaused: paused });
  applyLiveHold();
}

/**
 * TASK-3050: a bubble's Read aloud plays through the same live output as a
 * streamed turn, so it is captured the same way and its row gets the same
 * pause and seek bar. The read wins the output: any replay stops first.
 */
export function startBubbleSpeech(messageId: string): void {
  savedAs.delete(messageId);
  unloadReplay(); // else a paused replay of this reply keeps its row on the old clip
  beginLiveCapture(null);
  capture!.bubble = true;
  useResponseAudio.setState({ liveActive: true, livePaused: false, liveMessageId: messageId, liveBubble: true });
  applyLiveHold();
}

/** That read finished or was stopped. A no-op once something else took the output. */
export function endBubbleSpeech(messageId: string): void {
  if (!capture?.bubble || useResponseAudio.getState().liveMessageId !== (savedAs.get(messageId) ?? messageId)) return;
  useResponseAudio.setState({ liveActive: false, livePaused: false });
  endLiveCapture();
  applyLiveHold();
}

/** Calls own the output: pause replay when one starts, refuse play during it. */
export function setCallActive(active: boolean): void {
  callActive = active;
  if (active) {
    pauseResponseAudio();
    endLiveCapture();
  }
}

export async function playResponseAudio(messageId: string): Promise<void> {
  if (callActive) {
    patch({ notice: "Replay is paused during a call." });
    return;
  }
  const el = ensureElement();
  const state = useResponseAudio.getState();
  if (state.activeId !== messageId) {
    loadReply(el, messageId, 0);
  } else if (replay && awaitingMore) {
    return; // caught up with the live edge: resumes when more speech arrives
  } else if (replay && replay.samples > blobSamples) {
    loadCaptured(el, el.currentTime || 0); // pick up speech received while paused
  }
  patch({ notice: null });
  // Hold live speech before the replay makes a sound.
  useResponseAudio.setState({ playing: true });
  applyLiveHold();
  channel?.postMessage({ type: "play", tab: tabId });
  try {
    await el.play();
  } catch {
    patch({ playing: false, notice: "Couldn't play saved audio." });
    applyLiveHold();
  }
}

/** Point the element at a reply: the clip held in this tab when it is the one to
 * replay, else its saved file. Neither synthesizes anything. */
function loadReply(el: HTMLAudioElement, messageId: string, at: number): void {
  leaveLiveMode();
  patch({ activeId: messageId, positionSec: at, durationSec: 0 });
  const s = useResponseAudio.getState();
  if (kept && playsKeptClip(s, messageId, s.byId[messageId])) {
    replay = kept;
    loadCaptured(el, at);
    return;
  }
  el.src = responseAudioUrl(messageId);
  if (at) el.currentTime = at;
}

/** The speaker icon on a saved reply: play all of it, even when the bar holds only
 * the part heard. It is now the latest one spoken, so the bar stays on it. */
export function playWholeResponseAudio(messageId: string): Promise<void> {
  const s = useResponseAudio.getState();
  if (!callActive && (s.keptId !== messageId || s.keptCut)) {
    if (s.activeId === messageId) unloadReplay();
    kept = null;
    patch({ ...NOTHING_KEPT, keptId: messageId });
  }
  return playResponseAudio(messageId);
}

/** Stop the replay and forget its clip, so the next play loads afresh. */
function unloadReplay(): void {
  pauseResponseAudio();
  leaveLiveMode();
  patch({ activeId: null, playing: false, positionSec: 0, durationSec: 0 });
}

export function seekResponseAudio(messageId: string, seconds: number): void {
  const at = Math.max(0, seconds);
  if (element && useResponseAudio.getState().activeId === messageId) {
    element.currentTime = at;
    return;
  }
  if (callActive) {
    patch({ notice: "Replay is paused during a call." });
    return;
  }
  // Seeking a saved reply that isn't loaded yet cues it there without
  // playing (TASK-2464); before metadata, currentTime is the start position.
  const el = ensureElement();
  if (!el.paused) el.pause();
  loadReply(el, messageId, at);
  patch({ notice: null });
}

/** Test seam. */
export function resetResponseAudioForTests(): void {
  element?.pause();
  element = null;
  channel?.close();
  channel = null;
  callActive = false;
  capture = null;
  kept = null;
  earlier = [];
  leaveLiveMode();
  turnMessages.clear();
  savedAs.clear();
  sinkStack = [];
  liveSink = null;
  liveHeld = false;
  useResponseAudio.setState({ ...NOTHING_KEPT, savedIds: {}, liveCapturedSec: 0, liveMessageId: null, liveBubble: false, byId: {}, liveActive: false, livePaused: false, activeId: null, playing: false, positionSec: 0, durationSec: 0, notice: null });
}

// ── Seeking within live speech (TASK-2452) ───────────────────────────
// Decoded live speech is captured in this tab as it arrives. Seeking detaches
// the reply from the live output (its queued audio is dropped and later frames
// stay off it; synthesis and the server recording carry on) and plays the
// captured samples through the replay element instead, growing it as more
// speech arrives. The same one-output-owner rules then apply as for replay.

export const LIVE_CAPTURE_MAX_SEC = 600; // matches the server replay limit
const LIVE_REBUILD_MIN_SEC = 0.5;

/** The reply currently arriving live. */
let capture: LiveCapture | null = null;
/** The captured reply the replay element is playing; may outlive `capture`. */
let replay: LiveCapture | null = null;
/** The latest spoken reply, held for replay until newer speech plays. */
let kept: LiveCapture | null = null;
/** Replies another one took over from; any of them may speak again (TASK-3788). */
let earlier: LiveCapture[] = [];
const EARLIER_LIMIT = 2; // minutes of raw audio each
let awaitingMore = false; // that playback caught up with the live edge
let blobUrl: string | null = null;
let blobSamples = 0;
const turnMessages = new Map<string, string>();
const TURN_MAP_LIMIT = 50;
/** Live key -> saved id, for a Read aloud that outlives the reply being written. */
const savedAs = new Map<string, string>();

/** Any app-stream event of a running turn names the prompt it answers. */
export function noteTurnPrompt(e: { turn_id?: unknown; trigger_message_id?: unknown }): void {
  if (typeof e.turn_id !== "string" || typeof e.trigger_message_id !== "string" || turnMessages.has(e.turn_id)) return;
  const key = liveReplyKey(e.trigger_message_id);
  if (key) noteTurnMessage(e.turn_id, key);
}

/** The saved row replaced the live bubble: bar, clip and any replay carry on under its id. */
export function adoptSavedReply(key: string, messageId: string): void {
  for (const [turn, id] of turnMessages) if (id === key) turnMessages.set(turn, messageId);
  const s = useResponseAudio.getState();
  if (capture?.bubble && s.liveMessageId === key) savedAs.set(key, messageId);
  const own = (["liveMessageId", "keptId", "activeId"] as const).filter((f) => s[f] === key);
  const savedIds = Object.fromEntries(Object.entries(s.savedIds).filter(([k]) => k !== key));
  patch({ ...Object.fromEntries(own.map((f) => [f, messageId])), savedIds });
}

function noteTurnMessage(turnId: string, messageId: string): void {
  const key = turnMessages.get(turnId);
  if (key?.startsWith(LIVE_REPLY) && key !== messageId) {
    // Its bar is on the live bubble until the saved row shows (useLatestSpokenId).
    patch({ savedIds: { ...useResponseAudio.getState().savedIds, [key]: messageId } });
    return;
  }
  turnMessages.set(turnId, messageId);
  if (turnMessages.size > TURN_MAP_LIMIT) turnMessages.delete(turnMessages.keys().next().value as string);
  if (capture?.turnId === turnId) patch({ liveMessageId: messageId });
  if (kept?.turnId === turnId) patch({ keptId: messageId });
}

function beginLiveCapture(turnId: string | null): void {
  // A replay of an earlier reply keeps its own capture (and its full audio);
  // it simply stops waiting for more.
  if (replay && replay === capture) awaitingMore = false;
  shelveCapture();
  capture = { turnId, chunks: [], samples: 0, sampleRate: 0, complete: false, detached: false, heardSec: 0 };
  patch({ liveCapturedSec: 0, liveMessageId: (turnId && turnMessages.get(turnId)) || null, liveBubble: false });
}

function shelveCapture(): void {
  const c = capture;
  if (c?.turnId && c.samples) earlier = [...earlier.filter((e) => e !== c), c].slice(-EARLIER_LIMIT);
}

/** A reply that went quiet while its bot worked speaks again (TASK-3788): the
 * new speech is added to what it already said, even if another reply played between. */
function reopenLiveCapture(c: LiveCapture): void {
  if (c !== capture) shelveCapture();
  earlier = earlier.filter((e) => e !== c);
  capture = c;
  c.complete = false;
  c.cut = false;
  // Being replayed right now: the replay carries on into the new speech, so the
  // live output must not say it too. Otherwise the bar returns to the live edge.
  const { playing, activeId } = useResponseAudio.getState();
  if (!c.detached) c.heardSec = c.samples / c.sampleRate;
  c.detached = playing && replay === c;
  const messageId = turnMessages.get(c.turnId!) ?? null;
  if (!playing && activeId && activeId === messageId) {
    unloadReplay();
  }
  dropKept();
  patch({ liveCapturedSec: Math.floor((c.samples / c.sampleRate) * 10) / 10, liveMessageId: messageId, liveBubble: false });
}

function endLiveCapture(): void {
  if (!capture || capture.complete) return;
  capture.complete = true;
  if (capture.samples > 0) {
    kept = capture;
    patch({ ...NOTHING_KEPT, keptId: useResponseAudio.getState().liveMessageId, keptSec: capture.samples / capture.sampleRate, keptCut: !!capture.cut });
  }
  if (replay === capture && awaitingMore) {
    if (capture.samples > blobSamples && !callActive) resumeLiveReplay(blobSamples / capture.sampleRate);
    else awaitingMore = false;
  }
}

function dropKept(): void {
  if (!kept && !useResponseAudio.getState().keptId) return;
  kept = null;
  patch(NOTHING_KEPT);
}

function leaveLiveMode(): void {
  replay = null;
  awaitingMore = false;
  blobSamples = 0;
  if (blobUrl && typeof URL !== "undefined") URL.revokeObjectURL(blobUrl);
  blobUrl = null;
}

/** Frame tap for the live output. Returns false once the reply is detached. */
export function captureLiveFrame(frame: Float32Array, sampleRate: number): boolean {
  const c = capture;
  // A late frame of a reply moved onto replay still stays off the live output.
  if (!c || c.complete) return !c?.detached;
  if (!c.sampleRate) {
    c.sampleRate = sampleRate;
    dropKept(); // newer speech is really playing
  }
  if (c.sampleRate === sampleRate && c.samples < LIVE_CAPTURE_MAX_SEC * sampleRate) {
    const pcm = toPcm16(frame);
    c.chunks.push(pcm);
    c.samples += pcm.length;
    const sec = Math.floor((c.samples / sampleRate) * 10) / 10;
    if (sec !== useResponseAudio.getState().liveCapturedSec) patch({ liveCapturedSec: sec });
    if (replay === c && awaitingMore && !callActive && (c.samples - blobSamples) / sampleRate >= LIVE_REBUILD_MIN_SEC) {
      resumeLiveReplay(blobSamples / sampleRate);
    }
  }
  return !c.detached;
}

function loadCaptured(el: HTMLAudioElement, atSec: number): void {
  const c = replay!;
  if (blobUrl) URL.revokeObjectURL(blobUrl);
  blobSamples = c.samples;
  blobUrl = URL.createObjectURL(new Blob([encodeCapturedWav(c.chunks, c.samples, c.sampleRate)], { type: "audio/wav" }));
  el.src = blobUrl;
  const at = Math.max(0, Math.min(atSec, blobSamples / c.sampleRate));
  el.addEventListener("loadedmetadata", () => { el.currentTime = at; }, { once: true });
  patch({ positionSec: at, durationSec: blobSamples / c.sampleRate });
}

function resumeLiveReplay(atSec: number): void {
  if (!element || !replay || callActive) return;
  awaitingMore = false;
  loadCaptured(element, atSec);
  void startElement(element);
}

async function startElement(el: HTMLAudioElement): Promise<void> {
  if (callActive) {
    patch({ notice: "Replay is paused during a call." });
    return;
  }
  useResponseAudio.setState({ playing: true, notice: null });
  applyLiveHold();
  channel?.postMessage({ type: "play", tab: tabId });
  try {
    await el.play();
  } catch {
    patch({ playing: false, notice: "Couldn't play saved audio." });
    applyLiveHold();
  }
}

/** On `ended`: keep a live replay going while speech is still arriving. */
function continueLiveReplay(el: HTMLAudioElement): boolean {
  const c = replay;
  if (!c || callActive) return false;
  if (c.samples > blobSamples) {
    loadCaptured(el, blobSamples / c.sampleRate);
    void el.play().catch(() => {});
    return true;
  }
  if (!c.complete) awaitingMore = true; // resumes from captureLiveFrame
  return false;
}

/** Whether `messageId` is the reply arriving live, so its row may seek it. */
export function isLiveReply(messageId: string): boolean {
  return !!capture && useResponseAudio.getState().liveMessageId === messageId;
}

/**
 * Seek within the reply that is still being spoken. Plays the captured audio
 * from `seconds` (clamped to what has arrived) and keeps the live output off
 * for the rest of that reply. Only the live reply's own row may do this.
 */
export function seekLiveSpeech(messageId: string, seconds: number): void {
  if (callActive) {
    patch({ notice: "Replay is paused during a call." });
    return;
  }
  const c = capture;
  if (!c || !isLiveReply(messageId) || !c.samples || !c.sampleRate) return;
  const el = ensureElement();
  if (!c.detached) {
    noteHeard(c);
    c.detached = true;
    liveSink?.flush?.();
    useResponseAudio.setState({ livePaused: false });
  }
  if (replay !== c || useResponseAudio.getState().activeId !== messageId) {
    leaveLiveMode();
    replay = c;
    patch({ activeId: messageId });
  }
  awaitingMore = false; // a user seek replaces any wait at the live edge
  if (c.samples > blobSamples) {
    loadCaptured(el, seconds);
  } else {
    el.currentTime = Math.max(0, Math.min(seconds, blobSamples / c.sampleRate));
    patch({ positionSec: el.currentTime });
  }
  void startElement(el);
}
