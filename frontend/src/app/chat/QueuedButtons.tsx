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

/** The actions of a queued message, always on one line: a new button must not add a row on a phone (TASK-4093). */
export function QueuedButtons({ children }: { children: ReactNode }) {
  return <span data-queued-actions className="flex shrink-0 items-center gap-1.5 wide-chat:gap-2">{children}</span>;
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
      className={`min-h-11 min-w-11 whitespace-nowrap rounded-lg px-2 ring-1 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 disabled:cursor-not-allowed disabled:opacity-50 wide-chat:px-3 ${TONES[tone]}`}>
      <QueuedText long={label} short={short} />
    </button>
  );
}
