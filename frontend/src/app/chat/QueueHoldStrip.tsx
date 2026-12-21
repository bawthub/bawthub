/**
 * TASK-1327: the "queue paused after Stop" strip above the composer.
 *
 * After a user Stop, llm-bawt holds the bot's queued bot-to-bot messages so
 * they don't start its next turn. This shows how many are waiting, with Resume
 * (run them in order) and Cancel all (drop them; each sender is told). It
 * renders nothing when no hold is live, so the composer is unchanged otherwise.
 * Cancel all asks for a second click, because it drops other bots' messages.
 */
import { useEffect, useState } from "react";
import { PauseCircle, Play, X } from "lucide-react";
import { useQueueHold, type QueueHoldAction } from "./turns/useQueueHold";
import type { QueueHold } from "./turns/queueHold";

const CONFIRM_WINDOW_MS = 4_000;

export function queueHoldLabel(hold: QueueHold): string {
  // TASK-3663: plain words. Only other bots' messages wait; the user's own
  // sends (in this chat or by /msg) always go through.
  if (hold.queuedCount === 0) return "Bot messages paused after Stop";
  return `${hold.queuedCount} bot message${hold.queuedCount === 1 ? "" : "s"} held after Stop`;
}

function untilLabel(expiresAt: number): string {
  return new Date(expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export interface QueueHoldStripViewProps {
  hold: QueueHold | null;
  pending: QueueHoldAction | null;
  confirming: boolean;
  onResume: () => void;
  onCancelAll: () => void;
}

const BUTTON =
  "inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 transition disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2";

export function QueueHoldStripView({ hold, pending, confirming, onResume, onCancelAll }: QueueHoldStripViewProps) {
  if (!hold) return null;
  const busy = pending !== null;
  return (
    <div
      role="status"
      aria-label="Queue paused after Stop"
      className="mx-3 mb-1.5 flex items-center gap-2 rounded-xl border border-amber-300/30 bg-amber-500/[0.08] px-3 py-1.5 text-caption text-amber-100 shadow-sm"
    >
      <PauseCircle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5">
        <span className="font-semibold text-amber-200">{queueHoldLabel(hold)}</span>
        <span className="whitespace-nowrap text-amber-100/60" title="Held messages run on their own when the pause ends">
          paused until {untilLabel(hold.expiresAt)}
        </span>
      </span>
      <button
        type="button"
        onClick={onResume}
        disabled={busy}
        className={`${BUTTON} text-amber-100/90 hover:bg-amber-400/20 focus-visible:ring-amber-300/70`}
        title="Run the held messages now, in order"
      >
        <Play aria-hidden="true" className="h-3 w-3" />
        {pending === "resume" ? "Sending…" : hold.queuedCount > 0 ? "Send now" : "Resume"}
      </button>
      {hold.queuedCount > 0 && (
        <button
          type="button"
          onClick={onCancelAll}
          disabled={busy}
          className={`${BUTTON} ${confirming ? "bg-red-500/25 text-red-100" : "text-amber-100/70"} hover:bg-red-500/20 hover:text-red-100 focus-visible:ring-red-300/70`}
          title="Drop every held message; each sending bot is told"
        >
          <X aria-hidden="true" className="h-3 w-3" />
          {pending === "cancel-all" ? "Cancelling…" : confirming ? `Cancel ${hold.queuedCount}?` : "Cancel all"}
        </button>
      )}
    </div>
  );
}

export function QueueHoldStrip({ botId, isAgentBot }: { botId: string | null; isAgentBot: boolean }) {
  const { hold, pending, resume, cancelAll } = useQueueHold(botId, isAgentBot);
  const [confirmingFor, setConfirmingFor] = useState<number | null>(null);
  const confirming = !!hold && confirmingFor === hold.gateId;

  useEffect(() => {
    if (!confirming) return;
    const timer = window.setTimeout(() => setConfirmingFor(null), CONFIRM_WINDOW_MS);
    return () => window.clearTimeout(timer);
  }, [confirming]);

  const onCancelAll = () => {
    if (!hold) return;
    if (!confirming) {
      setConfirmingFor(hold.gateId);
      return;
    }
    setConfirmingFor(null);
    cancelAll();
  };

  return (
    <QueueHoldStripView hold={hold} pending={pending} confirming={confirming} onResume={resume} onCancelAll={onCancelAll} />
  );
}

export default QueueHoldStrip;
