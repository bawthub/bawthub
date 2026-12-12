"use client";
import type { PointerEvent as ReactPointerEvent } from "react";
import { Pencil, Send, X } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { callComposerClearDraft, callComposerSendDraft } from "../callComposer";

// Same chip style as the call's live message (CallLiveMessage).
const BUTTON =
  "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full px-3 min-h-11 min-w-11 text-body font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70 disabled:opacity-40 disabled:cursor-not-allowed";
const ICON = "h-5 w-5";
const stop = (e: ReactPointerEvent) => e.stopPropagation();

/** TASK-2990: after Edit, speech goes into the call bot's draft; say so on the bar. */
export function HeldDraftNotice({ bot }: { bot: string }) {
  const navigate = useNavigate();
  return (
    <div
      data-testid="call-held-draft"
      onPointerDown={stop}
      className="pointer-events-auto flex w-full flex-wrap items-center gap-2 rounded-2xl border border-sky-300/40 bg-slate-900/95 px-4 py-2 text-white shadow-lg backdrop-blur-md"
    >
      <p className="min-w-[10rem] flex-1 text-body text-white/80">Adding what you say to your draft</p>
      <button type="button" onClick={() => navigate(`/chat/${encodeURIComponent(bot)}`)} className={`${BUTTON} bg-white/10 text-white hover:bg-white/20`} title="Open draft">
        <Pencil aria-hidden="true" className={ICON} /> Open
      </button>
      <button type="button" onClick={callComposerClearDraft} className={`${BUTTON} bg-red-500/25 text-red-50 hover:bg-red-500/40`} title="Clear draft">
        <X aria-hidden="true" className={ICON} /> Clear
      </button>
      <button type="button" onClick={() => callComposerSendDraft()} className={`${BUTTON} bg-sky-500/30 text-sky-50 hover:bg-sky-500/45`} title="Send draft">
        <Send aria-hidden="true" className={ICON} /> Send
      </button>
    </div>
  );
}

