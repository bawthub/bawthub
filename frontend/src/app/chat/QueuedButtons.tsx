import type { ReactNode } from "react";

const TONES = {
  plain: "text-white/80 ring-white/30 hover:bg-white/10 focus-visible:outline-white/80",
  strong: "text-white ring-white/50 hover:bg-white/10 focus-visible:outline-white/80",
  red: "text-red-200 ring-red-300/50 hover:bg-red-300/10 focus-visible:outline-red-300",
};

/** Full words, or a shorter form in a narrow chat. */
export function QueuedText({ long, short }: { long: string; short?: string }) {
  if (!short || short === long) return <span>{long}</span>;
  return <span><span className="hidden wide-chat:inline">{long}</span><span className="wide-chat:hidden">{short}</span></span>;
}

/** A line that shows a queued message's buttons at some time and words at another:
 * as tall as the buttons all along, so the swap moves nothing (TASK-4866). */
export const QUEUED_LINE = "mt-1 min-h-[34px] wide-chat:min-h-[30px]";

/** The actions of a queued message, always on one line: a new button must not add a row on a phone (TASK-4093).
 * `bare` leaves out the room for a finger, where nothing to tap is that close above or below. */
export function QueuedButtons({ bare, children }: { bare?: boolean; children: ReactNode }) {
  return <span data-queued-actions className={`flex shrink-0 items-center gap-1.5 wide-chat:gap-2 ${bare ? "" : "pointer-coarse:my-[5px] wide-chat:pointer-coarse:my-[7px]"}`}>{children}</span>;
}

/** Smaller than a finger needs, so on touch each button's tap area reaches 44px
 * and the row above keeps that room clear (TASK-4970). */
const BUTTON_SIZE = "relative min-h-[34px] min-w-11 whitespace-nowrap rounded-[7px] px-2 wide-chat:min-h-[30px] wide-chat:px-[9px] "
  + "after:absolute after:inset-x-0 after:-inset-y-[5px] after:hidden after:content-[''] wide-chat:after:-inset-y-[7px] pointer-coarse:after:block";

/** The room of a button that can't be offered right now, so the ones beside it
 * never slide under a click meant for it (TASK-4824). */
export function QueuedButtonSpace({ label }: { label: string }) {
  return <span aria-hidden="true" data-queued-space="" className={`invisible inline-flex items-center justify-center ${BUTTON_SIZE}`}>{label}</span>;
}

export function QueuedButton({ label, short, hint, tone = "plain", onClick, disabled }: {
  label: string;
  /** What a phone shows; the full label stays its accessible name. */
  short?: string;
  hint?: string;
  tone?: keyof typeof TONES;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-label={hint ?? label} title={hint}
      className={`${BUTTON_SIZE} ring-1 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 ${TONES[tone]}`}>
      <QueuedText long={label} short={short} />
    </button>
  );
}
