"use client";

/**
 * Dictation mic inside the chat input bar (TASK-1003). Tap to dictate into
 * the composer, tap again to stop. Words land in the draft; nothing is sent.
 */

import { DICTATION_LABELS, DICTATION_LISTENING_CLASS, DictationStatusIcon } from "./DictationStatusIcon";
import { useDictation } from "./useDictation";

export default function ComposerDictationButton({
  textareaRef,
}: {
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
}): React.ReactElement {
  const { status, toggle } = useDictation(textareaRef);
  const label = DICTATION_LABELS[status];

  return (
    <button
      type="button"
      // Keep the composer's focus (and the soft keyboard's state) as-is.
      onMouseDown={(e) => e.preventDefault()}
      onClick={toggle}
      aria-label={label}
      aria-pressed={status !== "idle"}
      title={label}
      className={`flex w-9 h-9 rounded-full border items-center justify-center transition-colors flex-shrink-0 ${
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
