"use client";

/**
 * useDictation — speech-to-text into the chat composer (TASK-1003).
 *
 * Streams the mic (shared opus recorder, micOpusRecorder.ts) to the backend's
 * STT-only socket `ws /v1/stt/dictate` and types each recognised word into the
 * composer (DictatedText). Nothing is sent anywhere else. Stopping asks the server
 * to flush STT's ~0.5 s tail, so the last words spoken before the tap still
 * land.
 */

import type OpusRecorder from "opus-recorder";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { createMicOpusRecorder, releaseMicOpusRecorder } from "../micOpusRecorder";
import { notify } from "@/lib/notifications/notify";
import { useBackendServerUrl } from "../useBackendServerUrl";
import { canAutoSend, type AutoSendState } from "./autoSend";
import { DictatedText } from "./dictatedText";
import { beginDictation } from "./dictationActivity";
import { dictationSocketUrl, type DictationChat } from "./dictationSocket";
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
  text: DictatedText;
  started: Promise<void>;
  stopped: Promise<void> | null;
  stopTimer: ReturnType<typeof setTimeout> | null;
  onSubmit: (event: Event) => void;
  /** Set when a send waits on this session; resolved when it finishes. */
  sendFlush: Promise<void> | null;
  onFinish: () => void;
  /** Read-aloud gate (TASK-3097) and new-build hold (TASK-5039). */
  offGate: () => void;
  /** TASK-4823: sends by itself after a pause, into the chat it began in. */
  auto: {
    botId?: string;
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
    session.text.finish();
    sessionRef.current = null;
    session.onFinish();
    session.field.removeEventListener(COMPOSER_SUBMIT_EVENT, session.onSubmit);
    session.offGate();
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
    const stopped = session.stopTimer !== null;
    finish(session);
    const { chat: current, onAutoSend: send } = latestRef.current;
    if (stopped || !session.auto || current?.botId !== session.auto.botId) return;
    if (session.text.untouched) send?.();
  }, [finish]);

  const start = useCallback(() => {
    if (sessionRef.current || !backendUrl) return;
    const field = targetRef.current;
    if (!field || field.disabled || field.readOnly) return;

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
      ws, recorder, field, started: Promise.resolve(), stopped: null, stopTimer: null,
      sendFlush: null, onFinish: () => {}, auto: null,
      // Nothing the user is working on is sent for them.
      text: new DictatedText(field, () => { if (session.auto) stop(); }),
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
    const offGate = gateDictationOnReadAloud(() => finish(session));
    const over = beginDictation();
    session.offGate = () => { offGate(); over(); };
    field.addEventListener(COMPOSER_SUBMIT_EVENT, session.onSubmit);
    if (auto) {
      session.auto = { botId: chat?.botId, reviewEnds: null };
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
      } else if (frame.type === "word") session.text.words(frame.text);
      else if (frame.type === "partial") session.text.guess(frame.text);
      else if (frame.type === "checking") {
        if (!session.stopTimer) setAutoSend("checking");
      } else if (frame.type === "review") {
        if (session.stopTimer) return;
        session.text.reword(frame.text);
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
        if (frame.text && !frame.send) session.text.reword(frame.text);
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
  }, [backendUrl, chat, finish, sendByItself, stop, targetRef]);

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
