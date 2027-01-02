"use client";

/**
 * Dictation mic inside the chat input bar (TASK-1003). Tap to dictate into
 * the composer, tap again to stop. Words land in the draft; nothing is sent
 * unless the user turned on sending after a pause (TASK-4823).
 * The call button sits beside it at every width (TASK-2960). In the phone app
 * Android's own recognizer hears it (TASK-2951); elsewhere the server's STT.
 */

import { useEffect, useMemo } from "react";
import { DICTATION_LABELS, DICTATION_LISTENING_CLASS, DictationStatusIcon } from "./DictationStatusIcon";
import { useDictation } from "./useDictation";
import { useNativeDictation } from "./useNativeDictation";
import { COMPOSER_ICON_BUTTON } from "../chat/composerRowStyles";
import { outsideAiAllowed } from "../nativeShell/outsideAi";
import { noteMicTap, setDictating } from "./dictationTapGuard";
import { useShellDictation } from "./useShellDictation";
import type { AutoSendSession } from "./AutoSendControls";

export default function ComposerDictationButton({
  textareaRef,
  botId,
  userId,
  sessionId,
  onAutoSend,
  onAutoSendChange,
}: {
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  /** The chat being written to; its last messages guide the final wording. */
  botId?: string;
  userId?: string | null;
  sessionId?: string | null;
  /** Sends the draft after a pause. Absent: the user sends it (switch off, or files attached). */
  onAutoSend?: () => void;
  /** A dictation that sends by itself, for the composer to show; null when none runs. */
  onAutoSendChange?: (session: AutoSendSession | null) => void;
}): React.ReactElement {
  const chat = useMemo(() => (botId ? { botId, userId, sessionId } : undefined), [botId, userId, sessionId]);
  const shell = useShellDictation();
  const send = shell.canAutoSend ? onAutoSend : undefined;
  const server = useDictation(textareaRef, chat, send);
  const phone = useNativeDictation(textareaRef, chat, send);
  const { status, toggle, stop, autoSend } = shell.native ? phone : server;
  const label = DICTATION_LABELS[status];
  useEffect(() => {
    setDictating(status);
    return () => setDictating("idle");
  }, [status]);
  useEffect(() => { onAutoSendChange?.(autoSend && { state: autoSend, cancel: stop }); }, [autoSend, stop, onAutoSendChange]);
  useEffect(() => () => onAutoSendChange?.(null), [onAutoSendChange]);
  // Something it must not send for them turned up (a file, say), or nobody can
  // see the countdown any more: the words stay a draft.
  const waiting = autoSend !== null;
  const withheld = waiting && !send;
  useEffect(() => { if (withheld) stop(); }, [withheld, stop]);
  useEffect(() => {
    if (!waiting) return;
    const onHide = () => { if (document.hidden) stop(); };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [waiting, stop]);

  return (
    <button
      type="button"
      onClick={() => { noteMicTap(); if (status !== "idle" || outsideAiAllowed(toggle)) toggle(); }}
      onMouseDown={(e) => e.preventDefault()}
      aria-label={label}
      aria-pressed={status !== "idle"}
      title={label}
      className={`${COMPOSER_ICON_BUTTON} ${
        status === "listening" ? `${DICTATION_LISTENING_CLASS} !text-white` : status === "idle" ? "" : "!text-white/60"
      }`}
    >
      <DictationStatusIcon status={status} className="h-[18px] w-[18px]" />
    </button>
  );
}
