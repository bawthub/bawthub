"use client";

/**
 * Composer dictation in the phone app (TASK-2951): Android's own speech
 * recognizer through the app shell (`dictateStart`/`dictateStop`, `dictation`
 * events), so no audio leaves the phone. The words so far show live at the
 * caret and are replaced as the recognizer revises them; it stops by itself
 * when the speaker pauses, or on the mic button. Same shape as useDictation.
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { notify } from "@/lib/notifications/notify";
import { onShellEvent, shellCall } from "@/lib/nativeShell";
import { joinWord } from "./dictationText";
import { useBackendServerUrl } from "../useBackendServerUrl";
import { dictationSocketUrl, type DictationChat } from "./dictationSocket";
import { gateDictationOnReadAloud } from "./readAloudGate";
import { COMPOSER_SUBMIT_EVENT, SEND_FLUSH_MS, submitWaiter, type DictationStatus } from "./useDictation";

type Field = HTMLTextAreaElement;

const STOP_TIMEOUT_MS = 8000;

/**
 * Where this session's live words sit in the field (one composing region,
 * like an IME's), and which heard words the field already owns.
 */
export interface DictatedSpan {
  /** Where the dictated text starts, and how long it is now. */
  start: number;
  length: number;
  /** Exactly what we last wrote there, to notice the user changing it. */
  piece: string;
  /**
   * Heard words already handed to the field (sent, cleared or edited): every
   * phrase before `phrase`, plus the first `words` words of that phrase.
   */
  used: { phrase: number; words: number };
}
interface Session extends DictatedSpan {
  field: Field;
  heard: boolean;
  /** The recognizer's last report. */
  last: Heard;
  unsubscribe: () => void;
  /** Settles a send waiting on this session (TASK-3252). */
  onEnd: () => void;
}
export interface DictationEvent {
  state?: "idle" | "listening" | "final" | "error";
  /** Everything heard so far (older app builds send only this). */
  text?: string;
  /** Each finished phrase, once and in order, and the current phrase's live words. */
  phrases?: string[];
  partial?: string;
  error?: string;
}
/** What the recognizer has heard, as finished phrases plus the live one. */
export interface Heard {
  phrases: string[];
  partial: string;
}
export const NOTHING_HEARD: Heard = { phrases: [], partial: "" };
/** An older app build sends only the running text: treat it as one live phrase. */
export function heardFrom(e: DictationEvent): Heard {
  return e.phrases ? { phrases: e.phrases, partial: e.partial ?? "" } : { phrases: [], partial: e.text ?? "" };
}
/** Replaces the live dictated text with [text]; returns its new length. */
export function replaceDictated(field: Field, start: number, length: number, text: string): number {
  const piece = text ? joinWord(field.value.slice(0, start).slice(-1), text) : "";
  field.setRangeText(piece, start, start + length, "end");
  // setRangeText bypasses React's value tracker; the input event updates the composer.
  field.dispatchEvent(new Event("input", { bubbles: true }));
  return piece.length;
}
const words = (text: string) => text.trim().split(/\s+/).filter(Boolean);
/** All heard words, as [phrase index, words] pieces in order (the live phrase last). */
function pieces(h: Heard): string[][] {
  return [...h.phrases, h.partial].map(words);
}
/** The heard words the field doesn't own yet. */
function unowned(h: Heard, used: DictatedSpan["used"]): string {
  return pieces(h)
    .flatMap((w, i) => (i < used.phrase ? [] : i === used.phrase ? w.slice(used.words) : w))
    .join(" ");
}
/**
 * Shows what the recognizer heard ([now]) in the field. The recognizer keeps
 * reporting earlier phrases, so once the user sends, clears or edits what we
 * wrote, the words heard up to then ([last]) become the field's: only words
 * heard after that are written, at the caret. Finished phrases are counted
 * by position, never by matching text, so a revision can't double them.
 */
export function applyDictated(field: Field, span: DictatedSpan, now: Heard, last: Heard): void {
  if (field.value.slice(span.start, span.start + span.length) !== span.piece) {
    // TASK-3105 diagnostic: counts only, never words. Shows in logcat (chromium
    // console) whether a composer rewrite is what drops the first words.
    console.info("[dictation] field changed under dictation", {
      valueLength: field.value.length,
      start: span.start,
      pieceLength: span.piece.length,
      ownedWords: pieces(last).flat().length,
      heardWords: pieces(now).flat().length,
    });
    span.used = { phrase: last.phrases.length, words: words(last.partial).length };
    span.start = Math.min(field.selectionEnd ?? field.value.length, field.value.length);
    span.length = 0;
    span.piece = "";
  }
  const fresh = unowned(now, span.used);
  if (!fresh && !span.length) return;
  span.length = replaceDictated(field, span.start, span.length, fresh);
  span.piece = field.value.slice(span.start, span.start + span.length);
}
const ERRORS: Record<string, string> = {
  permission: "microphone permission denied",
  "no-recognizer": "this phone has no speech recognizer",
  busy: "speech recognizer busy, try again",
  failed: "speech recognition failed",
};

export function useNativeDictation(targetRef: RefObject<Field | null>, chat?: DictationChat) {
  const [status, setStatus] = useState<DictationStatus>("idle");
  const sessionRef = useRef<Session | null>(null);
  const backendUrl = useBackendServerUrl();

  const end = useCallback((session: Session, error?: string) => {
    if (sessionRef.current !== session) return;
    sessionRef.current = null;
    session.onEnd();
    session.unsubscribe();
    setStatus("idle");
    if (error) notify.error(`Dictation: ${error}`, { dedupeKey: "dictation-error" });
  }, []);

  const onEvent = useCallback((session: Session, e: DictationEvent) => {
    if (sessionRef.current !== session) return;
    if (e.state === "listening" || e.state === "final") {
      if ((e.text || e.phrases?.length || e.partial) && session.field.isConnected) {
        const now = heardFrom(e);
        applyDictated(session.field, session, now, session.last);
        session.last = now;
        session.heard = true;
      }
      if (e.state === "listening") setStatus((s) => (s === "connecting" ? "listening" : s));
      else end(session);
    } else if (e.state === "error") {
      // Silence after the button is pressed again is just the end.
      end(session, e.error === "no-match" || session.heard ? undefined : ERRORS[e.error ?? ""] ?? ERRORS.failed);
    }
  }, [end]);

  const start = useCallback(() => {
    if (sessionRef.current) return;
    const field = targetRef.current;
    if (!field || field.disabled || field.readOnly) return;
    const session: Session = { field, start: field.selectionEnd ?? field.value.length, length: 0, piece: "", used: { phrase: 0, words: 0 }, last: NOTHING_HEARD, heard: false, unsubscribe: () => {}, onEnd: () => {} };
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
      if (!waitFor) return cancel();
      if (!flush) {
        flush = new Promise<void>((resolve) => { session.onEnd = resolve; });
        setStatus("stopping");
        setTimeout(() => { if (sessionRef.current === session) cancel(); }, SEND_FLUSH_MS);
        shellCall("dictateStop").catch(() => end(session));
      }
      waitFor(flush);
    };
    field.addEventListener(COMPOSER_SUBMIT_EVENT, onSubmit);
    session.unsubscribe = () => {
      offEvents();
      offGate();
      field.removeEventListener(COMPOSER_SUBMIT_EVENT, onSubmit);
    };
    sessionRef.current = session;
    setStatus("connecting");
    // TASK-3255: the app streams its own mic audio to our speech engine.
    if (!backendUrl) return end(session, ERRORS.failed);
    shellCall("dictateStart", { url: dictationSocketUrl(backendUrl, chat, "pcm16") }).catch(() => end(session, ERRORS.failed));
  }, [backendUrl, chat, end, onEvent, targetRef]);

  const stop = useCallback(() => {
    const session = sessionRef.current;
    if (!session) return;
    setStatus("stopping");
    // The recognizer answers with its final words (or an error) and that ends
    // the session; if it never does, give up rather than stick on "stopping".
    setTimeout(() => end(session), STOP_TIMEOUT_MS);
    shellCall("dictateStop").catch(() => end(session));
  }, [end]);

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

  return { status, toggle, stop };
}
