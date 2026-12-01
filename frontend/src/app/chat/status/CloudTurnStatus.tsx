import { useEffect, useState } from "react";
import { Loader2, Play, Square } from "lucide-react";
import type { TurnActivity } from "../reasoning/turnActivity";
import type { LiveUpstreamStatus } from "./liveUpstreamStatus";
import { cloudTurnStatus, stalledTurnTarget } from "./cloudTurnStatus";
import { useQueuedSteers } from "../turns/queuedSteers";
import { recoveryForTurn } from "../turns/resumeTurn";
import { ResumeTurnDialog } from "../turns/ResumeTurnDialog";
import { selectTurnStopping, useStopRequests } from "../turns/stopTurn";

export function useCloudTurnStatus(activity: TurnActivity, live: boolean, phase: LiveUpstreamStatus | null) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!phase || !live) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [phase, live]);
  return cloudTurnStatus(activity, live, phase, now);
}

export function CloudStatusLabel({ label, duration, warning }: {
  label: string; duration: string | null; warning: boolean;
}) {
  return <span role="status" aria-live="polite" className={warning ? "text-amber-200" : "text-white/80"}>
    {label}{duration && <span className="whitespace-nowrap font-mono tabular-nums"> · {duration}</span>}
  </span>;
}

// Match the 32px header on desktop; coarse pointers keep full 44px targets.
// The parent owns the glass surface — actions only gain a fill on interaction.
const ACTION_BASE = "touch-target inline-flex min-h-8 min-w-0 max-w-full items-center justify-center gap-1.5 rounded-md bg-transparent px-2 py-0.5 text-caption font-medium transition-colors duration-150 focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-cyan-200 disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transition-none";

/** Shared by the docked drawer (including touch) and desktop popout. */
export function CloudTurnActions({ phase, onStop, onResume, layout, className = "" }: {
  phase: LiveUpstreamStatus | null;
  onStop?: (turnId: string) => void | Promise<void>;
  onResume?: (turnId: string, userMessageId: string, instruction?: string) => void | Promise<void>;
  layout: "inline" | "row";
  className?: string;
}) {
  const target = stalledTurnTarget(phase);
  const stopping = useStopRequests(selectTurnStopping(target?.turnId));
  const [editingTurn, setEditingTurn] = useState<string | null>(null);
  const recovery = useQueuedSteers((store) => phase
    ? recoveryForTurn(store.messages, phase.botId, phase.turnId, phase.since) : undefined);
  if (!target || (!onStop && !onResume)) return null;
  const label = recovery?.state === "sending" ? "Submitting…"
    : recovery?.state === "uncertain" ? "Recovery uncertain"
    : recovery ? "Continuation submitted" : "Resume this turn";
  return <>
    <div role="group" aria-label="Stalled turn actions"
      className={`flex min-w-0 flex-wrap items-center gap-2 ${layout === "row" ? "animate-fade-in motion-reduce:animate-none" : ""} ${className}`}>
      {onResume && <button type="button" aria-label={label} disabled={!!recovery || stopping} aria-busy={recovery?.state === "sending"}
        onClick={() => setEditingTurn(target.turnId)}
        className={`${ACTION_BASE} text-white/80 hover:bg-white/[0.08] hover:text-white/95 active:bg-white/[0.12]`}>
        {recovery?.state === "sending" ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <Play aria-hidden="true" className="h-3.5 w-3.5" />}
        <span role="status">{label}</span>
      </button>}
      {onStop && <button type="button" disabled={stopping || recovery?.state === "sending"} aria-busy={stopping}
        aria-label={stopping ? "Stopping stalled turn" : "Stop stalled turn"} onClick={() => {
          void onStop(target.turnId);
        }} className={`${ACTION_BASE} text-amber-100/90 hover:bg-amber-300/[0.08] hover:text-amber-100 active:bg-amber-300/[0.12]`}>
        {stopping
          ? <Loader2 aria-hidden="true" className="h-3 w-3 animate-spin motion-reduce:animate-none" />
          : <Square aria-hidden="true" className="h-3 w-3 fill-current" />}
        {stopping ? "Stopping…" : "Stop"}
      </button>}
    </div>
    {editingTurn === target.turnId && !recovery && onResume && <ResumeTurnDialog
      onClose={() => setEditingTurn(null)} onSubmit={(instruction) => {
        setEditingTurn(null);
        void onResume(target.turnId, target.userMessageId, instruction);
      }} />}
  </>;
}
