"use client";

/**
 * useDictation — speech-to-text into the chat composer (TASK-1003).
 *
 * Streams the mic (shared opus recorder, micOpusRecorder.ts) to the backend's
 * STT-only socket `ws /v1/stt/dictate` and types each recognised word at the
 * composer's caret. Nothing is sent anywhere else. Stopping asks the server
 * to flush STT's ~0.5 s tail, so the last words spoken before the tap still
 * land.
 */

import type OpusRecorder from "opus-recorder";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { createMicOpusRecorder, releaseMicOpusRecorder } from "../micOpusRecorder";
import { notify } from "@/lib/notifications/notify";
import { useBackendServerUrl } from "../useBackendServerUrl";
import { canAutoSend, watchEdits, type AutoSendState } from "./autoSend";
import { dictationSocketUrl, type DictationChat } from "./dictationSocket";
import { joinWord } from "./dictationText";
import { gateDictationOnReadAloud } from "./readAloudGate";

/** Fired on the composer field when its draft is sent; ends any dictation. */
export const COMPOSER_SUBMIT_EVENT = "bawthub:composer-submit";

/**
 * TASK-3252: the submit event's detail. A running dictation hands the composer
 * a promise that settles once its last words (and the server's final re-read)
 * are in the field, so the send carries them; the composer sends after it.
 */
export type ComposerSubmitDetail = { waitFor: (settled: Promise<void>) => void };

/** Longest a send waits for a dictation's final words; then the live text goes. */
export const SEND_FLUSH_MS = 2500;

/**
 * Announce a composer send to any dictation on [field]. With [canWait], each
 * running dictation may return a bounded wait for its final words; the
 * caller sends after them. Without it, dictation simply ends.
 */
export function announceComposerSubmit(field: HTMLTextAreaElement | null, canWait: boolean): Promise<void>[] {
  const view = field?.ownerDocument?.defaultView;
  const waits: Promise<void>[] = [];
  if (!field || !view) return waits;
  const detail: ComposerSubmitDetail | null = canWait ? { waitFor: (settled) => { waits.push(settled); } } : null;
  field.dispatchEvent(new view.CustomEvent(COMPOSER_SUBMIT_EVENT, { detail }));
  return waits;
}

/** The detail's waitFor, if the composer's submit event offers one. */
export function submitWaiter(event: Event): ComposerSubmitDetail["waitFor"] | null {
  const detail = (event as CustomEvent<ComposerSubmitDetail | null>).detail;
  return typeof detail?.waitFor === "function" ? detail.waitFor : null;
}

export type DictationStatus = "idle" | "connecting" | "listening" | "stopping";

type DictationField = HTMLTextAreaElement;

type DictationSession = {
  ws: WebSocket;
  recorder: OpusRecorder;
  field: DictationField;
  caret: number;
  /** TASK-3031: where this session's words begin, and the field as we left it. */
  start: number;
  typed: string | null;
  edited: boolean;
  started: Promise<void>;
  stopped: Promise<void> | null;
  stopTimer: ReturnType<typeof setTimeout> | null;
  onSubmit: (event: Event) => void;
  /** Set when a send waits on this session; resolved when it finishes. */
  sendFlush: Promise<void> | null;
  onFinish: () => void;
  /** Read-aloud gate (TASK-3097). */
  offGate: () => void;
  /**
   * TASK-3527: the live guess shown right after the caret (CPU STT only), and
   * the field as it looked with it. Never owned: the next guess, the heard
   * words or the end of dictation replace it.
   */
  partial: { length: number; shown: string } | null;
  /** TASK-4823: sends by itself after a pause, into the chat it began in. */
  auto: {
    botId?: string;
    offEdits: () => void;
    /** The field before the first word. */
    before: string;
    /** When the final wording has been on screen long enough; null before it is. */
    reviewEnds: number | null;
  } | null;
};

// Server flush, final re-read (1.5 s) and cleanup (2.5 s); beyond this, give up.
const STOP_TIMEOUT_MS = 8000;

type ServerFrame =
  | { type: "ready" }
  | { type: "word"; text: string }
  | { type: "partial"; text: string }
  | { type: "checking" }
  | { type: "review"; text: string; seconds: number }
  | { type: "listening" }
  | { type: "done"; text?: string; send?: boolean }
  | { type: "error"; message: string };

/** Type `text` at the field's caret and tell React the value changed. */
function insertCleaned(field: DictationField, text: string, from: number, to: number) {
  field.setRangeText(text, from, to, "end");
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

function insertAtCaret(field: DictationField, text: string, caret: number): number {
  field.setRangeText(text, caret, caret, "end");
  // setRangeText bypasses React's value tracker, so the bubbling input event
  // makes controlled components (the chat composer) pick up the new value.
  field.dispatchEvent(new Event("input", { bubbles: true }));
  return caret + text.length;
}

/**
 * Take the live guess back out, if the field still shows it as we left it.
 * Any other change means the caller edited around it; then it stays as text.
 */
function clearPartial(session: DictationSession) {
  const { field, partial } = session;
  session.partial = null;
  if (!partial || !field.isConnected || field.value !== partial.shown) return;
  field.setRangeText("", session.caret, session.caret + partial.length, "preserve");
  field.setSelectionRange(session.caret, session.caret);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

export function useDictation(targetRef: RefObject<DictationField | null>, chat?: DictationChat, onAutoSend?: () => void) {
  const backendUrl = useBackendServerUrl();
  const [status, setStatus] = useState<DictationStatus>("idle");
  const [autoSend, setAutoSend] = useState<AutoSendState | null>(null);
  const latestRef = useRef({ chat, onAutoSend });
  useEffect(() => { latestRef.current = { chat, onAutoSend }; }, [chat, onAutoSend]);

  const sessionRef = useRef<DictationSession | null>(null);

  const finish = useCallback((session: DictationSession, errorMessage?: string) => {
    // An old permission request/socket must never finish a newer recording.
    if (sessionRef.current !== session) return;
    clearPartial(session);
    sessionRef.current = null;
    session.onFinish();
    session.field.removeEventListener(COMPOSER_SUBMIT_EVENT, session.onSubmit);
    session.offGate();
    session.auto?.offEdits();
    if (session.stopTimer) clearTimeout(session.stopTimer);
    session.ws.onopen = null;
    session.ws.onmessage = null;
    session.ws.onclose = null;
    if (session.ws.readyState <= WebSocket.OPEN) session.ws.close();
    // stop() only ends capture; close() releases the recorder's own AudioContext
    // and encoder. Wait for pending acquisition so a late mic stream is released
    // too, and for the encoder's final page before destroying its audio graph.
    void session.started.catch(() => {}).then(async () => {
      await (session.stopped ?? releaseMicOpusRecorder(session.recorder));
      try {
        await session.recorder.close();
      } catch {
        // Best-effort teardown, including partially initialized recorders.
      }
    });
    setStatus("idle");
    setAutoSend(null);

    if (errorMessage) notify.error(`Dictation: ${errorMessage}`, { dedupeKey: "dictation-error" });
  }, []);

  const onWord = useCallback((word: string) => {
    const session = sessionRef.current;
    if (!session?.field.isConnected) return;
    const { field } = session;
    clearPartial(session);
    // Any edit between our words rules out the cleaned swap.
    const left = session.typed ?? session.auto?.before;
    if (left !== undefined && field.value !== left) session.edited = true;
    const piece = joinWord(field.value.slice(0, session.caret).slice(-1), word);
    if (piece) session.caret = insertAtCaret(field, piece, session.caret);
    session.typed = field.value;
  }, []);

  // TASK-3527: show the recognizer's live guess after the heard words.
  const onPartial = useCallback((text: string) => {
    const session = sessionRef.current;
    if (!session?.field.isConnected) return;
    clearPartial(session);
    const { field } = session;
    const piece = joinWord(field.value.slice(0, session.caret).slice(-1), text);
    if (!piece) return;
    field.setRangeText(piece, session.caret, session.caret, "start");
    field.setSelectionRange(session.caret, session.caret);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    session.partial = { length: piece.length, shown: field.value };
  }, []);

  // TASK-3031: swap the raw words for the cleaned wording, unless the caller
  // already edited the field.
  const applyCleaned = useCallback((session: DictationSession, text: string) => {
    const { field, start, caret } = session;
    if (!field.isConnected || session.edited || session.typed === null || field.value !== session.typed) return;
    const lead = /^\s*/.exec(field.value.slice(start, caret))?.[0] ?? "";
    insertCleaned(field, lead + text, start, caret);
    session.caret = start + lead.length + text.length;
    session.typed = field.value;
  }, []);

  const stop = useCallback(() => {
    const session = sessionRef.current;
    if (!session || session.stopTimer) return;
    setStatus("stopping");
    setAutoSend(null);
    session.stopTimer = setTimeout(() => finish(session), STOP_TIMEOUT_MS);
    // stop() is a no-op while opus-recorder is loading. Wait for acquisition,
    // then drain the last encoded page before asking STT to flush its tail.
    session.stopped = session.started.catch(() => {}).then(() => releaseMicOpusRecorder(session.recorder));
    void session.stopped.then(() => {
      if (sessionRef.current !== session) return;
      if (session.ws.readyState === WebSocket.OPEN) {
        session.ws.send(JSON.stringify({ type: "stop" }));
      } else {
        finish(session);
      }
    });
  }, [finish]);

  // TASK-4823: the review ran out. Whatever changed the field or the chat
  // meanwhile keeps it as a draft.
  const sendByItself = useCallback((session: DictationSession) => {
    if (sessionRef.current !== session) return;
    const { field, typed, edited } = session;
    const stopped = session.stopTimer !== null;
    finish(session);
    const { chat: current, onAutoSend: send } = latestRef.current;
    if (stopped || !session.auto || current?.botId !== session.auto.botId) return;
    if (field.isConnected && !edited && typed !== null && field.value === typed) send?.();
  }, [finish]);

  const start = useCallback(() => {
    if (sessionRef.current || !backendUrl) return;
    const field = targetRef.current;
    if (!field || field.disabled || field.readOnly) return;
    const caret = field.selectionEnd ?? field.value.length;

    // The page AudioContext rate only sizes the recorder's buffers. The phone
    // settings are used everywhere: desktop quality was no more accurate from a
    // laptop mic and worse in noise (TASK-3800).
    const probe = new AudioContext();
    const recorder = createMicOpusRecorder(probe.sampleRate, true);
    void probe.close();

    const auto = Boolean(latestRef.current.onAutoSend) && canAutoSend(field);
    const ws = new WebSocket(dictationSocketUrl(backendUrl, chat, undefined, auto));
    ws.binaryType = "arraybuffer";
    const session: DictationSession = {
      ws, recorder, field, caret, start: caret, typed: null, edited: false, started: Promise.resolve(), stopped: null, stopTimer: null,
      sendFlush: null, onFinish: () => {}, partial: null, auto: null,
      // The draft is being sent. TASK-3252: stop like the mic button and let
      // the send wait (bounded) for the last words and the final re-read; a
      // sender that can't wait just ends it (TASK-2961: no late words into
      // the emptied composer).
      onSubmit: (event) => {
        const waitFor = submitWaiter(event);
        if (!waitFor) return finish(session);
        if (!session.sendFlush) {
          session.sendFlush = new Promise<void>((resolve) => { session.onFinish = resolve; });
          setTimeout(() => finish(session), SEND_FLUSH_MS);
          stop();
        }
        waitFor(session.sendFlush);
      },
      offGate: () => {},
    };
    // Never type the app's own read-aloud: stop it now, and drop the
    // dictation if it starts again (TASK-3097).
    session.offGate = gateDictationOnReadAloud(() => finish(session));
    field.addEventListener(COMPOSER_SUBMIT_EVENT, session.onSubmit);
    if (auto) {
      const before = field.value;
      const isOurs = () => field.value === (session.partial?.shown ?? session.typed ?? before);
      session.auto = { botId: chat?.botId, offEdits: watchEdits(field, isOurs, stop), before, reviewEnds: null };
      setAutoSend("listening");
    }
    const pending: Uint8Array<ArrayBuffer>[] = [];
    recorder.ondataavailable = (chunk: Uint8Array) => {
      if (sessionRef.current !== session) return;
      if (ws.readyState === WebSocket.OPEN) ws.send(chunk as Uint8Array<ArrayBuffer>);
      else if (ws.readyState === WebSocket.CONNECTING) pending.push(chunk as Uint8Array<ArrayBuffer>);
    };
    ws.onopen = () => {
      if (sessionRef.current !== session) return;
      for (const chunk of pending.splice(0)) ws.send(chunk as Uint8Array<ArrayBuffer>);
    };
    ws.onmessage = (event) => {
      if (sessionRef.current !== session || typeof event.data !== "string") return;
      const frame = JSON.parse(event.data) as ServerFrame;
      if (frame.type === "ready") {
        setStatus((s) => (s === "connecting" ? "listening" : s));
      } else if (frame.type === "word") onWord(frame.text);
      else if (frame.type === "partial") onPartial(frame.text);
      else if (frame.type === "checking") {
        if (!session.stopTimer) setAutoSend("checking");
      } else if (frame.type === "review") {
        if (session.stopTimer) return;
        clearPartial(session);
        applyCleaned(session, frame.text);
        if (session.auto) session.auto.reviewEnds = performance.now() + frame.seconds * 1000;
        setAutoSend({ seconds: frame.seconds });
      } else if (frame.type === "listening") {
        if (session.auto) session.auto.reviewEnds = null;
        setAutoSend(session.stopTimer ? null : "listening");
      } else if (frame.type === "done" && frame.send && session.auto?.reviewEnds) {
        // A stalled connection can deliver this right behind the review: the
        // countdown on screen decides, and Cancel works until it is over.
        ws.onclose = null;
        ws.close();
        setTimeout(() => sendByItself(session), session.auto.reviewEnds - performance.now());
      }
      else if (frame.type === "done") {
        if (frame.text && !frame.send) applyCleaned(session, frame.text);
        finish(session);
      }
      else if (frame.type === "error") finish(session, frame.message);
    };
    ws.onclose = () => finish(session, session.stopTimer ? undefined : "connection closed");

    sessionRef.current = session;
    setStatus("connecting");
    // Started inside the tap so iOS grants the mic + audio session.
    try {
      session.started = Promise.resolve(recorder.start());
    } catch (err) {
      session.started = Promise.reject(err);
    }
    void session.started.catch((err: unknown) => {
      console.warn("[dictation] Microphone start failed", err);
      finish(session, err instanceof Error && err.name === "NotAllowedError" ? "microphone permission denied" : "microphone unavailable");
    });
  }, [applyCleaned, backendUrl, chat, finish, onPartial, onWord, sendByItself, stop, targetRef]);

  const toggle = useCallback(() => {
    if (sessionRef.current) stop();
    else start();
  }, [start, stop]);

  // Never leave the mic open when the button unmounts.
  useEffect(() => () => {
    if (sessionRef.current) finish(sessionRef.current);
  }, [finish]);

  return { status, autoSend, toggle, stop };
}
