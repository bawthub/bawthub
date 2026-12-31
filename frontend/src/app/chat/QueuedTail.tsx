import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import type { Message } from "./messageTypes";
import { useOrdinaryQueuedDeliveries } from "./turns/ordinaryQueuedDeliveries";
import { drawsNoBubble } from "./turns/queuedRuns";

/** A chat shorter than this shows one waiting message, so the reply keeps most of it. */
const SHORT_CHAT_PX = 395;
const SHOWN = 2;

/**
 * TASK-4824: the messages waiting for the bot's next turn, below the running
 * reply and never in its place. The first ones show; "Show N more" opens the
 * rest. A message that failed or was cancelled needs the reader, so it always
 * shows and doesn't count. The scroll owner reads the `data-` marks
 * (viewport/followedEnd.ts); rows stay direct children of the list for it.
 */
export function QueuedTail({ messages, belowReply, spaced, renderMessage }: {
  messages: Message[];
  /** Following stops at the start of the queue. Not while the reader writes or speaks below it. */
  belowReply: boolean;
  /** Something is drawn above it. */
  spaced: boolean;
  renderMessage: (message: Message) => ReactNode;
}) {
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const [short, setShort] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const chat = list.current?.closest(".chat-transcript");
    if (!chat) return;
    const measure = () => setShort(chat.clientHeight < SHORT_CHAT_PX);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(chat);
    return () => observer.disconnect();
  }, []);

  const held = useOrdinaryQueuedDeliveries((store) => store.messages);
  const shown = messages.filter((message) => !drawsNoBubble(message));
  const waits = (message: Message) => {
    const state = held[message.id!]?.state;
    return state === "queued" || state === "cancelling";
  };
  const waiting = shown.filter(waits);
  const limit = short ? 1 : SHOWN;
  const extra = new Set(waiting.slice(limit));
  // Nothing left to open: the next long queue starts closed.
  if (open && !extra.size) setOpen(false);

  // The first ones, then what was opened: a failed message never sits among those.
  const rows = [...shown.filter((message) => !extra.has(message)), ...(open ? extra : [])];
  return (
    <div ref={list} id={id} data-held-sends data-queue-below-reply={belowReply ? "" : undefined}
      className={`flex flex-col ${short ? "gap-[5px]" : "gap-4"}`} style={{ paddingTop: spaced && shown.length > 0 ? "22px" : 0 }}>
      {rows.map((message) => (
        <div key={message.id} data-msg-id={message.id} data-queue-extra={extra.has(message) ? "" : undefined} className="min-w-0">
          {renderMessage(message)}
        </div>
      ))}
      {extra.size > 0 && (
        <button key="more" type="button" data-queue-more="" data-queue-extra={open ? "" : undefined}
          aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
          className="mr-1 flex min-h-11 items-center justify-center gap-2 self-end rounded-xl border border-sky-300/35 bg-[#132a45] px-3.5 text-body font-semibold text-[#b9edff] transition-colors hover:bg-[#204363] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300">
          {open ? "Show less" : `Show ${extra.size} more`}
          <ChevronDown size={18} aria-hidden="true" className={open ? "rotate-180" : undefined} />
        </button>
      )}
    </div>
  );
}
