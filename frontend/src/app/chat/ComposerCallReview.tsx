/**
 * TASK-2995: the call's review countdown, docked on top of the composer.
 * The caller's words are in the composer (TASK-2990), so the controls sit in a
 * slim row above the box instead of a floating card covering it.
 */
import { useEffect } from "react";
import { create } from "zustand";
import { Pencil, Send, X } from "lucide-react";
import { useVoiceCallControls } from "../voiceCallControls";
import { callComposerCancel, callComposerEdit, callComposerSend } from "../callComposer";
import { Countdown } from "./callBarParts";

const BUTTON =
  "inline-flex shrink-0 items-center justify-center gap-1 rounded-full px-3 min-h-11 min-w-11 text-label font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70";

/** Bots with a mounted composer that docks the review row (count per bot).
 *  The floating bar keeps its own review card for a call whose bot has none,
 *  e.g. on Tasks or with the pane on another bot. */
export const useCallReviewDocks = create<{ docks: Record<string, number> }>(() => ({ docks: {} }));
function useRegisterDock(botId: string) {
  useEffect(() => {
    const bump = (d: number) => useCallReviewDocks.setState((s) => ({ docks: { ...s.docks, [botId]: Math.max(0, (s.docks[botId] ?? 0) + d) } }));
    bump(1);
    return () => bump(-1);
  }, [botId]);
}

/** The pending review for this pane's bot, or null. */
export function useComposerCallReview(botId: string | null | undefined) {
  const controls = useVoiceCallControls((s) => s.controls);
  const pending = useVoiceCallControls((s) => s.pendingSubmit);
  if (!botId || !controls?.inCall || controls.callBot !== botId || controls.conversationPhase !== "review") return null;
  return pending ?? null;
}

export default function ComposerCallReview({ botId }: { botId: string }) {
  useRegisterDock(botId);
  const pending = useComposerCallReview(botId);
  if (!pending) return null;
  return (
    <div
      data-testid="composer-call-review"
      className="mb-1 flex flex-wrap items-center gap-2 rounded-xl border border-sky-300/40 bg-slate-900/90 px-2 py-1.5 text-white"
    >
      <div className="min-w-[8rem] flex-1 basis-full sm:basis-0"><Countdown pending={pending} /></div>
      <div className="ml-auto flex gap-2">
      <button type="button" onClick={callComposerCancel} className={`${BUTTON} bg-red-500/25 text-red-50 hover:bg-red-500/40`} title="Cancel" aria-label="Cancel">
        <X aria-hidden="true" className="h-4 w-4" />Cancel
      </button>
      <button type="button" onClick={callComposerEdit} className={`${BUTTON} bg-white/10 hover:bg-white/20`} title="Edit in composer" aria-label="Edit">
        <Pencil aria-hidden="true" className="h-4 w-4" />Edit
      </button>
      <button type="button" onClick={() => callComposerSend()} className={`${BUTTON} bg-sky-500/30 text-sky-50 hover:bg-sky-500/45`} title="Send now" aria-label="Send now">
        <Send aria-hidden="true" className="h-4 w-4" />Send now
      </button>
      </div>
    </div>
  );
}
