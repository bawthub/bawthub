"use client";

/**
 * Composer dictation in the phone app (TASK-2951): the app shell streams the
 * mic to the user's own server (`dictateStart`/`dictateStop`, `dictation`
 * events; TASK-3255), not to Android's speech recognizer. Same shape as
 * useDictation.
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { notify } from "@/lib/notifications/notify";
import { onShellEvent, shellCall } from "@/lib/nativeShell";
import { useBackendServerUrl } from "../useBackendServerUrl";
import { canAutoSend, type AutoSendState } from "./autoSend";
import { DictatedText } from "./dictatedText";
import { beginDictation } from "./dictationActivity";
import { dictationSocketUrl, type DictationChat } from "./dictationSocket";
import { gateDictationOnReadAloud } from "./readAloudGate";
import { COMPOSER_SUBMIT_EVENT, SEND_FLUSH_MS, submitWaiter, type DictationStatus } from "./useDictation";

type Field = HTMLTextAreaElement;

const STOP_TIMEOUT_MS = 8000;

interface Session {
  text: DictatedText;
  /** Every word heard so far, as the app last reported them. */
  heard: string;
  unsubscribe: () => void;
  /** Settles a send waiting on this session (TASK-3252). */
  onEnd: () => void;
  /** TASK-4823: sends by itself after a pause, into the chat it began in. */
  auto: { botId?: string; stopped: boolean;
    /** When the final wording has been on screen long enough; null before it is. */
    reviewEnds: number | null;
    /** The app is done; only the rest of the countdown is left. */
    held: boolean } | null;
}
export interface DictationEvent {
  state?: "idle" | "listening" | "final" | "error";
  /** Every word so far; with `reviewSeconds` or on `final`, the final wording of them. */
  text?: string;
  error?: string;
  /** TASK-4823: a pause; the final wording is being read. */
  checking?: boolean;
  /** `text` is the final wording, sent when this runs out. */
  reviewSeconds?: number;
  /** On `final`: send it now. */
  send?: boolean;
}
const ERRORS: Record<string, string> = {
  permission: "microphone permission denied",
  "no-recognizer": "this phone has no speech recognizer",
  busy: "speech recognizer busy, try again",
  failed: "speech recognition failed",
};

export function useNativeDictation(targetRef: RefObject<Field | null>, chat?: DictationChat, onAutoSend?: () => void) {
  const [status, setStatus] = useState<DictationStatus>("idle");
  const [autoSend, setAutoSend] = useState<AutoSendState | null>(null);
  const latestRef = useRef({ chat, onAutoSend });
  useEffect(() => { latestRef.current = { chat, onAutoSend }; }, [chat, onAutoSend]);
  const sessionRef = useRef<Session | null>(null);
  const backendUrl = useBackendServerUrl();

  const end = useCallback((session: Session, error?: string) => {
    if (sessionRef.current !== session) return;
    sessionRef.current = null;
    session.text.finish();
    session.onEnd();
    session.unsubscribe();
    setStatus("idle");
    setAutoSend(null);
    if (error) notify.error(`Dictation: ${error}`, { dedupeKey: "dictation-error" });
  }, []);

  const onEvent = useCallback((session: Session, e: DictationEvent) => {
    if (sessionRef.current !== session || session.auto?.held) return;
    if (e.state === "listening" || e.state === "final") {
      const { auto, text } = session;
      const untouched = auto !== null && !auto.stopped && text.untouched;
      if (auto && !untouched) auto.stopped = true;
      if (e.text && e.text !== session.heard) {
        if (e.state === "listening" && !e.reviewSeconds && e.text.startsWith(session.heard)) {
          text.words(e.text.slice(session.heard.length));
          session.heard = e.text;
        } else text.reword(e.text);
      }
      if (e.state === "listening") {
        setStatus((s) => (s === "connecting" ? "listening" : s));
        if (auto) auto.reviewEnds = e.reviewSeconds ? performance.now() + e.reviewSeconds * 1000 : null;
        setAutoSend(!untouched ? null : e.checking ? "checking" : e.reviewSeconds ? { seconds: e.reviewSeconds } : "listening");
      } else if (e.send && untouched && auto.reviewEnds) {
        // A stalled connection can deliver this right behind the review: the
        // countdown on screen decides, and Cancel works until it is over.
        auto.held = true;
        setTimeout(() => {
          if (sessionRef.current !== session) return;
          end(session);
          // Whatever changed the field or the chat meanwhile keeps it as a draft.
          const ours = text.untouched && latestRef.current.chat?.botId === auto.botId;
          if (ours) latestRef.current.onAutoSend?.();
        }, auto.reviewEnds - performance.now());
      } else end(session);
    } else if (e.state === "error") {
      // Silence after the button is pressed again is just the end.
      end(session, e.error === "no-match" || session.heard ? undefined : ERRORS[e.error ?? ""] ?? ERRORS.failed);
    }
  }, [end]);

  const stop = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    if (session.auto?.held) return end(session);
    if (session.auto) session.auto.stopped = true;
    setAutoSend(null);
    setStatus("stopping");
    // The recognizer answers with its final words (or an error) and that ends
    // the session; if it never does, give up rather than stick on "stopping".
    setTimeout(() => end(session), STOP_TIMEOUT_MS);
    shellCall("dictateStop").catch(() => end(session));
  }, [end]);

  const start = useCallback(() => {
    if (sessionRef.current) return;
    const field = targetRef.current;
    if (!field || field.disabled || field.readOnly) return;
    const session: Session = {
      // Nothing the user is working on is sent for them.
      text: new DictatedText(field, () => { if (session.auto && !session.auto.stopped) stop(); }),
      heard: "", unsubscribe: () => {}, onEnd: () => {}, auto: null,
    };
    const offEvents = onShellEvent<DictationEvent>("dictation", (e) => onEvent(session, e));
    // The phone's recognizer has no echo cancellation against our own
    // speaker: read-aloud and dictation never overlap (TASK-3097).
    const offGate = gateDictationOnReadAloud(() => {
      void shellCall("dictateStop", { cancel: true }).catch(() => {});
      end(session);
    });
    // Sending the draft ends the dictation (as useDictation does). Otherwise
    // the recognizer keeps restarting after the send and the read-aloud gate
    // silences the reply (TASK-3244).
    // TASK-3252: a send that can wait gets the final words first (bounded),
    // like the mic button's stop; on timeout the live text goes.
    let flush: Promise<void> | null = null;
    const cancel = () => {
      void shellCall("dictateStop", { cancel: true }).catch(() => {});
      end(session);
    };
    const onSubmit = (event: Event) => {
      const waitFor = submitWaiter(event);
      if (!waitFor || session.auto?.held) return cancel();
      if (!flush) {
        flush = new Promise<void>((resolve) => { session.onEnd = resolve; });
        if (session.auto) session.auto.stopped = true;
        setAutoSend(null);
        setStatus("stopping");
        setTimeout(() => { if (sessionRef.current === session) cancel(); }, SEND_FLUSH_MS);
        shellCall("dictateStop").catch(() => end(session));
      }
      waitFor(flush);
    };
    field.addEventListener(COMPOSER_SUBMIT_EVENT, onSubmit);
    if (latestRef.current.onAutoSend && canAutoSend(field)) {
      session.auto = { botId: chat?.botId, stopped: false, reviewEnds: null, held: false };
      setAutoSend("listening");
    }
    const over = beginDictation();
    session.unsubscribe = () => {
      offEvents();
      offGate();
      over();
      field.removeEventListener(COMPOSER_SUBMIT_EVENT, onSubmit);
    };
    sessionRef.current = session;
    setStatus("connecting");
    // TASK-3255: the app streams its own mic audio to our speech engine.
    if (!backendUrl) return end(session, ERRORS.failed);
    shellCall("dictateStart", { url: dictationSocketUrl(backendUrl, chat, "pcm16", session.auto !== null) }).catch(() => end(session, ERRORS.failed));
  }, [backendUrl, chat, end, onEvent, stop, targetRef]);

  const toggle = useCallback(() => {
    if (sessionRef.current) stop();
    else start();
  }, [start, stop]);

  useEffect(() => () => {
    const session = sessionRef.current;
    if (!session) return;
    void shellCall("dictateStop", { cancel: true }).catch(() => {});
    end(session);
  }, [end]);

  return { status, autoSend, toggle, stop };
}
