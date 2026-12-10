"use client";

/**
 * Composer dictation in the phone app (TASK-2951): Android's own speech
 * recognizer through the app shell (`dictateStart`/`dictateStop`, `dictation`
 * events), so no audio leaves the phone. The words so far show live at the
 * caret and are replaced as the recognizer revises them; it stops by itself
 * when the speaker pauses, or on the mic button. Same shape as useDictation.
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { notify } from "../notifications";
import { onShellEvent, shellCall } from "../nativeShell/nativeShell";
import { joinWord } from "./dictationText";
import type { DictationStatus } from "./useDictation";

type Field = HTMLTextAreaElement;

const STOP_TIMEOUT_MS = 4000;

/** Where this session's live words sit in the field. */
export interface DictatedSpan {
  /** Where the dictated text starts, and how long it is now. */
  start: number;
  length: number;
  /** Exactly what we last wrote there, to notice the user changing it. */
  piece: string;
  /** Words of the recognizer's running text already handed over (sent or deleted). */
  consumedWords: number;
}

interface Session extends DictatedSpan {
  field: Field;
  heard: boolean;
  /** The recognizer's last running text. */
  lastText: string;
  unsubscribe: () => void;
}

export interface DictationEvent {
  state?: "idle" | "listening" | "final" | "error";
  text?: string;
  error?: string;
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

/**
 * Shows the recognizer's running text [text] (everything heard since the mic
 * opened) in the field. Continuous dictation keeps resending all of it, so
 * once the user sends, clears or edits what we wrote, those words are
 * consumed: only words heard after that are written, at the caret.
 */
export function applyDictated(field: Field, span: DictatedSpan, text: string, lastText: string): void {
  if (field.value.slice(span.start, span.start + span.length) !== span.piece) {
    span.consumedWords = words(lastText).length;
    span.start = Math.min(field.selectionEnd ?? field.value.length, field.value.length);
    span.length = 0;
    span.piece = "";
  }
  const fresh = words(text).slice(span.consumedWords).join(" ");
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

export function useNativeDictation(targetRef: RefObject<Field | null>) {
  const [status, setStatus] = useState<DictationStatus>("idle");
  const sessionRef = useRef<Session | null>(null);

  const end = useCallback((session: Session, error?: string) => {
    if (sessionRef.current !== session) return;
    sessionRef.current = null;
    session.unsubscribe();
    setStatus("idle");
    if (error) notify.error(`Dictation: ${error}`, { dedupeKey: "dictation-error" });
  }, []);

  const onEvent = useCallback((session: Session, e: DictationEvent) => {
    if (sessionRef.current !== session) return;
    if (e.state === "listening" || e.state === "final") {
      if (e.text && session.field.isConnected) {
        applyDictated(session.field, session, e.text, session.lastText);
        session.lastText = e.text;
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
    const session: Session = { field, start: field.selectionEnd ?? field.value.length, length: 0, piece: "", consumedWords: 0, lastText: "", heard: false, unsubscribe: () => {} };
    session.unsubscribe = onShellEvent<DictationEvent>("dictation", (e) => onEvent(session, e));
    sessionRef.current = session;
    setStatus("connecting");
    shellCall("dictateStart").catch(() => end(session, ERRORS.failed));
  }, [end, onEvent, targetRef]);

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
