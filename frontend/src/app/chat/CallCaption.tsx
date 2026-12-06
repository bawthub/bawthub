import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

/** The caller's words as they're heard: a large, high-contrast caption
 *  attached to the floating call bar. Settles into the chat message at turn end. */
/** The caller's live words, in the same caption as the bot's reply. */
export function LiveUserTranscript({ text, above }: { text: string; above?: boolean }) {
  return <BotReplyCaption text={text} testId="call-live-transcript" live above={above} />;
}

const BOT_REPLY_HEIGHT_KEY = "voiceCall.captionHeight";
const readCaptionHeight = (): number | null => {
  try { const n = Number(globalThis.localStorage?.getItem(BOT_REPLY_HEIGHT_KEY)); return n > 0 ? n : null; } catch { return null; }
};
/** TASK-2863: one caption for both sides of the call (the caller's live words
 *  and the bot's reply), about two lines, following the newest words. A grip
 *  edge away from the bar (invisible, resize cursor on hover) drags it taller; the height is kept. */
export function BotReplyCaption({ text, testId = "call-bot-reply", live = false, above = true, highlight = true }: { text: string; testId?: string; live?: boolean; above?: boolean; highlight?: boolean }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [height, setHeight] = useState<number | null>(readCaptionHeight);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [text, height]);
  if (!text) return null;
  const onGripDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const startY = e.clientY;
    const startH = ref.current?.getBoundingClientRect().height ?? 54;
    const max = window.innerHeight * 0.6;
    let last = startH;
    const move = (ev: PointerEvent) => {
      const dy = ev.clientY - startY;
      last = Math.round(Math.min(max, Math.max(34, startH + (above ? -dy : dy))));
      setHeight(last);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      try { globalThis.localStorage?.setItem(BOT_REPLY_HEIGHT_KEY, String(last)); } catch { /* private mode */ }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  // No visible handle: hovering the outer edge shows the resize cursor.
  const grip = (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label="Drag to resize caption"
      onPointerDown={onGripDown}
      className={`pointer-events-auto absolute inset-x-2 z-10 h-2 cursor-ns-resize touch-none ${above ? "-top-1" : "-bottom-1"}`}
    />
  );

  return (
    <div className="pointer-events-none relative flex w-full flex-col">
      {grip}
      <p
        ref={ref}
        aria-hidden={live ? undefined : true}
        aria-live={live ? "polite" : undefined}
        data-testid={testId}
        style={height ? { height } : undefined}
        className="pointer-events-auto h-[3.4rem] min-h-[2.2rem] max-h-[60vh] w-full overflow-y-auto break-words chat-settings-popover rounded-sm border border-cyan-200/20 px-3 py-1.5 text-body leading-snug text-white/90"
      >
        {/* The newest word is the one being spoken right now. */}
        {(() => {
          if (!highlight) return text;
          const cut = text.trimEnd().search(/\S+$/);
          if (cut <= 0) return <span className="text-yellow-300">{text}</span>;
          return <>{text.slice(0, cut)}<span className="text-yellow-300 font-semibold">{text.slice(cut)}</span></>;
        })()}
      </p>
    </div>
  );
}
