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
import { notify } from "@/lib/notifications/notify";
import { reportSpeechPlaying } from "../../nativeShell/speechActivity";
import { BufferAudio, prefersBufferPlayback } from "./bufferAudio";
import { captured, encodeCapturedWav, speechOf, toPcm16, type LiveCapture, type ReplyAudio, type SpokenFrom } from "./capturedWav";
import { holdLiveSink, liveSink, registerLiveSink } from "./liveSink";
import { fetchSavedWords, type ReplySpeech } from "./replySpeech";
import type { SpokenWord } from "../spokenWords";
import { LIVE_REPLY, liveReply, liveReplyKey, parseResponseAudio, playsKeptClip, replyPhase, responseAudioUrl, type PlaybackState, type ResponseAudioInfo } from "./responseAudioInfo";

export { parseResponseAudio, playsKeptClip, responseAudioUrl };
export type { ResponseAudioInfo };
const LOOKUP_LIMIT = 100;

interface ResponseAudioState extends PlaybackState {
  byId: Record<string, ResponseAudioInfo>;
  set: (messageId: string, info: ResponseAudioInfo) => void;
}

export const useResponseAudio = create<ResponseAudioState>((set) => ({
  byId: {},
  liveActive: false,
  livePaused: false,
  activeId: null,
  activeBot: null,
  playing: false,
  waiting: false,
  durationSec: 0,
  savedWordsId: null,
  liveCapturedSec: 0,
  liveMessageId: null,
  liveBubble: false,
  keptId: null,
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
  return true;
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

/** During a call nothing is read aloud over it: says so and returns true. */
export function readRefusedForCall(): boolean {
  if (!callActive) return false;
  notify.info("Read aloud is paused during a call.", { dedupeKey: "read-during-call" });
  return true;
}

function ensureElement(): HTMLAudioElement {
  if (element) return element;
  // Android: WebAudio, so a replay doesn't end another app's music (TASK-3003).
  const el = prefersBufferPlayback() ? (new BufferAudio() as unknown as HTMLAudioElement) : new Audio();
  el.preload = "metadata";
  if (!prefersBufferPlayback()) followSpeaker(el); // BufferAudio does this for its own context.
  el.addEventListener("loadedmetadata", () => patch({ durationSec: Number.isFinite(el.duration) ? el.duration : 0 }));
  const playing = (v: boolean) => { patch({ playing: v }); applyLiveHold(); };
  el.addEventListener("play", () => playing(true));
  el.addEventListener("pause", () => playing(false));
  el.addEventListener("ended", () => {
    if (continueLiveReplay(el)) return;
    playing(false);
    if (!awaitingMore) unloadReplay(); // read to the end: the row is back to normal
  });
  el.addEventListener("error", () => { if (useResponseAudio.getState().activeId) playbackFailed(); });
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

function playbackFailed(): void {
  notify.warning("Couldn't play this reply's audio.", { dedupeKey: "reply-audio-failed" });
  rejoinLive();
  unloadReplay();
  applyLiveHold();
}

/** A reply still arriving was being replayed and no longer is: what comes next
 * is heard live again. */
function rejoinLive(): void {
  if (capture && replay === capture && !capture.complete) capture.detached = false;
}

/** Pause replay and drop any wait at the live edge, so speech still arriving
 * can't restart it on its own (TASK-3097). It keeps its place. */
export function pauseResponseAudio(): void {
  awaitMore(false);
  element?.pause();
}

/** Stop the replay for good: its reply goes back to normal. With `bot`, only
 * when the replay is that bot's (the composer's Stop, TASK-4196). */
export function stopReplay(bot?: string): void {
  const { activeId, activeBot } = useResponseAudio.getState();
  if (!activeId || (bot !== undefined && activeBot !== bot)) return;
  if (capture && replay === capture && !capture.complete) cutLiveCapture();
  else unloadReplay();
  applyLiveHold();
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

/** Applies the hold; returns whether the live output should stay held. */
function applyLiveHold(): boolean {
  const s = useResponseAudio.getState();
  return holdLiveSink(s.livePaused || s.playing);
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
  if (before) return reopenLiveCapture(before);
  beginLiveCapture(turnId);
  // Its first part is gone, so its word times no longer fit what is held here.
  if (turnId && letGo.has(turnId)) capture!.speech = { words: [], whole: false };
}

/** Live speech was stopped before it played out. Its clip isn't the whole reply,
 * so nothing is kept: the speaker reads the reply from the start again. */
export function cutLiveCapture(): void {
  const c = capture;
  if (!c || c.complete) return;
  c.cut = true;
  awaitMore(false);
  if (replay === c) unloadReplay();
  useResponseAudio.setState({ liveActive: false, livePaused: false });
  endLiveCapture();
}

export function setLivePaused(paused: boolean): void {
  useResponseAudio.setState({ livePaused: paused });
  applyLiveHold();
}

/**
 * TASK-3050: a bubble's Read aloud plays through the same live output as a
 * streamed turn, so it is captured the same way and gets the same pause and
 * seeking. The read wins the output: any replay stops first.
 */
export function startBubbleSpeech(messageId: string, from?: SpokenFrom): ReplySpeech {
  savedAs.delete(messageId);
  unloadReplay(); // else a paused replay of this reply keeps its row on the old clip
  beginLiveCapture(null);
  capture!.bubble = true;
  capture!.from = from;
  capture!.partText = messageId.startsWith(LIVE_REPLY) || !!from?.picked;
  const speech = (capture!.speech = { words: [], done: false, whole: false });
  useResponseAudio.setState({ liveActive: true, livePaused: false, liveMessageId: messageId, liveBubble: true });
  applyLiveHold();
  return speech;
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

/** The speaker icon: play a reply's own audio (the clip held in this tab, else
 * its saved file), or carry on where it was paused. Never synthesizes.
 * `startOf` finds where in a recording of the whole reply to start. */
export async function playResponseAudio(
  messageId: string, bot: string | null = useResponseAudio.getState().activeBot, startOf?: StartOf,
): Promise<void> {
  if (readRefusedForCall()) return;
  const el = ensureElement();
  if (useResponseAudio.getState().activeId !== messageId) {
    loadReply(el, messageId, startOf);
  } else if (replay && replay.samples > blobSamples) {
    loadCaptured(el, el.currentTime || 0); // pick up speech received while paused
  } else if (replay && !replay.complete && el.currentTime >= blobSamples / replay.sampleRate - 0.05) {
    awaitMore(true); // at the live edge: resumes when more speech arrives
    return;
  }
  patch({ activeBot: bot });
  await startElement(el);
}

/** Seconds into a recording of a whole reply; null for its beginning. */
type StartOf = (words: readonly SpokenWord[], duration: number | null) => number | null;

/** Point the element at a reply: the clip held in this tab when it is the one to
 * replay, else its saved file. */
function loadReply(el: HTMLAudioElement, messageId: string, startOf?: StartOf): void {
  rejoinLive();
  leaveLiveMode();
  const s = useResponseAudio.getState();
  patch({ activeId: messageId, durationSec: 0, savedWordsId: null });
  if (kept && playsKeptClip(s, messageId, s.byId[messageId])) {
    replay = kept;
    const { words, duration } = captured(kept);
    beganSec = (!kept.from && startOf?.(words, duration)) || 0;
    loadCaptured(el, beganSec);
    return;
  }
  // TASK-4750: where to start is known once the word times and length are here.
  // Until then it plays muted, as only a tap may start it.
  const load = (loading = startOf ? {} : null);
  el.muted = !!load;
  const ready = load && new Promise<void>((done) => el.addEventListener("loadedmetadata", () => done(), { once: true }));
  el.src = responseAudioUrl(messageId);
  savedWords = null;
  void fetchSavedWords(responseAudioUrl(messageId)).then(async (words) => {
    await ready;
    if (useResponseAudio.getState().activeId !== messageId || replay || loading !== load) return;
    savedWords = words;
    if (load) {
      beganSec = startOf!(words, Number.isFinite(el.duration) ? el.duration : null) ?? 0;
      loading = null;
      el.muted = false;
      el.currentTime = beganSec;
    }
    patch({ savedWordsId: messageId });
  });
}

/** Unload the replay, so the next play starts afresh. */
function unloadReplay(): void {
  pauseResponseAudio();
  leaveLiveMode();
  patch({ activeId: null, activeBot: null, playing: false, durationSec: 0, savedWordsId: null });
}

// ── What a reply's row and text do (TASK-4196) ───────────────────────

export function toggleReply(messageId: string, bot: string): void {
  const s = useResponseAudio.getState();
  const phase = replyPhase(s, messageId);
  if (s.activeId === messageId) {
    if (phase === "playing") pauseResponseAudio();
    else void playResponseAudio(messageId, bot);
  } else if (phase === "playing") {
    setLivePaused(true);
  } else if (phase === "paused") {
    if (s.playing) stopReplay();
    setLivePaused(false);
  }
}

/** Where a reply being read is right now. Read per frame, so not state. */
export function replyAudio(messageId: string): ReplyAudio | null {
  const s = useResponseAudio.getState();
  if (s.activeId === messageId && element) {
    if (loading) return null; // not at its start yet
    const position = cueSec ?? (element.currentTime || 0);
    if (replay) return { position, began: beganSec, ...captured(replay) };
    const duration = s.durationSec || (s.byId[messageId]?.durationMs ?? 0) / 1000;
    return { position, arrived: duration, duration: duration || null, words: savedWords ?? [], began: beganSec };
  }
  if (liveReply(s) !== messageId || !capture?.sampleRate) return null;
  const c = captured(capture);
  return { position: Math.max(0, c.arrived - (liveSink()?.buffered?.() ?? 0)), began: 0, ...c };
}

/** Play a reply that is being read from `seconds`, whether it was playing,
 * paused or still arriving. Never starts one that isn't being read. */
export function readFrom(messageId: string, seconds: number, bot: string): void {
  const s = useResponseAudio.getState();
  if (replyPhase(s, messageId) === "idle" || readRefusedForCall()) return;
  if (capture && !capture.complete && isLiveReply(messageId) && (s.activeId !== messageId || replay === capture)) {
    seekLiveSpeech(messageId, seconds, bot);
    return;
  }
  const el = ensureElement();
  awaitMore(false);
  if (replay && replay.samples > blobSamples) loadCaptured(el, seconds);
  else {
    cueSec = null;
    el.currentTime = Math.max(0, seconds);
  }
  void startElement(el);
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
  letGo.clear();
  leaveLiveMode();
  turnMessages.clear();
  savedAs.clear();
  savedWords = null;
  registerLiveSink(null);
  useResponseAudio.setState({ keptId: null, savedIds: {}, liveCapturedSec: 0, liveMessageId: null, liveBubble: false, byId: {}, liveActive: false, livePaused: false, activeId: null, activeBot: null, playing: false, waiting: false, durationSec: 0, savedWordsId: null });
}

// ── Seeking within live speech (TASK-2452) ───────────────────────────
// Decoded live speech is captured in this tab as it arrives. Seeking detaches
// the reply from the live output (its queued audio is dropped and later frames
// stay off it; synthesis and the server recording carry on) and plays the
// captured samples through the replay element instead, growing it as more
// speech arrives. The same one-output-owner rules then apply as for replay.

const LIVE_CAPTURE_MAX_SEC = 600; // matches the server replay limit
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
/** Turns whose clip fell off that list. */
const letGo = new Set<string>();
let awaitingMore = false; // that playback caught up with the live edge
/** Where a clip still loading will start; the element says 0 until then. */
let cueSec: number | null = null;
/** Word times of the saved file being played. */
let savedWords: SpokenWord[] | null = null;
/** Set while a saved file finds its place, still muted. */
let loading: object | null = null;
/** Where in the replay the read started: past the lines before the answer. */
let beganSec = 0;
let blobUrl: string | null = null;
let blobSamples = 0;
const turnMessages = new Map<string, string>();
const TURN_MAP_LIMIT = 50;
/** Live key -> saved id, for a Read aloud that outlives the reply being written. */
const savedAs = new Map<string, string>();

function awaitMore(on: boolean): void {
  awaitingMore = on;
  if (useResponseAudio.getState().waiting !== on) patch({ waiting: on });
}

/** Any app-stream event of a running turn names the prompt it answers. */
export function noteTurnPrompt(e: { turn_id?: unknown; trigger_message_id?: unknown }): void {
  if (typeof e.turn_id !== "string" || typeof e.trigger_message_id !== "string" || turnMessages.has(e.turn_id)) return;
  const key = liveReplyKey(e.trigger_message_id);
  if (key) noteTurnMessage(e.turn_id, key);
}

/** The saved row replaced the live bubble: its clip and any replay carry on under its id. */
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
    // It plays on in the live bubble until the saved row shows (useAdoptSavedReply).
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
  if (replay && replay === capture) awaitMore(false);
  shelveCapture();
  capture = { turnId, chunks: [], samples: 0, sampleRate: 0, complete: false, detached: false };
  patch({ liveCapturedSec: 0, liveMessageId: (turnId && turnMessages.get(turnId)) || null, liveBubble: false });
}

function shelveCapture(): void {
  const c = capture;
  if (!c?.turnId || !c.samples) return;
  earlier = [...earlier.filter((e) => e !== c), c];
  if (earlier.length > EARLIER_LIMIT) letGo.add(earlier.shift()!.turnId!);
}

/** A reply that went quiet while its bot worked speaks again (TASK-3788): the
 * new speech is added to what it already said, even if another reply played between. */
function reopenLiveCapture(c: LiveCapture): void {
  if (c !== capture) shelveCapture();
  earlier = earlier.filter((e) => e !== c);
  capture = c;
  c.complete = false;
  // Being replayed right now: the replay carries on into the new speech, so the
  // live output must not say it too. Otherwise it is heard live again.
  const { playing, activeId } = useResponseAudio.getState();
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
    // Only the whole reply is worth replaying: not one stopped early, cut off by
    // an error or a lost connection, joined midway, or read aloud while it was
    // still being written.
    const id = useResponseAudio.getState().liveMessageId;
    const whole = !capture.cut && speechOf(capture)?.whole !== false && !capture.partText;
    kept = whole ? capture : null;
    patch({ keptId: whole ? id : null });
  }
  if (replay === capture && awaitingMore) {
    if (capture.samples > blobSamples && !callActive) resumeLiveReplay(blobSamples / capture.sampleRate);
    else unloadReplay(); // nothing more came: it was read to the end
  }
}

function dropKept(): void {
  if (!kept && !useResponseAudio.getState().keptId) return;
  kept = null;
  patch({ keptId: null });
}

function leaveLiveMode(): void {
  replay = null;
  cueSec = null;
  beganSec = 0;
  loading = null;
  if (element) element.muted = false;
  awaitMore(false);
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
  const url = blobUrl;
  cueSec = at;
  el.addEventListener("loadedmetadata", () => {
    if (blobUrl !== url) return;
    el.currentTime = at;
    cueSec = null;
  }, { once: true });
  patch({ durationSec: blobSamples / c.sampleRate });
}

function resumeLiveReplay(atSec: number): void {
  if (!element || !replay || callActive) return;
  awaitMore(false);
  loadCaptured(element, atSec);
  void startElement(element);
}

async function startElement(el: HTMLAudioElement): Promise<void> {
  if (readRefusedForCall()) return;
  const src = el.src;
  // Hold live speech before the replay makes a sound.
  useResponseAudio.setState({ playing: true });
  applyLiveHold();
  channel?.postMessage({ type: "play", tab: tabId });
  try {
    await el.play();
  } catch {
    // Paused or pointed at another reply before it started: not a failure.
    if (el.src === src && useResponseAudio.getState().playing) playbackFailed();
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
  if (!c.complete) awaitMore(true); // resumes from captureLiveFrame
  return false;
}

/** Whether `messageId` is the reply arriving live, so its text may seek it. */
function isLiveReply(messageId: string): boolean {
  return !!capture && useResponseAudio.getState().liveMessageId === messageId;
}

/**
 * Seek within the reply that is still being spoken. Plays the captured audio
 * from `seconds` (clamped to what has arrived) and keeps the live output off
 * for the rest of that reply. Only the live reply's own text may do this.
 */
function seekLiveSpeech(messageId: string, seconds: number, bot: string): void {
  const c = capture;
  if (!c || !isLiveReply(messageId) || !c.samples || !c.sampleRate) return;
  const el = ensureElement();
  if (!c.detached) {
    c.detached = true;
    liveSink()?.flush?.();
    useResponseAudio.setState({ livePaused: false });
  }
  if (replay !== c || useResponseAudio.getState().activeId !== messageId) {
    leaveLiveMode();
    replay = c;
    patch({ activeId: messageId, activeBot: bot });
  }
  awaitMore(false); // a user seek replaces any wait at the live edge
  if (c.samples > blobSamples) {
    loadCaptured(el, seconds);
  } else {
    cueSec = null;
    el.currentTime = Math.max(0, Math.min(seconds, blobSamples / c.sampleRate));
  }
  void startElement(el);
}
