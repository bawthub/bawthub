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

  return (
    <button
      type="button"
      onClick={toggle}
      onMouseDown={(e) => e.preventDefault()}
      aria-label={label}
      aria-pressed={status !== "idle"}
      title={label}
      className={`flex w-11 h-11 rounded-full border items-center justify-center transition-colors flex-shrink-0 ${
        status === "listening"
          ? DICTATION_LISTENING_CLASS
          : status === "idle"
            ? "border-white/15 bg-white/10 hover:bg-white/15 text-white/85"
            : "border-white/15 bg-white/10 text-white/60"
      }`}
    >
      <DictationStatusIcon status={status} />
    </button>
  );
}
