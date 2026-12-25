"use client";

/**
 * TASK-4112: what Approve opens: an optional comment, such as which option the
 * user picked, sent in the approval message. Enter (or Approve) sends; on
 * touch Enter adds a line, as in the composer. Escape or a press outside
 * closes it and sends nothing; the text is there on the next press.
 */
import { useRef, type KeyboardEvent, type RefObject } from "react";
import { ThumbsUp } from "lucide-react";
import AnchoredPopover from "@/app/AnchoredPopover";
import { useTouchDevice } from "@/app/chat/viewport/useTouchDevice";
import { Button } from "@/lib/ui/Button";

export function ApprovePopup({ open, anchorRef, popupRef, label, comment, sending, onComment, onApprove, onClose }: {
  open: boolean;
  anchorRef: RefObject<HTMLButtonElement | null>;
  popupRef: RefObject<HTMLDivElement | null>;
  label: string;
  comment: string;
  sending: boolean;
  onComment: (comment: string) => void;
  onApprove: () => void;
  onClose: () => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const isTouch = useTouchDevice();

  const onKeyDown = (event: KeyboardEvent) => {
    // Portaled, but React still bubbles to the inbox row or viewer around the button.
    event.stopPropagation();
    if (event.key === "Escape" && !event.nativeEvent.isComposing) {
      event.preventDefault(); // closes this, not the viewer under it
      onClose();
    }
  };

  return (
    <AnchoredPopover open={open} onClose={onClose} anchorRef={anchorRef} initialFocusRef={field} shieldOutsideClicks offset={6}
      className="floating-glass-surface z-[1001] w-72 rounded-xl border p-2 text-white/90 shadow-xl">
      <div ref={popupRef} role="dialog" aria-label={label} tabIndex={-1} onKeyDown={onKeyDown} data-testid="playground-approve-popup"
        className="flex flex-col gap-2 outline-none">
        <textarea ref={field} value={comment} readOnly={sending} rows={2}
          onChange={(event) => onComment(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || isTouch || event.nativeEvent.isComposing) return;
            event.preventDefault();
            onApprove();
          }}
          aria-label="Comment (optional)" placeholder="Comment (optional)"
          className="max-h-40 w-full resize-none rounded-lg border border-white/15 bg-slate-950/60 px-3 py-2 text-reading text-white/90 [field-sizing:content] placeholder:text-white/50 focus:border-sky-400/50 focus:outline-none sm:text-body" />
        <Button type="button" variant="accent" size="lg" loading={sending} onClick={onApprove} className="min-h-11 self-end">
          <ThumbsUp className="h-4 w-4" aria-hidden />Approve
        </Button>
      </div>
    </AnchoredPopover>
  );
}
