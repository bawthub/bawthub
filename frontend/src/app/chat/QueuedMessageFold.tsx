import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useChatBubbleSizeClasses } from "./chatBubbleSize";
import { useBots } from "@/lib/useBots";
import { canonicalMessageAuthor } from "./messageAuthor";
import { foldedLine, useQueuedFolds } from "./turns/queuedRuns";
import { noticeLine } from "./turns/systemNotice";

/** The arrow, its gap and its inset: what the text gains when there is no arrow. */
const ARROW_SPACE_PX = 28;
const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan-300";

/** Whether the whole message fits the line, so there is nothing to open. Bold or
 *  code can be wider than the preview it was judged by: a width that turned out
 *  too narrow is not tried again. */
function useFitsLine(line: RefObject<HTMLElement | null>, folded: boolean, oneLine: boolean, text: string): boolean {
  const [fits, setFits] = useState(false);
  const refusedAt = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = line.current;
    if (!el || !folded || !oneLine) return;
    const measure = () => {
      const cut = el.scrollWidth - el.clientWidth;
      const room = el.closest("[data-user-row]")?.clientWidth ?? 0;
      if (fits && cut > 1) { refusedAt.current = room; setFits(false); }
      else if (!fits && cut < ARROW_SPACE_PX - 1 && refusedAt.current !== room) setFits(true);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [line, folded, oneLine, text, fits]);
  return oneLine && fits;
}

/** What the folded line reads. `whole` when it is the message itself, so a line
 *  with room for it has nothing more to open. */
export function useFoldedLine(text: string, senderBotId: string | null, notice: string | null): { line: string; whole: boolean } {
  const { bots } = useBots({ includeInactive: true });
  return useMemo(() => {
    if (notice === null) return { line: foldedLine(text, senderBotId), whole: !text.trim().includes("\n") };
    const line = noticeLine(text, (id) => bots.find((bot) => bot.slug === id)?.name || canonicalMessageAuthor("bot", id).displayName);
    // Opening shows the original, so a line that differs from it by even one mark can open.
    return { line, whole: line === notice.trim() };
  }, [text, senderBotId, notice, bots]);
}

/**
 * TASK-4268: the inside of a bubble that waits, or waited, for its turn, and of
 * every notice from BawtHub itself (`notice`, its original text, TASK-4733). One
 * line until the reader opens it; the arrow stays where it was, so the same tap
 * folds it again. The scroll owner holds the tapped arrow still (useChatScrollLock).
 */
export function QueuedMessageFold({ messageId, text, senderBotId, notice = null, children }: {
  messageId: string; text: string; senderBotId: string | null; notice?: string | null; children: ReactNode;
}) {
  const open = useQueuedFolds((store) => !!store.open[messageId]);
  const setOpen = useQueuedFolds((store) => store.setOpen);
  const { userBody, foldLine, foldButton } = useChatBubbleSizeClasses();
  const line = useRef<HTMLElement | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  const tapped = useRef(false);
  const folded = useFoldedLine(text, senderBotId, notice);
  const fits = useFitsLine(line, !open, folded.whole, text);

  // The two states are different buttons; the keyboard stays on the arrow.
  useLayoutEffect(() => {
    if (tapped.current) button.current?.focus({ preventScroll: true });
    tapped.current = false;
  }, [open]);

  if (!open && fits) {
    return <div ref={(el) => { line.current = el; }} className="min-w-0 overflow-hidden whitespace-nowrap [&_*]:!whitespace-nowrap">{children}</div>;
  }
  const control = {
    ref: button, type: "button" as const, "aria-expanded": open,
    "data-queued-fold-button": "", "data-scroll-anchor": `queued:${messageId}`,
    onClick: () => { tapped.current = true; setOpen(messageId, !open); },
  };
  if (open) {
    return (
      <>
        <button {...control} aria-label="Fold message"
          className={`float-right flex size-11 items-center justify-center text-white/65 ${foldButton} ${FOCUS}`}>
          <ChevronUp size={16} aria-hidden="true" />
        </button>
        {children}
      </>
    );
  }
  return (
    <button {...control} className={`flex min-h-11 w-full min-w-0 items-center gap-2 text-left ${foldLine} ${FOCUS}`}>
      <span ref={(el) => { line.current = el; }}
        className={`min-w-0 flex-1 truncate ${userBody} font-medium text-white [text-shadow:0_1px_0_rgba(0,0,0,0.35)] [font-family:var(--font-ui)]`}>
        {folded.line || "Message"}
      </span>
      <ChevronDown size={16} aria-hidden="true" className="mr-1 shrink-0 text-white/65" />
    </button>
  );
}
