"use client";

/**
 * Dictation mic inside the chat input bar (TASK-1003). Tap to dictate into
 * the composer, tap again to stop. Words land in the draft; nothing is sent.
 *
 * TASK-2783: below md width the call button is hidden, so holding the mic
 * opens a small menu with "Start voice call" (same hold as the "+" button).
 */

import { useState, useSyncExternalStore } from "react";
import { Loader2, Phone } from "lucide-react";
import AnchoredPopover from "../AnchoredPopover";
import { useHoldPress } from "../chat/useHoldPress";
import { useVoiceCallControls } from "../voiceCallControls";
import { DICTATION_LABELS, DICTATION_LISTENING_CLASS, DictationStatusIcon } from "./DictationStatusIcon";
import { useDictation } from "./useDictation";

const NARROW_QUERY = "(max-width: 767.98px)";
const subscribeNarrow = (onChange: () => void) => {
  const mq = window.matchMedia(NARROW_QUERY);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
};
const isNarrow = () => window.matchMedia(NARROW_QUERY).matches;

export default function ComposerDictationButton({
  textareaRef,
  botId,
}: {
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  /** Enables the phone-width hold menu for a call with this bot. */
  botId?: string | null;
}): React.ReactElement {
  const { status, toggle } = useDictation(textareaRef);
  const label = DICTATION_LABELS[status];
  const narrow = useSyncExternalStore(subscribeNarrow, isNarrow, () => false);
  const holdEnabled = narrow && botId !== undefined;
  const [menuOpen, setMenuOpen] = useState(false);
  if (!holdEnabled && menuOpen) setMenuOpen(false);
  const { ref: anchorRef, consumeHold, handlers } = useHoldPress<HTMLButtonElement>({ blocked: !holdEnabled, onHold: () => setMenuOpen(true) });

  // Same start rules as ComposerCallButton.
  const controls = useVoiceCallControls((s) => s.controls);
  const startRequested = useVoiceCallControls((s) => s.startRequested);
  const requestStart = useVoiceCallControls((s) => s.requestStart);
  const mine = !botId || !controls?.callBot || controls.callBot === botId;
  const starting = startRequested || (!!controls?.isStarting && mine);
  const callBlocked = starting || !!controls?.inCall;
  const callLabel = controls?.inCall ? (mine ? "Call in progress" : "A call is active in another chat") : starting ? "Starting call…" : "Start voice call";

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        onClick={(event) => {
          if (consumeHold(event)) return;
          toggle();
        }}
        onContextMenu={holdEnabled ? (event) => event.preventDefault() : undefined}
        {...(holdEnabled ? handlers : { onMouseDown: (e: React.MouseEvent) => e.preventDefault() })}
        aria-label={holdEnabled ? `${label}; hold for a voice call` : label}
        aria-pressed={status !== "idle"}
        aria-expanded={holdEnabled ? menuOpen : undefined}
        title={label}
        className={`${holdEnabled ? "touch-none select-none " : ""}flex w-9 h-9 rounded-full border items-center justify-center transition-colors flex-shrink-0 ${
          status === "listening"
            ? DICTATION_LISTENING_CLASS
            : status === "idle"
              ? "border-white/15 bg-white/10 hover:bg-white/15 text-white/85"
              : "border-white/15 bg-white/10 text-white/60"
        }`}
        style={holdEnabled ? { WebkitTouchCallout: "none", WebkitUserSelect: "none" } : undefined}
      >
        <DictationStatusIcon status={status} />
      </button>
      {holdEnabled && (
        <AnchoredPopover
          open={menuOpen}
          onClose={() => setMenuOpen(false)}
          anchorRef={anchorRef}
          direction="above"
          align="right"
          shieldOutsideClicks
          offset={8}
          className="floating-glass-surface select-none [-webkit-touch-callout:none] z-[100] w-48 rounded-xl border p-1"
        >
          <button
            type="button"
            disabled={callBlocked}
            onClick={() => { setMenuOpen(false); if (!callBlocked) requestStart(botId ?? null); }}
            onContextMenu={(event) => event.preventDefault()}
            className="touch-manipulation select-none flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-body text-white/90 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50"
          >
            {starting && !controls?.inCall
              ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin text-sky-300" />
              : <Phone aria-hidden="true" className="h-4 w-4 text-sky-300" />}
            {callLabel}
          </button>
        </AnchoredPopover>
      )}
    </>
  );
}
