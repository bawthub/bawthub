"use client";

/**
 * Dictation mic inside the chat input bar (TASK-1003). Tap to dictate into
 * the composer, tap again to stop. Words land in the draft; nothing is sent.
 * The call button sits beside it at every width (TASK-2960). In the phone app
 * Android's own recognizer hears it (TASK-2951); elsewhere the server's STT.
 */

import { useEffect, useState } from "react";
import { hasCapability, inNativeShell, shellInfo } from "../nativeShell/nativeShell";
import { DICTATION_LABELS, DICTATION_LISTENING_CLASS, DictationStatusIcon } from "./DictationStatusIcon";
import { useDictation } from "./useDictation";
import { useNativeDictation } from "./useNativeDictation";
import { COMPOSER_ICON_BUTTON } from "../chat/composerRowStyles";
import { noteMicTap, setDictating } from "./dictationTapGuard";

function useShellDictation(): boolean {
  const [native, setNative] = useState(false);
  useEffect(() => {
    if (!inNativeShell()) return;
    let live = true;
    void shellInfo().then((info) => { if (live) setNative(hasCapability(info, "dictate")); });
    return () => { live = false; };
  }, []);
  return native;
}

export default function ComposerDictationButton({
  textareaRef,
}: {
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
}): React.ReactElement {
  const server = useDictation(textareaRef);
  const phone = useNativeDictation(textareaRef);
  const { status, toggle } = useShellDictation() ? phone : server;
  const label = DICTATION_LABELS[status];
  useEffect(() => {
    setDictating(status !== "idle");
    return () => setDictating(false);
  }, [status]);

  return (
    <button
      type="button"
      onClick={() => { noteMicTap(); toggle(); }}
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
